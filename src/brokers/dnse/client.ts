/**
 * Bộ gọi REST của DNSE OpenAPI (LightSpeed).
 * - Xác thực: chữ ký HMAC-SHA256 trên từng request (không có access token như OAuth).
 *   Chuỗi ký: "(request-target): {method} {path}\ndate: {date}\nnonce: {nonce}" — path KHÔNG gồm query.
 *   Header: x-api-key, X-Signature, Date (RFC1123, +0000), version. Lệch giờ quá ±1 phút là bị từ chối.
 * - Trading token (lớp 2FA cho đặt/sửa/hủy lệnh): có được sau khi xác thực OTP, hiệu lực 8 giờ.
 *   Cache trong bộ nhớ theo user, không lưu đĩa. Hết hạn thì lệnh báo lỗi nhắc xác thực lại OTP.
 * - api_secret không bao giờ rời khỏi chữ ký; thân trả lời có chứa key/secret/token thô thì bị che (hideSecrets).
 * - KHÔNG gửi lại request lỗi: với lệnh, gửi lại có thể thành lệnh trùng. Mỗi request đi đúng một lần.
 * - Các cuộc gọi của cùng một user xếp hàng với khoảng cách tối thiểu (không đánh giá được rate limit
 *   chính thức của DNSE theo tài liệu công khai — chọn nhịp thận trọng).
 */

import { createHmac, randomUUID } from 'node:crypto';
import { sha256 } from '../../store.ts';
import { TrGate } from '../../tr-gate.ts';
import { hideSecrets } from '../hide-secrets.ts';
import type { DnseCreds } from './index.ts';
import { answerError, DnseError, noAnswer, notSent, unreadable } from './errors.ts';

export { DnseError } from './errors.ts';

/** Nhịp tối thiểu giữa hai request của cùng một user (thận trọng: ~4 request/giây) */
export const DNSE_GAP_MS = 260;
const TIMEOUT_MS = 15_000;
/** Lệnh chờ trong hàng đợi tối đa bao lâu trước khi quyết định không gửi */
const ORDER_WAIT_MS = 3000;
/** Trading token hiệu lực 8 giờ theo tài liệu; chỉ dùng trong 7 giờ 45 phút cho an toàn */
const TRADING_TOKEN_TTL_MS = 7.75 * 3600_000;
/** Danh sách tiểu khoản được nhớ lại trong 10 phút */
const ACCOUNTS_TTL_MS = 10 * 60_000;
/** version header mặc định (tài liệu DNSE SDK) */
export const DNSE_DEFAULT_VERSION = '2026-07-23';


const NOT_SENT_TOKEN = 'chưa có trading token hợp lệ';
const NOT_SENT_QUEUE = 'lệnh trước còn đang xếp hàng nên không gửi kịp';

export interface DnseAccount {
  /** id tiểu khoản, ví dụ "0001234567" */
  accountNo: string;
  dealAccount: boolean;
  derivativeAccount: boolean;
}

export interface DnseRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  /** true: đính kèm trading-token header (đặt/sửa/hủy lệnh). Thiếu token -> "chưa gửi" */
  trading?: boolean;
  /** version header riêng cho endpoint (một số endpoint yêu cầu version cũ) */
  version?: string;
  /** Timeout riêng cho request này (smart-otp handoff long-poll tới ~5 phút) */
  timeoutMs?: number;
  /**
   * Request ghi lệnh: true = lệnh mới, 'cancel'/'modify' = hủy/sửa. Nếu dừng trước khi viết request
   * đầu tiên (lỗi token/tài khoản, hàng đợi quá orderWaitMs) thì ném "chưa gửi" thay vì lỗi thường.
   */
  order?: boolean | 'cancel' | 'modify';
}

export interface DnseClientOptions {
  rest: string;
  version?: string;
  fetch?: typeof fetch;
  now?: () => number;
  gapMs?: number;
  timeoutMs?: number;
  orderWaitMs?: number;
}

interface Answer {
  status: number;
  data: Record<string, unknown> | null;
  /** Thân trả lời nguyên văn (đã che secrets) khi không phải JSON object — vài endpoint trả mảng */
  text: string;
  json: unknown;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (v: number) => String(v).padStart(2, '0');

/** Date header theo chuẩn DNSE: "Fri, 15 May 2026 07:11:30 +0000" (RFC1123, hậu tố +0000) */
export function formatDateHeader(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]}, ${pad2(d.getUTCDate())} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()} `
    + `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} +0000`;
}

/**
 * Chữ ký DNSE: HMAC-SHA256(secret, signingString) -> base64 -> chỉ URL-encode 3 ký tự + / =
 * signingString: "(request-target): {method lowercase} {path}\ndate: {date}\nnonce: {nonce}"
 * (không xuống dòng ở cuối; path không chứa query)
 */
export function buildSignatureHeader(apiKey: string, apiSecret: string, method: string, path: string, dateValue: string, nonce: string): string {
  const signingString = `(request-target): ${method.toLowerCase()} ${path}\ndate: ${dateValue}\nnonce: ${nonce}`;
  const raw = createHmac('sha256', Buffer.from(apiSecret, 'utf8')).update(signingString, 'utf8').digest('base64');
  const signature = encodeURIComponent(raw);
  return `Signature keyId="${apiKey}",algorithm="hmac-sha256",headers="(request-target) date",signature="${signature}",nonce="${nonce}"`;
}

/** Dấu vân tay của cặp key: không lưu secret thô ở đâu cả */
const keyOf = (creds: DnseCreds): string => sha256(`${creds.apiKey}\n${creds.apiSecret}`);

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class DnseClient {
  private readonly rest: string;
  private readonly version: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly orderWaitMs: number;
  private readonly gate: TrGate;
  /** user -> trading token còn hạn (và vân tay của key đã xác thực OTP) */
  private readonly tradingTokens = new Map<string, { key: string; token: string; expiresAt: number }>();
  /** user -> danh sách tiểu khoản + vân tay key + lúc lấy */
  private readonly accountLists = new Map<string, { key: string; list: DnseAccount[]; fetchedAt: number }>();

  constructor(opts: DnseClientOptions) {
    this.rest = opts.rest.replace(/\/+$/, '');
    this.version = opts.version ?? DNSE_DEFAULT_VERSION;
    this.fetchImpl = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
    this.orderWaitMs = opts.orderWaitMs ?? ORDER_WAIT_MS;
    this.gate = new TrGate(opts.gapMs ?? DNSE_GAP_MS);
  }

  /** Xóa mọi thứ trong bộ nhớ của user (đổi key, thu hồi, xóa user) */
  dropUser(userId: string): void {
    this.tradingTokens.delete(userId);
    this.accountLists.delete(userId);
  }

  // ── OTP / trading token ─────────────────────────────

  /**
   * Gửi mã OTP qua email cho tài khoản đăng ký phương thức email-otp.
   * Không cần body — DNSE tự gửi về email đã đăng ký của tài khoản (theo SDK python chính thức).
   */
  async sendEmailOtp(userId: string, creds: DnseCreds): Promise<void> {
    await this.call<unknown>(userId, creds, {
      method: 'POST',
      path: '/registration/send-email-otp',
    });
  }

  /**
   * Smart OTP handoff: long-poll chờ user xác nhận trong app EntradeX, trả về mã smart OTP
   * (POST /registration/smart-otp/handoff, SDK python đọc tới 330 giây). User không phải gõ mã —
   * chỉ bấm duyệt trong app. Mã trả về dùng làm passcode với otpType smart_otp.
   */
  async smartOtpHandoff(userId: string, creds: DnseCreds): Promise<string> {
    const r = await this.call<unknown>(userId, creds, {
      method: 'POST',
      path: '/registration/smart-otp/handoff',
      version: '2026-01-01',
      timeoutMs: 330_000,
    });
    const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const otp = row.smartOtp ?? row.smart_otp ?? row.otp;
    if (typeof otp !== 'string' || otp.length < 4) throw unreadable(200);
    return otp;
  }

  /**
   * Lấy trading token qua smart OTP handoff: chờ user duyệt trong app rồi đổi mã lấy token, một thể.
   */
  async verifySmartOtpHandoff(userId: string, creds: DnseCreds): Promise<{ expiresAt: number }> {
    const passcode = await this.smartOtpHandoff(userId, creds);
    return this.verifyOtp(userId, creds, 'smart_otp', passcode);
  }

  /**
   * Xác thực passcode (email_otp hoặc smart_otp) -> trading token, nhớ trong bộ nhớ theo user.
   * DNSE trả { "trading-token": "..." } hoặc một biến thể gần vậy; không đọc được thì lỗi "không rõ".
   */
  async verifyOtp(userId: string, creds: DnseCreds, otpType: 'email_otp' | 'smart_otp', passcode: string): Promise<{ expiresAt: number }> {
    const r = await this.call<unknown>(userId, creds, {
      method: 'POST',
      path: '/registration/trading-token',
      body: { otpType, passcode },
    });
    const row = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const token = row['trading-token'] ?? row.tradingToken ?? row.token;
    if (typeof token !== 'string' || token.length < 8) throw unreadable(200);
    const expiresAt = this.now() + TRADING_TOKEN_TTL_MS;
    this.tradingTokens.set(userId, { key: keyOf(creds), token, expiresAt });
    return { expiresAt };
  }

  /** Trading token còn hạn của user (với đúng key hiện tại). Không có thì null */
  tradingToken(userId: string, creds: DnseCreds): { token: string; expiresAt: number } | null {
    const t = this.tradingTokens.get(userId);
    if (!t || t.key !== keyOf(creds) || t.expiresAt <= this.now()) return null;
    return { token: t.token, expiresAt: t.expiresAt };
  }

  // ── Tài khoản ───────────────────────────────────────

  /**
   * Danh sách tiểu khoản của key này. GET /accounts trả hoặc là mảng hoặc { investorId, accounts: [...] }
   * (tài liệu SDK cho thấy cả hai hình thức qua các phiên bản) — chấp nhận cả hai.
   */
  async accounts(userId: string, creds: DnseCreds): Promise<DnseAccount[]> {
    const key = keyOf(creds);
    const known = this.accountLists.get(userId);
    if (known?.key === key && this.now() - known.fetchedAt < ACCOUNTS_TTL_MS) return known.list;
    const r = await this.call<unknown>(userId, creds, { method: 'GET', path: '/accounts' });
    const rows: unknown = Array.isArray(r) ? r : (r && typeof r === 'object' ? (r as Record<string, unknown>).accounts : null);
    if (!Array.isArray(rows) || rows.length === 0) throw unreadable(200);
    const list: DnseAccount[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') throw unreadable(200);
      const a = row as Record<string, unknown>;
      if (typeof a.id !== 'string' || a.id === '') throw unreadable(200);
      list.push({ accountNo: a.id, dealAccount: a.dealAccount === true, derivativeAccount: a.derivativeAccount === true });
    }
    this.accountLists.set(userId, { key, list, fetchedAt: this.now() });
    return list;
  }

  /**
   * Tiểu khoản dùng để giao dịch: tiểu khoản ghi trong combined key (phải nằm trong danh sách),
   * hoặc tiểu khoản giao dịch (dealAccount) duy nhất. Không xác định được thì từ chối.
   */
  async accountNo(userId: string, creds: DnseCreds): Promise<string> {
    const list = await this.accounts(userId, creds);
    const dealing = list.filter((a) => a.dealAccount);
    if (creds.accountNo !== null) {
      if (!list.some((a) => a.accountNo === creds.accountNo)) {
        throw new DnseError('Tiểu khoản trong combined key không có trong danh sách tài khoản của key này. Tạo lại combined key và chọn đúng tiểu khoản.', { answered: true, refused: true });
      }
      return creds.accountNo;
    }
    if (dealing.length === 1) return dealing[0].accountNo;
    if (list.length === 1) return list[0].accountNo;
    throw new DnseError(
      `Key này có ${list.length} tiểu khoản (${dealing.length} tiểu khoản giao dịch) nên không tự chọn được. Tạo lại combined key có chọn tiểu khoản.`,
      { answered: true, refused: true },
    );
  }

  // ── Gọi API ─────────────────────────────────────────

  /**
   * Gọi một endpoint đã ký và trả JSON đã parse (object hoặc mảng — endpoint quyết định).
   * Mọi lỗi ném DnseError. Không bao giờ tự gửi lại.
   */
  async call<T>(userId: string, creds: DnseCreds, req: DnseRequest): Promise<T> {
    const kind = req.order === 'cancel' || req.order === 'modify' ? (req.order === 'cancel' ? 'lệnh hủy' : 'lệnh sửa') : 'lệnh';

    let tradingToken: string | null = null;
    if (req.trading) {
      const t = this.tradingToken(userId, creds);
      if (t === null) {
        const err = new DnseError(
          'Chưa có trading token hợp lệ (hết hạn sau 8 giờ hoặc chưa xác thực). Hỏi user lấy mã OTP rồi gọi trading-token request/verify trước.',
          { answered: true, refused: true },
        );
        throw req.order ? notSent(kind, NOT_SENT_TOKEN, err.message) : err;
      }
      tradingToken = t.token;
    }

    // Xác định tiểu khoản cho endpoint có {accountNo} trong path — thực hiện ở nơi gọi (path đã dựng sẵn).
    const query = req.query && Object.keys(req.query).length > 0 ? `?${new URLSearchParams(req.query)}` : '';
    const url = `${this.rest}${req.path}${query}`;
    const body = req.body === undefined ? undefined : JSON.stringify(req.body);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (tradingToken !== null) headers['trading-token'] = tradingToken;
    if (req.version ?? this.version) headers.version = req.version ?? this.version;

    const secrets = [creds.apiKey, creds.apiSecret, ...(tradingToken !== null ? [tradingToken] : [])];
    const send = () => this.sendSigned(userId, creds, req.method, req.path, url, headers, body, secrets, req.order ? { ms: this.orderWaitMs, kind } : undefined, req.timeoutMs);
    // cap trong sendSigned đã ném "chưa gửi" cho lệnh bị nghẽn hàng đợi; lỗi sau khi đã gửi là "không rõ"
    const a = await send();
    if (a.status < 200 || a.status >= 300) throw answerError(a.status, a.data);
    if (a.json === null) throw unreadable(a.status);
    return a.json as T;
  }

  /**
   * Một HTTP request đã ký, qua cổng nhịp của user. Trả lời không có -> DnseError(answered: false).
   * cap: chờ trong hàng đợi tối đa cap.ms — quá thì không gửi và ném "chưa gửi".
   * Đã bắt đầu viết request rồi thì không còn bị cap ngắt nữa.
   */
  private sendSigned(
    userId: string, creds: DnseCreds, method: string, path: string, url: string, headers: Record<string, string>, body: string | undefined,
    secrets: string[], cap?: { ms: number; kind: string }, timeoutMs?: number,
  ): Promise<Answer> {
    let started = false;
    let gaveUp = false;
    let capTimer: NodeJS.Timeout | undefined;
    const run = this.gate.run(userId, async (): Promise<Answer> => {
      if (gaveUp) throw new Error('request đã ngừng chờ'); // không gửi nữa
      started = true;
      clearTimeout(capTimer);
      const dateValue = formatDateHeader(new Date(this.now()));
      const nonce = randomUUID().replace(/-/g, '');
      const xSignature = buildSignatureHeader(creds.apiKey, creds.apiSecret, method, path, dateValue, nonce);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs ?? this.timeoutMs);
      try {
        // Không theo redirect: tránh lộ key/signature sang host khác
        const res = await this.fetchImpl(url, {
          method,
          headers: { ...headers, [ 'x-api-key' ]: creds.apiKey, 'X-Signature': xSignature, Date: dateValue },
          body,
          signal: ctl.signal,
          redirect: 'error',
        });
        const raw = hideSecrets(await res.text(), secrets);
        const json = readJson(raw);
        return {
          status: res.status,
          data: json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null,
          text: raw,
          json,
        };
      } catch (e) {
        throw noAnswer(e);
      } finally {
        clearTimeout(timer);
      }
    });
    if (!cap) return run;
    run.catch(() => {});
    const late = new Promise<never>((_, reject) => {
      capTimer = setTimeout(() => {
        if (started) return;
        gaveUp = true;
        reject(notSent(cap.kind, NOT_SENT_QUEUE, null));
      }, cap.ms);
    });
    return Promise.race([run, late]);
  }
}
