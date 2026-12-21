/**
 * Tổng hợp khớp lệnh trong ngày: câu hỏi "hôm nay tôi đã giao dịch gì" hiện
 * bắt agent tự cộng tay từng dòng khớp — vừa chậm vừa dễ sai. Gom theo mã +
 * chiều, kèm tổng mua/bán/net toàn phiên. Thuần dữ liệu đã khớp (không phải
 * lãi/lỗ — chưa có giá vốn nên không suy ra P&L).
 */

export interface FillLike {
  code: string;
  side: string | null;
  filledQty: number | null;
  filledPrice: number | null;
}

export interface SymbolFillSummary {
  code: string;
  side: 'buy' | 'sell';
  /** Số lần khớp (một lệnh có thể khớp nhiều đợt) */
  fills: number;
  qty: number;
  /** Giá trị khớp (đồng) */
  valueVnd: number;
  /** Giá khớp bình quân gia quyền (đồng) */
  avgPrice: number;
}

export interface FillsSummary {
  bySymbol: SymbolFillSummary[];
  totalBuyVnd: number;
  totalSellVnd: number;
  /** Dương = mua nhiều hơn bán (tiền chảy vào cổ phiếu), âm = bán ròng (tiền chảy ra) */
  netBuyVnd: number;
  note: string;
}

const fmt = (v: number) => Math.round(v).toLocaleString('vi-VN');

/** Gom khớp theo mã+chiều. Dòng thiếu qty/price/side bị bỏ qua khỏi tổng hợp tiền nhưng vẫn đếm fills. */
export function summarizeFills(rows: readonly FillLike[]): FillsSummary {
  const groups = new Map<string, { code: string; side: 'buy' | 'sell'; fills: number; qty: number; value: number }>();
  for (const r of rows) {
    if (r.side !== 'buy' && r.side !== 'sell') continue;
    if (r.filledQty === null || r.filledQty <= 0) continue;
    const key = `${r.code}|${r.side}`;
    const g = groups.get(key) ?? { code: r.code, side: r.side, fills: 0, qty: 0, value: 0 };
    g.fills += 1;
    g.qty += r.filledQty;
    if (r.filledPrice !== null) g.value += r.filledQty * r.filledPrice;
    groups.set(key, g);
  }
  const bySymbol: SymbolFillSummary[] = [...groups.values()].map((g) => ({
    code: g.code,
    side: g.side,
    fills: g.fills,
    qty: g.qty,
    valueVnd: Math.round(g.value),
    avgPrice: g.qty > 0 ? Math.round(g.value / g.qty) : 0,
  }));
  // Mã giá trị lớn lên trước — tiền nhiều là thứ user hỏi đầu tiên
  bySymbol.sort((a, b) => b.valueVnd - a.valueVnd);

  const totalBuyVnd = bySymbol.filter((x) => x.side === 'buy').reduce((a, x) => a + x.valueVnd, 0);
  const totalSellVnd = bySymbol.filter((x) => x.side === 'sell').reduce((a, x) => a + x.valueVnd, 0);
  const netBuyVnd = totalBuyVnd - totalSellVnd;

  let note: string;
  if (bySymbol.length === 0) {
    note = 'chưa có khớp nào';
  } else {
    const parts: string[] = [];
    if (totalBuyVnd > 0) parts.push(`mua ${fmt(totalBuyVnd)}đ`);
    if (totalSellVnd > 0) parts.push(`bán ${fmt(totalSellVnd)}đ`);
    const net = netBuyVnd > 0 ? `mua ròng ${fmt(netBuyVnd)}đ` : netBuyVnd < 0 ? `bán ròng ${fmt(-netBuyVnd)}đ` : 'mua bán cân bằng';
    note = `${parts.join(', ')} — ${net}. Giá trị khớp danh nghĩa, chưa trừ phí/thuế và không phải lãi/lỗ (chưa đối chiếu giá vốn)`;
  }

  return { bySymbol, totalBuyVnd, totalSellVnd, netBuyVnd, note };
}
