/**
 * Dữ liệu thị trường DNSE cho cổ phiếu Việt Nam — đối chiếu OpenAPI spec chính thức (2026-09-15).
 * - Giá cổ phiếu phía market-data (/price/*) tính theo NGHÌN đồng (27.5 = 27,500đ); giá trả ra
 *   public API của relay chuẩn hóa thành ĐỒNG (nhân 1000). Giá trị chỉ số giữ nguyên (điểm).
 * - Endpoint (spec): /price/{symbol}/secdef, /price/ohlc, /price/{symbol}/quotes/latest,
 *   /price/{symbol}/trades/latest, /price/{symbol}/foreign-trading, /price/{indexName}/market-index.
 * - Board: G1 = lô chẵn, G4 = lô lẻ. marketId: STO = HOSE, STX = HNX, UPX = UPCOM.
 * - Parser dung thức biến thể key nhỏ, trường không có thì null theo đúng hợp đồng results.ts.
 */

import type { User } from '../../store.ts';
import type { ChartQuery, Query } from '../../input.ts';
import type {
  IndexChartResult, IndexInfoResult, IntradayChartRow, DailyChartRow, OrderbookResult, SearchStocksResult,
  StockChartResult, StockInfoResult, StockProfileResult,
} from '../results.ts';
import type { DnseClient } from './client.ts';
import { DnseError, unreadable } from './errors.ts';
import type { DnseCreds } from './index.ts';
import { allListings, searchListing, type ListedRow } from './listing.ts';

export interface MarketCtx {
  client: DnseClient;
  user: User;
  creds: DnseCreds;
}

/** Bảng lô chẵn */
const BOARD = 'G1';

/** Đường dẫn DNSE theo OpenAPI spec chính thức */
export const PATHS = {
  secdef: (symbol: string) => `/price/${symbol}/secdef`,
  ohlc: '/price/ohlc',
  quotesLatest: (symbol: string) => `/price/${symbol}/quotes/latest`,
  tradesLatest: (symbol: string) => `/price/${symbol}/trades/latest`,
  foreignTrading: (symbol: string) => `/price/${symbol}/foreign-trading`,
  marketIndex: (indexName: string) => `/price/${indexName}/market-index`,
  tradingSession: '/market/trading-session',
} as const;

export const asRow = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Chuỗi dung thức: chuỗi khác rỗng thì giữ, còn lại null */
export const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Số học dung thức: chấp nhận number hoặc chuỗi số */
export const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Lấy số từ nhiều biến thể key */
export const numOf = (row: Record<string, unknown>, ...keys: string[]): number | null => {
  for (const k of keys) {
    const n = num(row[k]);
    if (n !== null) return n;
  }
  return null;
};

/** Giá cổ phiếu: nghìn đồng -> đồng */
export const vnd = (thousand: number | null): number | null => (thousand === null ? null : Math.round(thousand * 1000));
const vndOf = (row: Record<string, unknown>, ...keys: string[]): number | null => vnd(numOf(row, ...keys));

/** marketId DNSE -> tên sàn quen thuộc */
export const EXCHANGE_OF_MARKET_ID: Record<string, string> = { STO: 'HOSE', STX: 'HNX', UPX: 'UPCOM' };

// ── secdef: trần/sàn/tham chiếu + thông tin niêm yết ─────────

export interface Secdef {
  symbol: string;
  /** Trần/sàn/tham chiếu, đồng */
  ceiling: number | null;
  floor: number | null;
  reference: number | null;
  marketId: string | null;
  /** securityStatus của sàn — NO_HALT là bình thường, còn lại là các dạng đình/tạm ngưng */
  status: string | null;
  /** Ba mã trạng thái nghiệp vụ của mã trên sàn — NRM là bình thường (hành chính/phương thức/chế tài) */
  adminStatus: string | null;
  methodStatus: string | null;
  sanctionStatus: string | null;
  /** Ngày giao dịch cuối cùng trước hủy niêm yết — null là bình thường, CÓ giá trị là mã sắp bị hủy niêm yết */
  finalTradeDate: string | null;
  listingDate: string | null;
  raw: Record<string, unknown>;
}

/**
 * Diễn giải trạng thái giao dịch thành cảnh báo tiếng Việt — mảng rỗng là bình thường.
 * NRM/NO_HALT là trạng thái chuẩn; MỌI giá trị khác đều là dấu hiệu mã đang bị hạn chế/đình chỉ/cảnh cáo.
 * Không suy diễn ánh xạ chi tiết vì DNSE không công bố từ điển mã — trả mã nguyên văn cho agent tra cứu.
 */
export function tradingRestrictions(sec: { status: string | null; adminStatus: string | null; methodStatus: string | null; sanctionStatus: string | null; finalTradeDate?: string | null }, code: string): string[] {
  const notes: string[] = [];
  if (sec.finalTradeDate) {
    notes.push(`${code} có ngày giao dịch cuối cùng ${sec.finalTradeDate} — mã SẮP BỊ HỦY NIÊM YẾT: sau ngày đó cổ phiếu không giao dịch được trên sàn nữa, thanh khoản gần như mất hết. Tuyệt đối cân nhắc kỹ trước khi mua, và nếu đang nắm giữ thì đây là việc khẩn cấp cấp danh mục`);
  }
  if (sec.status !== null && sec.status !== 'NO_HALT') {
    notes.push(`${code} có securityStatus=${sec.status} (khác NO_HALT) — mã có thể đang bị đình chỉ/tạm ngưng giao dịch: lệnh đặt vào sẽ không khớp hoặc bị sàn từ chối, tiền kẹt chờ. Kiểm tra thông tin trên sàn trước khi giao dịch`);
  }
  const abnormal: string[] = [];
  if (sec.adminStatus !== null && sec.adminStatus !== 'NRM') abnormal.push(`adminStatus=${sec.adminStatus}`);
  if (sec.methodStatus !== null && sec.methodStatus !== 'NRM') abnormal.push(`methodStatus=${sec.methodStatus}`);
  if (sec.sanctionStatus !== null && sec.sanctionStatus !== 'NRM') abnormal.push(`sanctionStatus=${sec.sanctionStatus}`);
  if (abnormal.length > 0) {
    notes.push(`${code} có trạng thái khác thường trên sàn (${abnormal.join(', ')}) — thường nghĩa là mã đang bị cảnh cáo, hạn chế giao dịch ký quỹ (không margin được), giới hạn phương thức khớp hoặc chế tài khác. Kiểm tra thông báo của sàn trước khi quyết định — mua phải mã bị hạn chế là rủi ro thanh khoản thật`);
  }
  return notes;
}

export async function secdef(ctx: MarketCtx, symbol: string): Promise<Secdef> {
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: PATHS.secdef(symbol), query: { boardId: BOARD } });
  // Spec: response là mảng theo board; lấy phần tử G1 hoặc phần tử đầu
  const rows = Array.isArray(r) ? r : [r];
  const row = asRow(rows.find((x) => asRow(x).boardId === BOARD) ?? rows[0]);
  if (Object.keys(row).length === 0) throw unreadable(200);
  return {
    symbol,
    ceiling: vndOf(row, 'ceilingPrice', 'ceiling'),
    floor: vndOf(row, 'floorPrice', 'floor'),
    reference: vndOf(row, 'basicPrice', 'referencePrice', 'reference'),
    marketId: str(row.marketId),
    status: str(row.securityStatus),
    adminStatus: str(row.symbolAdminStatusCode),
    methodStatus: str(row.symbolTradingMethodStatusCode),
    sanctionStatus: str(row.symbolTradingSanctionStatusCode),
    finalTradeDate: str(row.finalTradeDate),
    listingDate: str(row.listingDate),
    raw: row,
  };
}

// ── Giá hiện tại ─────────────────────────────────────────────

interface LatestTrade {
  price: number | null;
  volume: number | null;
  time: string | null;
  raw: Record<string, unknown>;
}

/** Khớp lệnh gần nhất: { trades: [{ price, quantity, time, side?... }] } — parser dung thức */
async function latestTrade(ctx: MarketCtx, symbol: string): Promise<LatestTrade | null> {
  try {
    const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: PATHS.tradesLatest(symbol), query: { boardId: BOARD } });
    const root = asRow(r);
    const arr: unknown = Array.isArray(r) ? r : root.trades ?? root.data ?? [root];
    const row = asRow(Array.isArray(arr) ? arr[0] : arr);
    if (Object.keys(row).length === 0) return null;
    return {
      price: vnd(numOf(row, 'price', 'matchPrice', 'lastPrice', 'p')),
      volume: numOf(row, 'quantity', 'volume', 'qty', 'q'),
      time: str(row.time) ?? str(row.tradingTime) ?? str(row.transactionTime),
      raw: row,
    };
  } catch {
    return null; // secdef vẫn đủ dùng cho trần/sàn/TC
  }
}

/**
 * GET /api/stocks/{code}: giá hiện tại = khớp gần nhất, trần/sàn/tham chiếu từ secdef.
 * Trường DNSE không cung cấp (PER/PBR/EPS phân tích cơ bản) thì null theo hợp đồng.
 */
export async function stockInfo(ctx: MarketCtx, code: string): Promise<StockInfoResult> {
  const sec = await secdef(ctx, code);
  const trade = await latestTrade(ctx, code);
  const price = trade?.price ?? null;
  const ref = sec.reference;
  const change = price !== null && ref !== null ? price - ref : null;
  const changeRate = change !== null && ref ? Math.round((change / ref) * 10000) / 100 : null;
  return {
    code,
    name: searchListing(code)?.name ?? null,
    price,
    change,
    changeRate,
    volume: trade?.volume ?? null,
    open: vndOf(trade?.raw ?? {}, 'openPrice', 'open'),
    high: vndOf(trade?.raw ?? {}, 'highPrice', 'high', 'highestPrice'),
    low: vndOf(trade?.raw ?? {}, 'lowPrice', 'low', 'lowestPrice'),
    upperLimit: sec.ceiling,
    lowerLimit: sec.floor,
    high250: null,
    low250: null,
    marketCap: null,
    per: null,
    pbr: null,
    eps: null,
    roe: null,
    sales: null,
    operatingProfit: null,
    netIncome: null,
    tradingRestrictions: tradingRestrictions(sec, code),
  };
}

// ── Chart OHLC ───────────────────────────────────────────────

/**
 * period+unit (public API) -> resolution DNSE. Spec: 1,3,5,15,30 phút, 1h, 1D, 1W.
 * DNSE không có: tick, nến 10/45 phút, tháng, năm.
 */
export function resolutionOf(q: ChartQuery): string | null {
  if (q.period === 'minute') {
    const m: Record<number, string> = { 1: '1', 3: '3', 5: '5', 15: '15', 30: '30', 60: '1h' };
    return m[q.unit ?? 1] ?? null;
  }
  if (q.period === 'day') return '1D';
  if (q.period === 'week') return '1W';
  return null;
}

export interface OhlcBar {
  timeSec: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

/**
 * Phân tích response /price/ohlc. Spec: TradingView UDF { t:[], o:[], h:[], l:[], c:[], v:[] }
 * (t là unix seconds). Dung thức thêm kiểu mảng object phòng khi version đổi.
 */
export function parseOhlc(r: unknown): OhlcBar[] {
  const root = r && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : null;
  if (root && Array.isArray(root.t) && Array.isArray(root.o)) {
    const len = (root.t as unknown[]).length;
    const out: OhlcBar[] = [];
    for (let i = 0; i < len; i++) {
      out.push({
        timeSec: num((root.t as unknown[])[i]) ?? 0,
        open: num((root.o as unknown[])[i]),
        high: num((root.h as unknown[])[i]),
        low: num((root.l as unknown[])[i]),
        close: num((root.c as unknown[])[i]),
        volume: num((root.v as unknown[])[i]),
      });
    }
    return out;
  }
  const arr: unknown = Array.isArray(r) ? r : root?.bars ?? root?.data ?? root?.ohlc ?? null;
  if (!Array.isArray(arr)) return [];
  const out: OhlcBar[] = [];
  for (const item of arr) {
    const row = asRow(item);
    const t = numOf(row, 't', 'time', 'timestamp', 'date') ?? 0;
    out.push({
      timeSec: t > 1e12 ? Math.floor(t / 1000) : t,
      open: numOf(row, 'o', 'open'),
      high: numOf(row, 'h', 'high'),
      low: numOf(row, 'l', 'low'),
      close: numOf(row, 'c', 'close'),
      volume: numOf(row, 'v', 'volume', 'vol'),
    });
  }
  return out;
}

/** yyyyMMdd từ unix seconds theo giờ Việt Nam (UTC+7) */
export function vnDate(timeSec: number): string {
  return new Date(timeSec * 1000 + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
}

/** yyyyMMddHHMMSS (giờ VN) từ unix seconds, theo hợp đồng intraday */
export function vnDateTime(timeSec: number): string {
  const iso = new Date(timeSec * 1000 + 7 * 3600_000).toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}${iso.slice(11, 19).replace(/:/g, '')}`;
}

async function ohlc(ctx: MarketCtx, type: 'STOCK' | 'INDEX', symbol: string, resolution: string, count: number, isStock: boolean): Promise<OhlcBar[]> {
  const nowSec = Math.floor(Date.now() / 1000);
  // Cửa sổ nhìn lại hào phóng theo khung; DNSE trả đủ thì cắt count ở ngoài
  const minutesPerBar = resolution === '1D' ? 1440 : resolution === '1W' ? 10080 : resolution === '1h' ? 60 : Number(resolution) || 1;
  const lookback = Math.max(count * minutesPerBar * 60 * 2, 30 * 86400);
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET',
    path: PATHS.ohlc,
    query: { type, symbol, resolution, from: String(nowSec - lookback), to: String(nowSec) },
  });
  const bars = parseOhlc(r);
  if (!isStock) return bars;
  // Giá cổ phiếu nghìn đồng -> đồng; chỉ số giữ nguyên điểm
  return bars.map((b) => ({ ...b, open: vnd(b.open), high: vnd(b.high), low: vnd(b.low), close: vnd(b.close) }));
}

function chartResult(code: string, q: ChartQuery, bars: OhlcBar[]): StockChartResult {
  const intraday = q.period === 'minute' || q.period === 'tick';
  const rows = bars.slice(-q.count).reverse().map((b): IntradayChartRow | DailyChartRow => intraday
    ? { time: vnDateTime(b.timeSec), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }
    : { date: vnDate(b.timeSec), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: null });
  return { code, period: q.period, unit: q.unit, rows, truncated: bars.length > q.count };
}

export async function stockChart(ctx: MarketCtx, code: string, q: ChartQuery): Promise<StockChartResult> {
  const resolution = resolutionOf(q);
  if (resolution === null) throw unreadable(200);
  const bars = await ohlc(ctx, 'STOCK', code, resolution, q.count, true);
  return chartResult(code, q, bars);
}

// ── Orderbook (dư lệnh) ──────────────────────────────────────

/**
 * GET /api/stocks/{code}/orderbook: bid/offer gần nhất.
 * Spec: { quotes: [{ marketId, boardId, symbol, bid: [{price,quantity}], offer: [...], time }] }
 * — giá nghìn đồng, thường 3 mức mỗi phía.
 */
export async function orderbook(ctx: MarketCtx, code: string): Promise<OrderbookResult> {
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: PATHS.quotesLatest(code), query: { boardId: BOARD } });
  const root = asRow(r);
  const arr: unknown = Array.isArray(r) ? r : root.quotes ?? root.data ?? [root];
  const row = asRow(Array.isArray(arr) ? arr.find((x) => asRow(x).boardId === BOARD) ?? arr[0] : arr);
  if (Object.keys(row).length === 0) throw unreadable(200);
  const parseSide = (v: unknown): { price: number | null; qty: number | null }[] => {
    if (!Array.isArray(v)) return [];
    return v.slice(0, 10).map((lvl) => {
      if (Array.isArray(lvl)) return { price: vnd(num(lvl[0])), qty: num(lvl[1]) };
      const l = asRow(lvl);
      return { price: vnd(numOf(l, 'price', 'p')), qty: numOf(l, 'quantity', 'qty', 'volume', 'q') };
    });
  };
  const asks = parseSide(row.offer ?? row.asks ?? row.ask);
  const bids = parseSide(row.bid ?? row.bids);
  return {
    code,
    time: str(row.time) ?? str(row.tradingTime),
    asks: asks.sort((a, b) => (a.price ?? 0) - (b.price ?? 0)),
    bids: bids.sort((a, b) => (b.price ?? 0) - (a.price ?? 0)),
    totalAskQty: numOf(row, 'totalOfferQtty', 'totalAskQty', 'totalAsk'),
    totalBidQty: numOf(row, 'totalBidQtty', 'totalBidQty', 'totalBid'),
  };
}

// ── Hồ sơ mã ─────────────────────────────────────────────────

export async function stockProfile(ctx: MarketCtx, code: string): Promise<StockProfileResult> {
  const sec = await secdef(ctx, code);
  const listed = searchListing(code);
  return {
    code,
    name: listed?.name ?? code,
    market: listed?.exchange ?? (sec.marketId ? (EXCHANGE_OF_MARKET_ID[sec.marketId] ?? sec.marketId) : null),
    state: sec.status,
    auditInfo: null,
    listedShares: numOf(sec.raw, 'listedShares', 'sharesOutstanding', 'listedVolume'),
    listedDate: sec.listingDate !== null ? sec.listingDate.slice(0, 10).replace(/-/g, '') : null,
    lastPrice: sec.reference,
    orderWarning: null,
  };
}

// ── Tìm mã ───────────────────────────────────────────────────

/**
 * Bỏ dấu tiếng Việt để so khớp: user/agent gõ không dấu là chuyện thường ngày ("hoa phat", "dat xanh")
 * mà tên niêm yết đầy dấu. NFD tách dấu kết hợp rồi xóa; đ/Đ là chữ riêng không phân rã được — map tay.
 */
export function foldVN(s: string): string {
  return s.normalize('NFD').replace(/\p{Mn}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();
}

/** GET /api/stocks/search: tìm trong danh mục niêm yết nhúng sẵn (offline, không cần gọi DNSE) */
export function searchStocks(_ctx: MarketCtx, q: string): SearchStocksResult {
  const needle = q.trim().toUpperCase();
  const needleFold = foldVN(q.trim());
  const items: ListedRow[] = [];
  if (/^[A-Z0-9]{2,10}$/.test(needle)) {
    const exact = searchListing(needle);
    if (exact) items.push(exact);
  }
  for (const row of allListings()) {
    if (items.length >= 20) break;
    if (items.some((i) => i.code === row.code)) continue;
    if (row.code.includes(needle) || foldVN(row.name).includes(needleFold)) items.push(row);
  }
  return {
    query: q,
    items: items.map((i) => ({ code: i.code, name: i.name, market: i.exchange })),
    truncated: items.length >= 20,
  };
}

// ── Chỉ số ───────────────────────────────────────────────────

/** Mã chỉ số public API -> mã DNSE. VNINDEX, VN30, HNXINDEX/HNX, HNX30, UPCOM */
export function parseIndexCode(code: string): string {
  const c = code.trim().toUpperCase();
  const map: Record<string, string> = {
    VNINDEX: 'VNINDEX', VNI: 'VNINDEX', VN30: 'VN30', HNXINDEX: 'HNXINDEX', HNX: 'HNXINDEX',
    HNX30: 'HNX30', UPCOM: 'UPCOM', UPCOMINDEX: 'UPCOM',
  };
  const resolved = map[c];
  if (!resolved) {
    throw new DnseError('Mã chỉ số không hợp lệ. Dùng: VNINDEX, VN30, HNXINDEX, HNX30, UPCOM.', { answered: true, refused: true });
  }
  return resolved;
}

/**
 * GET /api/index/{code}: chỉ số hiện tại từ /price/{indexName}/market-index (bản ghi mới nhất).
 * Fallback: nến ngày nếu endpoint không trả được.
 */
export async function indexInfo(ctx: MarketCtx, code: string): Promise<IndexInfoResult> {
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
      method: 'GET',
      path: PATHS.marketIndex(code),
      query: { from: String(nowSec - 86400 * 7), to: String(nowSec), limit: '2', order: 'DESC' },
    });
    const root = asRow(r);
    const arr: unknown = Array.isArray(r) ? r : root.data ?? root.indexes ?? root.marketIndex ?? [root];
    const rows = (Array.isArray(arr) ? arr : []).map(asRow).filter((x) => Object.keys(x).length > 0);
    if (rows.length > 0) {
      const last = rows[0];
      const prev = rows[1];
      const price = numOf(last, 'valueIndexes', 'indexValue', 'value');
      const prevClose = prev ? numOf(prev, 'valueIndexes', 'indexValue', 'value') : null;
      const change = price !== null && prevClose !== null ? Math.round((price - prevClose) * 100) / 100 : null;
      return {
        code,
        name: code,
        price,
        change,
        changeRate: change !== null && prevClose ? Math.round((change / prevClose) * 10000) / 100 : null,
        open: null,
        high: null,
        low: null,
        volume: numOf(last, 'totalMatchVolume', 'volume'),
        amount: numOf(last, 'totalMatchValue', 'totalValue'),
        rising: numOf(last, 'advances', 'rising', 'upCount'),
        unchanged: numOf(last, 'noChanges', 'unchanged'),
        falling: numOf(last, 'declines', 'falling', 'downCount'),
        upperLimit: null,
        lowerLimit: null,
      };
    }
  } catch {
    // rơi xuống fallback nến ngày
  }
  const bars = await ohlc(ctx, 'INDEX', code, '1D', 2, false);
  const last = bars[bars.length - 1];
  const prev = bars.length > 1 ? bars[bars.length - 2] : null;
  const price = last?.close ?? null;
  const change = price !== null && prev?.close != null ? Math.round((price - prev.close) * 100) / 100 : null;
  return {
    code,
    name: code,
    price,
    change,
    changeRate: change !== null && prev?.close ? Math.round((change / prev.close) * 10000) / 100 : null,
    open: last?.open ?? null,
    high: last?.high ?? null,
    low: last?.low ?? null,
    volume: last?.volume ?? null,
    amount: null,
    rising: null,
    unchanged: null,
    falling: null,
    upperLimit: null,
    lowerLimit: null,
  };
}

export async function indexChart(ctx: MarketCtx, code: string, q: ChartQuery): Promise<IndexChartResult> {
  const resolution = resolutionOf(q);
  if (resolution === null) throw unreadable(200);
  const bars = await ohlc(ctx, 'INDEX', code, resolution, q.count, false);
  return { ...chartResult(code, q, bars), name: code };
}

// ── Khối ngoại (NĐT nước ngoài) ──────────────────────────────

/** Mốc 0h sáng của một ngày VN (YYYY-MM-DD) theo unix seconds */
function vnMidnightSec(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor((Date.UTC(y, m - 1, d) - 7 * 3600_000) / 1000);
}

/** Ngày VN cách N ngày trước dateStr */
function vnDateBefore(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) - n * 86400_000;
  const x = new Date(t);
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(x.getUTCDate()).padStart(2, '0')}`;
}

/** Snapshot khối ngoại một ngày: từ 0h ngày đó tới toSec (qua hết ngày thì là full phiên) */
async function foreignDay(ctx: MarketCtx, code: string, dateStr: string, toSec: number) {
  const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
    method: 'GET',
    path: PATHS.foreignTrading(code),
    query: { boardId: BOARD, from: String(vnMidnightSec(dateStr)), to: String(toSec), limit: '500', order: 'DESC' },
  });
  const root = asRow(r);
  const arr: unknown = Array.isArray(r) ? r : root.data ?? root.foreignTrading ?? root.items ?? [];
  const rows = Array.isArray(arr) ? arr.map(asRow) : [];
  let buyQty = 0; let sellQty = 0; let buyAmount = 0; let sellAmount = 0; let room: number | null = null; let counted = false;
  for (const row of rows) {
    const bq = numOf(row, 'buyQuantity', 'foreignBuyQty', 'buyQty', 'buyVolume');
    const sq = numOf(row, 'sellQuantity', 'foreignSellQty', 'sellQty', 'sellVolume');
    const bv = numOf(row, 'buyValue', 'foreignBuyValue', 'buyAmount');
    const sv = numOf(row, 'sellValue', 'foreignSellValue', 'sellAmount');
    room = numOf(row, 'foreignRoom', 'room', 'remainingRoom') ?? room;
    // Bản ghi kiểu snapshot tích lũy: bản mới nhất là tổng trong ngày
    if (bq !== null || sq !== null) {
      buyQty = bq ?? buyQty; sellQty = sq ?? sellQty;
      buyAmount = bv ?? buyAmount; sellAmount = sv ?? sellAmount;
      counted = true;
      break; // order DESC: bản ghi đầu là snapshot mới nhất
    }
  }
  return {
    date: dateStr.replace(/-/g, ''),
    buyQty: counted ? buyQty : null,
    sellQty: counted ? sellQty : null,
    buyAmount: counted ? buyAmount : null,
    sellAmount: counted ? sellAmount : null,
    netQty: counted ? buyQty - sellQty : null,
    room,
  };
}

/**
 * GET /api/stocks/{code}/investors: giao dịch khối ngoại.
 * Spec: /price/{symbol}/foreign-trading cần from/to là unix seconds, khoảng tối đa 1 ngày/call.
 * Mặc định phiên hiện tại (shape cũ). ?days=N (2–10): song song N ngày gần nhất (bỏ cuối tuần,
 * ngày không giao dịch trả rỗng và bị loại) kèm trend — bán/mua ròng liên tiếp là tín hiệu nền
 * quan trọng TTCK VN, còn một phiên lẻ thường là nhiễu.
 */
export async function stockInvestors(ctx: MarketCtx, code: string, q: Query, _today: string) {
  const nowSec = Math.floor(Date.now() / 1000);
  const todayVnStr = vnToday();
  const day = await foreignDay(ctx, code, todayVnStr, nowSec);
  const base = {
    code,
    investors: [{
      investor: 'foreign',
      buyQty: day.buyQty,
      sellQty: day.sellQty,
      buyAmount: day.buyAmount,
      sellAmount: day.sellAmount,
      netQty: day.netQty,
      room: day.room,
    }],
    note: 'Khối ngoại (NĐT nước ngoài), tích lũy trong ngày. TTCK Việt Nam không công bố tự doanh/tổ chức trong nước theo phiên như Hàn Quốc.',
  };

  const daysWant = Math.min(10, Math.max(1, Number(q.days ?? '1') || 1));
  if (daysWant <= 1) return base;

  // Lùi đủ xa để bù cuối tuần/lễ: mỗi ngày giao dịch cần tối đa ~1.5 ngày lịch
  const lookback = daysWant + 4;
  const dates: string[] = [];
  for (let i = 1; i <= lookback; i++) dates.push(vnDateBefore(todayVnStr, i));
  const results = await Promise.all(dates.map(async (d) => {
    // ngày quá khứ: to = cuối ngày hôm đó (trọn phiên)
    try {
      return await foreignDay(ctx, code, d, vnMidnightSec(d) + 86400 - 1);
    } catch {
      return null; // một ngày lỗi không làm hỏng cả chuỗi
    }
  }));
  // Chỉ giữ ngày có dữ liệu thật (bỏ cuối tuần/lễ rỗng), đủ N phiên gần nhất
  const daily = results
    .filter((r): r is NonNullable<typeof r> => r !== null && r.buyQty !== null)
    .slice(0, daysWant);
  const nets = daily.map((d) => d.netQty ?? 0);
  // Chuỗi bán/mua ròng liên tiếp tính từ phiên gần nhất
  let streak = 0;
  let streakSide: 'mua ròng' | 'bán ròng' | null = null;
  for (const net of nets) {
    const side = net < 0 ? 'bán ròng' : net > 0 ? 'mua ròng' : null;
    if (side === null) break;
    if (streakSide === null) { streakSide = side as 'mua ròng' | 'bán ròng'; streak = 1; }
    else if (side === streakSide) streak++;
    else break;
  }
  const netTotal = nets.reduce((s, n) => s + n, 0);
  const notes: string[] = [];
  if (streak >= 3 && streakSide === 'bán ròng') {
    notes.push(`khối ngoại BÁN RÒNG ${streak} phiên liên tiếp (tổng ${netTotal.toLocaleString('vi-VN')} cổ trong ${daily.length} phiên) — áp lực bán nền có hệ thống, không phải nhiễu một phiên`);
  } else if (streak >= 3 && streakSide === 'mua ròng') {
    notes.push(`khối ngoại MUA RÒNG ${streak} phiên liên tiếp (tổng +${netTotal.toLocaleString('vi-VN')} cổ trong ${daily.length} phiên) — dòng tiền ngoại tích lũy có hệ thống`);
  }
  return {
    ...base,
    daily,
    trend: {
      sessions: daily.length,
      netQtyTotal: netTotal,
      streakSide: streak >= 2 ? streakSide : null,
      streakSessions: streak >= 2 ? streak : 0,
      notes,
    },
  };
}

// ── Trạng thái phiên thật từ sàn ─────────────────────

/**
 * Trạng thái phiên live theo /market/trading-session + /market/working-dates.
 * Cache ngắn trong tiến trình: phiên đổi theo sự kiện (30s đủ mịn), lịch làm việc đổi theo ngày.
 * Cả hai đều best-effort — lỗi mạng trả null để caller rơi về logic theo giờ.
 */
export interface LiveSessionData {
  sessionId: string | null;
  isWorkingDay: boolean | null;
}

interface SessionCache {
  at: number;
  sessionId: string | null;
}
interface DatesCache {
  vnDate: string;
  dates: Set<string> | null;
}
let sessionCache: SessionCache | null = null;
let datesCache: DatesCache | null = null;
const SESSION_TTL_MS = 30_000;

function asRows(raw: unknown): Record<string, unknown>[] {
  const r = raw as Record<string, unknown> | null;
  const list = r && Array.isArray(r.tradingSessions) ? (r.tradingSessions as unknown[]) : Array.isArray(raw) ? (raw as unknown[]) : [];
  return list.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
}

/** Ngày hôm nay theo giờ VN dạng YYYY-MM-DD */
export function vnToday(now: Date = new Date()): string {
  const vn = new Date(now.getTime() + 7 * 3600_000);
  return `${vn.getUTCFullYear()}-${String(vn.getUTCMonth() + 1).padStart(2, '0')}-${String(vn.getUTCDate()).padStart(2, '0')}`;
}

async function tradingSessionId(ctx: MarketCtx): Promise<string | null> {
  if (sessionCache && Date.now() - sessionCache.at < SESSION_TTL_MS) return sessionCache.sessionId;
  let id: string | null = null;
  try {
    const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: '/market/trading-session' });
    // Bảng G1 (lô chẵn) của cổ phiếu — STO/STX/UPX đồng giờ, lấy dòng đầu khớp
    const row = asRows(r).find((x) => str(x.boardId) === 'G1' && ['STO', 'STX', 'UPX'].includes(str(x.marketId) ?? ''));
    id = row ? str(row.tradingSessionId) : null;
  } catch {
    id = null;
  }
  sessionCache = { at: Date.now(), sessionId: id };
  return id;
}

async function workingToday(ctx: MarketCtx): Promise<boolean | null> {
  const today = vnToday();
  if (!datesCache || datesCache.vnDate !== today) {
    try {
      const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, { method: 'GET', path: '/market/working-dates' });
      const obj = r as Record<string, unknown> | null;
      const list = obj && Array.isArray(obj.workingDates) ? (obj.workingDates as unknown[]) : [];
      // Chỉ cache khi lấy được: lỗi mạng thoáng qua không được khóa cả ngày — lần sau gọi lại
      datesCache = { vnDate: today, dates: new Set(list.map((d) => str(d)).filter((d): d is string => typeof d === 'string')) };
    } catch {
      return null;
    }
  }
  if (!datesCache.dates) return null;
  return datesCache.dates.has(today);
}

/** Trạng thái phiên thật của sàn — null khi cả hai nguồn đều không lấy được */
export async function liveSession(ctx: MarketCtx): Promise<LiveSessionData | null> {
  const [sessionId, isWorkingDay] = await Promise.all([tradingSessionId(ctx), workingToday(ctx)]);
  if (sessionId === null && isWorkingDay === null) return null;
  return { sessionId, isWorkingDay };
}

/** Test-only: xóa cache phiên giữa các test */
export function resetLiveSessionCache(): void {
  sessionCache = null;
  datesCache = null;
}

// ── Giá khớp dự kiến phiên định kỳ (ATO/ATC) ─────────

export interface AuctionInfo {
  /** Giá khớp dự kiến (đồng — spec trả nghìn đồng, đã nhân 1000) — null khi chưa có */
  expectedPrice: number | null;
  /** Khối lượng khớp dự kiến tại mức đó (cp) */
  expectedQty: number | null;
  /** Thời điểm số liệu theo chuỗi của sàn — agent tự đánh giá độ tươi */
  at: string | null;
}

/**
 * GET /price/{symbol}/expected-price (board G1, hôm nay): giá khớp dự kiến của phiên
 * khớp định kỳ đang/nhưng vừa diễn ra. Ngoài phiên định kỳ sàn trả chuỗi cũ hoặc rỗng —
 * caller phải nhìn `at` để quyết còn dùng được không. Lỗi mạng thì null (best-effort).
 */
export async function auctionInfo(ctx: MarketCtx, symbol: string): Promise<AuctionInfo | null> {
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    // 00:00 giờ VN hôm nay tính theo unix seconds: trần ngày UTC+7
    const vnNow = Date.now() + 7 * 3600_000;
    const vnMidnightMs = vnNow - (vnNow % 86400_000);
    const fromSec = Math.floor((vnMidnightMs - 7 * 3600_000) / 1000);
    const r = await ctx.client.call<unknown>(ctx.user.id, ctx.creds, {
      method: 'GET', path: `/price/${symbol}/expected-price`,
      query: { boardId: BOARD, from: String(fromSec), to: String(nowSec) },
    });
    const obj = r as Record<string, unknown> | null;
    const list = obj && Array.isArray(obj.expectedPrices) ? (obj.expectedPrices as unknown[]) : Array.isArray(r) ? (r as unknown[]) : [];
    if (list.length === 0) return null;
    // Điểm mới nhất theo time trong chuỗi
    const rows = list.map((x) => asRow(x)).filter((x) => Object.keys(x).length > 0);
    const latest = rows[rows.length - 1];
    const price = numOf(latest, 'expectedTradePrice', 'expectedPrice');
    return {
      expectedPrice: price !== null ? Math.round(price * 1000) : null,
      expectedQty: numOf(latest, 'expectedTradeQuantity', 'expectedQty', 'expectedVolume'),
      at: str(latest.time) ?? str(latest.tradingTime) ?? null,
    };
  } catch {
    return null;
  }
}
