/**
 * Diễn giải sổ giá (orderbook) — cung cầu tức thời trong phiên.
 *
 * Dữ liệu đầu vào là 10 mức dư mua/dư bán từ endpoint quotes của DNSE.
 * Module chỉ báo cáo sự thật đo được (tổng dư, tỷ lệ, chênh giá) —
 * KHÔNG dự đoán: dư lệnh có thể bị "đặt ảo" (spoofing) nên không đưa
 * vào composite score, chỉ là ngữ cảnh bổ sung.
 */

export type OrderbookLevel = { price: number | null; qty: number | null };

export type DepthInput = {
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  totalBidQty: number | null;
  totalAskQty: number | null;
};

export type DepthAnalysis = {
  /** tổng dư mua/dư bán toàn thị trường (broker cung cấp) — không phải chỉ 10 mức */
  totalBidQty: number | null;
  totalAskQty: number | null;
  /** tỷ lệ dư mua / dư bán toàn thị trường — >1 nghiêng mua, <1 nghiêng bán */
  ratio: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  /** chênh lệch giá bán tốt nhất - giá mua tốt nhất, đồng */
  spread: number | null;
  /** spread tính theo % của giá mua tốt nhất — đo độ "mỏng" của sổ */
  spreadPct: number | null;
  /** mức giá có lệnh chờ lớn nhất mỗi phía trong 10 mức ("tường" mua/bán) */
  bidWall: { price: number; qty: number } | null;
  askWall: { price: number; qty: number } | null;
  /** diễn giải một dòng bằng tiếng Việt */
  verdict: 'dư mua chiếm ưu thế' | 'dư bán chiếm ưu thế' | 'cân bằng hai phía' | 'không đủ dữ liệu';
  warnings: string[];
};

const round1 = (v: number): number => Math.round(v * 10) / 10;
const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Ngưỡng tỷ lệ coi là "ưu thế": >1.5 nghiêng mua, <1/1.5 nghiêng bán — trong khoảng là cân bằng */
const DOMINANCE = 1.5;
/** spread > 1% giá: sổ mỏng/thanh khoản kém — cảnh báo vì lệnh MP/ATO trượt giá nặng */
const WIDE_SPREAD_PCT = 1;

export function analyzeDepth(input: DepthInput): DepthAnalysis | null {
  const { bids, asks, totalBidQty, totalAskQty } = input;
  const bestBid = bids.find((l) => l.price !== null)?.price ?? null;
  const bestAsk = asks.find((l) => l.price !== null)?.price ?? null;

  // Tổng dư toàn thị trường broker trả sẵn; thiếu thì tự cộng 10 mức (ít chính xác hơn nhưng vẫn có nghĩa)
  const sumSide = (lvls: OrderbookLevel[]): number | null => {
    const q = lvls.map((l) => l.qty).filter((x): x is number => x !== null);
    return q.length > 0 ? q.reduce((a, b) => a + b, 0) : null;
  };
  const tb = totalBidQty ?? sumSide(bids);
  const ta = totalAskQty ?? sumSide(asks);
  if (tb === null && ta === null && bestBid === null && bestAsk === null) return null;

  const ratio = tb !== null && ta !== null && ta > 0 ? round2(tb / ta) : null;

  const spread = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
  const spreadPct = spread !== null && bestBid !== null && bestBid > 0 ? round2((spread / bestBid) * 100) : null;

  const wallOf = (lvls: OrderbookLevel[]): { price: number; qty: number } | null => {
    let best: { price: number; qty: number } | null = null;
    for (const l of lvls) {
      if (l.price === null || l.qty === null) continue;
      if (best === null || l.qty > best.qty) best = { price: l.price, qty: l.qty };
    }
    return best;
  };

  let verdict: DepthAnalysis['verdict'] = 'không đủ dữ liệu';
  if (ratio !== null) {
    if (ratio > DOMINANCE) verdict = 'dư mua chiếm ưu thế';
    else if (ratio < 1 / DOMINANCE) verdict = 'dư bán chiếm ưu thế';
    else verdict = 'cân bằng hai phía';
  }

  const warnings: string[] = [];
  if (spreadPct !== null && spreadPct > WIDE_SPREAD_PCT) {
    warnings.push(`Chênh giá mua-bán tốt nhất ${spreadPct}% — sổ mỏng, lệnh MP/ATO dễ trượt giá; cân nhắc đặt LO.`);
  }

  return {
    totalBidQty: tb,
    totalAskQty: ta,
    ratio,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    bidWall: wallOf(bids),
    askWall: wallOf(asks),
    verdict,
    warnings,
  };
}
