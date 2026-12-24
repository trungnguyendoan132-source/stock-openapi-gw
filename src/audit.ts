/**
 * Nhật ký lệnh (JSON Lines). Tuyệt đối không đưa key/secret/token vào.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BROKER_IDS, type BrokerId, type Mode } from './store.ts';
import { searchListing } from './brokers/dnse/listing.ts';

/** market = MP (thị giá), limit = LO (giới hạn), ato = lệnh ATO mở cửa, atc = lệnh ATC đóng cửa — theo sàn HOSE/HNX.
 * stop = lệnh STOP thị giá có điều kiện, stop-limit = lệnh STOP giới hạn có điều kiện (DNSE sinh lệnh NORMAL khi chạm stopPrice) */
export type OrderType = 'market' | 'limit' | 'ato' | 'atc' | 'stop' | 'stop-limit';

export interface OrderEntry {
  at: string;
  userId: string;
  userName: string;
  /** Email của user. User không có email thì null. Dòng nhật ký cũ có thể không có trường này */
  email: string | null;
  mode: Mode;
  /** Broker đã gửi lệnh. Dòng mới luôn có; dòng nhật ký rất cũ (tiền chuyên biệt) có thể thiếu — đọc là dnse */
  broker?: BrokerId;
  /** buy mua, sell bán, cancel hủy, modify sửa. TTCK Việt Nam không có lệnh đặt trước (reserve) của Hàn */
  side: 'buy' | 'sell' | 'cancel' | 'modify';
  code: string;
  /** Tên mã lúc server biết khi đặt (stock-names.ts). Không biết thì không có */
  name?: string;
  /** Hủy/sửa: 0 = toàn bộ khối lượng còn lại */
  qty: number;
  /** Loại lệnh mua/bán. Hủy/sửa thì null */
  type: OrderType | null;
  /** Với sửa: giá mới */
  price: number | null;
  /** Lệnh STOP: giá kích hoạt, điều kiện kích hoạt và thời điểm hết hiệu lực GTD (ISO 8601) */
  stopPrice?: number;
  conditionOperator?: '<=' | '>=';
  durationDateTime?: string;
  /** accepted = DNSE tiếp nhận, rejected = DNSE từ chối, unknown = không nhận được trả lời nên không rõ */
  outcome: 'accepted' | 'rejected' | 'unknown';
  /** Mã lệnh */
  orderNo: string | null;
  message: string;
  /** Mã lệnh gốc bị hủy/sửa */
  originalOrderNo?: string;
}

export const ORDER_SIDES: readonly OrderEntry['side'][] = ['buy', 'sell', 'cancel', 'modify'];
export const ORDER_OUTCOMES: readonly OrderEntry['outcome'][] = ['accepted', 'rejected', 'unknown'];

/** Điều kiện lọc nhật ký lệnh. Ô để trống không lọc */
export interface OrderFilter {
  broker?: BrokerId;
  userId?: string;
  side?: OrderEntry['side'];
  outcome?: OrderEntry['outcome'];
  /** Mã CK (hoa). Khớp chính xác */
  code?: string;
  /** Một phần tên mã (không phân biệt hoa thường). Khi ô mã nhận chữ không phải mã */
  stockName?: string;
}

/**
 * Điều kiện từ địa chỉ màn hình quản trị (broker, user, side, outcome, code). Giá trị không biết coi như không có điều kiện đó.
 * Ô code đọc là mã khi khớp mã trong danh mục niêm yết, không thì là một phần tên
 */
export function parseOrderFilter(q: Record<string, string | undefined>): OrderFilter {
  const f: OrderFilter = {};
  const pick = <T extends string>(v: string | undefined, known: readonly T[]) => known.find((k) => k === v);
  const broker = pick(q.broker, BROKER_IDS);
  if (broker) f.broker = broker;
  if (q.user && q.user.length <= 100) f.userId = q.user;
  const side = pick(q.side, ORDER_SIDES);
  if (side) f.side = side;
  const outcome = pick(q.outcome, ORDER_OUTCOMES);
  if (outcome) f.outcome = outcome;
  const stock = (q.code ?? '').trim();
  const upper = stock.toUpperCase();
  if (/^[A-Z0-9]{3,10}$/.test(upper) && searchListing(upper)) f.code = upper;
  else if (stock && stock.length <= 40) f.stockName = stock;
  return f;
}

/** Tra tên mã đang biết theo mã (khi dòng nhật ký không có tên) */
export type NameOf = (code: string) => string | undefined;

function matches(o: OrderEntry, f: OrderFilter, nameOf: NameOf): boolean {
  return (f.broker === undefined || (o.broker ?? 'dnse') === f.broker)
    && (f.userId === undefined || o.userId === f.userId)
    && (f.side === undefined || o.side === f.side)
    && (f.outcome === undefined || o.outcome === f.outcome)
    && (f.code === undefined || String(o.code).toUpperCase() === f.code)
    && (f.stockName === undefined || (o.name ?? nameOf(o.code) ?? '').toLowerCase().includes(f.stockName.toLowerCase()));
}

export class OrderLog {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  append(entry: OrderEntry): void {
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  }

  /** Mới nhất trước */
  recent(limit: number): OrderEntry[] {
    if (!existsSync(this.file)) return [];
    const lines = readFileSync(this.file, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().map((l) => JSON.parse(l) as OrderEntry);
  }

  /** Toàn bộ nhật ký (cũ trước). Bỏ qua dòng không đọc được */
  private all(): OrderEntry[] {
    if (!existsSync(this.file)) return [];
    const entries: OrderEntry[] = [];
    for (const l of readFileSync(this.file, 'utf8').split('\n')) {
      if (!l) continue;
      try {
        entries.push(JSON.parse(l) as OrderEntry);
      } catch {
        // dòng không đọc được
      }
    }
    return entries;
  }

  /** Nhật ký của một user: mới nhất trước tới limit dòng, kèm tổng số dòng của user đó */
  forUser(userId: string, limit: number): { orders: OrderEntry[]; total: number } {
    const mine = this.all().filter((o) => o.userId === userId);
    return { orders: mine.slice(-limit).reverse(), total: mine.length };
  }

  /** Nhật ký khớp điều kiện: mới nhất trước tới limit, kèm tổng số khớp. nameOf: tên mã cho dòng không có tên (dùng khi lọc theo tên) */
  search(filter: OrderFilter, limit: number, nameOf: NameOf = () => undefined): { orders: OrderEntry[]; total: number } {
    const found = this.all().filter((o) => matches(o, filter, nameOf));
    return { orders: found.slice(-limit).reverse(), total: found.length };
  }

  /** User xuất hiện trong nhật ký (kể cả đã xóa). Tên lấy của dòng mới nhất, xếp theo tên */
  users(): { id: string; name: string }[] {
    const names = new Map<string, string>();
    for (const o of this.all()) names.set(o.userId, o.userName);
    return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  }

  /** Số dòng nhật ký theo từng user (thẻ user màn hình quản trị) */
  countsByUser(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const o of this.all()) counts.set(o.userId, (counts.get(o.userId) ?? 0) + 1);
    return counts;
  }

  /**
   * Xóa nhật ký cũ hơn maxAgeMs, trả số dòng đã xóa. Dòng không đọc được giữ nguyên.
   * Từ đọc tới ghi không có await nên append không chen giữa
   */
  pruneOlderThan(maxAgeMs: number, nowMs: number = Date.now()): number {
    if (!existsSync(this.file)) return 0;
    const cutoff = nowMs - maxAgeMs;
    const lines = readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
    const kept = lines.filter((l) => {
      try {
        return !(Date.parse((JSON.parse(l) as OrderEntry).at) < cutoff);
      } catch {
        return true;
      }
    });
    if (kept.length === lines.length) return 0;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, kept.map((l) => `${l}\n`).join(''), { mode: 0o600 });
    renameSync(tmp, this.file);
    return lines.length - kept.length;
  }
}
