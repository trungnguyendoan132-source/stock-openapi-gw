/**
 * Xác thực /api: Bearer "accessToken.apiKey.apiSecret" một giá trị → user, broker của user, khóa của broker đó
 * (khóa chỉ nhận từ request). Server không giữ khóa của công ty chứng khoán, cũng không có khóa thay thế.
 */

import type { Broker, Brokers } from './brokers/types.ts';
import type { Permission, Store, User } from './store.ts';

export class AuthError extends Error {
  readonly status: 400 | 401 | 403;
  constructor(status: 400 | 401 | 403, message: string) {
    super(message);
    this.status = status;
  }
}

export const NO_TOKEN_MESSAGE = 'Access token không có hoặc không đúng.';
/** Khi hình dạng khóa hợp nhất sai, trước khi biết user là ai (400). Sau khi tìm thấy user thì dùng messages.keyFormat của broker đó */
export const KEY_SHAPE_MESSAGE = 'Giá trị Authorization phải là một giá trị "Bearer khóa-hợp-nhất". Dán nguyên văn khóa hợp nhất tạo ở màn hình mời.';
/** Compat cho mã cũ đọc tên này từ auth.ts */
export { DNSE_KEY_FORMAT_MESSAGE as KEY_FORMAT_MESSAGE } from './brokers/dnse/onboarding.ts';
export const KEY_TAKEN_MESSAGE =
  'API key DNSE này đã được đăng ký cho một user khác. Nếu đúng là key của bạn, liên hệ người vận hành.';
const SUSPENDED_MESSAGE = 'Tài khoản đang bị đình chỉ. Liên hệ quản trị viên.';
/** Khi broker của user không gắn vào server này (chung cho /api và màn hình link) */
export const BROKER_UNAVAILABLE_MESSAGE = 'Công ty chứng khoán của tài khoản này không dùng được ở server này. Liên hệ quản trị viên.';
/** Khi broker không có chế độ giao dịch của user (chung cho /api và màn hình link) */
export function modeUnavailableMessage(broker: Pick<Broker<any>, 'name'>, mode: User['mode']): string {
  return `${broker.name} không có chế độ ${mode === 'mock' ? 'mô phỏng' : 'thật'}. Liên hệ quản trị viên.`;
}

export function authenticate(store: Store, brokers: Brokers, headers: Headers): { user: User; broker: Broker<any>; creds: unknown } {
  // Giá trị bí mật nhận một giá trị duy nhất: Bearer <access token>.<api_key base64url>.<api_secret base64url>
  // Agent như Muse chỉ chở một giá trị bí mật mỗi request. Access token không chứa '.'.
  const match = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '');
  if (!match) throw new AuthError(401, NO_TOKEN_MESSAGE);
  // Phần sau access token do broker đọc (DNSE: hai phần base64url, sai hình thức thì parseCreds 400)
  const [token, ...rest] = match[1].split('.');
  if (!token || rest.length === 0 || rest.some((part) => !part)) throw new AuthError(400, KEY_SHAPE_MESSAGE);
  const user = store.findUserByToken(token);
  if (!user) throw new AuthError(401, NO_TOKEN_MESSAGE);
  // Không đối xử user của broker khác như broker có trên server này
  const broker = brokers[user.broker];
  if (!broker) throw new AuthError(403, BROKER_UNAVAILABLE_MESSAGE);
  // User ở chế độ broker không có bị chặn trước khi đọc key (không gọi broker)
  if (!broker.modes.includes(user.mode)) throw new AuthError(403, modeUnavailableMessage(broker, user.mode));
  const creds = broker.parseCreds(rest);

  // Ghim sau khi DNSE chấp nhận key này trong request đầu (binding.ts) — key gõ nhầm ở request đầu không bị ghim
  checkUser(user, broker, broker.fingerprint(creds));

  return { user, broker, creds };
}

/**
 * Ngay trước khi gửi lệnh: user của request này (user) có còn cùng broker, cùng access token và đang hoạt động không.
 * Không thì ném câu trả lời request mới sẽ nhận: bị xóa hoặc đổi access token/broker thì 401, không hoạt động (đình chỉ) thì 403
 */
export function requireUnchanged(store: Store, user: Pick<User, 'id' | 'broker' | 'tokenHash'>): void {
  const now = store.getUser(user.id);
  if (!now || now.tokenHash !== user.tokenHash || now.broker !== user.broker) throw new AuthError(401, NO_TOKEN_MESSAGE);
  if (now.status !== 'active') throw new AuthError(403, SUSPENDED_MESSAGE);
}

/** User này dùng được key (vân tay) này không. Lúc xác thực, và xem lại sau khi chờ broker ở ghim key */
export function checkUser(user: User, broker: Pick<Broker<any>, 'messages'>, fingerprint: string): void {
  if (user.status !== 'active') throw new AuthError(403, SUSPENDED_MESSAGE);
  if (user.keyPin !== null && user.keyPin !== fingerprint) throw new AuthError(403, broker.messages.pinMismatch);
}

export function requirePermission(user: User, permission: Permission): void {
  if (!user.permissions.includes(permission)) {
    throw new AuthError(403, `Tài khoản này không có quyền '${permission}'.`);
  }
}

/** Có một trong các quyền là qua (ví dụ: lịch sử lệnh cần một trong balance/buy/sell) */
export function requireAnyPermission(user: User, permissions: readonly Permission[]): void {
  if (!permissions.some((p) => user.permissions.includes(p))) {
    throw new AuthError(403, `Tài khoản này cần một trong các quyền ${permissions.map((p) => `'${p}'`).join(', ')}.`);
  }
}
