/**
 * Kiểm tra đồng ý thông báo (/api, sau khi ghim key). Ghi nhận đồng ý luôn so với thông báo của broker user đó (broker.notice).
 *  - Đồng ý với thông báo của broker khác không tính (broker trong ghi nhận phải là broker đó).
 *  - User không có ghi nhận đồng ý thì chặn tới khi đồng ý (không ngoại lệ).
 *  - Phiên bản đồng ý cũ thì được gia hạn 14 ngày từ changedAt của thông báo đó: response có trường notice.
 *    Hết gia hạn thì chỉ chặn mua (TTCK VN không có lệnh đặt trước).
 */

import type { Context, Next } from 'hono';
import { routePath } from 'hono/route';
import { AuthError } from './auth.ts';
import type { Broker } from './brokers/types.ts';
import type { Consent, User } from './store.ts';

const GRACE_MS = 14 * 86_400_000;

export const CONSENT_REQUIRED_MESSAGE = 'Cần đồng ý thông báo trách nhiệm. Đồng ý ở link nhận qua email.';
export const BUY_BLOCKED_MESSAGE = 'Mua bị chặn vì cần đồng ý thông báo trách nhiệm. Đồng ý ở link trong email (xem/bán/hủy vẫn tiếp tục được).';
export const NOTICE_TEXT = 'Thông báo trách nhiệm đã thay đổi. Phải đồng ý lại ở link trong email mới tiếp tục mua được.';

/** Broker để so đồng ý: broker của user đó */
type ConsentBroker = Pick<Broker<any>, 'id' | 'notice'>;

/** Ghi nhận đồng ý với thông báo của broker này. Đồng ý thông báo broker khác coi như không có */
function ownConsent(consent: Consent | null, broker: ConsentBroker): Consent | null {
  return consent !== null && (consent.broker ?? 'dnse') === broker.id ? consent : null;
}

/** Đã đồng ý với phiên bản hiện tại của thông báo broker này chưa. Màn hình mời/cấp lại không hỏi lại user như vậy */
export function consentMatches(consent: Consent | null, broker: ConsentBroker): boolean {
  return ownConsent(consent, broker)?.version === broker.notice.version;
}

/** Đồng ý thông báo broker này là phiên bản cũ. Response của user này có đính notice */
function staleConsent(user: User, broker: ConsentBroker): boolean {
  return ownConsent(user.consent, broker) !== null && !consentMatches(user.consent, broker);
}

function isBuyRoute(c: Context): boolean {
  if (c.req.method !== 'POST') return false;
  const route = routePath(c, -1); // khớp cuối cùng = handler xử lý request
  return route === '/api/orders/buy';
}

/** Cần chặn thì ném 403. Gọi trước handler. broker là broker của user đó */
export function requireConsent(c: Context, user: User, broker: ConsentBroker, nowMs: number): void {
  if (ownConsent(user.consent, broker) === null) throw new AuthError(403, CONSENT_REQUIRED_MESSAGE);
  if (staleConsent(user, broker) && nowMs >= broker.notice.changedAt + GRACE_MS && isBuyRoute(c)) throw new AuthError(403, BUY_BLOCKED_MESSAGE);
}

/**
 * Body response là object JSON thì thêm notice (cả thành công lẫn lỗi). Response khác (text/mảng/body rỗng/JSON hỏng) giữ nguyên.
 * User đọc từ c.get('user'), broker từ c.get('broker'). Đăng ký ở ngoài để thấy cả response lỗi của handler.
 * Hết gia hạn notice vẫn đính tiếp (việc chặn là của requireConsent)
 */
export function addNotice() {
  return async (c: Context, next: Next): Promise<void> => {
    await next();
    const user = c.get('user') as User | undefined;
    const broker = c.get('broker') as Broker | undefined;
    if (!user || !broker || !staleConsent(user, broker)) return;
    const res = c.res;
    if (!res.headers.get('content-type')?.startsWith('application/json')) return;
    let body: unknown;
    try {
      body = JSON.parse(await res.clone().text());
    } catch {
      return;
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return;
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    c.res = new Response(JSON.stringify({ ...body, notice: NOTICE_TEXT }), { status: res.status, headers });
  };
}
