/**
 * Chỉ báo kỹ thuật thuần hàm cho lớp decision-support: xác định (deterministic), không trạng thái,
 * không gọi mạng. Input là chuỗi giá CŨ TRƯỚC → MỚI SAU (chronological), output là giá trị tại điểm cuối
 * (hoặc chuỗi khi nói rõ). Công thức chuẩn: RSI Wilder, MACD 12/26/9, Bollinger 20/2, ATR Wilder.
 * Mọi hàm chịu được chuỗi ngắn (trả null thay vì ném) vì mã mới niêm yết thiếu dữ liệu.
 */

export interface Bar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Trung bình trượt đơn giản tại điểm cuối. Thiếu dữ liệu → null */
export function sma(values: readonly number[], period: number): number | null {
  if (values.length < period || period < 1) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

/** EMA tại điểm cuối (seed SMA tại period đầu, hệ số 2/(n+1)). Thiếu dữ liệu → null */
export function ema(values: readonly number[], period: number): number | null {
  const series = emaSeries(values, period);
  return series.length ? series[series.length - 1] : null;
}

/** Chuỗi EMA đầy đủ (cùng chiều input, null cho các điểm chưa đủ dữ liệu) */
export function emaSeries(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period || period < 1) return out;
  let acc = 0;
  for (let i = 0; i < period; i++) acc += values[i];
  acc /= period;
  out[period - 1] = acc;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    acc = values[i] * k + acc * (1 - k);
    out[i] = acc;
  }
  return out;
}

/** RSI Wilder 14 kỳ tại điểm cuối. Thiếu dữ liệu → null */
export function rsi(closes: readonly number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

/**
 * Chuỗi RSI theo thời gian (cùng chiều dài closes, null cho đầu chuỗi thiếu dữ liệu) —
 * cần cho phân kỳ RSI: so RSI tại hai đỉnh/đáy giá, không chỉ điểm cuối.
 */
export function rsiSeries(closes: readonly number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export interface RsiDivergence {
  /** Mô tả phân kỳ ÂM (đỉnh giá sau cao hơn nhưng RSI thấp hơn — đà tăng cạn lực), null khi không có */
  bearish: string | null;
  /** Mô tả phân kỳ DƯƠNG (đáy giá sau thấp hơn nhưng RSI cao hơn — lực bán cạn), null khi không có */
  bullish: string | null;
}

/**
 * Phân kỳ RSI — tín hiệu đảo chiều kinh điển của phân tích kỹ thuật:
 * - Âm (bearish): giá tạo đỉnh sau CAO HƠN đỉnh trước nhưng RSI tại đỉnh sau THẤP HƠN — giá lên mà lực yếu đi.
 * - Dương (bullish): giá tạo đáy sau THẤP HƠN đáy trước nhưng RSI tại đáy sau CAO HƠN — bán mà không còn lực.
 * Cách đo: đỉnh/đáy gần là cực trị close trong 8 phiên cuối; đỉnh/đáy trước là cực trị trong cửa sổ
 * 8–30 phiên trước đó. Ngưỡng có nghĩa: giá khác ≥0.5%, RSI khác ≥3 điểm (tránh nhiễu li ti).
 * Heuristic có kiểm chứng thị giác — không phải điều kiện đủ của đảo chiều, chỉ là cảnh báo sớm.
 */
export function rsiDivergence(closes: readonly number[], period = 14): RsiDivergence {
  const none: RsiDivergence = { bearish: null, bullish: null };
  const n = closes.length;
  if (n < period + 31) return none; // cần đủ dài để có RSI tại đỉnh/đáy trước
  const series = rsiSeries(closes, period);
  const pct = (a: number, b: number) => ((a - b) / b) * 100;

  // cực trị gần: 8 phiên cuối
  const nearStart = n - 8;
  let hiNear = nearStart;
  let loNear = nearStart;
  for (let i = nearStart; i < n; i++) {
    if (closes[i] > closes[hiNear]) hiNear = i;
    if (closes[i] < closes[loNear]) loNear = i;
  }

  // cực trị trước: cửa sổ 8–30 phiên trước cực trị gần
  const extremeIn = (end: number, wantHigh: boolean): number => {
    const start = Math.max(1, end - 30);
    const stop = end - 8;
    if (stop <= start) return -1;
    let idx = start;
    for (let i = start; i <= stop; i++) {
      if (wantHigh ? closes[i] > closes[idx] : closes[i] < closes[idx]) idx = i;
    }
    return idx;
  };

  let bearish: string | null = null;
  const hiPrior = extremeIn(hiNear, true);
  if (hiPrior > 0 && series[hiNear] !== null && series[hiPrior] !== null) {
    const priceUp = closes[hiNear] > closes[hiPrior] * 1.005;
    const rsiDown = series[hiNear]! < series[hiPrior]! - 3;
    if (priceUp && rsiDown) {
      bearish = `phân kỳ RSI âm: giá đỉnh sau ${closes[hiNear].toLocaleString('vi-VN')} cao hơn đỉnh trước ${closes[hiPrior].toLocaleString('vi-VN')} (+${pct(closes[hiNear], closes[hiPrior]).toFixed(1)}%) nhưng RSI giảm ${series[hiPrior]!.toFixed(0)} → ${series[hiNear]!.toFixed(0)} — đà tăng cạn lực, coi chừng đảo chiều giảm`;
    }
  }

  let bullish: string | null = null;
  const loPrior = extremeIn(loNear, false);
  if (loPrior > 0 && series[loNear] !== null && series[loPrior] !== null) {
    const priceDown = closes[loNear] < closes[loPrior] * 0.995;
    const rsiUp = series[loNear]! > series[loPrior]! + 3;
    if (priceDown && rsiUp) {
      bullish = `phân kỳ RSI dương: giá đáy sau ${closes[loNear].toLocaleString('vi-VN')} thấp hơn đáy trước ${closes[loPrior].toLocaleString('vi-VN')} (${pct(closes[loNear], closes[loPrior]).toFixed(1)}%) nhưng RSI tăng ${series[loPrior]!.toFixed(0)} → ${series[loNear]!.toFixed(0)} — lực bán cạn kiệt, có thể đảo chiều tăng`;
    }
  }
  return { bearish, bullish };
}

export interface MacdResult {
  macd: number;
  signal: number;
  histogram: number;
  /** histogram kỳ trước — để nhận hướng (mở rộng/thu hẹp). Không đủ dữ liệu thì null */
  prevHistogram: number | null;
}

/** MACD 12/26/9 tại điểm cuối. Cần ít nhất 26+9 điểm → thiếu thì null */
export function macd(closes: readonly number[], fast = 12, slow = 26, signal = 9): MacdResult | null {
  if (closes.length < slow + signal) return null;
  const fastE = emaSeries(closes, fast);
  const slowE = emaSeries(closes, slow);
  const macdLine: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    const f = fastE[i];
    const s = slowE[i];
    macdLine.push(f !== null && s !== null ? f - s : 0);
  }
  // signal = EMA9 của đường macd, tính trên phần macd có nghĩa (từ slow-1)
  const valid = macdLine.slice(slow - 1);
  const sigSeries = emaSeries(valid, signal);
  const lastSig = sigSeries[sigSeries.length - 1];
  const prevSig = sigSeries.length > 1 ? sigSeries[sigSeries.length - 2] : null;
  if (lastSig === null) return null;
  const macdNow = valid[valid.length - 1];
  const macdPrev = valid.length > 1 ? valid[valid.length - 2] : null;
  return {
    macd: macdNow,
    signal: lastSig,
    histogram: macdNow - lastSig,
    prevHistogram: macdPrev !== null && prevSig !== null ? macdPrev - prevSig : null,
  };
}

export interface BollingerResult {
  upper: number;
  mid: number;
  lower: number;
  /** Vị trí giá trong dải: 0 = chạm lower, 1 = chạm upper, có thể vượt ngoài */
  percentB: number;
  /** Độ rộng dải tương đối (upper-lower)/mid — nhỏ là bóp nến (squeeze) */
  bandwidth: number;
}

/** Bollinger 20 kỳ, 2σ tại điểm cuối */
export function bollinger(closes: readonly number[], period = 20, mult = 2): BollingerResult | null {
  if (closes.length < period) return null;
  const slice = closes.slice(-period);
  const mid = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + (b - mid) ** 2, 0) / period;
  const sd = Math.sqrt(variance);
  const upper = mid + mult * sd;
  const lower = mid - mult * sd;
  const price = closes[closes.length - 1];
  return {
    upper, mid, lower,
    percentB: upper === lower ? 0.5 : (price - lower) / (upper - lower),
    bandwidth: mid === 0 ? 0 : (upper - lower) / mid,
  };
}

/** ATR Wilder 14 kỳ (cần high/low/close). Thiếu dữ liệu → null */
export function atr(bars: readonly Bar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let acc = 0;
  for (let i = 0; i < period; i++) acc += trs[i];
  acc /= period;
  for (let i = period; i < trs.length; i++) acc = (acc * (period - 1) + trs[i]) / period;
  return acc;
}

/** Rate of change % n kỳ (so với close cách n kỳ). Thiếu dữ liệu → null */
export function roc(closes: readonly number[], period: number): number | null {
  if (closes.length < period + 1) return null;
  const base = closes[closes.length - 1 - period];
  if (base === 0) return null;
  return ((closes[closes.length - 1] - base) / base) * 100;
}

/** Tỉ lệ khối lượng phiên cuối / trung bình n kỳ trước đó (không tính phiên cuối) */
export function volumeRatio(volumes: readonly number[], period = 20): number | null {
  if (volumes.length < period + 1) return null;
  const past = volumes.slice(-period - 1, -1);
  const avg = past.reduce((a, b) => a + b, 0) / period;
  if (avg === 0) return null;
  return volumes[volumes.length - 1] / avg;
}

/** Độ lệch chuẩn log-return ngày, quy năm (×√252) — "biến động năm" */
export function annualizedVolatility(closes: readonly number[], period = 20): number | null {
  if (closes.length < period + 1) return null;
  const slice = closes.slice(-period - 1);
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    if (slice[i - 1] > 0 && slice[i] > 0) rets.push(Math.log(slice[i] / slice[i - 1]));
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252);
}

/** Mức giảm sâu nhất từ đỉnh trong chuỗi (%, âm hoặc 0) */
export function maxDrawdown(closes: readonly number[]): number | null {
  if (closes.length < 2) return null;
  let peak = closes[0];
  let worst = 0;
  for (const c of closes) {
    if (c > peak) peak = c;
    if (peak > 0) worst = Math.min(worst, (c - peak) / peak);
  }
  return worst * 100;
}

/** % còn cách đỉnh của chuỗi (0 = đang ở đỉnh, âm = dưới đỉnh) */
export function offHigh(closes: readonly number[]): number | null {
  if (closes.length < 1) return null;
  const peak = Math.max(...closes);
  if (peak <= 0) return null;
  return ((closes[closes.length - 1] - peak) / peak) * 100;
}

/**
 * Hỗ trợ/kháng cự từ swing low/high của lookback kỳ gần nhất:
 * hỗ trợ = low thấp nhất, kháng cự = high cao nhất trong khoảng
 */
export function supportResistance(bars: readonly Bar[], lookback = 60): { support: number; resistance: number } | null {
  if (bars.length < 5) return null;
  const slice = bars.slice(-Math.min(lookback, bars.length));
  return {
    support: Math.min(...slice.map((b) => b.low)),
    resistance: Math.max(...slice.map((b) => b.high)),
  };
}

/** Số phiên tăng/giảm/đứng trong n phiên gần nhất (theo close so close trước) */
export function advanceCount(closes: readonly number[], period = 10): { up: number; down: number; flat: number } | null {
  if (closes.length < period + 1) return null;
  let up = 0;
  let down = 0;
  let flat = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) up++; else if (d < 0) down++; else flat++;
  }
  return { up, down, flat };
}
