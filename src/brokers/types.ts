/**
 * Port broker: route (app.ts) chỉ chọn broker của user rồi gọi op — không biết định dạng riêng của broker.
 * Relay mono-broker: mọi user đều DNSE (User.broker luôn 'dnse').
 */

import type { BrokerId, Mode, Permission, User } from '../store.ts';
import { FEATURES, type Feature, type FeatureTable } from './features.ts';
import type { Ops } from './ops.ts';

/** Một bản khuyến nghị trách nhiệm: bản ghi consent của user (version) so với khuyến nghị hiện tại. 14 ngày ân hạn từ changedAt */
export interface Notice { version: string; changedAt: number; items: readonly { id: string; text: string }[] }

/**
 * Các ô khác nhau giữa màn hình và mail theo broker. Code màn hình/mail chung chỉ gọi các ô của broker user đó.
 * Ô trả HTML là HTML chèn nguyên văn (code broker tự esc giá trị của nó). Không có gì thì ''
 */
export interface KeyTexts {
  /** Hướng dẫn đầu màn hình nhập key: HTML trong <p class="lead"> */
  lead(mode: Mode): string;
  /** Đoạn hướng dẫn ngay dưới ô key (HTML — không nhập lộn hai ô) */
  fieldNote(): string;
  /** Đoạn "server lưu gì" trên nút (HTML) */
  storage(): string;
  /** Các bước nhận key: từ tiêu đề tới danh sách bước (HTML). key = màn hình nhập key, confirmed = màn hình sau xác nhận đơn */
  steps(page: 'key' | 'confirmed', mode: Mode, serverIp: string): string;
  /** Màn hình combined key: combined key nối từ những gì (đoạn HTML). account = có tiểu khoản ở đuôi không */
  keyLayout(account: boolean): string;
  /** Màn hình combined key: bước kiểm IP server có trong IP cho phép (một HTML <li>) */
  ipStep(serverIp: string): string;
  /** Mục broker trong danh sách "trong lúc dùng" của màn hình combined key (HTML <li>, một hoặc nhiều) */
  rules(): string;
  /** Câu bảo nhập key trong mail link nhập key (chữ). invite = mail mời/duyệt, reissue = mail cấp lại */
  mailKeyLine(kind: 'invite' | 'reissue'): string;
}

export interface KeyEntry<C> {
  /** Ô nhập key (tên form, tên hiển thị) */
  fields: readonly { name: string; label: string }[];
  /** Giá trị form → các mảnh sau access token trong combined key. Sai hình thức thì { error } */
  read(form: Record<string, unknown>): { parts: string[] } | { error: string };
  /**
   * Tiểu khoản chọn được sau khi chứng minh key (id theo hình thức parseCreds nhận sau withAccount). Không có thì không hỏi.
   * Có tiểu khoản nhưng không cái nào chọn được thì error: màn hình key từ chối bằng câu đó
   */
  accounts?(user: User, creds: C): Promise<{ id: string; label: string }[] | { error: string }>;
  /** Thêm tiểu khoản đã chọn vào các mảnh */
  withAccount?(parts: readonly string[], accountId: string): string[];
  /** Các ô broker của màn hình và mail */
  texts: KeyTexts;
}

/** Câu chữ broker hiển thị cho user/agent khi xử lý key */
export interface BrokerMessages { keyFormat: string; keyTaken: string; notPinnedKey: string; keyRefused: string; down: string; pinMismatch: string }

/** Lỗi do broker trả. Body response do broker quyết (DNSE: { error, brokerCode? }) */
export abstract class BrokerError extends Error {
  /** Broker có trả lời không (mất kết nối/timeout thì false) */
  abstract readonly answered: boolean;
  /** Broker có trả lời từ chối không (trong lệnh phân biệt "từ chối" với "không rõ") */
  abstract readonly refused: boolean;
  abstract body(): Record<string, unknown>;
}

/** Những gì nhận khi gọi một op. creds là giá trị parseCreds của broker đó trả về */
export interface OpCtx<C = unknown> { user: User; creds: C }

export interface Broker<C = unknown> {
  readonly id: BrokerId;
  /** "DNSE" — tên đầy đủ */
  readonly name: string;
  /** Tên ngắn trong câu "DNSE" (thông báo lệnh: "DNSE không trả lời…", "chưa gửi gì tới DNSE") */
  readonly shortName: string;
  readonly modes: readonly Mode[];
  /** Các mảnh sau access token trong combined key → key của broker này. Sai hình thức thì AuthError(400) */
  parseCreds(parts: readonly string[]): C;
  /** Vân tay lưu thay key thô */
  fingerprint(creds: C): string;
  /** Chứng minh key bằng một cuộc gọi thật lên broker. Thất bại thì ném BrokerError nguyên vẹn */
  prove(user: User, creds: C): Promise<void>;
  /**
   * Lỗi này có nghĩa broker từ chối chính key không (lỗi của prove/keyEntry.accounts).
   * Đúng thì màn hình link hướng dẫn key bị từ chối (400), sai thì "broker không trả lời" (503)
   */
  isKeyProblem(err: unknown): boolean;
  /** Xóa token/kết nối trong bộ nhớ khi user bị xóa hoặc key đổi */
  dropUser(userId: string): void;
  /** Từng tính năng: được/không/chỉ một số giá trị. Tính năng false trong bảng thì ops không cần có */
  readonly features: FeatureTable;
  /** (Di sản multi-broker Hàn — mã ngoại. TTCK Việt Nam không có, luôn undefined) */
  readonly usFeatures?: readonly Feature[];
  readonly ops: Partial<Ops<C>>;
  /** Khuyến nghị trách nhiệm user broker này đồng ý */
  readonly notice: Notice;
  /** Quyền user broker này có thể có */
  readonly permissions: readonly Permission[];
  readonly keyEntry: KeyEntry<C>;
  readonly messages: BrokerMessages;
}

export type Brokers = Partial<Record<BrokerId, Broker<any>>>;

/** Broker của user không có tính năng đó (app.ts trả 501 NOT_SUPPORTED) */
export class UnsupportedError extends Error {
  readonly broker: Broker;
  readonly feature: Feature;
  constructor(broker: Broker, feature: Feature) {
    super(`${broker.name} không có tính năng ${FEATURES[feature]}.`);
    this.broker = broker;
    this.feature = feature;
  }
}

/** Có tính năng nhưng giá trị này không nhận (app.ts trả 400 NOT_SUPPORTED) */
export class UnsupportedValueError extends Error {
  readonly broker: Broker;
  readonly feature: Feature;
  readonly allowed: readonly string[];
  constructor(broker: Broker, feature: Feature, allowed: readonly string[]) {
    super(`${FEATURES[feature]} của ${broker.name} chỉ nhận: ${allowed.join(', ')}.`);
    this.broker = broker;
    this.feature = feature;
    this.allowed = allowed;
  }
}
