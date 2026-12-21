/**
 * Ghim key — trước khi xử lý request /api (middleware app.ts, sau xác thực). Một api key DNSE chỉ ghim vào một user.
 * 1. Key chưa ghim thì chứng minh key trước bằng một cuộc gọi thật lên DNSE. Thất bại thì ném lỗi DNSE nguyên vẹn, không ghim gì
 *    (key gõ nhầm không bao giờ ghim. Trước khi chứng minh không nhìn user khác — người chỉ biết api key không đoán được key đã đăng ký chưa)
 * 2. Sau chứng minh, nếu user khác (bất kể trạng thái) đang ghim cùng key thì 403 từ chối. Không ai bị đình chỉ tự động
 * Tiền đề một process: sau await cuối thì đọc lại và ghi trong một block đồng bộ.
 */

import { AuthError, checkUser, NO_TOKEN_MESSAGE } from './auth.ts';
import type { Broker, Brokers } from './brokers/types.ts';
import type { Store, User } from './store.ts';

export interface BindDeps {
  store: Store;
  brokers: Brokers;
}

/**
 * Ghim key trước khi xử lý request. Cần chặn thì ném (request không được xử lý).
 * BrokerError thoát ra đây chỉ của việc chứng minh key (GET /me trong app.ts chỉ bắt cái đó để hiện lý do).
 */
export async function ensureBound<C>(d: BindDeps, user: User, broker: Broker<C>, creds: C): Promise<void> {
  if (user.keyPin !== null) return;
  const { store } = d;
  const fingerprint = broker.fingerprint(creds);
  const tokenHash = user.tokenHash;
  await broker.prove(user, creds);

  // Sau await cuối: đọc lại rồi ghi trong block này
  const me = current(store, user.id, tokenHash, broker, fingerprint);
  if (store.keyHeldByOther(fingerprint, me.id, me.broker)) throw new AuthError(403, broker.messages.keyTaken);
  // Trong lúc chứng minh user bị thay đổi thì không ghim key này (app.ts từ chối request đó)
  if (me.keyPin === null && me.broker === broker.id) store.updateUser(me.id, { keyPin: fingerprint });
}

/**
 * Sau await thì kiểm lại: user bị xóa, token đổi, bị đình chỉ, hoặc key khác đã ghim thì chặn ở đây.
 * Nhìn token trước: token chết trong lúc chờ (cấp lại) thì 401 giống request mới (trước cả 403 đình chỉ)
 */
function current(store: Store, id: string, tokenHash: string | null, broker: Broker<any>, fingerprint: string): User {
  const me = store.getUser(id);
  if (!me) throw new AuthError(401, NO_TOKEN_MESSAGE);
  if (me.tokenHash !== tokenHash) throw new AuthError(401, NO_TOKEN_MESSAGE);
  checkUser(me, broker, fingerprint);
  return me;
}
