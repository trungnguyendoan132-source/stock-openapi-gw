/**
 * Màn hình mở link một lần gửi qua email: /l/:token. Link mời cũ (/invite/:token) xử lý giống nhau.
 * Relay chuyên biệt TTCK Việt Nam một broker (DNSE) — không có cơ chế đổi broker.
 * - GET chỉ hiển thị màn hình. Mọi thay đổi đều qua POST (bot preview của messenger/email mở link bằng GET).
 * - Một link chỉ dùng một lần (useLink). Từ chối thì link còn nguyên chưa dùng.
 * - Link của user bị đình chỉ không làm gì. Broker của user không có trên server thì link key/đồng ý là 403.
 * - Ô key, thông báo, câu chữ là của broker user đó (broker.keyEntry, broker.notice, broker.messages).
 * - Nhập key: user đã ghim mà nhập key khác key đã ghim thì từ chối trước vì lý do đó. Còn lại chỉ sau khi chứng minh key
 *   qua broker mới kiểm key có ghim cho user khác không (không lộ việc đã đăng ký khi chưa chứng minh). Từ chối thì link còn nguyên.
 *   Ghim xảy ra ở lần dùng /api đầu tiên.
 * - Broker cho danh sách tài khoản (keyEntry.accounts) và có nhiều tài khoản thì sau khi chứng minh key hiện màn hình chọn
 *   tài khoản (không dùng link). POST của màn hình đó chứng minh lại key từ đầu và đọc lại danh sách, chỉ dùng link khi
 *   tài khoản chọn có trong danh sách. Giữa hai bước server không giữ gì (key chỉ qua ô ẩn của màn hình).
 * - Sau await cuối (đọc body, kiểm key, danh sách tài khoản) kiểm lại link/user rồi viết trong cùng block đồng bộ (một tiến trình).
 * - Token link/combined key/key broker không ghi vào log và file lưu, màn hình từ chối không hiển thị lại key.
 */

import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { pendingFull, postGuards, type PageFn } from './apply.ts';
import { AuthError, BROKER_UNAVAILABLE_MESSAGE, modeUnavailableMessage } from './auth.ts';
import { BrokerError, type Broker, type Brokers, type Notice } from './brokers/types.ts';
import { consentMatches } from './consent.ts';
import { contactLine } from './link-mail.ts';
import { brokerMark, inviteRevealPage } from './pages.ts';
import {
  accountPickPage, confirmedPage, consentPage, keyEntryPage, linkActionPage, publicMessagePage, type ConsentValues, type KeyLinkKind,
} from './public-pages.ts';
import type { Application, Consent, LinkKind, Store, User } from './store.ts';

export interface LinkDeps {
  store: Store;
  brokers: Brokers;
  publicOrigin: string;
  /** IP server để user khai báo với công ty chứng khoán */
  serverIp: string;
  now: () => number;
  operatorContact?: string | null;
}

type Found = { kind: LinkKind; user?: User; application?: Application };
type FormBody = Record<string, unknown>;

const GONE = 'Link đã hết hạn hoặc đã dùng. Nhận link mới ở trang nhận lại link (/recover) bằng email đã đăng ký, hoặc liên hệ operator.';
const PENDING_FULL = 'Nhiều đơn đang chờ xử lý nên hiện không tiếp nhận được. Mở lại link này sau. Link dùng được trong 24 giờ kể từ lúc nhận email.';
const ACCOUNT_NOT_LISTED = 'Không dùng được tài khoản đã chọn với key này. Chọn lại tài khoản.';
/** Khi tài khoản chọn được giảm còn một hoặc không có nên quay về màn hình key (màn hình đó không có gì để chọn) */
const ACCOUNT_LIST_CHANGED = 'Danh sách tài khoản đã đổi nên không dùng được tài khoản đã chọn. Nhập lại key.';

const checked = (form: FormBody, name: string) => typeof form[name] === 'string' && form[name] !== '';

/** notice: thông báo của broker user */
function readConsent(form: FormBody, notice: Notice): ConsentValues {
  return {
    notices: notice.items.filter((n) => checked(form, `notice_${n.id}`)).map((n) => n.id),
    privacy: checked(form, 'privacy'),
    age: checked(form, 'age'),
  };
}

function consentError(v: ConsentValues, notice: Notice): string | null {
  if (v.notices.length !== notice.items.length) return 'Phải xác nhận mọi mục của thông báo trách nhiệm.';
  if (!v.privacy) return 'Phải đồng ý thu thập/sử dụng thông tin cá nhân.';
  if (!v.age) return 'Chỉ người từ 18 tuổi mới dùng được.';
  return null;
}

function isKeyKind(kind: LinkKind): kind is KeyLinkKind {
  return kind === 'invite' || kind === 'reissue';
}

/** Câu hiển thị khi link không làm gì vì trạng thái user. Link đơn không có trạng thái */
function blocked(found: Found, contact: string | null | undefined): string | null {
  return found.user?.status === 'suspended' ? `Tài khoản đang bị đình chỉ. ${contactLine(contact)}` : null;
}

export function linkRoutes(d: LinkDeps, page: PageFn): Hono {
  const r = new Hono();
  // POST link không đếm IP (token ngẫu nhiên 32 byte). Chỉ xem có cf-connecting-ip không
  const { limit, sameSite, knownIp } = postGuards(page, d.publicOrigin);

  const message = (c: Context, status: ContentfulStatusCode, title: string, text: string) => page(c, publicMessagePage(title, text), status);
  const gone = (c: Context, status: 404 | 410) => message(c, status, 'Link', GONE);
  /** Đồng ý vừa thực hiện với phiên bản hiện tại của thông báo broker này (ghi cả broker của thông báo) */
  const consentNow = (broker: Broker<any>): Consent => ({ version: broker.notice.version, at: new Date(d.now()).toISOString(), broker: broker.id });

  /** parseCreds của broker này có nhận các phần này không (chỉ AuthError hình thức là false, lỗi khác ném ra) */
  const parses = (broker: Broker<any>, parts: string[]): boolean => {
    try {
      broker.parseCreds(parts);
      return true;
    } catch (err) {
      if (err instanceof AuthError) return false;
      throw err;
    }
  };

  const show = (c: Context) => {
    const found = d.store.peekLink(c.req.param('token') ?? '');
    if (!found) return gone(c, 404);
    const stop = blocked(found, d.operatorContact);
    if (stop) return message(c, 403, 'Link', stop);
    const { kind, user, application } = found;
    if (kind === 'confirm') {
      // Broker đăng ký không có trên server thì cùng câu trả lời với POST
      if (application && !d.brokers[application.broker]) return message(c, 403, 'Link', BROKER_UNAVAILABLE_MESSAGE);
      return page(c, linkActionPage('Xác nhận đăng ký', 'Bấm nút bên dưới để tiếp nhận đăng ký sử dụng, operator sẽ xem xét.', 'Xác nhận đăng ký'));
    }
    if (kind === 'cancel') return page(c, linkActionPage('Hủy đăng ký', 'Bấm nút bên dưới để hủy đăng ký sử dụng và xóa nội dung đăng ký.', 'Hủy đăng ký'));
    if (!user) return gone(c, 404);
    if (kind === 'stop') {
      return page(c, linkActionPage('Ngừng sử dụng', 'Bấm nút bên dưới là việc sử dụng dừng ngay, combined key đang dùng không request được nữa. Việc xóa do operator xử lý.', 'Ngừng sử dụng'));
    }
    const broker = d.brokers[user.broker];
    if (!broker) return message(c, 403, 'Link', BROKER_UNAVAILABLE_MESSAGE);
    if (kind === 'consent') return page(c, consentPage(user, broker, brokerMark(broker, d.brokers)));
    if (!broker.modes.includes(user.mode)) return message(c, 403, 'Link', modeUnavailableMessage(broker, user.mode));
    return page(c, keyEntryPage(kind, user, broker, d.serverIp, brokerMark(broker, d.brokers)));
  };

  const act = async (c: Context) => {
    const raw = c.req.param('token') ?? '';
    const found = d.store.peekLink(raw);
    // Token không có ghi nhận (chưa có hoặc xóa cùng chủ thể) thì 404 như GET, link đã dùng/hết hạn thì 410
    if (!found) return gone(c, d.store.hasLink(raw) ? 410 : 404);
    const stop = blocked(found, d.operatorContact);
    if (stop) return message(c, 403, 'Link', stop);
    const { kind, application, user } = found;

    // Xác nhận/hủy đơn, ngừng dùng: kiểm và viết trong block này không await
    if (application && kind === 'confirm') {
      const applied = d.brokers[application.broker];
      if (!applied) return message(c, 403, 'Link', BROKER_UNAVAILABLE_MESSAGE);
      if (pendingFull(d.store)) return message(c, 503, 'Xác nhận đăng ký', PENDING_FULL);
      if (!d.store.useLink(raw, kind)) return gone(c, 410);
      d.store.confirmApplication(application.id);
      return page(c, confirmedPage(applied.keyEntry.texts, application.mode, d.serverIp, brokerMark(applied, d.brokers)));
    }
    if (application && kind === 'cancel') {
      if (!d.store.useLink(raw, kind)) return gone(c, 410);
      d.store.deleteApplication(application.id);
      return message(c, 200, 'Hủy đăng ký', 'Đã hủy đăng ký. Nội dung đăng ký đã xóa.');
    }
    if (!user) return gone(c, 410);
    if (kind === 'stop') {
      if (!d.store.useLink(raw, kind)) return gone(c, 410);
      d.store.updateUser(user.id, { status: 'suspended' });
      d.brokers[user.broker]?.dropUser(user.id);
      return message(c, 200, 'Ngừng sử dụng', 'Đã dừng sử dụng. Việc xóa do operator xử lý.');
    }

    const form: FormBody = await c.req.parseBody().catch(() => ({}));
    // Sau khi đọc body (await): kiểm lại link và user
    let now = d.store.peekLink(raw);
    if (!now?.user) return gone(c, 410);
    const still = blocked(now, d.operatorContact);
    if (still) return message(c, 403, 'Link', still);
    // Thông báo và ô key là của broker user: broker không có trên server thì không nhận key lẫn đồng ý
    const broker = d.brokers[now.user.broker];
    if (!broker) return message(c, 403, 'Link', BROKER_UNAVAILABLE_MESSAGE);
    const consent = readConsent(form, broker.notice);
    const mark = brokerMark(broker, d.brokers);

    if (kind === 'consent') {
      const missing = consentError(consent, broker.notice);
      if (missing) return page(c, consentPage(now.user, broker, mark, consent, missing), 400);
      if (!d.store.useLink(raw, kind)) return gone(c, 410);
      d.store.updateUser(now.user.id, { consent: consentNow(broker) });
      return message(c, 200, 'Ghi nhận đồng ý', 'Đã ghi nhận đồng ý. Tiếp tục dùng combined key hiện tại là được.');
    }
    if (!isKeyKind(kind)) return gone(c, 410);
    // Tài khoản không dùng được thì chặn trước khi đọc key
    if (!broker.modes.includes(now.user.mode)) return message(c, 403, 'Link', modeUnavailableMessage(broker, now.user.mode));

    // Nhập key: đồng ý → hình thức key → key khác key đã ghim → chứng minh qua broker → (danh sách tài khoản) → key ghim cho user khác → (chọn tài khoản)
    // Đồng ý chỉ hỏi khi chưa có đồng ý với phiên bản hiện tại của thông báo broker (đồng ý lúc đăng ký đã chuyển sang lúc duyệt)
    const askConsent = !consentMatches(now.user.consent, broker);
    const reshow = (u: User, error: string, status: 400 | 503 = 400) => page(c, keyEntryPage(kind, u, broker, d.serverIp, mark, consent, error), status);
    const missing = askConsent ? consentError(consent, broker.notice) : null;
    if (missing) return reshow(now.user, missing);
    const keys = broker.keyEntry.read(form);
    if ('error' in keys) return reshow(now.user, keys.error);
    const creds = broker.parseCreds(keys.parts);
    const fingerprint = broker.fingerprint(creds);
    // User đã ghim chỉ dùng key đã ghim: key khác thì từ chối trước vì lý do đó (không báo đã đăng ký cho user khác hay chưa)
    const pinned = now.user.keyPin;
    if (pinned !== null && pinned !== fingerprint) return reshow(now.user, broker.messages.notPinnedKey);

    // Broker phải chấp nhận key này: người chỉ có link mà biết một nửa key không thể cắt combined key của người khác
    // hay dò được key người khác đã đăng ký chưa. Ở đây không ghim (ghim ở lần dùng /api đầu tiên)
    const proving = now.user;
    // Chỉ khi broker từ chối hẳn key (broker.isKeyProblem) mới báo vấn đề key. Lỗi broker khác (sự cố/hạn mức/timeout)
    // là "không trả lời" (503), không dẫn tới gỡ ghim key. Không phải lỗi broker thì qua onError
    const refusedPage = (err: unknown) => {
      if (!(err instanceof BrokerError)) throw err;
      if (!broker.isKeyProblem(err)) return reshow(proving, broker.messages.down, 503);
      return reshow(proving, pinned !== null ? broker.messages.notPinnedKey : broker.messages.keyRefused);
    };
    try {
      await broker.prove(proving, creds);
    } catch (err) {
      return refusedPage(err);
    }
    let accounts: { id: string; label: string }[] = [];
    if (broker.keyEntry.accounts) {
      let listed: { id: string; label: string }[] | { error: string };
      try {
        listed = await broker.keyEntry.accounts(proving, creds);
      } catch (err) {
        return refusedPage(err);
      }
      // Có tài khoản nhưng không chọn được cái nào: từ chối bằng câu của broker (không dùng link)
      if ('error' in listed) return reshow(proving, listed.error);
      accounts = listed;
    }
    // Sau await cuối: link đã dùng, user bị đình chỉ hay ghim key đổi trong lúc đó thì trả lời như link đã dùng và không làm gì
    now = d.store.peekLink(raw);
    if (!now?.user || blocked(now, d.operatorContact) || now.user.keyPin !== pinned) {
      broker.dropUser(proving.id); // Không để lại token nhận trong lúc chứng minh
      return gone(c, 410);
    }
    // Không hỏi đồng ý mà trong lúc đó mất đồng ý phiên bản hiện tại cũng vậy (không ghi đồng ý khi không có checkbox)
    if (!askConsent && !consentMatches(now.user.consent, broker)) return gone(c, 410);
    // Sau khi chứng minh mới nhìn user khác. Không nói là ai
    const u = now.user;
    if (d.store.keyHeldByOther(fingerprint, u.id, u.broker)) return reshow(u, broker.messages.keyTaken);

    // Chọn tài khoản: tài khoản chọn phải có trong danh sách vừa đọc. Chưa chọn và có nhiều tài khoản thì màn hình chọn (không dùng link)
    let parts = keys.parts;
    if (broker.keyEntry.accounts && broker.keyEntry.withAccount) {
      const picked = typeof form.account === 'string' ? form.account : '';
      const pick = (error?: string) => {
        const hidden: [string, string][] = broker.keyEntry.fields.map((f) => [f.name, String(form[f.name] ?? '')]);
        if (askConsent) {
          for (const id of consent.notices) hidden.push([`notice_${id}`, 'on']);
          hidden.push(['privacy', 'on'], ['age', 'on']);
        }
        return page(c, accountPickPage(kind, u, hidden, accounts, mark, error), error ? 400 : 200);
      };
      if (picked !== '') {
        // Phần thêm tài khoản đã chọn cũng phải qua được parseCreds: không thì không viết gì và từ chối tài khoản
        const final = accounts.some((a) => a.id === picked) ? broker.keyEntry.withAccount(parts, picked) : null;
        if (final === null || !parses(broker, final)) return accounts.length > 1 ? pick(ACCOUNT_NOT_LISTED) : reshow(u, ACCOUNT_LIST_CHANGED);
        parts = final;
      } else if (accounts.length > 1) {
        return pick();
      }
    }

    // Từ đây viết không await: dùng link/token mới/đồng ý trong một lần lưu (thất bại thì không gì thay đổi)
    const token = d.store.redeemLink(raw, kind, askConsent ? consentNow(broker) : (u.consent as Consent));
    if (token === null) return gone(c, 410);
    broker.dropUser(u.id);
    const combined = `${token}.${parts.join('.')}`;
    return page(c, inviteRevealPage(u, broker, combined, d.publicOrigin, d.serverIp, mark, parts.length > keys.parts.length), 200, { copyScript: true });
  };

  for (const path of ['/l/:token', '/invite/:token']) {
    r.get(path, show);
    r.post(path, limit, sameSite, knownIp, act);
  }
  return r;
}
