/**
 * Volume profile — hỗ trợ/kháng cự theo phân phối khối lượng, chuyên biệt cách nhìn "vùng tích lũy"
 * của trader Việt. Pivot S/R truyền thống chỉ nhìn GIÁ quay đầu ở đâu; volume profile nhìn
 * TIỀN đã đổ vào vùng giá nào — vùng tích lũy khối lượng lớn là hỗ trợ/kháng cự "cứng" vì
 * lượng cổ phiếu mắc kẹt hoặc đang có lãi ở đó và sẽ hành xử quanh vùng đó.
 *
 * Xấp xỉ chuẩn ngành: chia dải giá của chuỗi thành các khoảng (bucket), phân bổ khối lượng
 * mỗi nến đều trên dải low-high của nến đó. Đây là xấp xỉ — không có dữ liệu khớp từng giá
 * trong ngày từ nến ngày, nhưng đủ tốt cho khung 250 phiên.
 */

export interface VolumeProfileNode {
  /** Cận dưới/cận trên của vùng giá (đơn vị của input) */
  low: number;
  high: number;
  /** Tỷ trọng % khối lượng toàn chuỗi tích lũy trong vùng này */
  sharePct: number;
}

export interface VolumeProfile {
  /** Point of control — mức giá tích lũy khối lượng lớn nhất (trung tâm vùng), "giá trị cân bằng" của thị trường */
  poc: number;
  /** Giá hiện tại so với POC, % — dương: đang giao dịch trên vùng tích lũy chính (POC thành hỗ trợ); âm: dưới (POC thành kháng cự) */
  priceVsPocPct: number;
  /** Các vùng tích lũy lớn nhất (tối đa 3, xếp theo share) — hỗ trợ/kháng cự theo khối lượng */
  nodes: VolumeProfileNode[];
  note: string;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;
const BUCKETS = 16;

/**
 * Phân phối khối lượng theo giá trên chuỗi nến (chronological). Cần ít nhất 20 nến để profile có nghĩa.
 * null khi chuỗi ngắn/không có khối lượng/dải giá dẹt.
 */
export function volumeProfile(
  bars: { high: number; low: number; close: number; volume: number | null }[],
): VolumeProfile | null {
  const usable = bars.filter((b) => typeof b.volume === 'number' && (b.volume ?? 0) > 0 && b.high > 0 && b.low > 0);
  if (usable.length < 20) return null;
  const lastClose = bars[bars.length - 1].close;

  const minLow = Math.min(...usable.map((b) => b.low));
  const maxHigh = Math.max(...usable.map((b) => b.high));
  const range = maxHigh - minLow;
  if (range <= 0) return null;
  const width = range / BUCKETS;

  const buckets = new Array<number>(BUCKETS).fill(0);
  for (const b of usable) {
    // Phân bổ đều khối lượng của nến trên các bucket mà dải low-high của nến phủ
    const from = Math.max(0, Math.floor((b.low - minLow) / width));
    const to = Math.min(BUCKETS - 1, Math.floor((b.high - minLow) / width));
    const span = to - from + 1;
    const share = (b.volume ?? 0) / span;
    for (let i = from; i <= to; i++) buckets[i] += share;
  }

  const total = buckets.reduce((s, v) => s + v, 0);
  if (total <= 0) return null;

  const ranked = buckets
    .map((v, i) => ({ i, v, sharePct: (v / total) * 100 }))
    .sort((a, b) => b.v - a.v);
  const top = ranked[0];
  const poc = round2(minLow + (top.i + 0.5) * width);
  const priceVsPocPct = round2(((lastClose - poc) / poc) * 100);

  // Tối đa 3 vùng lớn nhất, bỏ các vùng trùng lặp (cùng bucket) — xếp theo share giảm dần
  const nodes: VolumeProfileNode[] = ranked.slice(0, 3).map((n) => ({
    low: round2(minLow + n.i * width),
    high: round2(minLow + (n.i + 1) * width),
    sharePct: round2(n.sharePct),
  }));

  const side = priceVsPocPct >= 3
    ? `giá đang trên POC ${priceVsPocPct}% — vùng tích lũy chính quanh ${poc} đóng vai trò hỗ trợ`
    : priceVsPocPct <= -3
      ? `giá đang dưới POC ${Math.abs(priceVsPocPct)}% — vùng tích lũy chính quanh ${poc} thành kháng cự (lượng cổ phiếu mắc kẹt ở vùng giá cao chờ hòa vốn)`
      : `giá đang quanh POC (${priceVsPocPct}%) — vùng giá trị hợp lý, ích kỳ vọng biên lớn cho đến khi thoát khỏi vùng tích lũy`;
  const note = `POC ${poc} chiếm ${round2(top.sharePct)}% khối lượng ${usable.length} phiên — ${side}`;

  return { poc, priceVsPocPct, nodes, note };
}
