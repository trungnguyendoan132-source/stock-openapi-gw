/**
 * Gửi mail (Cloudflare Email Sending REST API) + ngân sách.
 * Trong hạn mức tháng thì chia theo ngân sách ngày, và không gửi dồn vào cùng một địa chỉ.
 * Bộ đếm lưu trong file JSON riêng nên restart vẫn nối tiếp. Địa chỉ chỉ lưu dạng sha256.
 * Nội dung/địa chỉ/token không bao giờ ghi log.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type MailKind = 'confirm' | 'recover' | 'admin';
/** senderName: tên người gửi (tên server chứng khoán của người nhận). Không có thì SENDER_NAME */
export interface MailMessage { to: string; subject: string; text: string; html: string; senderName?: string }
export type SendFn = (m: MailMessage) => Promise<{ ok: boolean; status: number }>;

/** Tên người gửi mặc định */
export const SENDER_NAME = 'server trung gian chứng khoán';

export function cloudflareSender(
  cfg: { accountId: string; apiToken: string; from: string; replyTo: string | null },
  fetchImpl: typeof fetch = fetch,
): SendFn {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfg.accountId)}/email/sending/send`;
  return async (m) => {
    const body: Record<string, unknown> = {
      to: m.to,
      from: { address: cfg.from, name: m.senderName ?? SENDER_NAME },
      ...(cfg.replyTo ? { reply_to: cfg.replyTo } : {}),
      subject: m.subject,
      text: m.text,
      html: m.html,
    };
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${cfg.apiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await res.json().catch(() => null)) as { success?: boolean } | null;
      return { ok: res.status === 200 && json?.success === true, status: res.status };
    } catch {
      return { ok: false, status: 0 };
    }
  };
}

/** reserve: hôm nay loại này còn ≤ keep bức nên không gửi (để giữ phần dự trữ của operator) */
export type SendOutcome = 'sent' | 'budget' | 'throttled' | 'reserve' | 'failed';
type Budget = { confirm: number; recover: number; admin: number; monthly: number };
/** Tình hình gửi trên màn hình admin: hôm nay (giờ VN)·tháng này đã gửi, mốc dừng gửi vì 429, hạn mức cấu hình */
export interface MailStats {
  day: string;
  month: string;
  sent: Record<MailKind, number>;
  monthTotal: number;
  blockedUntil: string | null;
  budget: Budget;
}

const KST_MS = 9 * 3600_000;
const DAY_MS = 24 * 3600_000;
const ADDRESS_GAP_MS = 10 * 60_000;
const ADDRESS_PER_DAY = 3;

const kstDay = (ms: number) => new Date(ms + KST_MS).toISOString().slice(0, 10);
const nextKstMidnight = (ms: number) => (Math.floor((ms + KST_MS) / DAY_MS) + 1) * DAY_MS - KST_MS;
const hashAddress = (to: string) => createHash('sha256').update(to.trim().toLowerCase()).digest('hex');

interface State {
  day: string;
  month: string;
  sent: Record<MailKind, number>;
  monthTotal: number;
  /** Mốc dừng gửi vì 429 (ms). Qua mốc thì mở lại */
  blockedUntil: number | null;
  /** Số gửi thất bại hôm nay (không thử lại, chỉ ghi nhận) */
  failed: number;
  /** sha256 địa chỉ → mốc gửi cuối và số gửi hôm nay. Chỉ đếm confirm/recover */
  addrs: Record<string, { last: number; count: number }>;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

export class Mailer {
  private readonly file: string;
  private readonly sendFn: SendFn;
  private readonly now: () => number;
  private readonly budget: Budget;
  private state: State;

  constructor(o: { file: string; send: SendFn; now: () => number; budget: Budget }) {
    this.file = o.file;
    this.sendFn = o.send;
    this.now = o.now;
    this.budget = o.budget;
    this.state = this.load();
    this.roll();
  }

  /** Chỉ kiểm (không đếm). Caller kiểm trước khi tạo link. keep: còn lại hôm nay của loại này ≤ mức này thì không gửi */
  allow(kind: MailKind, to: string, keep = 0): 'ok' | 'budget' | 'throttled' | 'reserve' {
    this.roll();
    const s = this.state;
    if (kind !== 'admin') {
      if (s.blockedUntil !== null) return 'budget';
      if (s.monthTotal >= this.budget.monthly) return 'budget';
    }
    if (s.sent[kind] >= this.budget[kind]) return 'budget';
    if (this.budget[kind] - s.sent[kind] <= keep) return 'reserve';
    if (kind !== 'admin') {
      const a = s.addrs[hashAddress(to)];
      if (a && (this.now() - a.last < ADDRESS_GAP_MS || a.count >= ADDRESS_PER_DAY)) return 'throttled';
    }
    return 'ok';
  }

  async send(kind: MailKind, m: MailMessage, keep = 0): Promise<SendOutcome> {
    // Kiểm và đặt chỗ trong cùng một đoạn đồng bộ. Request tới trong lúc đang gửi cũng thấy số đã đặt (keep chính xác)
    const verdict = this.allow(kind, m.to, keep);
    if (verdict !== 'ok') return verdict;
    const s = this.state;
    const day = s.day;
    const month = s.month;
    const key = kind === 'admin' ? null : hashAddress(m.to);
    const previous = key === null ? undefined : s.addrs[key];
    s.sent[kind]++;
    s.monthTotal++;
    if (key !== null) s.addrs[key] = { last: this.now(), count: (previous?.count ?? 0) + 1 };

    let r: { ok: boolean; status: number };
    try {
      r = await this.sendFn(m);
    } catch {
      r = { ok: false, status: 0 };
    }
    this.roll();
    if (r.ok) {
      this.save();
      return 'sent';
    }
    // Thất bại: hoàn lại chỗ chính xác (nếu trong lúc gửi mà sang ngày/tháng mới thì bộ đếm đã reset — không đụng)
    if (s.day === day) {
      s.sent[kind]--;
      if (key !== null) {
        if (previous) s.addrs[key] = previous;
        else delete s.addrs[key];
      }
    }
    if (s.month === month) s.monthTotal--;
    s.failed++;
    if (r.status === 429) s.blockedUntil = nextKstMidnight(this.now());
    this.save();
    return 'failed';
  }

  stats(): MailStats {
    this.roll();
    const s = this.state;
    return {
      day: s.day,
      month: s.month,
      sent: { ...s.sent },
      monthTotal: s.monthTotal,
      blockedUntil: s.blockedUntil === null ? null : new Date(s.blockedUntil).toISOString(),
      budget: { ...this.budget },
    };
  }

  /** Sang ngày/tháng mới thì reset bộ đếm, mở lại chặn 429 đã hết hạn */
  private roll(): void {
    const s = this.state;
    const now = this.now();
    const day = kstDay(now);
    if (s.day !== day) {
      s.day = day;
      s.sent = { confirm: 0, recover: 0, admin: 0 };
      s.failed = 0;
      s.addrs = {};
    }
    if (s.month !== day.slice(0, 7)) {
      s.month = day.slice(0, 7);
      s.monthTotal = 0;
    }
    if (s.blockedUntil !== null && now >= s.blockedUntil) s.blockedUntil = null;
  }

  private load(): State {
    const fresh: State = {
      day: '',
      month: '',
      sent: { confirm: 0, recover: 0, admin: 0 },
      monthTotal: 0,
      blockedUntil: null,
      failed: 0,
      addrs: {},
    };
    if (!existsSync(this.file)) return fresh;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<State>;
      const addrs: State['addrs'] = {};
      for (const [k, v] of Object.entries(j.addrs ?? {})) addrs[k] = { last: num(v?.last), count: num(v?.count) };
      return {
        day: typeof j.day === 'string' ? j.day : '',
        month: typeof j.month === 'string' ? j.month : '',
        sent: { confirm: num(j.sent?.confirm), recover: num(j.sent?.recover), admin: num(j.sent?.admin) },
        monthTotal: num(j.monthTotal),
        blockedUntil: typeof j.blockedUntil === 'number' && Number.isFinite(j.blockedUntil) ? j.blockedUntil : null,
        failed: num(j.failed),
        addrs,
      };
    } catch {
      return fresh;
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
