/**
 * Email link: bảng email theo trạng thái địa chỉ, dựng nội dung, gửi rồi lưu link, email tự động từ chối,
 * email của operator (duyệt/từ chối/đồng ý/cấp lại).
 * - Link mới chỉ lưu sau khi email thật sự đã gửi đi. Dính hạn mức hay gửi lỗi thì không gì thay đổi —
 *   link trong email đã nhận vẫn sống.
 * - Không ghi địa chỉ email/link/nội dung vào log.
 */

import { randomUUID } from 'node:crypto';
import type { Broker, Brokers } from './brokers/types.ts';
import { ADMIN_MAIL_RESERVE } from './config.ts';
import { SENDER_NAME, type MailKind, type MailMessage, type Mailer, type SendOutcome } from './mailer.ts';
import { esc } from './pages.ts';
import type { RecoverPurpose } from './public-pages.ts';
import {
  type Application, type ApplicationInput, type BrokerId, type LinkKind, type LinkSubject, type Store, type User, type UserStatus,
} from './store.ts';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/** Những gì cần để gửi email link */
export interface MailDeps {
  store: Store;
  mailer: Mailer;
  publicOrigin: string;
}

// ── Trạng thái địa chỉ và bảng email ───────────────────────────────

export type Target =
  | { state: 'none' }
  | { state: 'unconfirmed' | 'pending'; application: Application }
  | { state: UserStatus; user: User };

export function targetOf(store: Store, email: string): Target {
  const user = store.findUserByEmail(email);
  if (user) return { state: user.status, user };
  const application = store.findApplicationByEmail(email);
  if (application) return { state: application.state, application };
  return { state: 'none' };
}

/** Trạng thái địa chỉ có đổi trong lúc gửi email (await) không */
export function sameTarget(a: Target, b: Target): boolean {
  if (a.state !== b.state) return false;
  if ('user' in a) return 'user' in b && a.user.id === b.user.id;
  if ('application' in a) return 'application' in b && a.application.id === b.application.id;
  return true;
}

export interface Plan {
  subject: string;
  lines: string[];
  link: { kind: LinkKind; subject: LinkSubject; ttlMs: number } | null;
  /** Ngay trước khi lưu link, sau khi email đã đi (lưu đơn mới/chưa xác nhận) */
  save?: () => void;
  /** Tên người gửi: tên server của broker người nhận. Không có thì mặc định của mailer (SENDER_NAME) */
  sender?: string;
  /** Đoạn cuối. Không có thì "Nếu bạn không đăng ký, hãy bỏ qua email này." */
  footer?: string;
}

/** Phần dùng trong email của broker người nhận (user/người đăng ký): câu nhập key */
type MailBroker = { keyEntry: Pick<Broker<any>['keyEntry'], 'texts'> };

/**
 * Tên gọi server trong tiêu đề/nội dung/người gửi email. Mono-broker: một tên cố định,
 * giống nhau kể cả khi broker không có trên server. (id giữ tham số cho tương thích chữ ký)
 */
function serviceName(_id: BrokerId): string {
  return 'Trung gian chứng khoán VN';
}

/**
 * Email có link: tiêu đề (sau tên server), nội dung (n = tên server), loại link và thời hạn.
 * key: câu "hãy nhập key" của broker người nhận chèn vào dòng thứ at của nội dung
 */
const LINK_MAILS = {
  confirm: {
    title: 'Xác nhận đăng ký', kind: 'confirm', ttlMs: DAY_MS,
    lines: (n) => [`Mở link bên dưới để xác nhận đăng ký dùng ${n}. Sau khi xác nhận, operator sẽ xem xét đơn.`],
  },
  pending: {
    title: 'Đăng ký đang được xem xét', kind: 'cancel', ttlMs: DAY_MS,
    lines: () => ['Đơn của bạn đã được tiếp nhận và đang chờ xử lý. Operator xử lý xong sẽ báo qua email.', 'Muốn hủy đăng ký thì mở link bên dưới.'],
  },
  invite: {
    title: 'Link mời', kind: 'invite', ttlMs: 7 * DAY_MS,
    lines: () => ['Gửi lại link mời của đơn đã duyệt. Link mời nhận trước đây không còn dùng được.'], key: { kind: 'invite', at: 1 },
  },
  /** Khi operator duyệt đơn */
  approved: {
    title: 'Đăng ký được chấp thuận', kind: 'invite', ttlMs: 7 * DAY_MS,
    lines: (n) => [`Đăng ký dùng ${n} của bạn đã được chấp thuận.`], key: { kind: 'invite', at: 1 },
  },
  /** Khi operator yêu cầu đồng ý lại (đổi thông báo v.v.) */
  consent: {
    title: 'Yêu cầu xác nhận thông báo', kind: 'consent', ttlMs: 7 * DAY_MS,
    lines: () => ['Vui lòng đọc và đồng ý thông báo trách nhiệm và hướng dẫn thông tin cá nhân.', 'Mở link bên dưới, xác nhận từng mục là xong. Combined key đang dùng không đổi.'],
  },
  reissue: {
    title: 'Nhận lại combined key', kind: 'reissue', ttlMs: DAY_MS,
    lines: () => ['Không dùng link này thì không gì thay đổi.'], key: { kind: 'reissue', at: 0 },
  },
  stop: {
    title: 'Yêu cầu ngừng sử dụng', kind: 'stop', ttlMs: DAY_MS,
    lines: () => ['Xác nhận ở link bên dưới là việc sử dụng dừng ngay. Việc xóa do operator xử lý.'],
  },
  /** Operator đổi broker của user: link nhập key của broker mới (giữ cho tương thích; relay VN một broker) */
  switched: {
    title: 'Thay đổi công ty chứng khoán', kind: 'invite', ttlMs: 7 * DAY_MS,
    lines: () => [
      'Operator đã đổi công ty chứng khoán của tài khoản này. Combined key đang dùng không còn hiệu lực.',
      'Khi có combined key mới, xóa key cũ trong kho bí mật của AI agent và nhập key mới.',
    ],
    key: { kind: 'invite', at: 1 },
  },
} as const satisfies Record<string, {
  title: string; kind: LinkKind; ttlMs: number; lines: (n: string) => readonly string[]; key?: { kind: 'invite' | 'reissue'; at: number };
}>;

/**
 * owner: broker id của người nhận (tên server/người gửi). brokers: broker của server này (câu key).
 * Broker đó không có trên server thì gửi thiếu câu key (màn hình link trả 403 cho user đó)
 */
function linkPlan(which: keyof typeof LINK_MAILS, subject: LinkSubject, owner: BrokerId, brokers: Brokers, save?: () => void): Plan {
  const m = LINK_MAILS[which];
  const n = serviceName(owner);
  const broker: MailBroker | undefined = brokers[owner];
  const lines: string[] = [...m.lines(n)];
  if ('key' in m && broker) lines.splice(m.key.at, 0, broker.keyEntry.texts.mailKeyLine(m.key.kind));
  return { subject: `[${n}] ${m.title}`, lines, link: { kind: m.kind, subject, ttlMs: m.ttlMs }, save, sender: n };
}

/** Email link operator gửi cho user (ngân sách gửi của operator) */
export function adminLinkPlan(which: 'approved' | 'consent' | 'reissue', user: Pick<User, 'id' | 'broker'>, brokers: Brokers): Plan {
  return linkPlan(which, { userId: user.id }, user.broker, brokers);
}

/**
 * Email sau khi operator đổi broker: lý do đổi, câu key và link của broker mới.
 * notes: câu thông báo chèn ngay sau dòng đầu.
 * Cuối email thay "không đăng ký thì bỏ qua" bằng đoạn bảo liên hệ operator nếu không mong đợi thay đổi
 */
export function switchedPlan(user: Pick<User, 'id' | 'broker'>, brokers: Brokers, notes: readonly string[], contact: string | null | undefined): Plan {
  const plan = linkPlan('switched', { userId: user.id }, user.broker, brokers);
  plan.lines.splice(1, 0, ...notes);
  return { ...plan, footer: `Nếu bạn không mong đợi thay đổi này, ${contactLine(contact)}` };
}

/** Thời hạn của loại link đó. Link hiển thị trực tiếp trên màn hình operator cũng cùng thời hạn email */
export function linkTtlMs(which: 'invite'): number {
  return LINK_MAILS[which].ttlMs;
}

export function contactLine(contact: string | null | undefined): string {
  return contact ? `liên hệ operator (${contact}).` : 'liên hệ operator.';
}

/** Nội dung đơn đã lưu (khi lưu lại cùng nội dung) */
function inputOf(a: Application): ApplicationInput {
  return { email: a.email, name: a.name, mode: a.mode, broker: a.broker, permissions: a.permissions, reason: a.reason, consent: a.consent };
}

/**
 * Email theo trạng thái địa chỉ. Có input thì /apply, không thì /recover.
 * /recover không gửi nếu "không có ghi nhận" (null), không đổi nội dung đơn chưa xác nhận (lưu lại cùng nội dung).
 * Chỉ user đang dùng mới xem purpose (link yêu cầu ngừng). Trạng thái còn lại theo bảng.
 * Tên server và câu key trong email là của broker người nhận.
 */
export function planFor(
  d: { store: Store; brokers: Brokers; operatorContact?: string | null }, target: Target, purpose: RecoverPurpose, input?: ApplicationInput,
): Plan | null {
  switch (target.state) {
    case 'none': {
      if (!input) return null;
      const id = randomUUID();
      return linkPlan('confirm', { applicationId: id }, input.broker ?? 'dnse', d.brokers, () => d.store.upsertApplication(input, id));
    }
    case 'unconfirmed': {
      // Cùng broker thì dùng cùng id: id mới làm link cũ trong hộp thư bị xóa cùng đơn.
      // Đăng ký lại với broker khác thì đơn mới (id mới): link xác nhận theo broker cũ bị xóa cùng đơn cũ.
      // /recover lưu lại cùng nội dung: đồng hồ dọn dẹp 24 giờ chạy lại, đơn còn trong "24 giờ" của email
      const content = input ?? inputOf(target.application);
      const owner = content.broker ?? 'dnse';
      const id = owner === target.application.broker ? target.application.id : randomUUID();
      return linkPlan('confirm', { applicationId: id }, owner, d.brokers, () => d.store.upsertApplication(content, id));
    }
    case 'pending':
      return linkPlan('pending', { applicationId: target.application.id }, target.application.broker, d.brokers);
    case 'approved':
      return linkPlan('invite', { userId: target.user.id }, target.user.broker, d.brokers);
    case 'active':
      return linkPlan(purpose === 'stop' ? 'stop' : 'reissue', { userId: target.user.id }, target.user.broker, d.brokers);
    case 'suspended': {
      const n = serviceName(target.user.broker);
      return { subject: `[${n}] Thông báo tài khoản`, lines: [`Tài khoản đang bị đình chỉ. ${contactLine(d.operatorContact)}`], link: null, sender: n };
    }
  }
}

/** Khi operator từ chối đơn (không có link). Tên server theo đơn đó */
export function rejectionPlan(contact: string | null | undefined, application: Pick<Application, 'broker'>): Plan {
  const n = serviceName(application.broker);
  return {
    subject: `[${n}] Kết quả đăng ký`,
    lines: [`Đăng ký dùng ${n} đã bị từ chối và nội dung đăng ký đã bị xóa.`, `Thắc mắc thì ${contactLine(contact)}`],
    link: null,
    sender: n,
  };
}

/** Cụm thời hạn: "7 ngày", "24 giờ" */
export function validity(ttlMs: number): string {
  return ttlMs > DAY_MS && ttlMs % DAY_MS === 0 ? `${ttlMs / DAY_MS} ngày` : `${Math.round(ttlMs / HOUR_MS)} giờ`;
}

/** Nội dung: hướng dẫn, một link và thời hạn, "không đăng ký thì bỏ qua". Không đưa tên/lý do người đăng ký viết */
function compose(to: string, plan: Plan, url: string | null): MailMessage {
  const paragraphs: { text: string; link?: boolean }[] = plan.lines.map((text) => ({ text }));
  if (url && plan.link) {
    paragraphs.push({ text: url, link: true });
    paragraphs.push({ text: `Link này dùng được một lần trong ${validity(plan.link.ttlMs)}. Không đưa cho người khác hay AI agent — hãy tự mở.` });
  }
  paragraphs.push({ text: plan.footer ?? 'Nếu bạn không đăng ký, hãy bỏ qua email này.' });
  // Tên người gửi chỉ đính kèm khi khác mặc định
  const sender = plan.sender !== undefined && plan.sender !== SENDER_NAME ? { senderName: plan.sender } : {};
  return {
    to,
    subject: plan.subject,
    text: paragraphs.map((p) => p.text).join('\n\n'),
    html: paragraphs.map((p) => (p.link ? `<p><a href="${esc(p.text)}">${esc(p.text)}</a></p>` : `<p>${esc(p.text)}</p>`)).join('\n'),
    ...sender,
  };
}

/** Kết quả gửi. unsaved: email đã đi nhưng trạng thái đổi trong lúc đó hoặc lưu thất bại nên không lưu link (link trong email vô dụng) */
export type DeliverOutcome = SendOutcome | 'unsaved';

/**
 * Gửi một bức: kiểm hạn mức → chuẩn bị link → gửi → chỉ lưu khi 'sent' và trạng thái không đổi trong lúc đó (save → commit).
 * Kiểm hạn mức/chuẩn bị link/đặt chỗ gửi xong trước await đầu tiên (request kế tiếp cùng địa chỉ thấy chỗ đã đặt kể cả caller chưa chờ).
 * Hết hạn mức hoặc gửi thất bại thì không đổi gì. Không ném (chỉ địa chỉ đã đăng ký nhận 500 — lộ việc đã đăng ký hay chưa).
 * keep: hôm nay loại này còn ≤ mức này thì không gửi (thông báo từ chối dùng ADMIN_MAIL_RESERVE).
 * Kết quả để màn hình admin báo cho operator (đăng ký công khai không dùng).
 */
export async function deliver(
  d: MailDeps, kind: MailKind, to: string, plan: Plan, unchanged: () => boolean, keep = 0,
): Promise<DeliverOutcome> {
  let outcome: SendOutcome = 'failed';
  try {
    const verdict = d.mailer.allow(kind, to, keep);
    if (verdict !== 'ok') return verdict;
    const link = plan.link ? d.store.prepareLink(plan.link.kind, plan.link.subject, plan.link.ttlMs) : null;
    outcome = await d.mailer.send(kind, compose(to, plan, link ? `${d.publicOrigin}/l/${link.raw}` : null), keep);
    if (outcome !== 'sent' || !link) return outcome;
    // Sau await cuối: kiểm lại rồi viết trong block này
    if (!unchanged()) return 'unsaved';
    plan.save?.();
    link.commit();
    return 'sent';
  } catch (err) {
    console.error(`[apply] gửi email hoặc lưu link thất bại: ${err instanceof Error ? err.name : typeof err}`);
    return outcome === 'sent' ? 'unsaved' : 'failed';
  }
}

// ── Email tự động từ chối (ngân sách gửi của operator) ────────────────

/**
 * Xóa đơn cũ và báo cho người đăng ký bị tự động từ chối vì 30 ngày không xử lý (lúc khởi động và mỗi giờ).
 * Tên server trong tiêu đề/người gửi là của broker đơn đó (tên cố định theo broker id nên không cần danh sách broker)
 */
export async function purgeAndNotify(d: { store: Store; mailer?: Mailer; publicOrigin: string; operatorContact?: string | null }): Promise<void> {
  const rejected = d.store.purgeExpired();
  const mailer = d.mailer;
  if (!mailer) return;
  for (const a of rejected) {
    const n = serviceName(a.broker);
    const plan: Plan = {
      subject: `[${n}] Kết quả đăng ký`,
      lines: [
        'Đơn không được xử lý trong 30 ngày nên đã tự động bị từ chối và nội dung đăng ký đã bị xóa.',
        `Muốn đăng ký lại thì vào ${d.publicOrigin}/apply. Thắc mắc thì ${contactLine(d.operatorContact)}`,
      ],
      link: null,
      sender: n,
    };
    await deliver({ store: d.store, mailer, publicOrigin: d.publicOrigin }, 'admin', a.email, plan, () => true, ADMIN_MAIL_RESERVE);
  }
}
