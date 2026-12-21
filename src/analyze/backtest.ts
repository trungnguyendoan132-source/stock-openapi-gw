/**
 * Thống kê lịch sử tín hiệu — "backtest-lite" xác định của lớp decision-support.
 * Ý tưởng từ các hệ thống quant: một tín hiệu chỉ đáng tin khi biết nó TỪNG thế nào
 * trên chính cổ phiếu đó. Replay engine chấm điểm trên từng điểm lịch sử của chuỗi nến,
 * gom các điểm có trạng thái tương tự hiện tại (cùng label), rồi đo chuyện xảy ra sau đó
 * 5/10/20 phiên: tỉ lệ thắng, lợi suất trung bình, trung vị, trường hợp xấu nhất.
 *
 * Nguyên tắc trung thực: đây là THỐNG KÊ QUÁ KHỨ trên một chuỗi — mẫu nhỏ, không suy luân
 * thống kê chặt, không phải xác suất tương lai. Agent phải đọc kèm note đó cho user.
 */

import type { Bar } from './indicators.ts';
import { scoreStock, type SignalLabel, type SignalInput } from './signals.ts';

export interface HorizonStat {
  sessions: number;
  /** Tỉ lệ lần có lợi nhuận dương sau N phiên (%) — null khi không đủ mẫu */
  winRate: number | null;
  /** Lợi suất trung bình sau N phiên (%) */
  avgReturn: number | null;
  /** Trung vị lợi suất (%) — ít bị kéo bởi outlier hơn trung bình */
  medianReturn: number | null;
  /** Lần xấu nhất (%) — agent cảnh báo đuôi rủi ro */
  worstReturn: number | null;
  /** Lần tốt nhất (%) */
  bestReturn: number | null;
}

export interface SignalHistory {
  /** Trạng thái hiện tại được đối chiếu */
  label: SignalLabel;
  score: number;
  /** Số lần trạng thái cùng label xuất hiện trong quá khứ (có đủ đuôi 20 phiên để đo) */
  occurrences: number;
  horizons: HorizonStat[];
  /** Ghi chú chất lượng mẫu — agent đọc cho user */
  notes: string[];
  disclaimer: 'thống kê quá khứ trên chính mã này, mẫu nhỏ — không phải xác suất tương lai, không phải khuyến nghị';
}

const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * Replay engine trên chuỗi nến. Với mỗi điểm t trong quá khứ (đủ 20 nến đầu vào),
 * chấm điểm trên chuỗi con bars[0..t], nếu label khớp label hiện tại thì ghi nhận
 * lợi suất sau 5/10/20 phiên. Giới hạn replay ở các điểm có đủ đuôi 20 phiên.
 *
 * Chi phí: O(n²) nhỏ ở các chỉ báo — với n≈250 nến là vài chục nghìn phép tính, không đáng kể.
 * Không truyền trần/sàn/ngoại vào replay vì không có lịch sử — replay đo xu hướng/động lượng/khối lượng.
 */
export function signalHistory(bars: readonly Bar[], currentScore: number, currentLabel: SignalLabel): SignalHistory | null {
  const MIN_INPUT = 20;
  const MAX_HORIZON = 20;
  // Cần ít nhất MIN_INPUT nến cho một lần chấm + 1 điểm replay + đuôi đo được
  if (bars.length < MIN_INPUT + MAX_HORIZON + 5) return null;

  const returns5: number[] = [];
  const returns10: number[] = [];
  const returns20: number[] = [];

  // Điểm replay t: cần bars[0..t] ≥ MIN_INPUT+1 nến và đuôi t+20 ≤ cuối chuỗi
  const lastReplayable = bars.length - 1 - MAX_HORIZON;
  for (let t = MIN_INPUT; t <= lastReplayable; t++) {
    const slice = bars.slice(0, t + 1);
    const input: SignalInput = { bars: slice };
    const scored = scoreStock(input);
    if (!scored) continue;
    if (scored.signal.label !== currentLabel) continue;
    const entry = slice[slice.length - 1].close;
    if (entry <= 0) continue;
    const fwd = (h: number) => ((bars[t + h].close - entry) / entry) * 100;
    returns5.push(fwd(5));
    returns10.push(fwd(10));
    returns20.push(fwd(20));
  }

  const occurrences = returns5.length;
  const stat = (xs: readonly number[], sessions: number): HorizonStat => ({
    sessions,
    winRate: xs.length ? round1((xs.filter((r) => r > 0).length / xs.length) * 100) : null,
    avgReturn: xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null,
    medianReturn: round1(median(xs)),
    worstReturn: xs.length ? round1(Math.min(...xs)) : null,
    bestReturn: xs.length ? round1(Math.max(...xs)) : null,
  });

  const notes: string[] = [];
  if (occurrences === 0) {
    notes.push(`trạng thái "${currentLabel}" chưa từng xuất hiện trong ${bars.length} phiên qua của mã này — không có mẫu lịch sử để đối chiếu`);
  } else if (occurrences < 5) {
    notes.push(`chỉ ${occurrences} lần trạng thái tương tự trong quá khứ — mẫu rất nhỏ, đọc như tham khảo định tính chứ không phải thống kê`);
  } else if (occurrences < 15) {
    notes.push(`${occurrences} lần trạng thái tương tự — mẫu nhỏ, sai số lớn`);
  }
  notes.push('replay không có dữ liệu trần/sàn/khối ngoại thời điểm hiện tại — đối chiếu chủ yếu theo xu hướng/động lượng/khối lượng');
  notes.push('lợi suất đo từ đóng cửa phiên tín hiệu — không tính trượt giá, phí, thuế, và giả định khớp được ở giá đóng cửa');

  return {
    label: currentLabel,
    score: currentScore,
    occurrences,
    horizons: [stat(returns5, 5), stat(returns10, 10), stat(returns20, 20)],
    notes,
    disclaimer: 'thống kê quá khứ trên chính mã này, mẫu nhỏ — không phải xác suất tương lai, không phải khuyến nghị',
  };
}
