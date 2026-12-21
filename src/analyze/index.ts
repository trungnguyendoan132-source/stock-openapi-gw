/**
 * Lớp decision-support cho TTCK Việt Nam: biến dữ liệu nến thô của broker thành phân tích định lượng
 * có cấu trúc mà agent (Muse) dùng để ra quyết định. Hoàn toàn xác định (deterministic) —
 * cùng dữ liệu nến thì cùng một kết quả, không mô hình ngôn ngữ, không gọi AI bên ngoài.
 * Ba sản phẩm: phân tích một mã (analyzeStock), trạng thái thị trường qua VNINDEX (analyzeMarket),
 * quét danh mục của user (analyzePortfolio — cờ rủi ro tập trung, margin, T+2, vị thế lỗ).
 */

import type { BalanceResult, DailyChartRow, IndexChartResult, IndexInfoResult, StockChartResult, StockInfoResult } from '../brokers/results.ts';
import { sma, rsi, annualizedVolatility, atr, maxDrawdown, offHigh, roc, supportResistance, type Bar } from './indicators.ts';
import { scoreStock, type SignalLabel, type StockSignal } from './signals.ts';
import { detectPatterns, type CandlePattern } from './patterns.ts';
import { signalHistory, type SignalHistory } from './backtest.ts';
import { intradayContext, type IntradayContext, type MinuteRow } from './intraday.ts';
import { analyzeDepth, type DepthAnalysis, type DepthInput } from './depth.ts';
import { relativeStrength, type RelativeStrength } from './relative.ts';
import { volumeProfile, type VolumeProfile } from './volume-profile.ts';
import { sessionContext, type LiveSessionInput, type SessionContext } from './session.ts';
import { tickStep } from '../brokers/dnse/orders.ts';
import { searchListing } from '../brokers/dnse/listing.ts';

export type { SignalLabel, StockSignal };
export { scoreStock };

/** Một nến ngày có đủ giá — bỏ qua nến thiếu close/open */
export function barsOf(chart: StockChartResult | IndexChartResult): Bar[] {
  // rows mới nhất trước → đảo lại thành cũ trước (chronological)
  const out: Bar[] = [];
  for (const row of [...chart.rows].reverse()) {
    const r = row as DailyChartRow;
    if (r.open === null || r.high === null || r.low === null || r.close === null) continue;
    out.push({ open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume ?? 0 });
  }
  return out;
}

/** Nến ngày kèm ngày (YYYYMMDD) — cần cho resample tuần theo lịch */
function datedBarsOf(chart: StockChartResult | IndexChartResult): Array<{ date: string; bar: Bar }> {
  const out: Array<{ date: string; bar: Bar }> = [];
  for (const row of [...chart.rows].reverse()) {
    const r = row as DailyChartRow;
    if (r.open === null || r.high === null || r.low === null || r.close === null || !r.date) continue;
    out.push({ date: r.date, bar: { open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume ?? 0 } });
  }
  return out;
}

/**
 * Gom nến ngày thành nến tuần theo lịch (tuần bắt đầu thứ hai — chuẩn ISO và cũng là mở cửa TTCK VN).
 * Tuần cuối có thể chưa trọn (đang chạy) — vẫn giữ vì nó là trạng thái hiện tại.
 */
export function resampleWeekly(dated: Array<{ date: string; bar: Bar }>): Bar[] {
  const weeks = new Map<string, Bar>();
  const order: string[] = [];
  for (const { date, bar } of dated) {
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(4, 6)) - 1;
    const d = Number(date.slice(6, 8));
    const day = new Date(Date.UTC(y, m, d));
    // Lùi về thứ hai của tuần
    const dow = (day.getUTCDay() + 6) % 7;
    const monday = new Date(day.getTime() - dow * 86400_000);
    const key = monday.toISOString().slice(0, 10);
    const cur = weeks.get(key);
    if (!cur) {
      weeks.set(key, { ...bar });
      order.push(key);
    } else {
      cur.high = Math.max(cur.high, bar.high);
      cur.low = Math.min(cur.low, bar.low);
      cur.close = bar.close;
      cur.volume += bar.volume;
    }
  }
  return order.map((k) => weeks.get(k)!);
}

/** Xu hướng tuần rút gọn: MA10w so MA20w + giá so MA10w — đa khung thời gian cho agent */
function weeklyTrendOf(dated: Array<{ date: string; bar: Bar }>): { state: 'tăng' | 'giảm' | 'chuyển pha' | 'không rõ'; detail: string } {
  const weekly = resampleWeekly(dated);
  if (weekly.length < 20) return { state: 'không rõ', detail: `chỉ ${weekly.length} tuần dữ liệu — chưa đủ MA20 tuần` };
  const closes = weekly.map((b) => b.close);
  const s10 = sma(closes, 10);
  const s20 = sma(closes, 20);
  const price = closes[closes.length - 1];
  if (s10 === null || s20 === null) return { state: 'không rõ', detail: 'thiếu dữ liệu MA tuần' };
  const above = price > s10 ? 'giá trên MA10 tuần' : 'giá dưới MA10 tuần';
  if (s10 > s20) return { state: 'tăng', detail: `MA10 tuần trên MA20 tuần, ${above} — xu hướng tuần tăng` };
  if (s10 < s20) return { state: 'giảm', detail: `MA10 tuần dưới MA20 tuần, ${above} — xu hướng tuần giảm` };
  return { state: 'chuyển pha', detail: `MA10/MA20 tuần ngang nhau, ${above}` };
}

/**
 * Thủng hỗ trợ: close mới nhất xuống DƯỚI đáy thấp nhất của 60 phiên TRƯỚC ĐÓ
 * (không tính nến hiện tại — tính cả nó thì close không bao giờ dưới được vì low ≤ close).
 * Đây là gãy cấu trúc kỹ thuật thật: toàn bộ người mua 60 phiên qua đang lỗ.
 */
function breakdownFlag(bars: readonly Bar[], price: number): string[] {
  if (bars.length < 21) return [];
  const prior = bars.slice(-61, -1); // 60 phiên trước nến cuối
  if (prior.length < 20) return [];
  const floor = Math.min(...prior.map((b) => b.low));
  if (price < floor) {
    return [`giá ${Math.round(price).toLocaleString('vi-VN')}đ đã thủng hỗ trợ 60 phiên ${Math.round(floor).toLocaleString('vi-VN')}đ — gãy cấu trúc kỹ thuật: toàn bộ người mua 60 phiên qua đang lỗ, áp lực bán cắt lỗ có thể còn tiếp`];
  }
  return [];
}

const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
const round2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

// ── Phân tích một mã ─────────────────────────────────

export interface StockAnalysis {
  code: string;
  name: string | null;
  /** Giá hiện tại theo nến cuối (đồng) */
  price: number;
  changeRate: number | null;
  score: number;
  label: SignalLabel;
  components: StockSignal['components'];
  riskFlags: string[];
  dataNotes: string[];
  indicators: {
    sma20: number | null;
    sma50: number | null;
    sma100: number | null;
    rsi14: number | null;
    volatility20: number | null;
    drawdownInSeries: number | null;
    offSeriesHigh: number | null;
    high52w: number | null;
    low52w: number | null;
  };
  /** Vị trí trong biên trần/sàn hôm nay — chuyên biệt TTCK Việt Nam */
  limits: { ceiling: number | null; floor: number | null; reference: number | null; roomToCeilingPct: number | null; roomToFloorPct: number | null };
  /** Mốc giá tham chiếu cho đặt stop/target: hỗ trợ/kháng cự 60 phiên + ATR14.
   * Đây là con số sizing endpoint cần (stop tham chiếu) — trước đây tính nội bộ nhưng không trả ra. */
  levels: {
    /** Hỗ trợ gần nhất 60 phiên (đồng) — vùng giá hay bật lên */
    support: number | null;
    /** Kháng cự gần nhất 60 phiên (đồng) — vùng giá hay quay đầu */
    resistance: number | null;
    /** ATR14 theo đồng — biên lắc trung bình một phiên; stop cách entry 1.5–2×ATR là tham chiếu phổ biến */
    atr14: number | null;
    /** ATR14 theo % giá — so sánh biến động giữa các mã */
    atr14Pct: number | null;
  };
  /** Mô hình nến Nhật trên các nến cuối — xác nhận ngắn hạn, cần phiên sau xác nhận */
  patterns: CandlePattern[];
  /** Xu hướng khung tuần (resample từ nến ngày) — đa khung thời gian */
  weeklyTrend: { state: 'tăng' | 'giảm' | 'chuyển pha' | 'không rõ'; detail: string };
  /** Thống kê quá khứ của trạng thái tín hiệu tương tự trên chính mã này — null khi chuỗi quá ngắn */
  history: SignalHistory | null;
  /** Ngữ cảnh phiên giao dịch lúc phân tích — agent biết dữ liệu live hay chốt */
  session: SessionContext;
  /** Ngữ cảnh intraday phiên gần nhất (gap, pace khối lượng) — null khi không có nến phút */
  intraday: IntradayContext | null;
  /** diễn giải sổ giá — null khi ngoài giờ/không lấy được */
  depth: DepthAnalysis | null;
  /** Giá khớp dự kiến phiên định kỳ đang diễn ra (ATO/ATC) — null ngoài phiên định kỳ.
   * Giá dự kiến thay đổi liên tục tới khi đóng phiên — xem at là giờ chốt dữ liệu */
  auction: { expectedPrice: number | null; expectedQty: number | null; at: string | null; vsReferencePct: number | null; note: string } | null;
  /** Sức mạnh tương đối so với VNINDEX — null khi không có chuỗi chỉ số để so */
  relativeToIndex: RelativeStrength | null;
  /** chỉ số chuẩn mà relativeToIndex so với — theo sàn của mã (HNX→HNXINDEX, UPCOM→UPCOM, còn lại VNINDEX) */
  benchmarkIndex: string;
  /** Thanh khoản: giá trị khớp trung bình 20 phiên, TỶ ĐỒNG — thước đo thoát vị thế của TTCK VN */
  liquidity: { avgDailyValue20Billion: number | null };
  /** Phân phối khối lượng theo giá 250 phiên — POC và vùng tích lũy là hỗ trợ/kháng cự theo TIỀN (khác pivot theo giá ở levels) */
  volumeProfile: VolumeProfile | null;
  /** Số nến đã dùng — agent biết độ tin cậy của phân tích */
  barCount: number;
  disclaimer: 'phân tích kỹ thuật định lượng, không phải khuyến nghị mua/bán — agent và user tự quyết định';
}

/**
 * Tổng hợp phân tích một mã từ chart ngày (đủ dài) + giá hiện tại (trần/sàn/tham chiếu).
 * Trả null nếu chuỗi nến quá ngắn (<20) — agent phải nói với user là không đủ dữ liệu.
 */
/** Chỉ số chuẩn theo sàn của mã: mã HNX so với HNXINDEX, UPCOM so với UPCOM — đúng vi mô thị trường nhà.
 * VNINDEX chỉ là mặc định cho HOSE/mã không rõ sàn. */
export function benchmarkIndexOf(exchange: string | null | undefined): 'VNINDEX' | 'HNXINDEX' | 'UPCOM' {
  if (exchange === 'HNX') return 'HNXINDEX';
  if (exchange === 'UPCOM') return 'UPCOM';
  return 'VNINDEX';
}

/** Biên độ dao động sàn (%): HOSE ±7, HNX ±10, UPCOM ±15 — theo quy định hiện hành */
export function priceBandPctOf(exchange: string | null | undefined): number {
  if (exchange === 'HNX') return 10;
  if (exchange === 'UPCOM') return 15;
  return 7;
}

/** Quét méo chuỗi giá: phiên đóng cửa-v-đóng cửa vượt biên độ sàn là KHÔNG THỂ xảy ra trong
 * giao dịch thường — nghĩa là chia tách/cổ tức cổ phiếu lớn (giá tham chiếu điều chỉnh) hoặc
 * tái giao dịch sau treo giò không biên. Cả hai đều làm méo MA/RSI/drawdown phía trước sự kiện.
 * Dung sai +0.5% bù làm tròn giá. Trả null khi chuỗi sạch. */
export function distortionScan(
  /** nến ngày CHRONOLOGICAL (cũ trước — chuẩn pipeline analyze, KHÔNG phải thứ tự rows của chart) */
  bars: { date?: string; close: number }[],
  bandPct: number,
): { events: number; worstPct: number; lastDate: string | null } | null {
  let events = 0;
  let worstPct = 0;
  let lastDate: string | null = null;
  // Chuẩn pipeline: chronological (cũ trước — như barsOf/datedBarsOf trả ra).
  // Cặp (prev=bars[i-1] cũ, cur=bars[i] mới), biên độ tính theo nến cũ làm mẫu.
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    const cur = bars[i].close;
    if (prev <= 0 || cur <= 0) continue;
    const pct = ((cur - prev) / prev) * 100;
    if (Math.abs(pct) > bandPct + 0.5) {
      events++;
      if (Math.abs(pct) > Math.abs(worstPct)) worstPct = Math.round(pct * 10) / 10;
      // Phiên méo là nến MỚI của cặp (ngày xảy ra điều chỉnh) — max ngày vì quét từ cũ tới mới
      const d = bars[i].date ?? null;
      if (d !== null && (lastDate === null || d > lastDate)) lastDate = d;
    }
  }
  return events === 0 ? null : { events, worstPct, lastDate };
}

export interface AnalyzeStockOptions {
  now?: Date;
  live?: LiveSessionInput;
  /** Nến phút phiên gần nhất (chart minute của mã) — có thì phân tích kèm ngữ cảnh intraday */
  minuteRows?: MinuteRow[] | null;
  /** Chart ngày của VNINDEX — có thì kèm sức mạnh tương đối so với thị trường */
  indexChart?: IndexChartResult | null;
  /** Sổ giá hiện tại (10 mức dư mua/dư bán) — có thì kèm diễn giải cung-cầu tức thời */
  depth?: DepthInput | null;
  /** Mã chỉ số chuẩn đã dùng cho indexChart — echo vào output để agent biết so với cái gì (mặc định VNINDEX) */
  benchmarkIndex?: string;
  /** Sàn của mã (HOSE/HNX/UPCOM) — để chọn đúng biên độ khi quét méo chuỗi giá do chia tách */
  exchange?: string | null;
  /** Giá khớp dự kiến phiên định kỳ (chỉ fetch khi đang ATO/ATC) — ngoài phiên null */
  auction?: { expectedPrice: number | null; expectedQty: number | null; at: string | null } | null;
}

export function analyzeStock(
  code: string,
  chart: StockChartResult,
  info: StockInfoResult | null,
  foreign?: { netQty: number | null } | null,
  opts: AnalyzeStockOptions = {},
): StockAnalysis | null {
  const now = opts.now ?? new Date();
  const live = opts.live ?? {};
  const bars = barsOf(chart);
  const reference = info && info.price !== null && info.change !== null ? info.price - info.change : null;
  const result = scoreStock({
    bars,
    ceiling: info?.upperLimit ?? null,
    floor: info?.lowerLimit ?? null,
    reference,
    foreignNet: foreign?.netQty ?? null,
  });
  if (!result) return null;
  const closes = result.bars.map((b) => b.close);
  const price = closes[closes.length - 1];
  const ceiling = info?.upperLimit ?? null;
  const floor = info?.lowerLimit ?? null;
  const patterns = detectPatterns(result.bars);
  const weeklyTrend = weeklyTrendOf(datedBarsOf(chart));
  const history = signalHistory(result.bars, result.signal.score, result.signal.label);
  // Thanh khoản theo tỷ đồng — lăng kính chuẩn của trader VN: dưới 1 tỷ/phiên gần như kẹt vị thế,
  // dưới 5 tỷ thì lệnh vài trăm triệu đã tự đẩy giá (trượt giá nghiêm trọng)
  const values20 = result.bars.slice(-20).map((b) => b.close * b.volume).filter((v) => v > 0);
  const avgDailyValue20Billion = values20.length >= 5 ? round2(values20.reduce((s, v) => s + v, 0) / values20.length / 1e9) : null;
  const liquidityFlags: string[] = [];
  if (avgDailyValue20Billion !== null && avgDailyValue20Billion < 1) {
    liquidityFlags.push(`THANH KHOẢN CỰC THẤP: trung bình chỉ ~${avgDailyValue20Billion} tỷ/phiên — khó thoát vị thế, lệnh nhỏ cũng đẩy giá, cân nhắc bỏ qua hoặc giữ size rất nhỏ`);
  } else if (avgDailyValue20Billion !== null && avgDailyValue20Billion < 5) {
    liquidityFlags.push(`thanh khoản thấp: trung bình ~${avgDailyValue20Billion} tỷ/phiên — lệnh vài trăm triệu đã trượt giá đáng kể, chia nhỏ lệnh và dùng LO`);
  }

  // Vùng tích lũy theo khối lượng — bổ sung cho levels (pivot theo giá): hỗ trợ/kháng cự theo TIỀN
  const profile = volumeProfile(result.bars);

  // Phân kỳ đa khung: ngày nói một đằng tuần nói một nẻo — agent phải biết
  const extraNotes: string[] = [];
  if (weeklyTrend.state === 'giảm' && result.signal.score >= 15) extraNotes.push('PHÂN KỲ KHUNG: tín hiệu ngày tích cực nhưng xu hướng tuần vẫn giảm — nhịp hồi trong downtrend, không phải đảo chiều');
  if (weeklyTrend.state === 'tăng' && result.signal.score <= -15) extraNotes.push('PHÂN KỲ KHUNG: tín hiệu ngày tiêu cực nhưng xu hướng tuần vẫn tăng — có thể là nhịp chỉnh trong uptrend');

  // Méo chuỗi giá do chia tách/cổ tức/treo giò — chỉ báo kỹ thuật nói dối khi chuỗi không điều chỉnh
  const distortion = distortionScan(datedBarsOf(chart).map((d) => ({ date: d.date, close: d.bar.close })), priceBandPctOf(opts.exchange));
  if (distortion !== null) {
    const when = distortion.lastDate ? `, gần nhất phiên ${distortion.lastDate}` : '';
    extraNotes.push(`MÉO CHUỖI GIÁ: ${distortion.events} phiên biến động đóng cửa vượt biên sàn (lớn nhất ${distortion.worstPct}%${when}) — gần như chắc chắn chia tách/cổ tức cổ phiếu hoặc tái giao dịch sau treo giò; MA/RSI/drawdown trước mốc đó méo, đọc chỉ báo thận trọng và ưu tiên các phiên gần`);
  }
  return {
    code,
    name: info?.name ?? null,
    price,
    changeRate: info?.changeRate ?? null,
    score: result.signal.score,
    label: result.signal.label,
    components: result.signal.components,
    riskFlags: [...(info?.tradingRestrictions ?? []), ...result.signal.riskFlags, ...liquidityFlags, ...breakdownFlag(result.bars, price)],
    dataNotes: [...result.signal.dataNotes, ...extraNotes],
    indicators: {
      sma20: round1(sma(closes, 20)),
      sma50: round1(sma(closes, 50)),
      sma100: round1(sma(closes, 100)),
      rsi14: round1(rsi(closes)),
      volatility20: round2(annualizedVolatility(closes, 20)),
      drawdownInSeries: round1(maxDrawdown(closes)),
      offSeriesHigh: round1(offHigh(closes)),
      high52w: info?.high250 ?? null,
      low52w: info?.low250 ?? null,
    },
    limits: {
      ceiling, floor, reference,
      roomToCeilingPct: ceiling !== null && reference !== null && reference > 0 ? round1(((ceiling - price) / reference) * 100) : null,
      roomToFloorPct: floor !== null && reference !== null && reference > 0 ? round1(((price - floor) / reference) * 100) : null,
    },
    levels: (() => {
      const sr = supportResistance(result.bars, 60);
      const a = atr(result.bars, 14);
      return {
        support: sr?.support ?? null,
        resistance: sr?.resistance ?? null,
        atr14: a !== null ? round1(a) : null,
        atr14Pct: a !== null && price > 0 ? round2((a / price) * 100) : null,
      };
    })(),
    patterns,
    weeklyTrend,
    history,
    session: sessionContext(now, live),
    intraday: opts.minuteRows
      ? intradayContext(opts.minuteRows, datedBarsOf(chart).map((d) => ({ date: d.date, close: d.bar.close, volume: d.bar.volume })), now)
      : null,
    depth: opts.depth ? analyzeDepth(opts.depth) : null,
    auction: (() => {
      if (!opts.auction || opts.auction.expectedPrice === null) return null;
      const ep = opts.auction.expectedPrice!;
      const ref = reference ?? info?.price ?? null;
      const vsRef = ref !== null && ref > 0 ? round2(((ep - ref) / ref) * 100) : null;
      const dir = vsRef !== null ? (vsRef > 0.3 ? `CAO HƠN tham chiếu ${vsRef}%` : vsRef < -0.3 ? `THẤP HƠN tham chiếu ${Math.abs(vsRef)}%` : 'sát tham chiếu') : 'không có tham chiếu để so';
      return {
        expectedPrice: ep,
        expectedQty: opts.auction.expectedQty ?? null,
        at: opts.auction.at ?? null,
        vsReferencePct: vsRef,
        note: `giá khớp dự kiến phiên định kỳ ${ep.toLocaleString('vi-VN')}đ (${dir})${opts.auction.at ? ` lúc ${opts.auction.at}` : ''} — con số thay đổi liên tục tới khi đóng phiên, không phải giá khớp chắc chắn`,
      };
    })(),
    relativeToIndex: opts.indexChart
      ? relativeStrength(
        datedBarsOf(chart).map((d) => ({ date: d.date, close: d.bar.close })),
        datedBarsOf(opts.indexChart).map((d) => ({ date: d.date, close: d.bar.close })),
      )
      : null,
    benchmarkIndex: opts.benchmarkIndex ?? 'VNINDEX',
    liquidity: { avgDailyValue20Billion },
    volumeProfile: profile,
    barCount: result.bars.length,
    disclaimer: 'phân tích kỹ thuật định lượng, không phải khuyến nghị mua/bán — agent và user tự quyết định',
  };
}

// ── Trạng thái thị trường (VNINDEX) ──────────────────

export type MarketRegime = 'uptrend' | 'downtrend' | 'sideways' | 'không rõ';

export interface MarketAnalysis {
  index: string;
  name: string;
  /** Điểm hiện tại */
  value: number | null;
  changeRate: number | null;
  regime: MarketRegime;
  regimeDetail: string;
  breadth: { rising: number | null; unchanged: number | null; falling: number | null; note: string | null };
  indicators: {
    sma20: number | null;
    sma50: number | null;
    rsi14: number | null;
    volatility20: number | null;
    drawdownInSeries: number | null;
    roc20: number | null;
  };
  riskFlags: string[];
  session: SessionContext;
  /** Ngữ cảnh intraday của chỉ số (gap, pace khối lượng toàn thị trường) — null khi không có nến phút */
  intraday: IntradayContext | null;
  /** Cấu trúc dòng tiền blue-chip: VN30 so với VNINDEX — null khi không lấy được nến VN30 */
  bluechip: BluechipStructure | null;
  barCount: number;
  disclaimer: 'trạng thái thị trường định lượng theo chỉ số, không phải dự báo — agent và user tự quyết định';
}

/** Cấu trúc dòng tiền theo vốn hóa: VN30 (30 blue-chip lớn nhất HOSE) so với VNINDEX toàn thị trường */
export interface BluechipStructure {
  /** biên độ VN30 trừ biên độ VNINDEX 20 phiên (điểm %) — dương: blue-chip dẫn dắt */
  diff20: number | null;
  diff5: number | null;
  verdict: 'blue-chip dẫn dắt' | 'dòng tiền lan small/midcap' | 'đồng đều các nhóm' | 'không đủ dữ liệu';
  note: string;
}

/**
 * Trạng thái thị trường từ chart ngày của chỉ số + độ rộng (nếu indexInfo có).
 * Regime: uptrend khi giá trên MA20 và MA20 trên MA50; downtrend ngược lại; còn lại sideways.
 */
export function analyzeMarket(index: IndexInfoResult | null, chart: IndexChartResult, opts: { now?: Date; live?: LiveSessionInput; minuteRows?: MinuteRow[] | null; vn30Chart?: IndexChartResult | null } = {}): MarketAnalysis {
  const now = opts.now ?? new Date();
  const live = opts.live ?? {};
  const bars = barsOf(chart);
  const closes = bars.map((b) => b.close);
  const price = closes.length ? closes[closes.length - 1] : null;
  const s20 = sma(closes, 20);
  const s50 = sma(closes, 50);
  const flags: string[] = [];

  let regime: MarketRegime = 'không rõ';
  let detail = 'thiếu dữ liệu nến để phân loại';
  if (price !== null && s20 !== null && s50 !== null) {
    if (price > s20 && s20 > s50) {
      regime = 'uptrend';
      detail = 'chỉ số trên MA20 và MA20 trên MA50 — xu hướng tăng';
    } else if (price < s20 && s20 < s50) {
      regime = 'downtrend';
      detail = 'chỉ số dưới MA20 và MA20 dưới MA50 — xu hướng giảm';
    } else {
      regime = 'sideways';
      detail = 'MA20/MA50 chưa xếp một chiều — đi ngang/chuyển pha';
    }
  }
  const r = rsi(closes);
  if (r !== null && r >= 70) flags.push(`RSI chỉ số ${r.toFixed(1)} — thị trường quá nóng, dễ rung lắc`);
  if (r !== null && r <= 30) flags.push(`RSI chỉ số ${r.toFixed(1)} — thị trường quá bán/hoảng loạn`);
  const dd = maxDrawdown(closes);
  if (dd !== null && dd < -15) flags.push(`từng drawdown ${dd.toFixed(1)}% trong chuỗi — thị trường từng sập`);

  let breadthNote: string | null = null;
  if (index && index.rising !== null && index.falling !== null && index.rising + index.falling > 0) {
    const ratio = index.rising / (index.rising + index.falling);
    breadthNote = `${index.rising} tăng / ${index.falling} giảm / ${index.unchanged ?? 0} đứng — tỉ lệ tăng ${(ratio * 100).toFixed(0)}%`;
    if (ratio > 0.7) flags.push('độ rộng rất tích cực (>70% mã tăng) — hưng phấn lan tỏa');
    if (ratio < 0.3) flags.push('độ rộng rất tiêu cực (<30% mã tăng) — bán lan tỏa');
    // Phân kỳ độ rộng: chỉ số tăng mà đa số giảm là điểm yếu
    if (index.changeRate !== null && index.changeRate > 0.5 && ratio < 0.4) flags.push('PHÂN KỲ: chỉ số tăng nhưng đa số mã giảm — điểm số do nhóm vốn hóa lớn kéo, thận trọng');
  }

  return {
    index: chart.code,
    name: index?.name ?? chart.name,
    value: index?.price ?? price,
    changeRate: index?.changeRate ?? null,
    regime,
    regimeDetail: detail,
    breadth: { rising: index?.rising ?? null, unchanged: index?.unchanged ?? null, falling: index?.falling ?? null, note: breadthNote },
    indicators: {
      sma20: round1(s20),
      sma50: round1(s50),
      rsi14: round1(r),
      volatility20: round2(annualizedVolatility(closes, 20)),
      drawdownInSeries: round1(dd),
      roc20: round1(roc(closes, 20)),
    },
    riskFlags: flags,
    session: sessionContext(now, live),
    intraday: opts.minuteRows
      ? intradayContext(opts.minuteRows, datedBarsOf(chart).map((d) => ({ date: d.date, close: d.bar.close, volume: d.bar.volume })), now)
      : null,
    bluechip: (() => {
      if (!opts.vn30Chart) return null;
      const vn30bars = datedBarsOf(opts.vn30Chart).map((d) => ({ date: d.date, close: d.bar.close }));
      const idxbars = datedBarsOf(chart).map((d) => ({ date: d.date, close: d.bar.close }));
      const rs = relativeStrength(vn30bars, idxbars);
      // Ngưỡng ±1.5%/20 phiên: VN30 thường sát VNINDEX nên chênh nhỏ đã có ý nghĩa cấu trúc
      let verdict: BluechipStructure['verdict'] = 'không đủ dữ liệu';
      let note = 'thiếu nến chung giữa hai chỉ số để so cấu trúc dòng tiền';
      const big = opts.vn30Chart.name ?? 'blue-chip';
      const wide = chart.name ?? 'chỉ số chung';
      if (rs.diff20 !== null) {
        if (rs.diff20 >= 1.5) {
          verdict = 'blue-chip dẫn dắt';
          note = `${big} vượt ${wide} ${rs.diff20} điểm %/20 phiên — tiền tập trung large-cap; sóng tăng (hoặc đỡ giảm) nhờ blue-chip, smallcap tụt hậu`;
        } else if (rs.diff20 <= -1.5) {
          verdict = 'dòng tiền lan small/midcap';
          note = `${big} chậm hơn ${wide} ${Math.abs(rs.diff20)} điểm %/20 phiên — tiền chạy vào midcap/penny, blue-chip chững; pha thị trường đầu cơ, rủi ro đảo chiều cao hơn`;
        } else {
          verdict = 'đồng đều các nhóm';
          note = `${big} sát ${wide} (chênh ${rs.diff20} điểm %/20 phiên) — dòng tiền trải đều các vốn hóa`;
        }
      }
      return { diff20: rs.diff20, diff5: rs.diff5, verdict, note };
    })(),
    barCount: bars.length,
    disclaimer: 'trạng thái thị trường định lượng theo chỉ số, không phải dự báo — agent và user tự quyết định',
  };
}

// ── Quét danh mục ────────────────────────────────────

export interface PortfolioPositionScan {
  code: string;
  name: string;
  qty: number | null;
  profitRate: number | null;
  /** Tỉ trọng trong danh mục theo giá trị hiện tại (%) */
  weightPct: number | null;
  /** Điểm tín hiệu kỹ thuật nếu đủ dữ liệu nến */
  score: number | null;
  label: SignalLabel | null;
  /** Stop tham chiếu = giá hiện tại − 2×ATR14, tròn XUỐNG theo bước giá sàn (đồng) — null khi thiếu dữ liệu.
   * Thị trường không có lệnh cắt lỗ tự động: đây là mức TỰ HỦY VỊ THẾ tham khảo, không phải khuyến nghị */
  suggestedStop: number | null;
  /** Khoảng cách từ giá hiện tại xuống suggestedStop (%) — độ rộng biên lắc của mã */
  stopDistancePct: number | null;
  /** Hỗ trợ 60 phiên gần nhất (đồng) — mốc kỹ thuật thay thế cho stop ATR */
  support: number | null;
  /** Tiền mất nếu mã này rơi đúng về suggestedStop (đồng) = qty × (giá − stop) — hạng mục của stress test danh mục */
  riskAtStopVnd: number | null;
  flags: string[];
}

export interface PortfolioScan {
  positions: PortfolioPositionScan[];
  /** Cờ rủi ro cấp danh mục — agent phải đọc trước */
  portfolioFlags: string[];
  totals: BalanceResult['totals'];
  /** Tỉ trọng tiền mặt/tài sản nếu ước được (%) */
  cashWeightPct: number | null;
  /** Điểm tín hiệu danh mục theo TỶ TRỌNG (bình quân gia quyền score của các mã có đủ dữ liệu).
   * Trả lời "tiền đang nằm ở mã tín hiệu tốt hay xấu" — null khi không có mã nào chấm được. */
  weightedScore: number | null;
  /** So với thị trường: bao nhiêu vị thế mạnh/yếu hơn VNINDEX (chỉ đếm mã có dữ liệu tương đối) */
  marketComparison: { stronger: number; weaker: number; inline: number; noData: number };
  positionsWithoutData: string[];
  /** Sức khỏe margin cấp tài khoản — chỉ có khi đang dư nợ (debt > 0) và đủ dữ liệu.
   * null khi không vay margin (đa số) hoặc thiếu số liệu balances. */
  marginHealth: {
    debt: number;
    totalAssets: number;
    /** Tỷ lệ tài sản ròng/tổng tài sản ước tính (%) — THÔ, không kể chiết khấu tài sản đảm bảo */
    estimatedEquityRatioPct: number;
    riskLevel: 'bình thường' | 'theo dõi' | 'SÁT CALL MARGIN';
    note: string;
  } | null;
  /** Stress test: nếu thị trường giảm ĐỒNG LOẠT 2×ATR mỗi mã (kịch bản risk-off thật) thì danh mục mất bao nhiêu.
   * null khi không có vị thế nào đủ dữ liệu ATR để đo. */
  stressTest: {
    /** Tổng tiền mất trong kịch bản (đồng) */
    lossVnd: number;
    /** Mất bao nhiêu % tài sản ròng ước tính — null khi thiếu số tài sản */
    lossPctOfAssets: number | null;
    /** Số vị thế đo được / tổng số vị thế */
    positionsPriced: number;
    positionsTotal: number;
    note: string;
  } | null;
  disclaimer: 'quét rủi ro định lượng trên danh mục hiện tại, không phải khuyến nghị — agent và user tự quyết định';
}

/**
 * Quét danh mục: cờ tập trung, vị thế lỗ sâu, margin, T+2.
 * scores: map mã → StockAnalysis đã phân tích riêng (route tự lặp gọi). Thiếu mã thì score null.
 * opts.rights/loans: dữ liệu account-wide fetch kèm — quyền mua chưa đăng ký và cảnh báo margin
 * là rủi ro mất tiền THẬT phải hiện ngay trong rà soát danh mục, không đợi agent gọi endpoint riêng.
 */
export function scanPortfolio(
  balance: BalanceResult,
  scores: ReadonlyMap<string, StockAnalysis | null>,
  opts: { rights?: { warnings: string[]; pendingCount: number } | null; loans?: { warnings: string[]; totalRemainPrincipal: number | null } | null } = {},
): PortfolioScan {
  const positions: PortfolioPositionScan[] = [];
  const flags: string[] = [];
  const noData: string[] = [];
  const totalEval = balance.holdings.reduce((a, h) => a + (h.evalAmount ?? 0), 0);

  for (const h of balance.holdings) {
    const analysis = scores.get(h.code) ?? null;
    if (!scores.has(h.code) || scores.get(h.code) === null) noData.push(h.code);
    const weight = totalEval > 0 && h.evalAmount !== null ? (h.evalAmount / totalEval) * 100 : null;
    const posFlags: string[] = [...(analysis?.riskFlags ?? [])];
    if (weight !== null && weight > 40) posFlags.push(`tỉ trọng ${weight.toFixed(0)}% danh mục — tập trung quá mức một mã`);
    else if (weight !== null && weight > 25) posFlags.push(`tỉ trọng ${weight.toFixed(0)}% danh mục — khá tập trung`);
    if (h.profitRate !== null && h.profitRate < -20) posFlags.push(`đang lỗ ${h.profitRate.toFixed(1)}% — vị thế lỗ sâu, cần quyết định cắt hay giữ có lý do`);
    if (h.qty !== null && h.sellableQty !== null && h.sellableQty < h.qty) posFlags.push(`${h.qty - h.sellableQty}cp chưa về (T+2) — chưa bán được ngay`);
    if (h.qty !== null && h.qty % 100 !== 0) posFlags.push(`${h.qty % 100}cp lô lẻ trong vị thế — lô lẻ chỉ khớp phiên liên tục, thanh khoản yếu và thường khớp giá xấu hơn lô chẵn`);
    // Stop tham chiếu theo biên lắc thật của mã — ATR đã tính sẵn trong phân tích, không tốn thêm call.
    // Tròn XUỐNG theo bước giá sàn: stop xa hơn một chút là chiều an toàn (không bị quét bởi nhiễu).
    let suggestedStop: number | null = null;
    let stopDistancePct: number | null = null;
    const support = analysis?.levels?.support ?? null;
    if (analysis && analysis.levels?.atr14 != null && analysis.price > 0) {
      const listed = searchListing(h.code);
      const raw = analysis.price - 2 * (analysis.levels?.atr14 ?? 0);
      const step = listed ? tickStep(listed.exchange, raw) : 1;
      suggestedStop = Math.floor(raw / step) * step;
      if (suggestedStop <= 0) suggestedStop = null;
      else {
        stopDistancePct = Math.round(((analysis.price - suggestedStop) / analysis.price) * 1000) / 10;
      }
    }
    const riskAtStopVnd = suggestedStop !== null && h.qty !== null && analysis
      ? Math.round(h.qty * (analysis.price - suggestedStop))
      : null;
    positions.push({
      code: h.code,
      name: h.name,
      qty: h.qty,
      profitRate: h.profitRate,
      weightPct: weight !== null ? Math.round(weight * 10) / 10 : null,
      score: analysis?.score ?? null,
      label: analysis?.label ?? null,
      suggestedStop,
      stopDistancePct,
      support,
      riskAtStopVnd,
      flags: posFlags,
    });
  }

  positions.sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0));
  if (balance.holdings.length === 1 && totalEval > 0) flags.push('danh mục chỉ một mã — rủi ro tập trung tối đa');
  const losing = positions.filter((p) => (p.profitRate ?? 0) < -10).length;
  if (losing >= Math.ceil(positions.length / 2) && positions.length > 1) flags.push(`${losing}/${positions.length} vị thế lỗ trên 10% — danh mục đang thua thiệt lan rộng`);

  // Rủi ro account-wide chảy vào rà soát danh mục — quyền mua bỏ quên và lãi phạt margin
  // là mất tiền thật dù danh mục có đẹp đến đâu
  for (const w of opts.rights?.warnings ?? []) flags.push(`[quyền] ${w}`);
  for (const w of opts.loans?.warnings ?? []) flags.push(`[margin] ${w}`);
  // Dư nợ margin THẬT thay ước tính khi có — con số chính xác từ khoản vay
  if (opts.loans?.totalRemainPrincipal != null && opts.loans.totalRemainPrincipal > 0) {
    flags.push(`dư nợ margin thật ${Math.round(opts.loans.totalRemainPrincipal).toLocaleString('vi-VN')}đ — rủi ro đòn bẩy: thị trường giảm sâu có thể bị force sell, xem /api/loans cho hạn trả`);
  }

  // Ước tỉ trọng tiền: tài sản ước tính trừ giá trị cổ phiếu
  let cashWeightPct: number | null = null;
  const assets = balance.totals.estimatedAssets;
  if (assets !== null && assets > 0) {
    const cash = assets - totalEval;
    cashWeightPct = Math.round((cash / assets) * 1000) / 10;
    // Ước tính chỉ khi CHƯA có dư nợ thật từ loans — có số thật rồi thì ước tính là nhiễu trùng lặp
    const hasExactDebt = opts.loans?.totalRemainPrincipal != null && opts.loans.totalRemainPrincipal > 0;
    if (cash < 0 && !hasExactDebt) flags.push(`giá trị cổ phiếu vượt tài sản ròng ước tính ${Math.abs(cash).toLocaleString('vi-VN')}đ — đang dùng margin, rủi ro đòn bẩy`);
    else if (cashWeightPct < 10) flags.push(`tiền mặt chỉ còn ${cashWeightPct.toFixed(0)}% tài sản — gần full margin/full cổ, không còn dư địa mua khi thị trường chỉnh`);
  }

  // Điểm danh mục theo tỷ trọng — tiền nằm ở mã tín hiệu tốt hay xấu
  let weightedScore: number | null = null;
  {
    let num = 0;
    let den = 0;
    for (const pos of positions) {
      if (pos.score !== null && pos.weightPct !== null) {
        num += pos.score * pos.weightPct;
        den += pos.weightPct;
      }
    }
    if (den > 0) {
      weightedScore = Math.round(num / den);
      if (weightedScore <= -20) flags.push(`điểm danh mục theo tỷ trọng ${weightedScore} — phần lớn tiền đang nằm ở mã tín hiệu XẤU, cân nhắc cơ cấu lại`);
      else if (weightedScore >= 20) flags.push(`điểm danh mục theo tỷ trọng +${weightedScore} — phần lớn tiền đang ở mã tín hiệu tốt`);
    }
  }
  // So với thị trường: đếm vị thế mạnh/yếu hơn VNINDEX
  const marketComparison = { stronger: 0, weaker: 0, inline: 0, noData: 0 };
  for (const h of balance.holdings) {
    const verdict = scores.get(h.code)?.relativeToIndex?.verdict;
    if (verdict === 'mạnh hơn thị trường') marketComparison.stronger++;
    else if (verdict === 'yếu hơn thị trường') marketComparison.weaker++;
    else if (verdict === 'ngang thị trường') marketComparison.inline++;
    else marketComparison.noData++;
  }
  const compared = marketComparison.stronger + marketComparison.weaker + marketComparison.inline;
  if (compared >= 2 && marketComparison.weaker > compared / 2) {
    flags.push(`${marketComparison.weaker}/${compared} vị thế YẾU HƠN chỉ số chuẩn sàn nhà — danh mục đang bị bỏ lại phía sau thị trường, xem lại từng mã yếu`);
  }

  // Sức khỏe margin cấp tài khoản: tỷ lệ tài sản ròng/tổng tài sản. Call margin là sự kiện mất tiền
  // nghiêm trọng nhất của margin trader — force sell bán giải chấp không theo ý user, thường đúng đáy.
  // Ước tính THÔ: tỷ lệ thật của DNSE chiết khấu tài sản đảm bảo theo từng mã (haircut) nên THẤP Hơn
  // con số ở đây — ngưỡng cảnh báo phải có đệm an toàn trên maintenanceRate chuẩn 40%.
  let marginHealth: PortfolioScan['marginHealth'] = null;
  {
    const debt = balance.totals.debt;
    const cashBal = balance.totals.cash;
    if (debt !== null && debt !== undefined && debt > 0 && cashBal !== null && cashBal !== undefined) {
      const totalAssets = cashBal + totalEval;
      if (totalAssets > 0) {
        const ratioPct = Math.round(((totalAssets - debt) / totalAssets) * 1000) / 10;
        const riskLevel = ratioPct < 45 ? 'SÁT CALL MARGIN' : ratioPct < 55 ? 'theo dõi' : 'bình thường';
        marginHealth = {
          debt,
          totalAssets,
          estimatedEquityRatioPct: ratioPct,
          riskLevel,
          note: 'ước tính THÔ không kể chiết khấu tài sản đảm bảo theo từng mã — tỷ lệ ký quỹ THẬT trên app DNSE thường thấp hơn con số này. Ngưỡng call margin chuẩn là 40% (maintenanceRate trong packages): dưới 45% là vùng nguy hiểm, dưới 55% nên theo dõi sát. Kiểm chính xác trên app DNSE trước quyết định margin',
        };
        if (riskLevel === 'SÁT CALL MARGIN') {
          flags.push(`[margin] tỷ lệ tài sản ròng ước tính chỉ còn ~${ratioPct}% — SÁT ngưỡng call margin 40%: sàn có thể force sell bán giải chấp BẤT KỲ LÚC NÀO khi thị trường giảm thêm. Cần nạp tiền hoặc bán bớt vị thế NGAY, không chờ giá hồi`);
        } else if (riskLevel === 'theo dõi') {
          flags.push(`[margin] tỷ lệ tài sản ròng ước tính ~${ratioPct}% — còn đệm trước call margin nhưng không nhiều: một phiên giảm mạnh của danh mục là có thể chạm vùng nguy hiểm`);
        }
      }
    }
  }

  // Stress test danh mục: cộng dồn tiền mất nếu mọi mã cùng rơi về stop 2×ATR.
  // Kịch bản giảm đồng loạt là chuyện thật trên TTCK VN (risk-off theo bầu cử Mỹ, tin vĩ mô, thanh khoản hệ thống)
  // — beta danh mục cao nghĩa là các mã tương quan mạnh nhau đúng lúc xấu nhất.
  let stressTest: PortfolioScan['stressTest'] = null;
  {
    const priced = positions.filter((x) => x.riskAtStopVnd !== null);
    if (priced.length > 0) {
      const lossVnd = priced.reduce((a, x) => a + (x.riskAtStopVnd ?? 0), 0);
      const assetsForPct = balance.totals.estimatedAssets;
      const lossPctOfAssets = assetsForPct !== null && assetsForPct > 0 ? Math.round((lossVnd / assetsForPct) * 1000) / 10 : null;
      stressTest = {
        lossVnd,
        lossPctOfAssets,
        positionsPriced: priced.length,
        positionsTotal: positions.length,
        note: 'kịch bản mọi vị thế cùng rơi về stop 2×ATR14 của từng mã — xấp xỉ một phiên risk-off nặng, KHÔNG phải dự báo. Giới hạn nhiệt danh mục kiểu chuyên nghiệp thường 4-6% tài sản',
      };
      if (lossPctOfAssets !== null && lossPctOfAssets > 8) {
        flags.push(`stress test: nếu thị trường giảm đồng loạt về vùng stop 2×ATR thì danh mục mất ~${Math.round(lossVnd).toLocaleString('vi-VN')}đ (${lossPctOfAssets}% tài sản) — vượt ngưỡng nhiệt 8%: giảm size hoặc siết stop các vị thế lớn nhất`);
      }
    }
  }

  return {
    positions,
    portfolioFlags: flags,
    totals: balance.totals,
    cashWeightPct,
    weightedScore,
    marketComparison,
    positionsWithoutData: noData,
    marginHealth,
    stressTest,
    disclaimer: 'quét rủi ro định lượng trên danh mục hiện tại, không phải khuyến nghị — agent và user tự quyết định',
  };
}
