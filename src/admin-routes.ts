/**
 * Route đơn/email của màn hình admin. app.ts gắn sau khi kiểm đăng nhập/POST cùng origin của /admin (adminGate).
 *  POST /admin/apply/open                 công tắc nhận đăng ký (open=on|off)
 *  POST /admin/applications/:id/approve   duyệt (mode, perm) → user(approved) + email mời (7 ngày)
 *  POST /admin/applications/:id/reject    từ chối: xóa đơn và gửi email từ chối
 *  POST /admin/applications/reject-all    từ chối toàn bộ đơn chờ xác nhận
 *  POST /admin/users/:id/email            nhập email cho user chưa có email
 *  POST /admin/users/:id/consent-mail | reissue-mail
 * Relay chuyên biệt TTCK Việt Nam một broker (DNSE): không có chọn/đổi công ty chứng khoán.
 * - Broker không có trên server thì từ chối duyệt/email link và không gửi email.
 *   Chế độ broker không cung cấp thì từ chối (400), quyền broker không dùng thì bỏ.
 * - Email operator đều kind 'admin'. Màn hình kết quả báo kết quả gửi, không hiển thị link trong email.
 *   Việc xóa đơn/tạo user làm trước email (hạn mức email đầy cũng không nghẽn hàng chờ).
 * - Kiểm tra và ghi trong một block đồng bộ sau await cuối (đọc body) — giả định một tiến trình.
 * - Không ghi địa chỉ email/link/nội dung vào log.
 */

import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { applyBlockers, parseEmail, PENDING_CAP, type PageFn } from './apply.ts';
import type { Broker, Brokers } from './brokers/types.ts';
import { ADMIN_MAIL_RESERVE } from './config.ts';
import {
  applicationsSection, approvedPage, mailResultPage, refusedPage, rejectedAllPage, rejectedPage, signupSection, type AdminMailOutcome,
} from './admin-pages.ts';
import { adminLinkPlan, deliver, rejectionPlan, type Plan } from './link-mail.ts';
import type { Mailer } from './mailer.ts';
import { MODE_LABELS } from './pages.ts';
import type { VerifyTurnstile } from './public-guard.ts';
import { BROKER_SHORT_NAMES, type Application, type BrokerId, type Mode, type Store, type UserStatus } from './store.ts';

export interface AdminDeps {
  store: Store;
  /** Câu key trong email link là của broker người nhận */
  brokers: Brokers;
  publicOrigin: string;
  mailer?: Mailer;
  /** Hai cái dưới chỉ dùng để hiển thị điều kiện mở đăng ký (không đưa giá trị ra màn hình) */
  verifyTurnstile?: VerifyTurnstile;
  operatorContact?: string | null;
}

/** Phần trên của màn hình admin: nhận đăng ký/tình trạng gửi email, danh sách đơn */
export function adminTop(d: AdminDeps): string {
  const meta = d.store.meta();
  return `${signupSection({ switchOn: meta.applyOpen, blockers: applyBlockers(d), mail: d.mailer?.stats() ?? null })}
${applicationsSection(d.store.listApplications(), PENDING_CAP, d.brokers)}`;
}

/** Giá trị không chọn được ở ô broker của form admin */
export const NO_BROKER_CHOICE = 'Hãy chọn công ty chứng khoán.';

/** Việc định làm với broker không có trên server này: không đổi gì và cũng không gửi email */
export function brokerMissingMessage(id: BrokerId): string {
  return `Công ty chứng khoán (${BROKER_SHORT_NAMES[id]}) chưa kết nối vào server này. Không thay đổi gì và cũng không gửi email.`;
}

/** Chế độ broker đó không cung cấp (tạo/sửa/duyệt) */
export function modeNotOfferedMessage(broker: Pick<Broker<any>, 'name' | 'modes'>, mode: Mode): string {
  return `${broker.name} không có chế độ ${MODE_LABELS[mode]}. Chế độ chọn được: ${broker.modes.map((m) => MODE_LABELS[m]).join(', ')}.`;
}

/** Ô broker của form admin → broker id. Trống/không có thì dnse (relay một broker), giá trị lạ thì null */
export function formBroker(v: unknown): BrokerId | null {
  const raw = Array.isArray(v) ? v[0] : v;
  if (raw === undefined || raw === '' || raw === 'dnse') return 'dnse';
  return null;
}

type FormBody = Record<string, unknown>;

function one(v: unknown): string {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === 'string' ? x : '';
}

function all(v: unknown): string[] {
  return (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');
}

/** Số email từ chối gửi đồng thời trong "từ chối toàn bộ chờ" */
const REJECT_ALL_PARALLEL = 5;

/** Xử lý items bằng fn, đồng thời tối đa limit cái một lúc. Kết quả theo thứ tự items */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const NO_USER = 'Không có user này.';
const NO_APPLICATION = 'Không có đơn này. Có thể đã được duyệt/từ chối/hủy rồi.';
const NO_EMAIL = 'User chưa có email. Nhập email trước đã.';

export function adminRoutes(d: AdminDeps, page: PageFn): Hono {
  const r = new Hono();
  const { store } = d;
  const refuse = (c: Context, status: ContentfulStatusCode, message: string) => page(c, refusedPage(message), status);
  const applicationOf = (id: string) => store.listApplications().find((a) => a.id === id);
  /** Một email bằng ngân sách operator. Không có cấu hình gửi email thì không gửi. keep: số lượt operator trong ngày phải chừa lại */
  const mail = async (to: string, plan: Plan, unchanged: () => boolean, keep = 0): Promise<AdminMailOutcome> =>
    d.mailer ? deliver({ store, mailer: d.mailer, publicOrigin: d.publicOrigin }, 'admin', to, plan, unchanged, keep) : 'nomailer';
  /** Thông báo từ chối: không dùng ADMIN_MAIL_RESERVE cuối của ngân sách operator (phần cho email duyệt/đồng ý/cấp lại) */
  const rejectionMail = (a: Application) => mail(a.email, rejectionPlan(d.operatorContact, a), () => true, ADMIN_MAIL_RESERVE);

  r.post('/admin/apply/open', async (c) => {
    const open = one((await c.req.parseBody()).open);
    if (open !== 'on' && open !== 'off') return refuse(c, 400, 'Chọn bật (on) hoặc tắt (off).');
    store.setMeta({ applyOpen: open === 'on' });
    return c.redirect('/admin', 303);
  });

  // ── Đơn đăng ký ──────────────────────────────────────────

  r.post('/admin/applications/reject-all', async (c) => {
    // Xóa hết trong block này, email từ chối chỉ gửi trong hạn mức (đầy hạn mức cũng vẫn dọn hàng chờ).
    // Email gửi REJECT_ALL_PARALLEL cái một lúc: mỗi cái tối đa 10s nên gửi tuần tự có thể quá giới hạn ~100s của Cloudflare
    const rejected = store.listApplications().filter((a) => a.state === 'pending');
    for (const a of rejected) store.deleteApplication(a.id);
    const outcomes = await mapLimit(rejected, REJECT_ALL_PARALLEL, (a) => rejectionMail(a));
    return page(c, rejectedAllPage(outcomes));
  });

  r.post('/admin/applications/:id/approve', async (c) => {
    const form: FormBody = await c.req.parseBody({ all: true });
    // Sau khi đọc body (await cuối): kiểm còn chờ không rồi duyệt trong block này
    const a = applicationOf(c.req.param('id'));
    if (!a) return refuse(c, 404, NO_APPLICATION);
    if (a.state !== 'pending') return refuse(c, 400, 'Chỉ duyệt được đơn đã xác nhận email xong.');
    // Broker đăng ký phải có trên server, chế độ là cái broker cung cấp, quyền chỉ lấy cái broker dùng
    const broker = d.brokers[a.broker];
    if (!broker) return refuse(c, 400, brokerMissingMessage(a.broker));
    const mode = one(form.mode);
    if (mode !== 'mock' && mode !== 'real') return refuse(c, 400, 'Hãy chọn chế độ.');
    if (!broker.modes.includes(mode)) return refuse(c, 400, modeNotOfferedMessage(broker, mode));
    const picked = new Set(all(form.perm));
    const user = store.approveApplication(a.id, mode, broker.permissions.filter((p) => picked.has(p)));
    // Email không đi được thì user vẫn ở trạng thái approved, màn hình kết quả có nút link mời
    const outcome = await mail(a.email, adminLinkPlan('approved', user, d.brokers), () => {
      const now = store.getUser(user.id);
      return now?.status === 'approved' && now.email === a.email;
    });
    return page(c, approvedPage(user, outcome));
  });

  r.post('/admin/applications/:id/reject', async (c) => {
    // Đơn chưa xác nhận email chưa chứng minh sở hữu địa chỉ nên không gửi email từ chối (tự xóa sau 24 giờ)
    const a = applicationOf(c.req.param('id'));
    if (!a) return refuse(c, 404, NO_APPLICATION);
    if (a.state !== 'pending') return refuse(c, 400, 'Chỉ từ chối đơn đã xác nhận email. Đơn chưa xác nhận tự xóa sau 24 giờ.');
    store.deleteApplication(a.id);
    return page(c, rejectedPage(a, await rejectionMail(a)));
  });

  // ── User ────────────────────────────────────────

  r.post('/admin/users/:id/email', async (c) => {
    const typed = one((await c.req.parseBody()).email).trim();
    // Sau khi đọc body: kiểm trùng trong block này rồi ghi
    const u = store.getUser(c.req.param('id'));
    if (!u) return refuse(c, 404, NO_USER);
    if (u.email) return refuse(c, 400, 'User đã có email. Không đổi email.');
    const email = parseEmail(typed);
    if (!email) return refuse(c, 400, 'Kiểm tra lại địa chỉ email.');
    if (store.listUsers().some((o) => o.id !== u.id && o.email === email) || store.findApplicationByEmail(email)) {
      return refuse(c, 400, 'Địa chỉ email đã có user hoặc đơn khác dùng.');
    }
    store.updateUser(u.id, { email });
    return c.redirect('/admin', 303);
  });

  /** Một email operator tới user có email. need: chỉ user trạng thái đó (kiểm lại ngay trước khi lưu link sau khi gửi) */
  const userMail = (path: string, which: 'consent' | 'reissue', title: string, need?: { status: UserStatus; refusal: string }) => {
    r.post(`/admin/users/:id/${path}`, async (c) => {
      const u = store.getUser(c.req.param('id'));
      if (!u) return refuse(c, 404, NO_USER);
      if (need && u.status !== need.status) return refuse(c, 400, need.refusal);
      const email = u.email;
      if (!email) return refuse(c, 400, NO_EMAIL);
      // Màn hình link dùng broker của user đó: broker không có trên server thì không gửi
      if (!d.brokers[u.broker]) return refuse(c, 400, brokerMissingMessage(u.broker));
      const outcome = await mail(email, adminLinkPlan(which, u, d.brokers), () => {
        const now = store.getUser(u.id);
        return !!now && now.email === email && (!need || now.status === need.status);
      });
      return page(c, mailResultPage(title, u, outcome));
    });
  };
  userMail('consent-mail', 'consent', 'Email đồng ý');
  userMail('reissue-mail', 'reissue', 'Email cấp lại', { status: 'active', refusal: 'Chỉ gửi cho user đang sử dụng.' });

  return r;
}
