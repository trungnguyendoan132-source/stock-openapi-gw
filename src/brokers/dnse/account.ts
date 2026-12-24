import { summarizeFills } from '../../analyze/fills.ts';
/**
 * Tài khoản DNSE: số dư tiền, vị thế cổ phiếu, sổ lệnh, sức mua/bán — đối chiếu OpenAPI spec (2026-09-15).
 * - Giá trong miền giao dịch (lệnh, vị thế, sức mua) tính theo ĐỒNG nguyên — khác miền market data (nghìn đồng).
 * - balances: { stock: { totalCash, availableCash, totalDebt, withdrawableCash, secureAmount, ... } }.
 * - positions: { positions: [{ symbol, accumulateQuantity, tradeQuantity, costPrice, marketPrice, ... }] }.
 *   costPrice/marketPrice phía tài khoản theo đồng (cùng miền với giá đặt lệnh).
 * - orders: { orders: [{ id, side: NB/NS, quantity, fillQuantity, leaveQuantity, price, averagePrice, orderStatus }] }.
 * - marketType cố định STOCK: relay này chỉ làm cổ phiếu cơ sở Việt Nam (không phái sinh, không trái phiếu).
 */

import type { AvailableQuery } from '../../input.ts';
import type {
  AvailableResult, BalanceResult, FillRow, FillsOnResult, Holding, OrderListResult, OrderRow, OrderStatusResult, OrderStatusWord, LoanRow, LoansResult, CorporateActionEvent, CorporateActionsResult, StopOrderListResult, StopOrderRow } from '../results.ts';
import type { DnseClient } from './client.ts';
import { DnseError, unreadable } from './errors.ts';
import type { DnseCreds } from './index.ts';
import { asRow, num, numOf, str, type MarketCtx } from './market.ts';
import { searchListing } from './listing.ts';

const MARKET = 'STOCK';

type Ctx = MarketCtx;

async function accountNo(ctx: Ctx): Promise<string> {
  return ctx.client.accountNo(ctx.user.id, ctx.creds);
}

// ── Đọc trường dung thức ─────────────────────────────

const rows = (r: unknown, ...keys: string[]): Record<string, unknown>[] => {
  const root = asRow(r);
  let arr: unknown = Array.isArray(r) ? r : null;
  if (arr === null) {
    for (const k of keys) {
      if (Array.isArray(root[k])) { arr = root[k]; break; }
    }
    arr ??= root.items ?? root.data ?? null;
  }
  if (!Array.isArray(arr)) return [];
  return arr.filter((x) => x && typeof x === 'object') as Record<string, unknown>[];
};

/** side của DNSE: NB = mua, NS = bán */
export const sideOf = (v: unknown): string | null => {
  const s = str(v)?.toUpperCase();
  if (s === 'NB' || s === 'BUY') return 'buy';
  if (s === 'NS' || s === 'SELL') return 'sell';
  return null;
};

/**
 * Trạng thái lệnh DNSE -> từ trạng thái chung của relay.
 * Spec: Pending/PendingNew (chờ gửi), New (chờ khớp), PartiallyFilled, Filled, Rejected,
 * Expired (hết hạn trong phiên), DoneForDay (giải tỏa cuối phiên), Canceled.
 */
export function statusWord(v: unknown): OrderStatusWord {
  const s = (str(v) ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (s === 'filled') return 'filled';
  if (s === 'partiallyfilled' || s === 'partial') return 'partial';
  if (s === 'canceled' || s === 'cancelled') return 'canceled';
  if (s === 'rejected' || s === 'expired' || s === 'doneforday') return 'rejected';
  if (s === 'pending' || s === 'pendingnew' || s === 'new' || s === 'pendingamend' || s === 'pendingcancel') return 'open';
  return 'unknown';
}

const done = (w: OrderStatusWord) => w === 'filled' || w === 'canceled' || w === 'rejected';

/** Khối balances theo spec: bọc trong key "stock" (cơ sở) */
const stockBalance = (r: unknown): Record<string, unknown> => {
  const root = asRow(r);
  const nested = asRow(root.stock);
  return Object.keys(nested).length > 0 ? nested : root;
};

// ── Tiền (balances) ──────────────────────────────────

/** GET /api/cash: số dư tiền của tiểu khoản giao dịch */
export async function cash(ctx: Ctx) {
  const acc = await accountNo(ctx);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: `/accounts/${acc}/balances` });
  const row = stockBalance(r);
  return {
    accountNo: acc,
    /** Tổng tiền (mặt + lãi + bán chờ về + cổ tức chờ - mua trong ngày) */
    cash: numOf(row, 'totalCash', 'cash', 'cashBalance'),
    available: numOf(row, 'availableCash', 'cashAvailable', 'available'),
    receivable: numOf(row, 'receivableCash', 'receivable', 'pendingCash'),
    blocked: numOf(row, 'orderSecured', 'blockedCash', 'frozenCash'),
    debt: numOf(row, 'totalDebt', 'debt'),
    withdrawable: numOf(row, 'withdrawableCash', 'withdrawable'),
    stockValue: numOf(row, 'stockValue', 'securitiesValue'),
    /** Tiền cổ tức chờ về — đã chốt quyền, chưa về tài khoản */
    dividendReceiving: numOf(row, 'cashDividendReceiving', 'dividendReceiving'),
    /** Lãi tiền gửi không kỳ hạn tích lũy */
    depositInterest: numOf(row, 'depositInterest'),
  };
}

// ── Vị thế → balance ─────────────────────────────────

/**
 * Vị thế cổ phiếu theo spec: accumulateQuantity = tổng nắm giữ, tradeQuantity = bán được (đã về),
 * openQuantity = đang treo bán, costPrice/marketPrice/breakEvenPrice theo đồng.
 */
function holdingOf(row: Record<string, unknown>): Holding | null {
  const code = str(row.symbol) ?? str(row.code);
  if (!code) return null;
  const qty = numOf(row, 'accumulateQuantity', 'quantity', 'qty');
  const cost = numOf(row, 'costPrice', 'averagePrice', 'avgPrice');
  const market = numOf(row, 'marketPrice', 'lastPrice', 'currentPrice');
  const evalAmount = market !== null && qty !== null ? market * qty : null;
  const profit = evalAmount !== null && cost !== null && qty !== null ? evalAmount - cost * qty : null;
  const sellableQty = numOf(row, 'tradeQuantity', 'sellableQuantity', 'availableQuantity');
  return {
    code,
    name: searchListing(code)?.name ?? code,
    qty,
    sellableQty,
    awaitingQty: qty !== null && sellableQty !== null ? Math.max(0, qty - sellableQty) : null,
    avgPrice: cost,
    breakEvenPrice: numOf(row, 'breakEvenPrice', 'breakevenPrice', 'breakEven'),
    price: market,
    evalAmount,
    profit,
    profitRate: profit !== null && cost !== null && qty !== null && cost * qty !== 0 ? Math.round((profit / (cost * qty)) * 10000) / 100 : null,
  };
}

/** GET /api/balance: tổng hợp vị thế + tiền */
export async function balance(ctx: Ctx): Promise<BalanceResult> {
  const acc = await accountNo(ctx);
  const [positions, cashRow] = await Promise.all([
    ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: `/accounts/${acc}/positions`, query: { marketType: MARKET } }),
    ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: `/accounts/${acc}/balances` }),
  ]);
  const holdings = rows(positions, 'positions').map(holdingOf).filter((h): h is Holding => h !== null);
  const purchase = holdings.reduce((s, h) => s + (h.avgPrice !== null && h.qty !== null ? h.avgPrice * h.qty : 0), 0);
  const evaluation = holdings.reduce((s, h) => s + (h.evalAmount ?? 0), 0);
  const profit = holdings.reduce((s, h) => s + (h.profit ?? 0), 0);
  const bal = stockBalance(cashRow);
  const totalCash = numOf(bal, 'totalCash');
  return {
    totals: {
      purchase: purchase || null,
      evaluation: evaluation || null,
      profit: profit || null,
      profitRate: purchase ? Math.round((profit / purchase) * 10000) / 100 : null,
      estimatedAssets: totalCash !== null ? totalCash + evaluation : null,
      debt: numOf(bal, 'totalDebt', 'debt'),
      cash: totalCash,
    },
    holdings,
    warnings: holdings
      .filter((h) => h.awaitingQty !== null && h.awaitingQty > 0)
      .map((h) => `${h.code}: ${h.awaitingQty} cổ chờ về (T+2) trong tổng ${h.qty} cổ — chưa bán được, đây là cơ chế thanh toán bình thường không phải lỗi`),
    truncated: false,
  };
}

// ── Sức mua/bán (ppse) ───────────────────────────────

/** GET /api/orders/available: sức mua/bán theo mã. Spec ppse: { qmaxBuy, qmaxSell, price, pp0Buy } */
export async function available(ctx: Ctx, q: AvailableQuery, pickLoanPackage: (ctx: Ctx, symbol: string) => Promise<number | null>): Promise<AvailableResult> {
  const acc = await accountNo(ctx);
  const loanPackageId = await pickLoanPackage(ctx, q.code);
  const query: Record<string, string> = { marketType: MARKET, symbol: q.code, price: String(q.price) };
  if (loanPackageId !== null) query.loanPackageId = String(loanPackageId);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: `/accounts/${acc}/ppse`, query });
  const row = asRow(r);
  const bal = stockBalance(await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: `/accounts/${acc}/balances` }));
  return {
    ...q,
    orderableCash: numOf(row, 'pp0Buy', 'ppBuy', 'purchasingPower'),
    deposit: numOf(bal, 'availableCash', 'totalCash'),
    d2Deposit: null, // TTCK Việt Nam T+2: tiền bán về sau 2 phiên — DNSE không tách sẵn ở đây
    orderableQty: q.side === 'buy' ? numOf(row, 'qmaxBuy', 'qMaxBuy') : numOf(row, 'qmaxSell', 'qMaxSell'),
    withdrawable: numOf(bal, 'withdrawableCash', 'withdrawable'),
  };
}

// ── Gói vay ──────────────────────────────────────────

export interface LoanPackage {
  id: number;
  name: string;
  initialRate: number | null;
  interestRate: number | null;
  maintenanceRate: number | null;
  liquidRate: number | null;
  type: string | null;
  buyingFeeRate: number | null;
  sellingFeeRate: number | null;
}

/** Danh sách gói vay của mã: { loanPackages: [...] }. Gói "tiền mặt" (không margin) thường initialRate = 1 */
export async function loanPackages(ctx: Ctx, accountNo: string, symbol: string): Promise<LoanPackage[]> {
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${accountNo}/loan-packages`, query: { marketType: MARKET, symbol },
  });
  const arr = asRow(r).loanPackages ?? (Array.isArray(r) ? r : null);
  if (!Array.isArray(arr)) throw unreadable(200);
  return arr.map((x) => {
    const row = asRow(x);
    return {
      id: num(row.id) ?? -1,
      name: str(row.name) ?? '',
      initialRate: numOf(row, 'initialRate'),
      interestRate: numOf(row, 'interestRate'),
      maintenanceRate: numOf(row, 'maintenanceRate'),
      liquidRate: numOf(row, 'liquidRate'),
      type: str(row.type),
      buyingFeeRate: numOf(row, 'brokerFirmBuyingFeeRate'),
      sellingFeeRate: numOf(row, 'brokerFirmSellingFeeRate'),
    };
  }).filter((p) => p.id >= 0);
}

/**
 * Chọn gói vay để đặt lệnh: ưu tiên gói tiền mặt (tên chứa "tiền mặt" hoặc initialRate = 1).
 * Không có gói nào thì null (lệnh sẽ báo lỗi từ DNSE với thông điệp rõ).
 */
export function pickCashPackage(packages: LoanPackage[]): number | null {
  if (packages.length === 0) return null;
  const cash = packages.find((p) => /tiền mặt|tien mat|cash/i.test(p.name)) ?? packages.find((p) => p.initialRate === 1) ?? packages[0];
  return cash.id;
}

// ── Sổ lệnh ──────────────────────────────────────────

/** Dòng lệnh theo spec: id (số), side NB/NS, quantity, fillQuantity, leaveQuantity, price, averagePrice */
function orderRowOf(row: Record<string, unknown>): OrderRow | null {
  const orderNo = str(row.id) ?? (num(row.id) !== null ? String(num(row.id)) : null);
  const code = str(row.symbol);
  if (!orderNo || !code) return null;
  const orderQty = numOf(row, 'quantity', 'qty', 'orderQty');
  const filledQty = numOf(row, 'fillQuantity', 'filledQuantity', 'filledQty', 'matchedQuantity');
  return {
    orderNo,
    code,
    name: searchListing(code)?.name ?? null,
    side: sideOf(row.side),
    status: str(row.orderStatus) ?? str(row.status),
    orderQty,
    orderPrice: numOf(row, 'price', 'orderPrice'),
    filledQty,
    filledPrice: numOf(row, 'averagePrice', 'avgPrice', 'filledPrice') || null,
    remainingQty: numOf(row, 'leaveQuantity', 'remainingQty') ?? (orderQty !== null && filledQty !== null ? orderQty - filledQty : null),
    time: str(row.createdDate)?.slice(11, 19).replace(/:/g, '') ?? null,
    originalOrderNo: null,
    error: str(row.error) || null,
  };
}

async function ordersToday(ctx: Ctx): Promise<OrderRow[]> {
  const acc = await accountNo(ctx);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${acc}/orders`, query: { marketType: MARKET, orderCategory: 'NORMAL', pageIndex: '0', pageSize: '100' },
  });
  return rows(r, 'orders').map(orderRowOf).filter((o): o is OrderRow => o !== null);
}

/** GET /api/orders/open: lệnh chưa khớp hết trong ngày */
export async function openOrders(ctx: Ctx): Promise<OrderListResult> {
  const all = await ordersToday(ctx);
  return { orders: all.filter((o) => !done(statusWord(o.status))), truncated: false };
}

/** GET /api/orders/filled: lệnh đã khớp (một phần hoặc hết) trong ngày */
export async function filledOrders(ctx: Ctx): Promise<OrderListResult> {
  const all = await ordersToday(ctx);
  const filled = all.filter((o) => statusWord(o.status) === 'filled' || statusWord(o.status) === 'partial');
  return { orders: filled, truncated: false, summary: summarizeFills(filled) };
}

// ── Lệnh STOP có điều kiện ──────────────────────────

/** Trạng thái lệnh STOP theo spec DNSE: new, activated, cancelled, cancelledByRightsEvent, rejected, failed, expired */
export function stopStatusWord(v: unknown): OrderStatusWord {
  const s = (str(v) ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (s === 'new' || s === 'pending' || s === 'pendingnew') return 'open';
  if (s === 'activated') return 'activated';
  if (s === 'cancelled' || s === 'canceled' || s === 'cancelledbyrightsevent') return 'canceled';
  if (s === 'rejected') return 'rejected';
  if (s === 'failed') return 'failed';
  if (s === 'expired') return 'expired';
  return 'unknown';
}

/** Một dòng lệnh STOP (orderCategory=STOP): trường điều kiện + trạng thái + diễn giải cho agent */
function stopOrderRowOf(row: Record<string, unknown>): StopOrderRow | null {
  const orderNo = str(row.id) ?? (num(row.id) !== null ? String(num(row.id)) : null);
  const code = str(row.symbol);
  if (!orderNo || !code) return null;
  const raw = str(row.orderStatus) ?? str(row.status) ?? null;
  const sw = stopStatusWord(raw);
  const stopPrice = numOf(row, 'stopPrice');
  const conditionOperator = str(row.conditionOperator) ?? null;
  const durationDateTime = str(row.durationDateTime) ?? null;
  const orderQty = numOf(row, 'quantity', 'qty', 'orderQty');
  const orderPrice = numOf(row, 'price', 'orderPrice');
  const error = str(row.error) || null;
  const priceText = stopPrice !== null ? `${stopPrice.toLocaleString('vi-VN')}đ` : '(?)';
  const cond = `kích hoạt khi giá thị trường ${conditionOperator === '<=' ? 'nhỏ hơn hoặc bằng' : conditionOperator === '>=' ? 'lớn hơn hoặc bằng' : conditionOperator ?? '(?)'} ${priceText}${durationDateTime ? ` — hiệu lực đến ${durationDateTime} (GTD)` : ''}`;
  let note: string;
  switch (sw) {
    case 'open':
      note = `đang chờ kích hoạt — ${cond}; chưa có lệnh thường nào được sinh`; break;
    case 'activated':
      note = `ĐÃ KÍCH HOẠT — ${cond}; DNSE đã sinh lệnh thường (NORMAL) gửi lên sàn — theo dõi lệnh đó qua orders/fills/order-status của mã (mã lệnh khác mã STOP này)`; break;
    case 'canceled':
      note = `đã hủy${raw && /rights/i.test(raw) ? ' (tự động do sự kiện quyền của mã)' : ''} — không còn hiệu lực`; break;
    case 'rejected':
      note = `bị từ chối khi tạo${error ? ` — mã lỗi sàn/DNSE: ${error}` : ''} — không còn hiệu lực`; break;
    case 'failed':
      note = 'KÍCH HOẠT THẤT BẠI — điều kiện đã xảy ra nhưng không tạo/gửi được lệnh thường (thường do sức mua/bán hoặc phiên) — kiểm tra sức mua/bán rồi đặt lệnh thủ công'; break;
    case 'expired':
      note = `hết hạn GTD mà chưa kích hoạt${durationDateTime ? ` (${durationDateTime})` : ''} — đặt lại với durationDateTime mới nếu còn nhu cầu`; break;
    default:
      note = `trạng thái ${raw ?? 'không rõ'} — ${cond}`;
  }
  return {
    orderNo,
    code,
    name: searchListing(code)?.name ?? null,
    side: sideOf(row.side),
    status: raw,
    statusWord: sw,
    orderQty,
    orderPrice,
    stopPrice,
    conditionOperator,
    durationDateTime,
    error,
    time: str(row.createdDate)?.slice(11, 19).replace(/:/g, '') ?? null,
    note,
    canCancel: sw === 'open',
  };
}

/** GET /api/orders/stop: sổ lệnh STOP có điều kiện hôm nay (orderCategory=STOP) */
export async function stopOrders(ctx: Ctx): Promise<StopOrderListResult> {
  const acc = await accountNo(ctx);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${acc}/orders`, query: { marketType: MARKET, orderCategory: 'STOP', pageIndex: '0', pageSize: '100' },
  });
  const orders = rows(r, 'orders').map(stopOrderRowOf).filter((o): o is StopOrderRow => o !== null);
  return { orders, truncated: orders.length >= 100 };
}

/** GET /api/orders/filled?date=: khớp theo ngày quá khứ qua orders/history */
export async function fillsOn(ctx: Ctx, date: string): Promise<FillsOnResult> {
  const acc = await accountNo(ctx);
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${acc}/orders/history`, query: { marketType: MARKET, from: iso, to: iso, pageIndex: '0', pageSize: '100' },
  });
  const fills: FillRow[] = rows(r, 'data', 'orders').map((row) => {
    const base = orderRowOf(row);
    if (!base) return null;
    return {
      orderNo: base.orderNo,
      fillNo: null,
      code: base.code,
      name: base.name,
      side: base.side,
      orderType: str(row.orderType),
      orderQty: base.orderQty,
      orderPrice: base.orderPrice,
      filledQty: base.filledQty,
      filledPrice: base.filledPrice,
      time: base.time,
      originalOrderNo: null,
      exchange: searchListing(base.code)?.exchange ?? null,
    } as FillRow;
  }).filter((f): f is FillRow => f !== null && (f.filledQty ?? 0) > 0);
  const amount = fills.reduce((s, f) => s + ((f.filledQty ?? 0) * (f.filledPrice ?? 0)), 0);
  const buyAmount = fills.filter((f) => f.side === 'buy').reduce((s, f) => s + ((f.filledQty ?? 0) * (f.filledPrice ?? 0)), 0);
  return { date, totals: { buyAmount: buyAmount || null, sellAmount: (amount - buyAmount) || null, amount: amount || null }, orders: fills, truncated: false, summary: summarizeFills(fills) };
}

/**
 * GET /api/orders/history: lịch sử lệnh theo khoảng ngày (mọi trạng thái).
 * q: from/to yyyyMMdd (public API). DNSE nhận ISO yyyy-mm-dd.
 */
export async function orderHistory(ctx: Ctx, q: { from?: string; to?: string }, today: string) {
  const acc = await accountNo(ctx);
  const iso = (yyyymmdd: string) => `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
  // Mặc định 30 ngày gần nhất
  const to = q.to ?? today;
  const from = q.from ?? (() => {
    const d = new Date(Date.now() + 7 * 3600_000 - 30 * 86400_000);
    return d.toISOString().slice(0, 10).replace(/-/g, '');
  })();
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${acc}/orders/history`,
    query: { marketType: MARKET, from: iso(from), to: iso(to), pageIndex: '0', pageSize: '200' },
  });
  const raw = rows(r, 'data', 'orders').map(orderRowOf).filter((o): o is OrderRow => o !== null);
  // Diễn giải trạng thái thô của DNSE (pendingNew/filled/rejected/expired…) thành statusWord chuẩn hóa
  // + đếm theo trạng thái để agent trả lời "khoảng này có mấy lệnh bị từ chối" không phải tự dò từng dòng
  const orders = raw.map((o) => ({ ...o, statusWord: statusWord(o.status) }));
  const byStatus: Record<string, number> = {};
  for (const o of orders) byStatus[o.statusWord!] = (byStatus[o.statusWord!] ?? 0) + 1;
  return { from, to, orders, summary: { total: orders.length, byStatus }, truncated: raw.length >= 200 };
}

// ── Chi tiết một lệnh ────────────────────────────────

/** Trạng thái một lệnh STOP theo id — tra trong sổ lệnh STOP (orderCategory=STOP), không dùng detail NORMAL */
export async function stopOrderStatus(ctx: Ctx, orderNo: string, code: string): Promise<OrderStatusResult> {
  const list = await stopOrders(ctx);
  const row = list.orders.find((o) => o.orderNo === orderNo);
  if (!row) {
    return { orderNo, code, status: 'notFound', orderQty: null, filledQty: null, remainingQty: null, filledPrice: null };
  }
  const open = row.statusWord === 'open';
  return {
    orderNo: row.orderNo,
    code: row.code,
    side: row.side as 'buy' | 'sell' | null,
    status: row.statusWord,
    brokerStatus: row.status,
    orderQty: row.orderQty,
    filledQty: open ? 0 : null,
    remainingQty: open ? row.orderQty : null,
    filledPrice: null,
    price: row.orderPrice,
    time: row.time,
    error: row.error ?? null,
    category: 'stop',
    stopPrice: row.stopPrice,
    conditionOperator: row.conditionOperator,
    durationDateTime: row.durationDateTime,
    note: row.note,
    canCancel: row.canCancel,
  };
}

/**
 * GET /api/orders/{orderNo}?code=[&category=stop]:
 * - category='stop': lệnh STOP có điều kiện (sổ riêng orderCategory=STOP)
 * - category='normal': chỉ lệnh thường
 * - undefined: thử lệnh thường trước; DNSE từ chối (4xx) thì thử sổ STOP — mã lệnh STOP không nằm ở sổ NORMAL,
 *   không được để agent tưởng notFound rồi đặt lại (trùng lệnh thật)
 */
export async function orderStatus(ctx: Ctx, orderNo: string, _code: string, category?: 'normal' | 'stop'): Promise<OrderStatusResult> {
  if (category === 'stop') return stopOrderStatus(ctx, orderNo, _code);
  const acc = await accountNo(ctx);
  let r: unknown;
  try {
    r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
      method: 'GET', path: `/accounts/${acc}/orders/${orderNo}`, query: { marketType: MARKET, orderCategory: 'NORMAL' },
    });
  } catch (e) {
    // Chỉ đổi thành notFound khi DNSE trả lời từ chối (4xx) — lỗi mạng/5xx phải ném ra ngoài như cũ
    if (e instanceof DnseError && e.answered && e.refused) {
      if (category === undefined) {
        try {
          const stop = await stopOrderStatus(ctx, orderNo, _code);
          if (stop.status !== 'notFound') return stop;
        } catch {
          // best-effort: sổ STOP lỗi thì vẫn trả notFound như cũ
        }
      }
      return { orderNo, code: _code, status: 'notFound', orderQty: null, filledQty: null, remainingQty: null, filledPrice: null };
    }
    throw e;
  }
  const row = asRow(r);
  const orderQty = numOf(row, 'quantity', 'qty', 'orderQty');
  const filledQty = numOf(row, 'fillQuantity', 'filledQuantity', 'filledQty', 'matchedQuantity');
  return {
    orderNo,
    code: str(row.symbol) ?? _code,
    side: sideOf(row.side) as 'buy' | 'sell' | null,
    status: statusWord(row.orderStatus ?? row.status),
    brokerStatus: str(row.orderStatus) ?? str(row.status),
    orderQty,
    filledQty,
    remainingQty: numOf(row, 'leaveQuantity') ?? (orderQty !== null && filledQty !== null ? orderQty - filledQty : null),
    filledPrice: numOf(row, 'averagePrice', 'avgPrice', 'filledPrice') || null,
    price: numOf(row, 'price') || null,
    time: hhmmssOf(str(row.createdDate) ?? str(row.createdTime) ?? str(row.time)),
    error: str(row.error) || null,
  };
}

/** ISO datetime hoặc chuỗi giờ → HHMMSS; null khi không parse được */
function hhmmssOf(v: string | null): string | null {
  if (!v) return null;
  const m = v.match(/T(\d{2}):(\d{2}):(\d{2})/) ?? v.match(/^(\d{2}):(\d{2}):(\d{2})/) ?? v.match(/^(\d{2})(\d{2})(\d{2})$/);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

// ── Khoản vay margin ─────────────────────────────────

/** Ngày hôm nay theo giờ VN (UTC+7), YYYY-MM-DD */
function todayVn(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86400_000);
}

/**
 * GET /api/loans: khoản vay margin của tiểu khoản.
 * Giá trị cốt lõi không phải liệt kê mà là CẢNH BÁO: sắp đáo hạn (≤7 ngày) và quá hạn —
 * lãi phạt quá hạn DNSE cao hơn nhiều lãi thường (spec ví dụ: 11.5% thường vs 18% quá hạn).
 */
export async function loans(ctx: Ctx): Promise<LoansResult> {
  const acc = await accountNo(ctx);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${acc}/loans`, query: { marketType: MARKET, pageSize: '100' },
  });
  const list = rows(r, 'loans', 'data', 'items');
  const today = todayVn();
  const out: LoanRow[] = [];
  for (const raw of list) {
    const row = asRow(raw);
    const dueDate = str(row.dueDate) ?? str(row.due_date) ?? null;
    const disbDate = str(row.disbursementDate) ?? str(row.disbursement_date) ?? null;
    const rate = numOf(row, 'interestRate', 'interest_rate');
    const overdueRate = numOf(row, 'overdueInterestRate', 'overdue_interest_rate');
    const daysToDue = dueDate ? daysBetween(today, dueDate) : null;
    out.push({
      code: str(row.symbol)?.toUpperCase() ?? null,
      principal: numOf(row, 'principal', 'initialPrincipal'),
      remainPrincipal: numOf(row, 'remainPrincipal', 'remain_principal', 'outstandingPrincipal'),
      remainInterest: numOf(row, 'remainInterest', 'remain_interest', 'accruedInterest'),
      interestRatePct: rate !== null ? rate * 100 : null,
      overdueInterestRatePct: overdueRate !== null ? overdueRate * 100 : null,
      disbursementDate: disbDate,
      dueDate,
      daysToDue,
      overdue: daysToDue !== null && daysToDue < 0,
    });
  }
  const sum = (f: (l: LoanRow) => number | null): number | null => {
    const vals = out.map(f).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((s, v) => s + v, 0) : null;
  };
  const warnings: string[] = [];
  for (const l of out) {
    const tag = l.code ?? 'không rõ mã';
    const money = l.remainPrincipal !== null ? `${Math.round(l.remainPrincipal).toLocaleString('vi-VN')}đ` : 'dư nợ không rõ';
    if (l.overdue) {
      warnings.push(`QUÁ HẠN: khoản vay ${tag} (${money}) đã quá đáo hạn ${Math.abs(l.daysToDue!)} ngày — đang chịu lãi phạt${l.overdueInterestRatePct !== null ? ` ${l.overdueInterestRatePct}%/năm` : ''}, DNSE có thể force sell bất cứ lúc nào. Phải xử lý ngay.`);
    } else if (l.daysToDue !== null && l.daysToDue <= 7) {
      warnings.push(`sắp đáo hạn: khoản vay ${tag} (${money}) đáo hạn sau ${l.daysToDue} ngày (${l.dueDate}) — chuẩn bị tiền trả hoặc bán bớt, quá hạn sẽ chịu lãi phạt${l.overdueInterestRatePct !== null ? ` ${l.overdueInterestRatePct}%/năm` : ''}`);
    }
  }
  return {
    loans: out,
    totalRemainPrincipal: sum((l) => l.remainPrincipal),
    totalRemainInterest: sum((l) => l.remainInterest),
    warnings,
    note: out.length === 0
      ? 'không có khoản vay margin nào — tài khoản đang dùng tiền mặt thuần'
      : `${out.length} khoản vay margin — lãi suất danh nghĩa tính theo năm, đáo hạn không trả sẽ chuyển lãi phạt quá hạn và có thể bị force sell`,
  };
}

const CA_TYPE_LABELS: Record<string, string> = {
  cashDividend: 'cổ tức tiền mặt',
  stockDividend: 'cổ tức cổ phiếu',
  stockBonus: 'cổ phiếu thưởng',
  rightsOffering: 'quyền mua phát hành thêm',
};

/**
 * GET /api/rights: sự kiện quyền của tiểu khoản — cổ tức tiền/cổ phiếu, cổ phiếu thưởng, quyền mua.
 * Giá trị cốt lõi: (1) quyền mua phát hành thêm pending mà CHƯA đăng ký hết là rủi ro mất tiền thật —
 * quyền không thực hiện sẽ hết giá trị sau hạn; (2) cổ phiếu thưởng/cổ tức chờ về giải thích chênh lệch
 * số lượng trong positions (số chờ về không bán được); (3) tiền cổ tức sắp về là tiền mặt tương lai.
 */
export async function corporateActions(ctx: Ctx): Promise<CorporateActionsResult> {
  const acc = await accountNo(ctx);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET', path: `/accounts/${acc}/corporate-action-history`, query: { pageSize: '100' },
  });
  // data của endpoint này là OBJECT phân loại theo 4 loại quyền, không phải mảng như các endpoint khác
  const root = asRow(r);
  const data = asRow(root.data);
  const events: CorporateActionEvent[] = [];
  for (const [type, typeLabel] of Object.entries(CA_TYPE_LABELS)) {
    const list = data[type];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const row = asRow(raw);
      events.push({
        type,
        typeLabel,
        symbol: str(row.symbol)?.toUpperCase() ?? null,
        status: str(row.caStatus) ?? str(row.status) ?? null,
        recordDate: str(row.recordDate) ?? null,
        processDate: str(row.processDate) ?? null,
        holdingQuantity: numOf(row, 'holdingQuantity', 'holding_quantity'),
        dividendPerShare: numOf(row, 'dividendValue', 'dividend_value'),
        grossAmount: numOf(row, 'grossAmount', 'gross_amount'),
        taxAmount: numOf(row, 'taxAmount', 'tax_amount'),
        netAmount: numOf(row, 'netAmount', 'net_amount'),
        ratio: str(row.ratio) ?? null,
        receivedQuantity: numOf(row, 'receivedQuantity', 'received_quantity'),
        rightPrice: numOf(row, 'rightPrice', 'right_price'),
        rightsQuantity: numOf(row, 'rightsQuantity', 'rights_quantity'),
        registeredQuantity: numOf(row, 'registeredQuantity', 'registered_quantity'),
      });
    }
  }
  // pending trước, rồi theo ngày phân phối gần nhất
  events.sort((a, b) => {
    const pa = a.status === 'pending' ? 0 : 1;
    const pb = b.status === 'pending' ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return (a.processDate ?? '9999').localeCompare(b.processDate ?? '9999');
  });
  const warnings: string[] = [];
  const money = (v: number) => `${Math.round(v).toLocaleString('vi-VN')}đ`;
  for (const e of events) {
    if (e.status !== 'pending') continue;
    const tag = e.symbol ?? 'không rõ mã';
    if (e.type === 'rightsOffering') {
      const unregistered = e.rightsQuantity !== null && e.registeredQuantity !== null
        ? e.rightsQuantity - e.registeredQuantity : null;
      if (unregistered === null || unregistered > 0) {
        const cost = e.rightPrice !== null && e.rightsQuantity !== null ? ` — giá mua ${money(e.rightPrice)}/cổ` : '';
        warnings.push(`QUYỀN MUA chưa thực hiện: ${tag} tỷ lệ ${e.ratio ?? '?'}${cost}${unregistered !== null ? ` — còn ${unregistered} quyền chưa đăng ký` : ''}. Quyền mua không đăng ký hoặc bán lại trước hạn sẽ MẤT GIÁ TRỊ — phải quyết định thực hiện hay bán quyền, tuyệt đối không bỏ quên.`);
      }
    } else if (e.type === 'cashDividend') {
      const amt = e.netAmount !== null ? money(e.netAmount) : 'số tiền chưa rõ';
      warnings.push(`cổ tức tiền chờ về: ${tag} thực nhận ${amt} dự kiến ngày ${e.processDate ?? 'chưa rõ'} — tiền mặt tương lai, không cần hành động`);
    } else {
      const qty = e.receivedQuantity !== null ? `${e.receivedQuantity} cổ` : 'số lượng chưa rõ';
      warnings.push(`${e.typeLabel} chờ về: ${tag} ${qty} (tỷ lệ ${e.ratio ?? '?'}) dự kiến ${e.processDate ?? 'chưa rõ'} — giải thích phần số lượng chờ về trong positions, chờ về xong mới bán được`);
    }
  }
  const pendingCount = events.filter((e) => e.status === 'pending').length;
  return {
    events,
    pendingCount,
    warnings,
    note: events.length === 0
      ? 'không có sự kiện quyền nào trong lịch sử tiểu khoản'
      : `${events.length} sự kiện quyền (${pendingCount} đang pending) — tiền/cổ trong sự kiện quyền tính đồng nguyên, khác giá chứng khoán vốn tính nghìn đồng`,
  };
}
