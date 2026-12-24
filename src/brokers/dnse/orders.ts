/**
 * Lệnh DNSE: mua/bán (session của beginOrder) và sửa/hủy (PreparedOrder của amendOrder).
 * DNSE không có giao dịch mô phỏng cho retail — mọi lệnh đều là lệnh THẬT.
 * Xem trước/chống trùng/ghi log/gửi đúng một lần do src/orders.ts đảm nhiệm; file này dựng body,
 * gửi một lần và kiểm tra khớp. Lệnh cần trading token (OTP 8 giờ) — thiếu thì "chưa gửi" với hướng dẫn rõ.
 * Khác biệt TTCK Việt Nam xử lý ở đây:
 * - orderType theo spec DNSE: LO (limit), MTL (market), ATO, ATC. HOSE/HNX hỗ trợ; UPCOM chỉ LO.
 * - Giá phải trong biên trần/sàn (kiểm tra trước bằng secdef — tiết kiệm một vòng lỗi cho agent).
 * - UPCOM chỉ LO; lô lẻ (không chẵn 100) chỉ khớp LO phiên liên tục — chặn trước bằng danh mục nhúng.
 * - loanPackageId bắt buộc: tự chọn gói tiền mặt, user có thể ghi đè bằng loanPackageId trong body.
 * - Lệnh STOP có điều kiện (orderCategory=STOP): khi giá chạm stopPrice theo conditionOperator (<=/>=),
 *   DNSE tự sinh lệnh NORMAL (LO hoặc MTL) với quantity/price/loanPackageId đã đặt trước.
 *   Thời hạn GTD (durationDateTime) bắt buộc — quá hạn mà chưa kích hoạt thì expired.
 */

import { InputError, isPrice, parseConfirm, type AmendAction, type OrderInput } from '../../input.ts';
import type { OrderSession } from '../ops.ts';
import type { PreparedOrder } from '../../orders.ts';
import { loanPackages, orderStatus, pickCashPackage, sideOf, stopOrders, type LoanPackage } from './account.ts';
import { searchListing } from './listing.ts';
import { DnseError } from './errors.ts';
import { asRow, liveSession, numOf, stockChart, str, tradingRestrictions, type MarketCtx as Ctx, vnd } from './market.ts';

const MARKET = 'STOCK';

/** Loại lệnh public API -> orderType DNSE. ngoài bảng này thì route đã chặn, đây là lớp phòng thứ hai.
 *  Spec DNSE: LO giới hạn; MOK/MAK/MTL thị trường; ATO/ATC phiên định kỳ; PLO sau giờ.
 *  market (public) -> MTL (khớp phần có ngay, phần còn lại chuyển thành LO ở giá khớp cuối —
 *  gần nhất với kỳ vọng "lệnh thị trường"; MP của HOSE không nằm trong tài liệu DNSE). */
const ORDER_TYPES: Readonly<Record<string, string>> = { limit: 'LO', market: 'MTL', ato: 'ATO', atc: 'ATC' };

const REAL = 'DNSE không có tài khoản mô phỏng cho API này — mọi lệnh đều là lệnh thật bằng tiền thật.';
const CONFIRM = 'Hỏi user xác nhận nội dung này, rồi gửi lại y nguyên kèm "confirm": true là lệnh được tiếp nhận.';
const AMEND_UNKNOWN_MSG = 'Không nhận được trả lời của DNSE nên không rõ hủy/sửa đã được tiếp nhận chưa. '
  + 'ĐỪNG gửi lại — kiểm tra trạng thái lệnh gốc bằng order-status trước rồi hỏi user.';

/** Thời gian kiểm tra khớp (dnse/index.ts quyết định) */
export interface DnseFillTiming {
  waitsMs: readonly number[];
  secondMs: number;
  pollMs: number;
  budgetMs: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ended = (s: { status: string; remainingQty: number | null }) =>
  s.status === 'filled' || s.status === 'rejected' || s.status === 'canceled' || (s.status === 'partial' && s.remainingQty === 0);

/** Biên giá trong ngày của mã (secdef, đơn vị đồng). Lỗi secdef thì bỏ qua kiểm tra — DNSE vẫn kiểm cuối */
async function priceBand(ctx: Ctx, symbol: string): Promise<{ ceiling: number | null; floor: number | null; reference: number | null; restrictions: string[] }> {
  try {
    const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: `/price/${symbol}/secdef`, query: { boardId: 'G1' } });
    const row = asRow(Array.isArray(r) ? r[0] : r);
    return {
      ceiling: vnd(numOf(row, 'ceilingPrice', 'ceiling')),
      floor: vnd(numOf(row, 'floorPrice', 'floor')),
      reference: vnd(numOf(row, 'basicPrice', 'referencePrice', 'reference')),
      restrictions: tradingRestrictions({
        status: str(row.securityStatus),
        adminStatus: str(row.symbolAdminStatusCode),
        methodStatus: str(row.symbolTradingMethodStatusCode),
        sanctionStatus: str(row.symbolTradingSanctionStatusCode),
        finalTradeDate: str(row.finalTradeDate),
      }, symbol),
    };
  } catch {
    return { ceiling: null, floor: null, reference: null, restrictions: [] };
  }
}

/**
 * Bước giá theo sàn (quy định HOSE/HNX/UPCOM):
 * - HOSE: < 10.000đ bước 10đ; 10.000–49.950đ bước 50đ; từ 50.000đ bước 100đ
 * - HNX, UPCOM: bước 100đ cho mọi giá
 * Mã không có trong danh mục nhúng (chứng quyền, mã mới) thì bỏ qua — DNSE kiểm cuối.
 */
export function tickStep(exchange: string, price: number): number {
  if (exchange === 'HOSE') {
    if (price < 10_000) return 10;
    if (price < 50_000) return 50;
    return 100;
  }
  return 100;
}

/**
 * Chứng quyền có bảo đảm (covered warrant): C + mã cơ sở 3 ký tự + 4 chữ số (CHPG2501…).
 * Chứng quyền niêm yết trên HOSE, bước giá 10đ cho mọi mức giá (không theo 3 vùng của cổ phiếu),
 * và không nằm trong danh mục cổ phiếu nhúng nên phải nhận diện bằng hình thức mã.
 */
export const COVERED_WARRANT_RE = /^C[A-Z]{3}\d{4}$/;

export function isCoveredWarrant(code: string): boolean {
  return COVERED_WARRANT_RE.test(code);
}

/** Thông điệp lỗi bước giá — null khi hợp lệ hoặc không biết sàn */
export function tickViolation(code: string, price: number): string | null {
  const listed = searchListing(code);
  // Chứng quyền: HOSE, bước 10đ phẳng. Mã lạ khác thì bỏ qua — DNSE kiểm cuối
  const step = isCoveredWarrant(code) ? 10 : listed ? tickStep(listed.exchange, price) : null;
  if (step === null) return null;
  if (price % step === 0) return null;
  const lo = Math.floor(price / step) * step;
  const hi = lo + step;
  const exchange = isCoveredWarrant(code) ? 'HOSE (chứng quyền)' : listed!.exchange;
  return `Giá ${price.toLocaleString('vi-VN')}đ không chẵn bước giá ${step}đ của sàn ${exchange} — giá hợp lệ gần nhất: ${lo.toLocaleString('vi-VN')}đ hoặc ${hi.toLocaleString('vi-VN')}đ. Không gửi lệnh.`;
}

/**
 * Quy tắc loại lệnh theo sàn và khối lượng (quy định giao dịch HOSE/HNX/UPCOM):
 * - UPCOM chỉ khớp lệnh LO — không có MP/MTL/ATO/ATC.
 * - Khối lượng không chẵn lô 100 (lô lẻ) chỉ khớp LO trong phiên liên tục — MP/ATO/ATC bắt buộc chẵn lô.
 * Mã không có trong danh mục nhúng thì bỏ qua phần sàn — DNSE kiểm cuối.
 * Trả thông điệp lỗi, null khi hợp lệ.
 */
export function orderTypeViolation(code: string, type: string, qty: number): string | null {
  const listed = searchListing(code);
  // Lệnh STOP sinh lệnh thường bên trong: stop -> thị giá (MTL), stop-limit -> giới hạn (LO) — cùng quy tắc sàn/lô
  const rule = type === 'stop' ? 'market' : type === 'stop-limit' ? 'limit' : type;
  const isStop = rule !== type;
  if (listed && listed.exchange === 'UPCOM' && rule !== 'limit') {
    return `${code} thuộc sàn UPCOM — UPCOM chỉ khớp lệnh giới hạn (LO), không có lệnh thị giá/ATO/ATC. ${isStop ? 'Dùng "type": "stop-limit" kèm price thay cho "stop"' : 'Đặt lại với "type": "limit" kèm price'}. Không gửi lệnh.`;
  }
  if (qty % 100 !== 0 && rule !== 'limit') {
    return `Khối lượng ${qty} cp không chẵn lô 100 — lô lẻ chỉ khớp bằng lệnh giới hạn (LO) trong phiên liên tục. ${isStop ? 'Dùng "type": "stop-limit" kèm price thay cho "stop"' : 'Đặt lại với "type": "limit" kèm price'}, hoặc làm tròn khối lượng về bội số 100. Không gửi lệnh.`;
  }
  return null;
}

/** Gói vay cho lệnh: cache theo user+mã trong phiên (gói ít khi đổi). Cho phép body ghi đè */
export interface LoanCacheEntry {
  /** id gói tiền mặt được chọn — null khi không lấy được */
  id: number | null;
  /** toàn bộ gói vay của mã — phí thật/tỷ lệ margin nằm ở đây */
  packages: LoanPackage[] | null;
}

/** Tải + cache gói vay theo user+mã. Lỗi mạng cache cả null — cùng ngữ nghĩa picker cũ: để DNSE báo lỗi khi đặt */
async function loadLoanPackages(ctx: Ctx, cache: Map<string, LoanCacheEntry>, symbol: string): Promise<LoanCacheEntry> {
  const key = `${ctx.user.id}\n${symbol}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let entry: LoanCacheEntry = { id: null, packages: null };
  try {
    const acc = await ctx.client.accountNo(ctx.user.id, ctx.creds);
    const packages = await loanPackages(ctx, acc, symbol);
    entry = { id: pickCashPackage(packages), packages };
  } catch {
    // giữ null — để DNSE báo lỗi khi đặt, thông điệp rõ hơn là đoán
  }
  cache.set(key, entry);
  return entry;
}

export function makeLoanPackagePicker(ctx: Ctx, cache: Map<string, LoanCacheEntry>) {
  return async (_ctx: Ctx, symbol: string): Promise<number | null> => {
    return (await loadLoanPackages(ctx, cache, symbol)).id;
  };
}

/** Liệt kê gói vay — dùng chung cache với picker nên validate không gọi DNSE thêm lần nào */
export function makeLoanPackageLister(ctx: Ctx, cache: Map<string, LoanCacheEntry>) {
  return async (symbol: string): Promise<LoanPackage[] | null> => {
    return (await loadLoanPackages(ctx, cache, symbol)).packages;
  };
}

/**
 * Kiểm tra lệnh sớm cho bước xem trước (Ops.validateOrder): quy tắc sàn/lô, bước giá, biên trần/sàn.
 * Trả biên đọc được từ secdef để xem trước hiển thị; secdef lỗi thì null — không chặn xem trước vì lỗi mạng.
 */
/**
 * Sức mua/bán tối đa theo ppse của DNSE (qmaxBuy/qmaxSell — đã trừ lệnh treo, T+2, margin theo gói vay).
 * best-effort: lỗi mạng/gói vay thì null — không chặn xem trước, DNSE kiểm cuối khi đặt.
 * Lệnh không giá: mua kiểm ở giá trần (worst case — DNSE cũng phong tỏa sức mua theo trần cho lệnh thị giá).
 */
async function ppseOf(ctx: Ctx, loanPicker: (ctx: Ctx, symbol: string) => Promise<number | null>, symbol: string, price: number): Promise<{ qmaxBuy: number | null; qmaxSell: number | null; ppBuy: number | null } | null> {
  try {
    const acc = await ctx.client.accountNo(ctx.user.id, ctx.creds);
    const loanPackageId = await loanPicker(ctx, symbol);
    if (loanPackageId === null) return null;
    const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
      method: 'GET', path: `/accounts/${acc}/ppse`,
      query: { marketType: MARKET, symbol, price: String(price), loanPackageId: String(loanPackageId) },
    });
    const row = asRow(r);
    return { qmaxBuy: numOf(row, 'qmaxBuy', 'qMaxBuy'), qmaxSell: numOf(row, 'qmaxSell', 'qMaxSell'), ppBuy: numOf(row, 'pp0Buy', 'ppBuy', 'purchasingPower') };
  } catch {
    return null;
  }
}

export async function validateDnseOrder(
  ctx: Ctx, side: 'buy' | 'sell', order: OrderInput, loanPicker: (ctx: Ctx, symbol: string) => Promise<number | null>,
  loanLister?: (symbol: string) => Promise<LoanPackage[] | null>,
): Promise<{ ceiling: number | null; floor: number | null; reference: number | null; ppBuy?: number | null; qmaxBuy?: number | null; avgDailyValue?: number | null; lastClose?: number | null; buyingFeeRate?: number | null; sellingFeeRate?: number | null; restrictions?: string[] } | null> {
  const typeErr = orderTypeViolation(order.code, order.type, order.qty);
  if (typeErr) throw new InputError(typeErr);
  if (order.stop && Date.parse(order.stop.durationDateTime) <= Date.now()) {
    throw new InputError('durationDateTime của lệnh STOP đã qua — chọn thời điểm hết hiệu lực ở tương lai. Không gửi lệnh.');
  }

  // Chart thanh khoản không phụ thuộc band/ppse — bắn ngay từ đầu, song song với chuỗi validation chính.
  // Validate chạy cả ở preview lẫn confirm nên latency của nó là latency UX của agent.
  const chartPromise = stockChart(ctx, order.code, { period: 'day', unit: null, count: 25, date: null })
    .catch(() => null);

  // MP chỉ hợp lệ trong khớp liên tục — sàn từ chối MP trong phiên định kỳ ATO/ATC.
  // Chặn CHỈ KHI sàn tự xác nhận qua trading-session live (10=ATO, 30=ATC) — không đoán
  // theo đồng hồ server (nghỉ lễ, lệch giờ). Tra phiên lỗi → bỏ qua: DNSE tự từ chối MP
  // sai phiên với lỗi của họ, còn ta tránh chặn oan lệnh đúng.
  if (order.type === 'market') {
    let live: Awaited<ReturnType<typeof liveSession>> = null;
    try {
      live = await liveSession(ctx);
    } catch {
      live = null;
    }
    const phase = live?.sessionId === '10' ? 'ATO' : live?.sessionId === '30' ? 'ATC' : null;
    if (phase !== null) {
      throw new InputError(`Lệnh MP không được chấp nhận trong phiên khớp định kỳ ${phase} — sàn chỉ nhận lệnh ${phase} và LO trong khung này. Đặt LO (hoặc lệnh ${phase}) thay thế, hoặc chờ phiên khớp liên tục. Không gửi lệnh.`);
    }
  }
  let band: { ceiling: number | null; floor: number | null; reference: number | null; restrictions?: string[] } | null = null;
  if ((order.type === 'limit' || order.type === 'stop-limit') && isPrice(order.price)) {
    band = await priceBand(ctx, order.code);
    if (band.ceiling !== null && band.floor !== null && (order.price! > band.ceiling || order.price! < band.floor)) {
      throw new InputError(`Giá ${order.price}đ ngoài biên dao động hôm nay của ${order.code} (sàn ${band.floor}đ – trần ${band.ceiling}đ). Không gửi lệnh.`);
    }
    const tickErr = tickViolation(order.code, order.price!);
    if (tickErr) throw new InputError(tickErr);
  } else {
    // Lệnh không giá vẫn tra biên cho agent tham khảo (best-effort)
    const raw = await priceBand(ctx, order.code);
    if (raw.ceiling !== null || raw.floor !== null) band = raw;
  }

  // Kiểm sức mua/bán bằng ppse của DNSE (best-effort): mua ở giá lệnh hoặc giá trần (lệnh không giá), bán thì qmaxSell
  let ppBuy: number | null = null;
  let qmaxBuy: number | null = null;
  const checkPrice = order.price ?? band?.ceiling ?? band?.reference ?? null;
  if (checkPrice !== null) {
    const pp = await ppseOf(ctx, loanPicker, order.code, checkPrice);
    if (pp !== null) {
      ppBuy = pp.ppBuy;
      qmaxBuy = pp.qmaxBuy;
      if (side === 'sell' && pp.qmaxSell !== null && order.qty > pp.qmaxSell) {
        throw new InputError(`Bán ${order.qty} cp ${order.code} nhưng chỉ bán được tối đa ${pp.qmaxSell} cp — phần còn lại đang chờ về (T+2) hoặc đã treo ở lệnh bán khác. Giảm qty xuống tối đa ${pp.qmaxSell}. Không gửi lệnh.`);
      }
      if (side === 'buy' && pp.qmaxBuy !== null && order.qty > pp.qmaxBuy) {
        const atPrice = order.price ?? band?.ceiling;
        throw new InputError(`Mua ${order.qty} cp ${order.code} vượt sức mua: tối đa ${pp.qmaxBuy} cp ở giá ${atPrice?.toLocaleString('vi-VN')}đ${pp.ppBuy !== null ? ` (sức mua ~${pp.ppBuy.toLocaleString('vi-VN')}đ)` : ''}. Giảm qty hoặc nạp thêm tiền. Không gửi lệnh.`);
      }
    }
  }
  // Thanh khoản trung bình 20 phiên (đồng/ngày) — best-effort: preview cần để cảnh báo tác động giá
  // khi lệnh chiếm tỷ trọng lớn trong thanh khoản ngày của mã (nhất là small-cap VN)
  let avgDailyValue: number | null = null;
  let lastClose: number | null = null;
  const chart = await chartPromise;
  if (chart !== null) {
    const rows = (chart.rows as Array<{ close: number | null; volume: number | null }>).filter((r) => typeof r.close === 'number' && typeof r.volume === 'number');
    const values = rows.slice(-20).map((r) => (r.close ?? 0) * (r.volume ?? 0)).filter((v) => v > 0);
    if (values.length >= 5) avgDailyValue = values.reduce((s, v) => s + v, 0) / values.length;
    // Nến cuối chuỗi là proxy giá thị trường gần nhất — preview cảnh báo giá đặt xa thị trường (typo kiểu thiếu/thừa một chữ số)
    if (rows.length > 0) lastClose = rows[rows.length - 1].close ?? null;
  }
  // Phí giao dịch THẬT của tài khoản theo gói tiền mặt mặc định (brokerFirmBuying/SellingFeeRate).
  // Cache hit gần như chắc chắn vì ppseOf/loanPicker đã load gói vay trong chính validation này —
  // không tốn thêm request DNSE. Lệnh override loanPackageId có thể theo gói khác — preview ghi chú điều đó.
  let buyingFeeRate: number | null = null;
  let sellingFeeRate: number | null = null;
  if (loanLister) {
    try {
      const packages = await loanLister(order.code);
      if (packages !== null && packages.length > 0) {
        const cashId = pickCashPackage(packages);
        const cash = packages.find((pkg) => pkg.id === cashId) ?? null;
        buyingFeeRate = cash?.buyingFeeRate ?? null;
        sellingFeeRate = cash?.sellingFeeRate ?? null;
      }
    } catch {
      // best-effort — thiếu phí thật thì preview rơi về con số ước tính như trước
    }
  }
  return band !== null || ppBuy !== null || avgDailyValue !== null || buyingFeeRate !== null
    ? { ceiling: band?.ceiling ?? null, floor: band?.floor ?? null, reference: band?.reference ?? null, ppBuy, qmaxBuy, avgDailyValue, lastClose, buyingFeeRate, sellingFeeRate, restrictions: band?.restrictions ?? [] }
    : null;
}

// ── Mua/bán ──────────────────────────────────────────

/**
 * Session mua/bán. Body dựng một lần ở đây. send POST đúng một lần (POST /accounts/orders?marketType=STOCK,
 * accountNo nằm trong body — theo spec DNSE). fill chỉ GET lại trạng thái. close không việc gì.
 */
export function beginOrder(ctx: Ctx, side: 'buy' | 'sell', order: OrderInput, timing: DnseFillTiming, loanPicker: (ctx: Ctx, symbol: string) => Promise<number | null>): Promise<OrderSession> {
  return (async (): Promise<OrderSession> => {
    const isStopType = order.type === 'stop' || order.type === 'stop-limit';
    // Lệnh STOP sinh lệnh thường bên trong: stop -> MTL (thị giá), stop-limit -> LO (giới hạn có price)
    const orderType = isStopType
      ? (order.type === 'stop' ? 'MTL' : 'LO')
      : Object.hasOwn(ORDER_TYPES, order.type) ? ORDER_TYPES[order.type] : null;
    if (orderType === null) {
      throw new InputError('Loại lệnh DNSE hỗ trợ: limit (LO), market (MTL), ato, atc, stop, stop-limit.');
    }
    const typeErr = orderTypeViolation(order.code, order.type, order.qty);
    if (typeErr) throw new InputError(typeErr);
    if (isStopType) {
      if (!order.stop) throw new InputError('Lệnh STOP cần stopPrice, conditionOperator và durationDateTime.');
      if (Date.parse(order.stop.durationDateTime) <= Date.now()) {
        throw new InputError('durationDateTime của lệnh STOP đã qua — chọn thời điểm hết hiệu lực ở tương lai. Không gửi lệnh.');
      }
    }
    // Kiểm biên giá trước cho thông điệp rõ ràng (LO có giá; MTL/ATO/ATC không cần)
    if (orderType === 'LO') {
      if (!isPrice(order.price)) throw new InputError('Lệnh LO cần price là số nguyên đồng (ví dụ 27500).');
      const band = await priceBand(ctx, order.code);
      if (band.ceiling !== null && band.floor !== null && (order.price! > band.ceiling || order.price! < band.floor)) {
        throw new InputError(`Giá ${order.price}đ ngoài biên dao động hôm nay của ${order.code} (sàn ${band.floor}đ – trần ${band.ceiling}đ). Không gửi lệnh.`);
      }
      const tickErr = tickViolation(order.code, order.price!);
      if (tickErr) throw new InputError(tickErr);
    }
    if (order.qty < 1) throw new InputError('qty phải là số nguyên dương (lô chẵn 100; lô lẻ vẫn khớp phiên liên tục).');

    const acc = await ctx.client.accountNo(ctx.user.id, ctx.creds);
    const override = (order as unknown as Record<string, unknown>).loanPackageId;
    const loanPackageId = typeof override === 'number' && Number.isInteger(override) ? override : await loanPicker(ctx, order.code);
    if (loanPackageId === null) {
      throw new InputError(`Không lấy được gói vay (loanPackageId) cho ${order.code}. Kiểm tra tiểu khoản có quyền giao dịch không. Không gửi lệnh.`);
    }

    // Body theo spec DNSE:
    // - NORMAL: không accountNo (nằm trong path), không price với lệnh không giá
    // - STOP: thêm stopPrice, conditionOperator ('>=' | '<='), durationType 'GTD' + durationDateTime ISO 8601;
    //   price bắt buộc (LO > 0; MTL truyền 0) — trường của lệnh STOP và của lệnh NORMAL sinh ra nằm chung một body
    const sideCode = side === 'buy' ? 'NB' : 'NS';
    const body: Record<string, unknown> = isStopType
      ? {
        symbol: order.code,
        side: sideCode,
        orderType,
        price: orderType === 'LO' ? order.price : 0,
        quantity: order.qty,
        loanPackageId,
        stopPrice: order.stop!.stopPrice,
        conditionOperator: order.stop!.conditionOperator,
        durationType: 'GTD',
        durationDateTime: order.stop!.durationDateTime,
      }
      : {
        symbol: order.code,
        side: sideCode,
        orderType,
        quantity: order.qty,
        loanPackageId,
        ...(orderType === 'LO' ? { price: order.price } : {}),
      };

    return {
      send: async () => {
        const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
          method: 'POST', path: `/accounts/${acc}/orders`, query: { marketType: MARKET, orderCategory: isStopType ? 'STOP' : 'NORMAL' }, body, trading: true, order: true,
        });
        const row = asRow(r);
        const id = row.id;
        const orderNo = typeof id === 'string' ? id : typeof id === 'number' ? String(id) : null;
        if (orderNo === null || orderNo === '') {
          // DNSE tiếp nhận nhưng không đọc được id — không được gửi lại
          throw new DnseError('DNSE tiếp nhận lệnh nhưng không đọc được mã lệnh trong trả lời. KHÔNG gửi lại — kiểm tra orders trước.', { answered: true, refused: false });
        }
        return {
          orderNo,
          message: isStopType ? 'DNSE đã tiếp nhận lệnh STOP — đang chờ điều kiện kích hoạt.' : 'DNSE đã tiếp nhận lệnh.',
        };
      },
      fill: async (orderNo, arrivedAt) => {
        if (isStopType) {
          // Lệnh STOP không khớp ngay — chờ giá chạm stopPrice. Không poll orderStatus NORMAL (mã lệnh STOP thuộc orderCategory STOP).
          return {
            status: 'open',
            filledQty: 0,
            remainingQty: order.qty,
            filledPrice: null,
            source: 'stop',
            brokerStatus: 'new',
            note: 'lệnh STOP đã tiếp nhận, đang chờ điều kiện kích hoạt — lệnh thường (NORMAL) chỉ được sinh khi giá thị trường thoả điều kiện',
          };
        }
        if (orderNo === null) return { status: 'unknown', error: 'Không có mã lệnh để kiểm tra khớp.' };
        const end = arrivedAt + timing.budgetMs + timing.pollMs;
        let last: Awaited<ReturnType<typeof orderStatus>> | null = null;
        const look = async (): Promise<boolean> => {
          let timer: NodeJS.Timeout | undefined;
          const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), Math.max(0, end - Date.now()));
          });
          const s = await Promise.race([orderStatus(ctx, orderNo, order.code), late]).finally(() => clearTimeout(timer));
          if (s === null) return false;
          last = s;
          return !ended(s);
        };
        if (order.waitSec === 0) {
          for (const ms of timing.waitsMs) {
            await sleep(ms);
            if (!(await look())) break;
          }
        } else {
          const deadline = Math.min(Date.now() + order.waitSec * timing.secondMs, arrivedAt + timing.budgetMs);
          let wait = Math.min(timing.pollMs, Math.max(0, deadline - Date.now()));
          for (;;) {
            await sleep(wait);
            if (!(await look()) || Date.now() + timing.pollMs > deadline) break;
            wait = timing.pollMs;
          }
        }
        if (last === null) return { status: 'unknown', error: 'Chưa kiểm tra được khớp trong thời gian yêu cầu. Lệnh đã tiếp nhận — dùng order-status kiểm tra lại.' };
        const { status, filledQty, remainingQty, filledPrice, brokerStatus, error } = last;
        // error là mã lỗi sàn trả khi từ chối lệnh — lý do duy nhất trả lời được "tại sao bị reject",
        // bắt buộc mang theo đúng lúc này chứ không bắt agent tự tra lại
        return { status, filledQty, remainingQty, filledPrice, source: 'poll', brokerStatus, ...(error ? { error } : {}) };
      },
      close: () => {},
    };
  })();
}

// ── Hủy/sửa ──────────────────────────────────────────

/**
 * Đọc body hủy/sửa (orderNo + mã; sửa cần qty/price mới) rồi tra lệnh gốc để mô tả.
 * Chặn trước khi gửi (400): lệnh không tồn tại, lệnh đã kết thúc.
 * DNSE: hủy = DELETE /accounts/{acc}/orders/{id}; sửa = PUT cùng path với {price, quantity}.
 * Lưu ý DNSE: sửa lệnh cơ sở = hủy lệnh cũ + đặt lệnh mới (sửa được cả giá lẫn khối lượng).
 */
export async function amendOrder(ctx: Ctx, action: AmendAction, raw: unknown, loanPicker?: (ctx: Ctx, symbol: string) => Promise<number | null>): Promise<PreparedOrder> {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const orderNo = String(b.orderNo ?? '').trim();
  if (!/^\d{1,20}$/.test(orderNo)) throw new InputError('orderNo là mã lệnh số mà DNSE trả về khi đặt (trường id).');
  const code = String(b.code ?? '').trim().toUpperCase();
  if (!code) throw new InputError('code là mã chứng khoán của lệnh gốc (ví dụ HPG).');
  // category: mặc định NORMAL; 'stop' là lệnh STOP có điều kiện (sổ riêng, chỉ hủy được khi đang chờ kích hoạt)
  const category = b.category;
  if (category !== undefined && category !== null && category !== 'normal' && category !== 'stop') {
    throw new InputError("category phải là 'normal' (mặc định) hoặc 'stop'.");
  }
  if (category === 'stop' && action === 'modify') {
    throw new InputError('DNSE không hỗ trợ sửa lệnh STOP — hủy lệnh STOP rồi đặt lại với điều kiện mới. Chưa gửi gì.');
  }
  let qty = 0;
  let price: number | null = null;
  if (action === 'modify') {
    if (typeof b.qty !== 'number' || !Number.isInteger(b.qty) || b.qty < 1) {
      throw new InputError('Sửa lệnh (modify) cần qty — khối lượng mới sau sửa, số nguyên dương.');
    }
    if (!isPrice(b.price)) throw new InputError('Sửa lệnh (modify) cần price — giá mới, số nguyên đồng (ví dụ 27500).');
    qty = b.qty;
    price = b.price as number;
  } else {
    const q = b.qty ?? 0;
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 0) throw new InputError('qty là số nguyên >= 0 (0 hoặc bỏ trống = toàn bộ khối lượng còn lại).');
    if (b.price !== undefined && b.price !== null) throw new InputError('Hủy lệnh (cancel) không dùng price.');
    qty = q;
  }
  parseConfirm(b.confirm);

  if (category === 'stop') {
    if (qty > 0) throw new InputError('Hủy lệnh STOP là hủy toàn bộ lệnh — bỏ qty hoặc để 0. Chưa gửi gì.');
    const list = await stopOrders(ctx);
    const target = list.orders.find((o) => o.orderNo === orderNo && o.code.toUpperCase() === code);
    if (!target) {
      throw new InputError(`Không tìm thấy lệnh STOP ${orderNo} của mã ${code} trong sổ lệnh STOP hôm nay. Kiểm tra lại bằng orders-stop. Chưa gửi gì.`);
    }
    if (!target.canCancel) {
      throw new InputError(`Lệnh STOP ${orderNo} không còn ở trạng thái chờ kích hoạt (${target.status ?? target.statusWord}) nên không hủy được: ${target.note}. Chưa gửi gì.`);
    }
    const summary = {
      action, category: 'stop', orderNo, code, qty: 0, price: null, mode: ctx.user.mode,
      target: { status: target.status, stopPrice: target.stopPrice, conditionOperator: target.conditionOperator, orderQty: target.orderQty, durationDateTime: target.durationDateTime },
    };
    return {
      summary,
      preview: () => ({
        message: `Chưa hủy — xác nhận thì lệnh STOP DNSE ${orderNo} (mã ${code}, ${target.note}) sẽ được hủy. Hủy lệnh STOP không phụ thuộc phiên. ${REAL} ${CONFIRM}`,
      }),
      duplicate: null,
      log: { side: action, code, qty: 0, type: null, price: null, originalOrderNo: orderNo },
      unknownMessage: AMEND_UNKNOWN_MSG,
      send: async () => {
        const acc = await ctx.client.accountNo(ctx.user.id, ctx.creds);
        await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
          method: 'DELETE', path: `/accounts/${acc}/orders/${orderNo}`, query: { marketType: MARKET, orderCategory: 'STOP' }, trading: true, order: 'cancel',
        });
        return {
          log: { orderNo },
          reply: { orderNo, originalOrderNo: orderNo, category: 'stop' },
          message: `DNSE đã tiếp nhận yêu cầu hủy lệnh STOP. Kiểm tra trạng thái bằng orders-stop (mã STOP ${orderNo}).`,
        };
      },
    };
  }

  const word = action === 'cancel' ? 'hủy' : 'sửa';
  const t = await orderStatus(ctx, orderNo, code);
  if (t.status === 'notFound') {
    throw new InputError(`Không tìm thấy lệnh ${orderNo} của mã ${code} trên DNSE. Kiểm tra lại bằng orders. Chưa gửi gì.`);
  }
  if (t.status === 'filled' || t.status === 'canceled' || t.status === 'rejected' || t.remainingQty === 0) {
    throw new InputError(`Lệnh ${orderNo} đã kết thúc (trạng thái ${t.brokerStatus ?? t.status}) nên không ${word} được. Chưa gửi gì.`);
  }

  // Sàn không nhận hủy/sửa trong phiên khớp định kỳ: HOSE cả ATO (9:00-9:15) lẫn ATC (14:30-14:45),
  // HNX chỉ có ATC — DNSE sẽ từ chối với lỗi khó hiểu nên ta chặn sớm với thông điệp rõ.
  // UPCOM khớp liên tục cả ngày không có phiên định kỳ nên loại trừ.
  // Chặn CHỈ KHI sàn tự xác nhận qua trading-session live (10=ATO, 30=ATC) — không đoán theo đồng hồ server.
  {
    const listed = searchListing(code);
    const auctionFree = listed?.exchange === 'UPCOM';
    if (!auctionFree) {
      let live: Awaited<ReturnType<typeof liveSession>> = null;
      try {
        live = await liveSession(ctx);
      } catch {
        live = null;
      }
      const phase = live?.sessionId === '10' ? 'ATO' : live?.sessionId === '30' ? 'ATC' : null;
      // HNX không có phiên ATO mở cửa — chỉ chặn ATC với mã HNX
      const applies = phase === 'ATC' || (phase === 'ATO' && listed?.exchange !== 'HNX');
      if (phase !== null && applies) {
        throw new InputError(`Không ${word} được trong phiên khớp định kỳ ${phase} — sàn từ chối mọi thao tác hủy/sửa trong khung này (ATO 9:00-9:15, ATC 14:30-14:45). Chờ hết phiên ${phase} rồi ${word} lại. Chưa gửi gì.`);
      }
    }
  }
  if (action === 'cancel' && qty > 0 && t.remainingQty !== null && qty < t.remainingQty) {
    throw new InputError(`DNSE hủy toàn bộ khối lượng còn lại của lệnh (còn ${t.remainingQty} cp). Bỏ qty hoặc để 0. Chưa gửi gì.`);
  }
  if (action === 'modify' && t.filledQty !== null && t.filledQty > 0 && qty <= t.filledQty) {
    throw new InputError(`Lệnh đã khớp ${t.filledQty} cp nên khối lượng mới phải lớn hơn số đã khớp. Chưa gửi gì.`);
  }
  if (action === 'modify' && price !== null) {
    const band = await priceBand(ctx, code);
    if (band.ceiling !== null && band.floor !== null && (price > band.ceiling || price < band.floor)) {
      throw new InputError(`Giá mới ${price}đ ngoài biên dao động hôm nay của ${code} (sàn ${band.floor}đ – trần ${band.ceiling}đ). Chưa gửi gì.`);
    }
    const tickErr = tickViolation(code, price);
    if (tickErr) throw new InputError(tickErr.replace('Không gửi lệnh.', 'Chưa gửi gì.'));
    // Sửa lệnh MUA tăng qty/giá là tăng sức mua chiếm dụng — DNSE từ chối khi vượt nhưng với lỗi khó hiểu.
    // Kiểm trước bằng ppse như đặt lệnh mới: qmaxBuy ở giá mới phải đủ cho phần còn lại sau sửa.
    // Lệnh gốc đang treo đã chiếm sức mua rồi nhưng sửa = hủy+đặt lại nên toàn bộ qty mới phải nằm trong qmaxBuy.
    if (t.side === 'buy' && loanPicker) {
      try {
        const pp = await ppseOf(ctx, loanPicker, code, price);
        if (pp !== null && pp.qmaxBuy !== null && qty > pp.qmaxBuy) {
          throw new InputError(`Sửa lệnh mua thành ${qty} cp ở giá ${price.toLocaleString('vi-VN')}đ vượt sức mua: tối đa ${pp.qmaxBuy} cp${pp.ppBuy !== null ? ` (sức mua ~${pp.ppBuy.toLocaleString('vi-VN')}đ)` : ''}. Sửa là hủy+đặt lại nên toàn bộ khối lượng mới phải trong sức mua. Giảm qty hoặc giá. Chưa gửi gì.`);
        }
      } catch (err) {
        if (err instanceof InputError) throw err;
        // ppse lỗi mạng thì bỏ qua — DNSE tự kiểm cuối, ta không chặn oan
      }
    }
  }

  const target = { status: t.status, brokerStatus: t.brokerStatus, orderQty: t.orderQty, filledQty: t.filledQty, remainingQty: t.remainingQty, filledPrice: t.filledPrice };
  const summary = { action, orderNo, code, qty, price, mode: ctx.user.mode, target };
  const what = action === 'cancel'
    ? `hủy toàn bộ khối lượng còn lại${t.remainingQty !== null ? ` (${t.remainingQty} cp)` : ''}`
    : `sửa thành giá ${price}đ, khối lượng ${qty} cp (DNSE hủy lệnh cũ và đặt lệnh mới — mã lệnh sẽ đổi)`;
  return {
    summary,
    preview: () => ({
      message: `Chưa ${word} — xác nhận thì lệnh DNSE ${orderNo} (mã ${code}) sẽ được ${what}. ${REAL} ${CONFIRM}`,
    }),
    duplicate: null,
    log: { side: action, code, qty, type: null, price, originalOrderNo: orderNo },
    unknownMessage: AMEND_UNKNOWN_MSG,
    send: async () => {
      const acc = await ctx.client.accountNo(ctx.user.id, ctx.creds);
      if (action === 'cancel') {
        await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
          method: 'DELETE', path: `/accounts/${acc}/orders/${orderNo}`, query: { marketType: MARKET, orderCategory: 'NORMAL' }, trading: true, order: 'cancel',
        });
        return {
          log: { orderNo },
          reply: { orderNo, originalOrderNo: orderNo },
          message: `DNSE đã tiếp nhận yêu cầu hủy. Kết quả kiểm tra bằng order-status với mã lệnh gốc ${orderNo}.`,
        };
      }
      const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
        method: 'PUT', path: `/accounts/${acc}/orders/${orderNo}`, query: { marketType: MARKET, orderCategory: 'NORMAL' },
        body: { price, quantity: qty }, trading: true, order: 'modify',
      });
      const row = asRow(r);
      const newId = str(row.id) ?? (numOf(row, 'id') !== null ? String(numOf(row, 'id')) : orderNo);
      return {
        log: { orderNo: newId },
        reply: { orderNo: newId, originalOrderNo: orderNo },
        message: `DNSE đã tiếp nhận sửa lệnh. Sửa cơ sở = hủy + đặt mới: theo dõi lệnh mới qua mã ${newId}, lệnh gốc ${orderNo} sẽ chuyển trạng thái hủy/thay thế.`,
      };
    },
  };
}
