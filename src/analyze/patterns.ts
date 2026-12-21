/**
 * Nhận diện mô hình nến Nhật trên chuỗi nến ngày — xác định, thuần hàm.
 * Chỉ nhận diện các mô hình kinh điển có định nghĩa rõ ràng bằng số, không suy diễn.
 * Mỗi mô hình trả kèm giải thích tiếng Việt và thiên hướng (bullish/bearish) để agent đọc —
 * thiên hướng là Ý NGHĨA SÁCH GIÁO KHOA của mô hình, không phải dự báo: nến mô hình cần xác nhận phiên sau.
 */

import type { Bar } from './indicators.ts';

export interface CandlePattern {
  /** Khóa máy đọc: hammer, bullish-engulfing, … */
  key: string;
  /** Tên tiếng Việt */
  name: string;
  /** Thiên hướng sách giáo khoa */
  bias: 'bullish' | 'bearish' | 'trung tính';
  /** Giải thích đọc được */
  detail: string;
  /** Số nến tham gia mô hình (1-3) — agent biết độ phức tạp */
  barSpan: number;
}

const body = (b: Bar) => Math.abs(b.close - b.open);
const range = (b: Bar) => b.high - b.low;
const upperWick = (b: Bar) => b.high - Math.max(b.open, b.close);
const lowerWick = (b: Bar) => Math.min(b.open, b.close) - b.low;
const isUp = (b: Bar) => b.close > b.open;
const isDown = (b: Bar) => b.close < b.open;

/** Thân trung bình 14 nến gần nhất — chuẩn so sánh "thân nhỏ/lớn" */
function avgBody(bars: readonly Bar[], endExclusive: number, period = 14): number {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, endExclusive - period); i < endExclusive; i++) {
    sum += body(bars[i]);
    n++;
  }
  return n ? sum / n : 0;
}

/**
 * Quét mô hình trên các nến CUỐI chuỗi (tối đa 3 nến cuối tham gia).
 * Trả tất cả mô hình khớp — một nến có thể khớp nhiều mô hình (doji + spinning top).
 * Chuỗi cũ trước → mới sau, cần tối thiểu 15 nến để có chuẩn thân trung bình.
 */
export function detectPatterns(bars: readonly Bar[]): CandlePattern[] {
  if (bars.length < 15) return [];
  const out: CandlePattern[] = [];
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  const prev2 = bars[bars.length - 3];
  const base = avgBody(bars, bars.length - 1);
  const rng = range(last);
  const bd = body(last);

  // Nến cuối không có biên (khớp một giá, cấm trần/sàn cứng) thì mô hình hình thái vô nghĩa
  if (rng <= 0) return [];

  // ── Mô hình một nến ──
  if (bd <= rng * 0.1) {
    out.push({
      key: 'doji', name: 'Doji', bias: 'trung tính', barSpan: 1,
      detail: `thân nến chỉ ${((bd / rng) * 100).toFixed(0)}% biên — lưỡng lự tuyệt đối giữa mua và bán, sau xu hướng mạnh là dấu hiệu chững lực`,
    });
  }
  if (lowerWick(last) >= bd * 2 && upperWick(last) <= bd && bd > 0 && lowerWick(last) >= rng * 0.5) {
    out.push({
      key: 'hammer', name: isUp(last) ? 'Búa (hammer)' : 'Búa thân giảm', bias: 'bullish', barSpan: 1,
      detail: `râu dưới gấp ${(lowerWick(last) / Math.max(bd, 1)).toFixed(1)}× thân — lực bán bị hấp thụ, kéo lại cuối phiên; ý nghĩa đảo chiều tăng nếu xuất hiện sau nhịp giảm`,
    });
  }
  if (upperWick(last) >= bd * 2 && lowerWick(last) <= bd && bd > 0 && upperWick(last) >= rng * 0.5) {
    out.push({
      key: 'shooting-star', name: 'Sao băng (shooting star)', bias: 'bearish', barSpan: 1,
      detail: `râu trên gấp ${(upperWick(last) / Math.max(bd, 1)).toFixed(1)}× thân — lực mua đẩy lên bị bán trả lại; ý nghĩa đảo chiều giảm nếu xuất hiện sau nhịp tăng`,
    });
  }
  if (bd >= rng * 0.85 && bd >= base * 1.5 && bd > 0) {
    out.push({
      key: 'marubozu', name: isUp(last) ? 'Marubozu tăng' : 'Marubozu giảm', bias: isUp(last) ? 'bullish' : 'bearish', barSpan: 1,
      detail: `thân tràn ${((bd / rng) * 100).toFixed(0)}% biên, gấp ${(bd / Math.max(base, 1)).toFixed(1)}× thân trung bình — một phía áp đảo tuyệt đối cả phiên`,
    });
  }
  if (bd <= base * 0.5 && bd > rng * 0.1 && upperWick(last) > bd && lowerWick(last) > bd) {
    out.push({
      key: 'spinning-top', name: 'Con quay (spinning top)', bias: 'trung tính', barSpan: 1,
      detail: 'thân nhỏ giữa hai râu tương đối cân — hai phía giằng co, chưa ai thắng',
    });
  }

  // ── Mô hình hai nến: nhấn chìm ──
  if (prev && bd > 0 && body(prev) > 0) {
    const engulfing = last.open <= prev.close && last.close >= prev.open && isUp(last) && isDown(prev) && bd > body(prev);
    if (engulfing) {
      out.push({
        key: 'bullish-engulfing', name: 'Nhấn chìm tăng (bullish engulfing)', bias: 'bullish', barSpan: 2,
        detail: 'nến tăng cuối bọc trọn thân nến giảm trước — lực mua đảo ngược hoàn toàn phiên trước; ý nghĩa mạnh nhất sau nhịp giảm',
      });
    }
    const engulfingDown = last.open >= prev.close && last.close <= prev.open && isDown(last) && isUp(prev) && bd > body(prev);
    if (engulfingDown) {
      out.push({
        key: 'bearish-engulfing', name: 'Nhấn chìm giảm (bearish engulfing)', bias: 'bearish', barSpan: 2,
        detail: 'nến giảm cuối bọc trọn thân nến tăng trước — lực bán đảo ngược hoàn toàn phiên trước; ý nghĩa mạnh nhất sau nhịp tăng',
      });
    }
  }

  // ── Mô hình ba nến: sao mai/sao hôm ──
  if (prev2 && prev) {
    const midSmall = body(prev) <= base * 0.6;
    const firstBig = body(prev2) >= base;
    if (midSmall && firstBig && isDown(prev2) && isUp(last) && body(last) >= base) {
      const mid = (prev2.open + prev2.close) / 2;
      if (last.close > mid) {
        out.push({
          key: 'morning-star', name: 'Sao mai (morning star)', bias: 'bullish', barSpan: 3,
          detail: 'nến giảm lớn → nến nhỏ lưỡng lự → nến tăng đóng qua nửa thân nến đầu — cấu trúc đảo chiều tăng kinh điển',
        });
      }
    }
    if (midSmall && firstBig && isUp(prev2) && isDown(last) && body(last) >= base) {
      const mid = (prev2.open + prev2.close) / 2;
      if (last.close < mid) {
        out.push({
          key: 'evening-star', name: 'Sao hôm (evening star)', bias: 'bearish', barSpan: 3,
          detail: 'nến tăng lớn → nến nhỏ lưỡng lự → nến giảm đóng xuống dưới nửa thân nến đầu — cấu trúc đảo chiều giảm kinh điển',
        });
      }
    }
  }

  return out;
}

/**
 * Tóm tắt thiên hướng mô hình thành một dòng cho component khối lượng/vị trí — không chấm điểm riêng
 * vì mô hình nến là xác nhận ngắn hạn, không phải xu hướng. Trả null khi không có mô hình nào.
 */
export function patternSummary(patterns: readonly CandlePattern[]): string | null {
  if (!patterns.length) return null;
  const bull = patterns.filter((p) => p.bias === 'bullish').length;
  const bear = patterns.filter((p) => p.bias === 'bearish').length;
  const names = patterns.map((p) => p.name).join(', ');
  if (bull > bear) return `mô hình nến thiên tăng: ${names}`;
  if (bear > bull) return `mô hình nến thiên giảm: ${names}`;
  return `mô hình nến: ${names}`;
}
