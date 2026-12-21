/**
 * Đăng ký công khai (/apply), đã gửi email (/apply/sent), nhận lại link (/recover), thông tin cá nhân (/privacy).
 * Bảng email theo trạng thái địa chỉ và việc gửi ở link-mail.ts, màn hình mở link (/l/:token) ở links.ts.
 * Relay chuyên biệt TTCK Việt Nam: chỉ một broker (DNSE) nên đơn không có ô chọn công ty chứng khoán.
 * - Xong luôn 303 → /apply/sent. Không thể biết địa chỉ đã gia nhập chưa qua màn hình — chỉ nội dung email khác theo trạng thái.
 *   Từ chối vì đóng/hạn mức IP/hạn mức chờ cũng từ chối trước khi nhìn địa chỉ, mọi địa chỉ nhận cùng một câu trả lời.
 * - Kiểm hạn mức/trùng làm lại trong một block đồng bộ sau await cuối (Turnstile, MX) rồi đếm ngay tại chỗ (giả định một tiến trình).
 * - Không ghi địa chỉ email/link/nội dung/header vào log.
 */

import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { deliver, planFor, sameTarget, targetOf } from './link-mail.ts';
import type { Mailer } from './mailer.ts';
import type { Brokers } from './brokers/types.ts';
import {
  applyFormPage, privacyPage, publicMessagePage, recoverFormPage, sentPage, type ApplyBroker, type ApplyValues, type RecoverPurpose,
} from './public-pages.ts';
import { defaultMode } from './pages.ts';
import { clientIpKey, DailyCounter, PUBLIC_BODY_LIMIT, sameOrigin, type HasMailDomain, type VerifyTurnstile } from './public-guard.ts';
import type { ApplicationInput, Store } from './store.ts';

export interface PublicDeps {
  store: Store;
  /** Câu key trong email là của broker người nhận */
  brokers: Brokers;
  publicOrigin: string;
  now: () => number;
  mailer?: Mailer;
  verifyTurnstile?: VerifyTurnstile;
  hasMailDomain: HasMailDomain;
  turnstileSiteKey?: string;
  operatorContact?: string | null;
}

/** page() của app.ts: header bảo mật chung. turnstile thì thêm script/iframe Turnstile vào CSP */
export type PageFn = (c: Context, html: string, status?: ContentfulStatusCode, opts?: { turnstile?: boolean; copyScript?: boolean }) => Response | Promise<Response>;

const APPLY_PER_IP = 3;
const RECOVER_PER_IP = 5;
export const PENDING_CAP = 30;
/** Domain email do người đăng ký quyết định: DNS chậm thì coi như địa chỉ không nhận được email */
const MX_TIMEOUT_MS = 3000;

type OpenDeps = Pick<PublicDeps, 'store' | 'mailer' | 'verifyTurnstile' | 'operatorContact'>;

/** Tên điều kiện còn thiếu khiến không mở đăng ký được (cho màn hình admin — không chứa giá trị) */
export function applyBlockers(d: OpenDeps): string[] {
  const missing: string[] = [];
  if (!d.mailer) missing.push('cấu hình gửi email');
  if (!d.verifyTurnstile) missing.push('cấu hình Turnstile');
  if (!d.operatorContact) missing.push('OPERATOR_CONTACT');
  if (!d.store.meta().applyOpen) missing.push('công tắc');
  return missing;
}

/** Mở đăng ký: công tắc operator + gửi email + Turnstile + liên hệ */
export function applyOpen(d: OpenDeps): boolean {
  return applyBlockers(d).length === 0;
}

/** Broker duy nhất của relay nếu có kết nối, không thì null */
function offeredBroker(d: PublicDeps): ApplyBroker | null {
  return d.brokers.dnse ?? null;
}

/** /recover không phụ thuộc công tắc đăng ký (đóng đăng ký vẫn phải gửi email cấp lại/ngừng cho user hiện có) */
function recoverOpen(d: PublicDeps): boolean {
  return !!d.mailer && !!d.verifyTurnstile && !!d.operatorContact;
}

/** Đơn chờ xác nhận đã đầy hạn mức chưa (/apply và link xác nhận đơn nhìn cùng một hạn mức) */
export function pendingFull(store: Store): boolean {
  return store.listApplications().filter((a) => a.state === 'pending').length >= PENDING_CAP;
}

/**
 * POST công khai chung (/apply, /recover, link), theo thứ tự: giới hạn kích thước trước khi đọc body (413),
 * từ chối request từ site khác (403), không có cf-connecting-ip hoặc không phải IP thì từ chối (400 — không thay bằng header/socket khác)
 */
export function postGuards(page: PageFn, publicOrigin: string): { limit: MiddlewareHandler; sameSite: MiddlewareHandler; knownIp: MiddlewareHandler } {
  const origin = new URL(publicOrigin).origin;
  return {
    limit: bodyLimit({
      maxSize: PUBLIC_BODY_LIMIT,
      onError: (c) => page(c, publicMessagePage('Nội dung gửi quá lớn', 'Giảm bớt nội dung đã nhập rồi gửi lại.'), 413),
    }),
    sameSite: async (c, next) => {
      if (!sameOrigin(c.req.raw.headers, origin)) return page(c, publicMessagePage('Từ chối truy cập', 'Không nhận request gửi từ site khác.'), 403);
      await next();
    },
    knownIp: async (c, next) => {
      if (!clientIpKey(c.req.raw.headers)) return page(c, publicMessagePage('Từ chối request', 'Không xác nhận được thông tin kết nối.'), 400);
      await next();
    },
  };
}

// ── Đọc đơn đăng ký ───────────────────────────────────────

/** Ký tự điều khiển và ký tự đảo hướng xóa khỏi tên/lý do */
const CONTROL = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

type FormBody = Record<string, unknown>;

function one(v: unknown): string {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === 'string' ? x : '';
}

function all(v: unknown): string[] {
  return (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');
}

const EMAIL_MAX = 254;
const clean = (v: unknown) => one(v).replace(CONTROL, '').trim();
const length = (s: string) => [...s].length;
/** Nguyên văn đã gõ (kiểm độ dài ở parseEmail). Chỉ cắt theo độ dài ô khi hiển thị lại trong form */
const typedEmail = (form: FormBody) => one(form.email).trim();
const fitEmail = <T extends { email: string }>(v: T): T => ({ ...v, email: v.email.slice(0, EMAIL_MAX) });

/** Kiểm tra địa chỉ email đăng ký (ô nhập email của màn hình admin cùng kiểm tra này). Trả về địa chỉ chữ thường, sai thì null */
export function parseEmail(typed: string): string | null {
  const e = typed.toLowerCase();
  return e.length <= EMAIL_MAX && EMAIL.test(e) ? e : null;
}

/** broker: broker duy nhất của relay. Chế độ/quyền/thông báo chỉ đọc của broker đó (quyền broker không có thì bỏ) */
function readApply(form: FormBody, broker: ApplyBroker): { values: ApplyValues; modeOk: boolean } {
  const mode = one(form.mode);
  const picked = new Set(all(form.perm));
  const offered = broker.modes.find((m) => m === mode);
  return {
    modeOk: offered !== undefined,
    values: {
      email: typedEmail(form),
      name: clean(form.name),
      mode: offered ?? defaultMode(broker),
      permissions: broker.permissions.filter((p) => picked.has(p)),
      reason: clean(form.reason),
      notices: broker.notice.items.filter((n) => one(form[`notice_${n.id}`]) !== '').map((n) => n.id),
      privacy: one(form.privacy) !== '',
      age: one(form.age) !== '',
    },
  };
}

function applyError(v: ApplyValues, modeOk: boolean, broker: ApplyBroker): string | null {
  if (!parseEmail(v.email)) return 'Kiểm tra lại địa chỉ email.';
  if (length(v.name) < 1 || length(v.name) > 30) return 'Tên nhập trong khoảng 1~30 ký tự.';
  if (!modeOk) return 'Chọn chế độ mong muốn.';
  if (v.permissions.length === 0) return 'Chọn ít nhất một tính năng muốn dùng.';
  if (length(v.reason) < 1 || length(v.reason) > 200) return 'Lý do đăng ký nhập trong khoảng 1~200 ký tự.';
  if (v.notices.length !== broker.notice.items.length) return 'Phải xác nhận mọi mục của thông báo trách nhiệm mới đăng ký được.';
  if (!v.privacy) return 'Phải đồng ý thu thập/sử dụng thông tin cá nhân mới đăng ký được.';
  if (!v.age) return 'Chỉ người từ 18 tuổi mới đăng ký được.';
  return null;
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

// ── Routes ────────────────────────────────────────────

type PublicEnv = { Variables: { ipKey: string; rawIp: string } };

export function publicRoutes(d: PublicDeps, page: PageFn): Hono<PublicEnv> {
  const r = new Hono<PublicEnv>();
  const perIp = new DailyCounter(d.now);
  const siteKey = d.turnstileSiteKey ?? '';

  const message = (c: Context, status: ContentfulStatusCode, title: string, text: string) => page(c, publicMessagePage(title, text), status);
  const applyClosed = (c: Context, status: ContentfulStatusCode) => message(c, status, 'Đăng ký sử dụng', 'Hiện không nhận đăng ký.');
  const recoverClosed = (c: Context, status: ContentfulStatusCode) =>
    message(c, status, 'Nhận lại link', 'Hiện không gửi email được. Thử lại sau ít phút.');
  const tooMany = (c: Context) => message(c, 429, 'Quá nhiều request', 'Hôm nay không gửi thêm được từ kết nối này. Thử lại ngày mai.');

  // Giới hạn kích thước trước khi đọc body → cùng origin → cf-connecting-ip (thiếu thì knownIp từ chối) → khóa IP để đếm lượt
  const { limit, sameSite, knownIp } = postGuards(page, d.publicOrigin);
  const ipVars: MiddlewareHandler<PublicEnv> = async (c, next) => {
    c.set('ipKey', clientIpKey(c.req.raw.headers)!); // knownIp đã kiểm rồi
    // Turnstile nhận đúng địa chỉ đã nhận chứ không phải khóa /64
    c.set('rawIp', (c.req.header('cf-connecting-ip') ?? '').trim());
    await next();
  };

  /** Turnstile → domain email. Có vấn đề thì câu hiển thị lại trong form */
  const humanAndDomain = async (verify: VerifyTurnstile, form: FormBody, rawIp: string, email: string): Promise<string | null> => {
    if (!(await verify(one(form['cf-turnstile-response']), rawIp))) return 'Xác nhận chống nhập tự động thất bại. Thử lại.';
    const domain = email.slice(email.indexOf('@') + 1);
    if (!(await withTimeout(d.hasMailDomain(domain), MX_TIMEOUT_MS, false))) return 'Không gửi email được tới domain của địa chỉ này. Kiểm tra lại địa chỉ.';
    return null;
  };

  r.get('/apply', (c) => {
    const broker = offeredBroker(d);
    if (!applyOpen(d) || !broker) return applyClosed(c, 200);
    return page(c, applyFormPage(siteKey, broker, [broker], d.brokers), 200, { turnstile: true });
  });
  r.get('/apply/sent', (c) => page(c, sentPage()));
  r.get('/recover', (c) => (recoverOpen(d) ? page(c, recoverFormPage(siteKey, d.brokers), 200, { turnstile: true }) : recoverClosed(c, 200)));
  r.get('/privacy', (c) => page(c, privacyPage(d.operatorContact ?? null, d.brokers)));

  r.post('/apply', limit, sameSite, knownIp, ipVars, async (c) => {
    const { mailer, verifyTurnstile } = d;
    if (!mailer || !verifyTurnstile || !applyOpen(d)) return applyClosed(c, 503);
    const form: FormBody = await c.req.parseBody({ all: true }).catch(() => ({}));
    const broker = offeredBroker(d);
    if (!broker) return applyClosed(c, 503);
    const { values, modeOk } = readApply(form, broker);
    const reshow = (error: string) => page(c, applyFormPage(siteKey, broker, [broker], d.brokers, fitEmail(values), error), 400, { turnstile: true });
    const invalid = applyError(values, modeOk, broker);
    if (invalid) return reshow(invalid);
    const email = parseEmail(values.email)!;
    const problem = await humanAndDomain(verifyTurnstile, form, c.get('rawIp'), email);
    if (problem) return reshow(problem);

    // ── Sau await cuối: từ chối lại trước khi nhìn địa chỉ, đếm tại đây ──
    if (!applyOpen(d)) return applyClosed(c, 503);
    if (!offeredBroker(d)) return applyClosed(c, 503);
    if (pendingFull(d.store)) {
      return message(c, 503, 'Đăng ký sử dụng', 'Nhiều đơn đang chờ xử lý nên hiện không nhận đơn mới. Đăng ký lại sau.');
    }
    if (!perIp.hit(`apply|${c.get('ipKey')}`, APPLY_PER_IP)) return tooMany(c);

    const input: ApplicationInput = {
      email, name: values.name, mode: values.mode, broker: broker.id, permissions: values.permissions, reason: values.reason,
      consent: { version: broker.notice.version, at: new Date(d.now()).toISOString(), broker: broker.id },
    };
    const target = targetOf(d.store, email);
    const plan = planFor(d, target, 'reissue', input);
    // Kiểm hạn mức/chuẩn bị link/đặt lịch gửi xong tại đây, trả lời không chờ gửi (deliver không ném)
    if (plan) void deliver({ store: d.store, mailer, publicOrigin: d.publicOrigin }, 'confirm', email, plan, () => sameTarget(targetOf(d.store, email), target));
    return c.redirect('/apply/sent', 303);
  });

  r.post('/recover', limit, sameSite, knownIp, ipVars, async (c) => {
    const { mailer, verifyTurnstile } = d;
    if (!mailer || !verifyTurnstile || !recoverOpen(d)) return recoverClosed(c, 503);
    const form: FormBody = await c.req.parseBody({ all: true }).catch(() => ({}));
    const values = { email: typedEmail(form), purpose: (one(form.purpose) === 'stop' ? 'stop' : 'reissue') as RecoverPurpose };
    const reshow = (error: string) => page(c, recoverFormPage(siteKey, d.brokers, fitEmail(values), error), 400, { turnstile: true });
    const email = parseEmail(values.email);
    if (!email) return reshow('Kiểm tra lại địa chỉ email.');
    const problem = await humanAndDomain(verifyTurnstile, form, c.get('rawIp'), email);
    if (problem) return reshow(problem);

    // ── Sau await cuối ──
    if (!recoverOpen(d)) return recoverClosed(c, 503);
    if (!perIp.hit(`recover|${c.get('ipKey')}`, RECOVER_PER_IP)) return tooMany(c);

    const target = targetOf(d.store, email);
    const plan = planFor(d, target, values.purpose);
    // "Không có ghi nhận" thì không gửi. Trả lời không chờ gửi nên thời gian phản hồi cũng không lộ việc đã gia nhập
    if (plan) void deliver({ store: d.store, mailer, publicOrigin: d.publicOrigin }, 'recover', email, plan, () => sameTarget(targetOf(d.store, email), target));
    return c.redirect('/apply/sent', 303);
  });

  return r;
}
