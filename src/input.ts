/**
 * Đọc input độc lập với công ty chứng khoán: mã chứng khoán, ngày, query chart, body lệnh.
 * Chuyên biệt TTCK Việt Nam: mã 3-10 ký tự HOA, giá đồng nguyên, lệnh LO/MP/ATO/ATC, múi giờ UTC+7.
 */

import type { OrderType } from './audit.ts';

export class InputError extends Error {}

/** Mã chứng khoán Việt Nam: 3-10 ký tự HOA/số (HPG, VNM, FUEVFVND, chứng quyền CHPG2501…) */
const CODE_RE = /^[A-Z0-9]{3,10}$/;

export function parseCode(raw: string): string {
  const code = raw.trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new InputError('Mã chứng khoán gồm 3-10 ký tự chữ HOA/số (ví dụ: HPG, VNM, FPT).');
  return code;
}

/**
 * Đọc mã chứng khoán. Tham số thứ hai tồn tại để tương thích chữ ký cũ — TTCK Việt Nam
 * không có mã ngoại, nên hàm luôn kiểm theo chuẩn Việt.
 */
export function parseSymbol(raw: string, _us = false): string {
  return parseCode(raw);
}

/** Ngày theo giờ Việt Nam (UTC+7), dạng yyyyMMdd */
/** Ngày theo giờ Việt Nam (UTC+7) dạng compact yyyyMMdd — mặc định date cho chart/fills */
export function vnCompactDate(ms: number): string {
  return new Date(ms + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
}

/** Chuỗi số -> số nguyên. Không có thì null, sai hình thức thì InputError */
export function intParam(raw: string | undefined, message: string): number | null {
  if (raw === undefined || raw === '') return null;
  if (!/^\d{1,9}$/.test(raw)) throw new InputError(message);
  return Number(raw);
}

export type Query = Record<string, string | undefined>;

export const str = (v: unknown) => String(v ?? '').trim();

/** Ngày tùy chọn yyyyMMdd. Không có thì null */
export function dateParam(raw: string | undefined, name: string): string | null {
  if (raw === undefined || raw === '') return null;
  if (!/^\d{8}$/.test(raw)) throw new InputError(`Ngày (${name}) phải là yyyyMMdd 8 chữ số (ví dụ: 20260105).`);
  return raw;
}

export function periodParams(q: Query, today: string, defaultFrom: string | null) {
  const from = dateParam(q.from, 'from') ?? defaultFrom;
  if (from === null) throw new InputError('Nhập ngày bắt đầu from (yyyyMMdd).');
  const to = dateParam(q.to, 'to') ?? today;
  if (from > to) throw new InputError('Ngày bắt đầu (from) muộn hơn ngày kết thúc (to).');
  return { from, to };
}

/** Chỉ nhận giá trị trong bảng cho phép. Không có thì giá trị mặc định */
export function choice<T extends string>(raw: string | undefined, allowed: readonly T[], def: T, name: string): T {
  if (raw === undefined || raw === '') return def;
  if (!(allowed as readonly string[]).includes(raw)) throw new InputError(`${name} phải là một trong: ${allowed.join(', ')}.`);
  return raw as T;
}

export function parseSearchQuery(raw: string | undefined): string {
  const q = (raw ?? '').trim();
  if (!q) throw new InputError('Nhập từ khóa q (một phần tên công ty hoặc mã, ví dụ: Hòa Phát).');
  if (q.length > 40) throw new InputError('Từ khóa tối đa 40 ký tự.');
  return q;
}

// ── Chart ────────────────────────────────────────────

export type ChartPeriod = 'tick' | 'minute' | 'day' | 'week' | 'month' | 'year';

/** Khung chart public API nhận (cổ phiếu) */
export const STOCK_CHART_PERIODS: ChartPeriod[] = ['tick', 'minute', 'day', 'week', 'month', 'year'];
/** Khung chart public API nhận (chỉ số) */
export const INDEX_CHART_PERIODS: ChartPeriod[] = ['day', 'minute'];
/** Đơn vị chọn được cho nến phút/tick */
export const CHART_UNITS: Partial<Record<ChartPeriod, number[]>> = {
  tick: [1, 3, 5, 10, 30],
  minute: [1, 3, 5, 10, 15, 30, 45, 60],
};

const CHART_MAX_COUNT = 500;

export interface ChartQuery {
  period: ChartPeriod;
  /** Đơn vị nến phút/tick. day/week/month là null */
  unit: number | null;
  count: number;
  /** Ngày mốc yyyyMMdd */
  date: string | null;
}

export function parseChartQuery(
  q: Record<string, string | undefined>, periods: readonly ChartPeriod[], today: string, units: Partial<Record<ChartPeriod, readonly number[]>>,
): ChartQuery {
  const period = q.period as ChartPeriod;
  if (!periods.includes(period)) throw new InputError(`period phải là một trong: ${periods.join(', ')}.`);
  const periodUnits = units[period];
  const rawUnit = intParam(q.unit, 'unit phải là số.');
  if (!periodUnits && rawUnit !== null) throw new InputError('unit chỉ dùng cho nến tick/minute.');
  const unit = periodUnits ? (rawUnit ?? 1) : null;
  if (periodUnits && !periodUnits.includes(unit!)) {
    throw new InputError(`unit của nến ${period === 'tick' ? 'tick' : 'phút'} phải là một trong: ${periodUnits.join(', ')}.`);
  }
  const count = intParam(q.count, `count là số nguyên 1~${CHART_MAX_COUNT}.`) ?? 60;
  if (count < 1 || count > CHART_MAX_COUNT) throw new InputError(`count là số nguyên 1~${CHART_MAX_COUNT}.`);
  const date = q.date === undefined || q.date === '' ? null : q.date;
  if (date !== null && !/^\d{8}$/.test(date)) throw new InputError('date phải là yyyyMMdd 8 chữ số (ví dụ: 20260105).');
  if (date !== null && period === 'tick') throw new InputError('Nến tick không nhận date (chỉ có trong ngày).');
  return { period, unit, count, date: date ?? (periodUnits ? null : today) };
}

export interface AvailableQuery {
  code: string;
  side: 'buy' | 'sell';
  price: number;
}

/**
 * Giá đồng hợp lệ: số nguyên dương. Bước giá HOSE: 10đ (< 10,000đ), 50đ (10,000–49,950), 100đ (>= 50,000).
 * Không kiểm bước giá ở đây — DNSE/sàn kiểm cuối, vì mỗi sàn mỗi khác.
 */
export function vndPrice(p: unknown): number {
  if (typeof p !== 'number' || !Number.isFinite(p) || !Number.isInteger(p) || p < 1) {
    throw new InputError('price phải là số nguyên đồng dương (ví dụ: 27500).');
  }
  return p;
}

/** Tương thích chữ ký cũ — TTCK Việt Nam không dùng giá USD */
export function dollarPrice(p: unknown): number {
  return vndPrice(p);
}

export function parseAvailable(q: Record<string, string | undefined>, _us = false): AvailableQuery {
  const code = parseSymbol(q.code ?? '');
  if (q.side !== 'buy' && q.side !== 'sell') throw new InputError("side phải là 'buy' (mua) hoặc 'sell' (bán).");
  const p = intParam(q.price, 'price là số nguyên đồng >= 1.');
  if (p === null || p < 1) throw new InputError('price là số nguyên đồng >= 1.');
  return { code, side: q.side, price: p };
}

// ── Lệnh ─────────────────────────────────────────────

export interface StopOrderCondition {
  /** Giá kích hoạt lệnh (đồng nguyên) */
  stopPrice: number;
  /** '<=' kích hoạt khi giá thị trường <= stopPrice (cắt lỗ bán); '>=' kích hoạt khi giá >= stopPrice (mua đuổi/bán khi vượt) */
  conditionOperator: '<=' | '>=';
  /** Thời điểm hết hiệu lực GTD, ISO 8601 kèm múi giờ (ví dụ: 2026-12-31T15:00:00+07:00) */
  durationDateTime: string;
}

export interface OrderInput {
  code: string;
  qty: number;
  type: OrderType;
  price: number | null;
  confirm: boolean;
  /** Chờ kiểm tra khớp tối đa bao nhiêu giây sau khi gửi. 0 = chỉ kiểm theo nhịp mặc định */
  waitSec: number;
  /** Giữ tương thích chữ ký cũ — DNSE không dùng xác nhận lệnh giá trị lớn riêng */
  confirmHighValue: boolean;
  currency?: 'USD';
  /** Điều kiện kích hoạt — chỉ có với type 'stop' hoặc 'stop-limit' */
  stop?: StopOrderCondition;
}

export function parseConfirm(v: unknown): boolean {
  if (v !== undefined && typeof v !== 'boolean') throw new InputError('confirm chỉ nhận true hoặc false.');
  return v === true;
}

export function parseConfirmHighValue(v: unknown): boolean {
  if (v !== undefined && typeof v !== 'boolean') throw new InputError('confirmHighValue chỉ nhận true hoặc false.');
  return v === true;
}

const MAX_WAIT_SEC = 45;

function parseWaitSec(v: unknown): number {
  if (v === undefined) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_WAIT_SEC) throw new InputError(`waitSec là số nguyên 0~${MAX_WAIT_SEC} giây.`);
  return v;
}

export const isPrice = (p: unknown): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1;

/**
 * Loại lệnh public API của TTCK Việt Nam:
 * - market (MP): khớp theo giá thị trường — HOSE; HNX tương đương MTL, DNSE lo chuyển đổi
 * - limit (LO): lệnh giới hạn cần price
 * - ato: lệnh khớp giá mở cửa (phiên ATO 9:00–9:15), không cần price
 * - atc: lệnh khớp giá đóng cửa (phiên ATC 14:30–14:45), không cần price
 * - stop: lệnh STOP có điều kiện — khi giá chạm stopPrice, DNSE sinh lệnh NORMAL thị giá (MTL)
 * - stop-limit: lệnh STOP có điều kiện — khi giá chạm stopPrice, DNSE sinh lệnh NORMAL giới hạn (LO) ở price
 */
export const ORDER_TYPE_INFO: Record<OrderType, { name: string; priced: boolean }> = {
  market: { name: 'thị giá (MP)', priced: false },
  limit: { name: 'giới hạn (LO)', priced: true },
  ato: { name: 'ATO (giá mở cửa)', priced: false },
  atc: { name: 'ATC (giá đóng cửa)', priced: false },
  stop: { name: 'STOP thị giá (dừng có điều kiện)', priced: false },
  'stop-limit': { name: 'STOP giới hạn (dừng có điều kiện)', priced: true },
};

/** ISO 8601 có múi giờ — durationDateTime của lệnh STOP (GTD) */
const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseOrder(body: unknown, _us = false): OrderInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = parseSymbol(String(b.code ?? ''));
  const qty = b.qty;
  if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1) {
    throw new InputError('qty là số nguyên >= 1 (lô chẵn 100 cổ phiếu; lô lẻ vẫn khớp được trong phiên liên tục).');
  }
  const type = b.type as OrderType;
  if (typeof type !== 'string' || !Object.hasOwn(ORDER_TYPE_INFO, type)) {
    throw new InputError("type phải là 'market' (MP thị giá), 'limit' (LO giới hạn), 'ato' (giá mở cửa), 'atc' (giá đóng cửa), 'stop' (STOP thị giá có điều kiện) hoặc 'stop-limit' (STOP giới hạn có điều kiện).");
  }
  const { name, priced } = ORDER_TYPE_INFO[type];
  const p = b.price;
  if (priced && !isPrice(p)) throw new InputError(`Lệnh ${name} cần price — số nguyên đồng (ví dụ: 27500).`);
  if (!priced && p !== undefined && p !== null) throw new InputError(`Lệnh ${name} không dùng price.`);
  const isStop = type === 'stop' || type === 'stop-limit';
  let stop: StopOrderCondition | undefined;
  if (isStop) {
    if (!isPrice(b.stopPrice)) throw new InputError('Lệnh STOP cần stopPrice — giá kích hoạt, số nguyên đồng (ví dụ: 24000).');
    const op = b.conditionOperator;
    if (op !== '<=' && op !== '>=') {
      throw new InputError("Lệnh STOP cần conditionOperator là '<=' (kích hoạt khi giá thị trường <= stopPrice — cắt lỗ bán) hoặc '>=' (kích hoạt khi giá lớn hơn hoặc bằng stopPrice — mua đuổi/bán khi vượt).");
    }
    const dt = b.durationDateTime;
    if (typeof dt !== 'string' || !ISO_TZ_RE.test(dt) || !Number.isFinite(Date.parse(dt))) {
      throw new InputError('Lệnh STOP cần durationDateTime theo ISO 8601 kèm múi giờ (ví dụ: 2026-12-31T15:00:00+07:00) — thời điểm hết hiệu lực GTD.');
    }
    if (Date.parse(dt) <= Date.now()) {
      throw new InputError('durationDateTime đã qua — chọn thời điểm hết hiệu lực ở tương lai cho lệnh STOP (GTD).');
    }
    stop = { stopPrice: b.stopPrice as number, conditionOperator: op, durationDateTime: dt };
  } else {
    for (const key of ['stopPrice', 'conditionOperator', 'durationDateTime'] as const) {
      if (b[key] !== undefined && b[key] !== null) {
        throw new InputError(`${key} chỉ dùng cho lệnh stop hoặc stop-limit.`);
      }
    }
  }
  return {
    code, qty, type, price: priced ? (p as number) : null, confirm: parseConfirm(b.confirm), waitSec: parseWaitSec(b.waitSec),
    confirmHighValue: parseConfirmHighValue(b.confirmHighValue),
    ...(stop ? { stop } : {}),
  };
}

// ── Hủy/sửa ──────────────────────────────────────────

export type AmendAction = 'cancel' | 'modify';

export interface AmendInput {
  orderNo: string;
  code: string;
  /** 0 = toàn bộ khối lượng còn lại */
  qty: number;
  /** Giá mới khi sửa. Hủy thì null */
  price: number | null;
  confirm: boolean;
}
