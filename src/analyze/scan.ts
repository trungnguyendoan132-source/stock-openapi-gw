/**
 * Quét compact nhiều mã một lần — use case "quét giúp 20 mã thép" của agent:
 * gọi /analyze/stocks/:code từng mã vừa chậm vừa phình token (mỗi mã một payload đầy đủ).
 * Scan chỉ giữ các con số quyết định, xếp theo score — đủ để chọn 1-2 mã đáng phân tích sâu.
 *
 * Chủ động bỏ các lớp nặng (nến phút, sổ giá, khối ngoại): 30 mã × mỗi nguồn là thêm
 * hàng chục call tới DNSE — nguy cơ rate-limit. Scan là bước sàng lọc, không phải bước quyết định.
 */

import type { StockAnalysis } from './index.ts';

/** Một dòng quét — projection compact của StockAnalysis đầy đủ */
export interface ScanRow {
  code: string;
  name: string | null;
  exchange: string | null;
  price: number;
  changeRate: number | null;
  score: number;
  label: string;
  rsi14: number | null;
  atr14Pct: number | null;
  /** Thanh khoản trung bình 20 phiên (tỷ đồng/phiên) — lăng kính thoát vị thế */
  liquidityTy: number | null;
  /** % cách đỉnh chuỗi (âm = dưới đỉnh) — nhận diện nhanh mã sát đỉnh/đã giảm sâu */
  offSeriesHigh: number | null;
  /** Biên độ so chỉ số chuẩn của sàn 20 phiên — dương = khỏe hơn thị trường */
  relDiff20: number | null;
  benchmarkIndex: string;
  /** Cờ rủi ro chính (tối đa 3) — scan phải thấy ngay cảnh báo chí mạng */
  flags: string[];
}

/** Chiết compact row từ phân tích đầy đủ — đủ để xếp hạng, thiếu để quyết định (đó là việc của analyze sâu) */
export function scanRowOf(a: StockAnalysis, exchange: string | null): ScanRow {
  return {
    code: a.code,
    name: a.name,
    exchange,
    price: a.price,
    changeRate: a.changeRate,
    score: a.score,
    label: a.label,
    rsi14: a.indicators.rsi14,
    atr14Pct: a.levels.atr14Pct,
    liquidityTy: a.liquidity.avgDailyValue20Billion,
    offSeriesHigh: a.indicators.offSeriesHigh,
    relDiff20: a.relativeToIndex?.diff20 ?? null,
    benchmarkIndex: a.benchmarkIndex,
    flags: a.riskFlags.slice(0, 3),
  };
}

/**
 * Chạy fn trên items với trần đồng thời — DNSE rate-limit nên không bắn 30 request một lúc.
 * Giữ thứ tự kết quả theo thứ tự input. Lỗi của một item không làm hỏng cả lô (fn tự bắt).
 */
export async function pooled<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return out;
}

/** Parse query ?codes= — chấp nhận dấu phẩy/khoảng trắng, uppercase, khử trùng, giữ thứ tự đầu vào */
export function parseScanCodes(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const code = part.trim().toUpperCase();
    if (code !== '' && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export const SCAN_CAP = 30;
/** Scan song song tối đa 4 mã — cân bằng latency và rate-limit DNSE (mỗi mã 2 call: chart + info) */
export const SCAN_CONCURRENCY = 4;
