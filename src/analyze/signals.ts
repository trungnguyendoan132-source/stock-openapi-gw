/**
 * Chấm điểm tín hiệu composite cho một chuỗi nến ngày — trái tim của lớp decision-support.
 * Nguyên tắc: MỌI điểm đều giải thích được (mỗi component trả lý do tiếng Việt kèm con số),
 * không hộp đen. Agent (Muse) đọc score + components + riskFlags rồi tự ra quyết định —
 * relay không tự ý khuyến nghị mua/bán, chỉ cung cấp phân tích định lượng trung thực.
 * Chuyên biệt TTCK Việt Nam: biên trần/sàn, T+2, khối ngoại, thanh khoản.
 */

import {
  advanceCount, annualizedVolatility, atr, bollinger, macd, maxDrawdown, offHigh, roc, rsi, rsiDivergence, sma,
  supportResistance, volumeRatio, type Bar, type BollingerResult, type MacdResult,
} from './indicators.ts';

/** Một thành phần điểm: tên, điểm đóng góp, giải thích đọc được */
export interface ScoreComponent {
  key: 'trend' | 'momentum' | 'volume' | 'position' | 'volatility' | 'foreign' | 'breakout';
  label: string;
  points: number;
  detail: string;
}

export type SignalLabel = 'tích cực' | 'khả quan' | 'trung tính' | 'thận trọng' | 'tiêu cực';

export interface StockSignal {
  /** Điểm tổng -100..+100 */
  score: number;
  label: SignalLabel;
  components: ScoreComponent[];
  /** Cờ rủi ro không chấm điểm nhưng agent phải đọc trước khi quyết (VD: sát trần, quá nóng) */
  riskFlags: string[];
  /** Cảnh báo chất lượng dữ liệu (mã mới niêm yết, chuỗi ngắn) */
  dataNotes: string[];
}

export interface SignalInput {
  /** Chuỗi nến ngày CŨ TRƯỚC → MỚI SAU */
  bars: Bar[];
  /** Giá trần/sàn/tham chiếu hôm nay (đồng) — có thì chấm vị trí sát biên. Không có thì null */
  ceiling?: number | null;
  floor?: number | null;
  reference?: number | null;
  /** Khối ngoại ròng gần nhất (cổ phần, mua dương bán âm) và trung bình 5 phiên — có thì chấm dòng ngoại */
  foreignNet?: number | null;
  foreignNet5dAvg?: number | null;
}

function labelOf(score: number): SignalLabel {
  if (score >= 40) return 'tích cực';
  if (score >= 15) return 'khả quan';
  if (score > -15) return 'trung tính';
  if (score > -40) return 'thận trọng';
  return 'tiêu cực';
}

const fmt = (n: number, digits = 1) => n.toFixed(digits);
const pct = (n: number | null, digits = 1) => (n === null ? 'không rõ' : `${fmt(n, digits)}%`);
const vnd = (n: number) => n.toLocaleString('vi-VN');

/** Điểm xu hướng ±30: xếp chồng MA + MACD */
function trendScore(closes: readonly number[], macdRes: MacdResult | null): ScoreComponent {
  const price = closes[closes.length - 1];
  const s20 = sma(closes, 20);
  const s50 = sma(closes, 50);
  const s100 = sma(closes, 100);
  let pts = 0;
  const why: string[] = [];
  if (s20 !== null) {
    if (price > s20) { pts += 5; why.push('giá trên MA20'); } else { pts -= 5; why.push('giá dưới MA20'); }
  }
  if (s20 !== null && s50 !== null) {
    if (s20 > s50) { pts += 8; why.push('MA20 trên MA50 (xu hướng trung hạn tăng)'); } else { pts -= 8; why.push('MA20 dưới MA50 (xu hướng trung hạn giảm)'); }
  }
  if (s50 !== null && s100 !== null) {
    if (s50 > s100) { pts += 7; why.push('MA50 trên MA100 (xu hướng dài hạn tăng)'); } else { pts -= 7; why.push('MA50 dưới MA100 (xu hướng dài hạn giảm)'); }
  }
  if (macdRes) {
    if (macdRes.histogram > 0) { pts += 5; why.push('MACD histogram dương'); } else { pts -= 5; why.push('MACD histogram âm'); }
    if (macdRes.prevHistogram !== null) {
      if (macdRes.histogram > macdRes.prevHistogram) { pts += 5; why.push('histogram đang mở rộng'); } else { pts -= 5; why.push('histogram đang thu hẹp'); }
    }
  }
  return { key: 'trend', label: 'Xu hướng', points: pts, detail: why.length ? why.join('; ') : 'thiếu dữ liệu MA/MACD' };
}

/** Điểm động lượng ±20: RSI + ROC. RSI quá nóng/quá bán là riskFlags chứ không cộng điểm */
function momentumScore(closes: readonly number[], rsiNow: number | null): { comp: ScoreComponent; flags: string[] } {
  let pts = 0;
  const why: string[] = [];
  const flags: string[] = [];
  if (rsiNow !== null) {
    if (rsiNow >= 55) { pts += 8; why.push(`RSI14 ${fmt(rsiNow)} — động lượng mạnh`); }
    else if (rsiNow >= 45) { why.push(`RSI14 ${fmt(rsiNow)} — trung tính`); }
    else if (rsiNow >= 35) { pts -= 4; why.push(`RSI14 ${fmt(rsiNow)} — động lượng yếu`); }
    else { pts -= 8; why.push(`RSI14 ${fmt(rsiNow)} — động lượng rất yếu`); }
    if (rsiNow >= 70) flags.push(`RSI14 ${fmt(rsiNow)} vùng quá nóng (≥70) — cẩn trọng đuổi mua`);
    if (rsiNow <= 30) flags.push(`RSI14 ${fmt(rsiNow)} vùng quá bán (≤30) — nếu bắt đáy thì nhớ quá bán không có nghĩa đáng mua trong downtrend`);
  }
  const r10 = roc(closes, 10);
  const r20 = roc(closes, 20);
  if (r10 !== null) {
    if (r10 > 3) { pts += 6; why.push(`tăng ${fmt(r10)}% trong 10 phiên`); }
    else if (r10 < -3) { pts -= 6; why.push(`giảm ${fmt(-r10)}% trong 10 phiên`); }
    else why.push(`biến động 10 phiên ${fmt(r10)}%`);
  }
  if (r20 !== null) {
    if (r20 > 5) { pts += 6; why.push(`tăng ${fmt(r20)}% trong 20 phiên`); }
    else if (r20 < -5) { pts -= 6; why.push(`giảm ${fmt(-r20)}% trong 20 phiên`); }
  }
  return { comp: { key: 'momentum', label: 'Động lượng', points: pts, detail: why.join('; ') || 'thiếu dữ liệu' }, flags };
}

/** Điểm khối lượng ±15: volume đột biến đi kèm hướng giá + nhịp phiên tăng/giảm */
function volumeScore(bars: readonly Bar[]): { comp: ScoreComponent; flags: string[]; notes: string[] } {
  const closes = bars.map((b) => b.close);
  const vols = bars.map((b) => b.volume);
  const ratio = volumeRatio(vols, 20);
  const last = bars[bars.length - 1];
  let pts = 0;
  const why: string[] = [];
  const flags: string[] = [];
  const notes: string[] = [];
  if (ratio !== null) {
    const upDay = last.close >= last.open;
    if (ratio >= 1.5) {
      if (upDay) { pts += 10; why.push(`khối lượng gấp ${fmt(ratio)}× trung bình 20 phiên kèm phiên tăng — dòng tiền vào`); }
      else { pts -= 10; why.push(`khối lượng gấp ${fmt(ratio)}× trung bình 20 phiên kèm phiên giảm — dòng tiền ra`); }
    } else if (ratio >= 0.8) {
      why.push(`khối lượng ${fmt(ratio)}× trung bình 20 phiên`);
    } else {
      pts -= 2;
      why.push(`khối lượng chỉ ${fmt(ratio)}× trung bình — thị trường thờ ơ`);
    }
  }
  const adv = advanceCount(closes, 10);
  if (adv) {
    if (adv.up >= 7) { pts += 5; why.push(`${adv.up}/10 phiên gần nhất tăng`); }
    else if (adv.down >= 7) { pts -= 5; why.push(`${adv.down}/10 phiên gần nhất giảm`); }
    else why.push(`10 phiên gần nhất: ${adv.up} tăng/${adv.down} giảm/${adv.flat} đứng`);
  }
  // Phân kỳ khối lượng-giá đa phiên: giá đi một hướng 10 phiên nhưng khối lượng 5 phiên gần
  // suy giảm mạnh so với 5 phiên trước — đà đi thiếu lực tham gia. Khác với khối lượng một phiên
  // ở trên: đây là XU HƯỚNG thanh khoản, không phải sự kiện đơn lẻ.
  if (bars.length >= 30) {
    const priceChg10 = ((closes[closes.length - 1] - closes[closes.length - 11]) / closes[closes.length - 11]) * 100;
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const recent5 = mean(vols.slice(-5));
    const prior5 = mean(vols.slice(-10, -5));
    if (prior5 > 0) {
      const volTrend = recent5 / prior5;
      if (priceChg10 > 3 && volTrend < 0.7) {
        pts -= 4;
        flags.push(`giá tăng ${fmt(priceChg10)}% trong 10 phiên nhưng khối lượng suy giảm còn ${fmt(volTrend, 1)}× — đà tăng thiếu lực tham gia, dễ chững lại hoặc đảo chiều khi hết đà`);
        why.push('khối lượng suy giảm trong khi giá tăng — phân kỳ tham gia');
      } else if (priceChg10 < -3 && volTrend < 0.7) {
        notes.push(`giá giảm ${fmt(-priceChg10)}% trong 10 phiên nhưng khối lượng cạn dần (${fmt(volTrend, 1)}×) — lực bán yếu đi, nhịp giảm có thể sắp ngừng`);
      } else if (priceChg10 > 3 && volTrend > 1.4) {
        notes.push(`giá tăng ${fmt(priceChg10)}% kèm khối lượng mở rộng ${fmt(volTrend, 1)}× qua 10 phiên — đà tăng có dòng tiền thật ủng hộ`);
      }
    }
  }
  return { comp: { key: 'volume', label: 'Khối lượng', points: pts, detail: why.join('; ') || 'thiếu dữ liệu' }, flags, notes };
}

/** Điểm vị trí giá ±20: vùng đỉnh/đáy chu kỳ, hỗ trợ/kháng cự, sát biên trần/sàn */
function positionScore(input: SignalInput, closes: readonly number[], bb: BollingerResult | null): { comp: ScoreComponent; flags: string[] } {
  const bars = input.bars;
  const price = closes[closes.length - 1];
  let pts = 0;
  const why: string[] = [];
  const flags: string[] = [];
  const off = offHigh(closes);
  if (off !== null) {
    if (off > -3) { pts += 6; why.push(`giá sát vùng đỉnh chuỗi (${fmt(off)}%) — động lượng vượt đỉnh`); }
    else if (off < -25) { pts -= 6; why.push(`giá cách đỉnh chuỗi ${fmt(-off)}% — chuỗi giảm sâu`); }
    else why.push(`giá cách đỉnh chuỗi ${fmt(-off)}%`);
  }
  const sr = supportResistance(bars, 60);
  if (sr && price > 0) {
    const toSupport = ((price - sr.support) / price) * 100;
    const toResist = ((sr.resistance - price) / price) * 100;
    if (toSupport >= 0 && toSupport < 3) { pts += 4; why.push(`giá cách hỗ trợ ${vnd(sr.support)}đ chỉ ${fmt(toSupport)}%`); }
    if (toResist >= 0 && toResist < 3) { pts -= 4; why.push(`giá cách kháng cự ${vnd(sr.resistance)}đ chỉ ${fmt(toResist)}%`); }
  }
  if (bb) {
    if (bb.percentB > 1) flags.push(`giá vượt ngoài dải Bollinger trên (%B ${fmt(bb.percentB, 2)}) — quá nóng ngắn hạn, dễ rung lắc`);
    else if (bb.percentB < 0) flags.push(`giá xuyên dải Bollinger dưới (%B ${fmt(bb.percentB, 2)}) — lực bán mạnh bất thường`);
  }
  // Chuyên biệt TTCK Việt Nam: sát trần/sàn thì thanh khoản một phía mất ý nghĩa thường
  if (input.ceiling && input.reference && price > 0) {
    const roomUp = ((input.ceiling - price) / input.reference) * 100;
    if (roomUp < 1) flags.push(`giá sát TRẦN (cách ${vnd(input.ceiling)}đ dưới 1%) — không nên đuổi mua: treo lệnh không khớp, rủi ro đảo chiều cuối phiên`);
  }
  if (input.floor && input.reference && price > 0) {
    const roomDown = ((price - input.floor) / input.reference) * 100;
    if (roomDown < 1) flags.push(`giá sát SÀN (cách ${vnd(input.floor)}đ dưới 1%) — bán không khớp được, tâm lý hoảng loạn, không bắt dao rơi`);
  }
  return { comp: { key: 'position', label: 'Vị trí giá', points: pts, detail: why.join('; ') || 'thiếu dữ liệu' }, flags };
}

/** Điểm biến động ±15 (chủ yếu trừ): biến động cao = rủi ro cao */
function volatilityScore(closes: readonly number[], bars: readonly Bar[], bb: BollingerResult | null): { comp: ScoreComponent; notes: string[] } {
  let pts = 0;
  const why: string[] = [];
  const notes: string[] = [];
  const vol = annualizedVolatility(closes, 20);
  if (vol !== null) {
    const pctVol = vol * 100;
    if (pctVol > 60) { pts -= 8; why.push(`biến động quy năm ${fmt(pctVol)}% — rất mạnh`); }
    else if (pctVol > 40) { pts -= 4; why.push(`biến động quy năm ${fmt(pctVol)}% — cao`); }
    else why.push(`biến động quy năm ${fmt(pctVol)}%`);
  }
  const a = atr(bars, 14);
  const price = closes[closes.length - 1];
  if (a !== null && price > 0) {
    const atrPct = (a / price) * 100;
    if (atrPct > 5) { pts -= 5; why.push(`ATR14 ${fmt(atrPct)}% giá — biên lắc rộng mỗi phiên`); }
  }
  if (bb && bb.bandwidth < 0.08) notes.push('dải Bollinger đang bóp chặt (squeeze) — thường báo trước nhịp bùng nổ, nhưng không nói hướng');
  return { comp: { key: 'volatility', label: 'Biến động', points: pts, detail: why.join('; ') || 'thiếu dữ liệu' }, notes };
}

/**
 * Điểm breakout ±10: vượt đỉnh/đáy 20 phiên của chính phiên hiện tại — tín hiệu momentum kinh điển TTCK VN.
 * Khác với "sát đỉnh" của vị trí giá: đây là HÀNH ĐỘNG vượt, không phải vị trí. Khối lượng xác nhận
 * là then chốt — breakout cạn volume trên TTCK VN rất hay là bull trap kéo xả.
 */
function breakoutScore(bars: readonly Bar[]): ScoreComponent {
  if (bars.length < 25) return { key: 'breakout', label: 'Breakout', points: 0, detail: 'chuỗi ngắn hơn 25 nến — không đo breakout' };
  const last = bars[bars.length - 1];
  const prior = bars.slice(-21, -1); // 20 phiên TRƯỚC phiên hiện tại — không gồm hiện tại
  const priorHigh = Math.max(...prior.map((b) => b.high));
  const priorLow = Math.min(...prior.map((b) => b.low));
  const vols = bars.map((b) => b.volume);
  const vr = volumeRatio(vols, 20);

  if (last.close > priorHigh) {
    let pts = 6;
    const why = [`đóng cửa vượt đỉnh 20 phiên (${vnd(priorHigh)}đ) — breakout xu hướng tăng`];
    if (vr !== null && vr >= 1.5) {
      pts += 4;
      why.push(`khối lượng gấp ${fmt(vr, 1)} lần trung bình — breakout có lực xác nhận`);
    } else if (vr !== null && vr < 1) {
      pts -= 2;
      why.push(`khối lượng chỉ bằng ${fmt(vr, 1)} lần trung bình — breakout thiếu xác nhận, coi chừng bull trap`);
    }
    return { key: 'breakout', label: 'Breakout', points: pts, detail: why.join('; ') };
  }
  if (last.close < priorLow) {
    let pts = -6;
    const why = [`đóng cửa xuyên đáy 20 phiên (${vnd(priorLow)}đ) — breakdown xu hướng giảm`];
    if (vr !== null && vr >= 1.5) {
      pts -= 4;
      why.push(`khối lượng gấp ${fmt(vr, 1)} lần trung bình — lực bán tháo xác nhận breakdown`);
    } else {
      why.push('khối lượng không đột biến — breakdown dạng trôi nền');
    }
    return { key: 'breakout', label: 'Breakout', points: pts, detail: why.join('; ') };
  }
  return { key: 'breakout', label: 'Breakout', points: 0, detail: 'trong biên 20 phiên — không breakout/breakdown' };
}

/** Điểm dòng ngoại ±10 (khối ngoại — chuyên biệt TTCK Việt Nam) */
function foreignScore(input: SignalInput): ScoreComponent | null {
  if (input.foreignNet === null || input.foreignNet === undefined) return null;
  const net = input.foreignNet;
  const avg = input.foreignNet5dAvg ?? null;
  let pts = 0;
  const why: string[] = [];
  if (net > 0 && (avg === null || avg > 0)) { pts += 8; why.push('khối ngoại mua ròng phiên gần nhất và trung bình 5 phiên dương — dòng ngoại ủng hộ'); }
  else if (net > 0) { pts += 4; why.push('khối ngoại mua ròng phiên gần nhất nhưng trung bình 5 phiên âm'); }
  else if (net < 0 && (avg === null || avg < 0)) { pts -= 8; why.push('khối ngoại bán ròng phiên gần nhất và trung bình 5 phiên âm — dòng ngoại thoát'); }
  else if (net < 0) { pts -= 4; why.push('khối ngoại bán ròng phiên gần nhất nhưng trung bình 5 phiên dương'); }
  else why.push('khối ngoại cân bằng phiên gần nhất');
  return { key: 'foreign', label: 'Khối ngoại', points: pts, detail: why.join('; ') };
}

/**
 * Chấm điểm tổng hợp một chuỗi nến. Trả null khi chuỗi quá ngắn để nói gì (<20 nến).
 * Score clamp ±100. Tổng thành phần tối đa lý thuyết 110 — các thành phần thiếu dữ liệu đóng góp 0.
 */
export function scoreStock(input: SignalInput): { signal: StockSignal; bars: Bar[] } | null {
  const bars = input.bars.filter((b) => b.close > 0);
  if (bars.length < 20) return null;
  const closes = bars.map((b) => b.close);
  const macdRes = macd(closes);
  const bb = bollinger(closes);
  const rsiNow = rsi(closes);

  const trend = trendScore(closes, macdRes);
  const momentum = momentumScore(closes, rsiNow);
  const volumeRes = volumeScore(bars);
  const volume = volumeRes.comp;
  const position = positionScore(input, closes, bb);
  const volatility = volatilityScore(closes, bars, bb);
  const foreign = foreignScore(input);
  const breakout = breakoutScore(bars);

  const components = [trend, momentum.comp, volume, position.comp, volatility.comp, breakout, ...(foreign ? [foreign] : [])];
  const raw = components.reduce((a, c) => a + c.points, 0);
  const score = Math.max(-100, Math.min(100, raw));

  const divergence = rsiDivergence(closes);
  const dataNotes: string[] = [...volatility.notes, ...volumeRes.notes];
  if (divergence.bullish) dataNotes.push(divergence.bullish);
  if (bars.length < 60) dataNotes.push(`chuỗi chỉ ${bars.length} nến — MA50/MA100 và vị trí 52 tuần thiếu tin cậy`);
  if (bars.length < 120) dataNotes.push('chuỗi ngắn hơn một vụ phân tích đầy đủ (~120 nến) — đọc điểm với thận trọng');
  const dd = maxDrawdown(closes);
  if (dd !== null && dd < -40) dataNotes.push(`từng có drawdown ${fmt(dd)}% trong chuỗi — cổ phiếu từng sập sâu`);

  return {
    signal: {
      score,
      label: labelOf(score),
      components,
      riskFlags: [...momentum.flags, ...position.flags, ...volumeRes.flags, ...(divergence.bearish ? [divergence.bearish] : [])],
      dataNotes,
    },
    bars,
  };
}
