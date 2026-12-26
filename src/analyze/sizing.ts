/**
 * Tính size vị thế — toán quản trị rủi ro thuần túy, xác định, không phán đoán.
 * Ý tưởng từ các hệ thống quant: quyết định mua/bán là của user và agent, nhưng
 * PHÉP TÍNH "rủi ro bao nhiêu tiền thì mua tối đa bao nhiêu cổ" phải do máy làm —
 * agent tính nhầm lô 100 hay chia sai là mất tiền thật.
 * TTCK Việt Nam: không bán khống cá nhân nên chỉ có chiều mua (entry > stop),
 * khối lượng làm tròn xuống lô chẵn 100, giá đồng nguyên.
 */

export interface PositionSize {
  entry: number;
  stop: number;
  riskBudget: number;
  /** Rủi ro mỗi cổ phần nếu chạm stop (đồng) */
  riskPerShare: number;
  /** % giá entry mất nếu chạm stop */
  riskPctOfEntry: number;
  /** Số cổ tối đa theo ngân sách rủi ro, TRƯỚC khi tròn lô */
  rawShares: number;
  /** Số cổ sau khi tròn xuống lô chẵn 100 */
  shares: number;
  /** Vốn cần để mua shares cổ ở giá entry (đồng, chưa phí) */
  capital: number;
  /** Rủi ro thực tế sau khi tròn lô (đồng) — luôn ≤ riskBudget */
  actualRisk: number;
  /** Mục tiêu và tỉ lệ lời/lỗ nếu user nhập target — null khi không có */
  target: number | null;
  rewardRiskRatio: number | null;
  /** Ghi chú bắt buộc đọc — lô lẻ, phí thuế chưa tính, không phải khuyến nghị */
  notes: string[];
  disclaimer: 'toán quản trị rủi ro thuần túy trên con số user nhập — không phải khuyến nghị mua/bán, không bao gồm phí/thuế/trượt giá';
}

export interface SizeInput {
  entry: number;
  stop: number;
  /** Ngân sách rủi ro tối đa cho vị thế này (đồng) — số tiền user chấp nhận mất nếu chạm stop */
  riskBudget: number;
  target?: number | null;
}

/** Lỗi input — route bắt thành 400 */
export class SizeInputError extends Error {}

/**
 * Tính size cho chiều mua. Quy tắc:
 * - entry > stop (stop dưới giá mua — cắt lỗ phía dưới). Không thì InputError.
 * - shares = floor(riskBudget / riskPerShare) tròn XUỐNG lô 100.
 * - Không bao giờ tròn lên — tròn lên là vượt ngân sách rủi ro user khai.
 */
export function positionSize(input: SizeInput): PositionSize {
  const { entry, stop, riskBudget, target } = input;
  for (const [name, v] of [['entry', entry], ['stop', stop], ['risk', riskBudget]] as const) {
    if (!Number.isFinite(v) || v <= 0) throw new SizeInputError(`${name} phải là số dương (đồng, nguyên).`);
  }
  if (entry <= stop) {
    throw new SizeInputError(`entry (${entry.toLocaleString('vi-VN')}đ) phải CAO HƠN stop (${stop.toLocaleString('vi-VN')}đ) — chiều mua cắt lỗ phía dưới. TTCK Việt Nam không bán khống cá nhân nên không có chiều ngược lại.`);
  }
  if (target !== null && target !== undefined && target <= entry) {
    throw new SizeInputError('target phải cao hơn entry (mục tiêu lời phía trên giá mua).');
  }

  const riskPerShare = entry - stop;
  const rawShares = Math.floor(riskBudget / riskPerShare);
  const shares = Math.floor(rawShares / 100) * 100;
  const actualRisk = shares * riskPerShare;
  const notes: string[] = [];

  if (rawShares < 100) {
    notes.push(`ngân sách rủi ro chỉ đủ ${rawShares} cổ — dưới một lô chẵn 100. Mua lô lẻ khớp được trong phiên liên tục nhưng thanh khoản lô lẻ yếu và thường lệch giá; cân nhắc nới stop xa hơn, chọn mã giá thấp hơn, hoặc chấp nhận lô lẻ nếu hiểu nghĩa`);
  } else if (shares < rawShares) {
    notes.push(`tròn xuống lô chẵn: ${rawShares} → ${shares} cổ (dư ${rawShares - shares} cổ không mua — tròn lên là vượt ngân sách rủi ro)`);
  }
  if (shares === 0 && rawShares >= 100) {
    // không thể xảy ra theo toán nhưng phòng hờ
    notes.push('khối lượng sau tròn lô là 0 — kiểm tra lại input');
  }
  // Chất lượng R:R — nguyên tắc quản trị rủi ro: dưới 1,5 thì mức thắng không đủ bù mức thua
  if (target !== null && target !== undefined && target > entry) {
    const rr = (target - entry) / riskPerShare;
    if (rr < 1) notes.push(`R:R chỉ ${rr.toFixed(2)} — lời tiềm năng ÍT HƠN lỗ tiềm ẩn: về mặt toán học, cấu trúc này không đáng vào lệnh: dù tỷ lệ đúng 60%, kỳ vọng vẫn âm trong dài hạn`);
    else if (rr < 1.5) notes.push(`R:R ${rr.toFixed(2)} thấp hơn ngưỡng 1.5 tối thiểu thường dùng — nới target xa hơn, siết stop gần hơn, hoặc bỏ qua nếu không đạt`);
    else if (rr >= 3) notes.push(`R:R ${rr.toFixed(1)} rất cao trên lý thuyết — kiểm chứng target có thực tế không (kháng cự gần nhất ở đâu?) vì target quá xa thực tế làm R:R ảo`);
  }
  const pct = (riskPerShare / entry) * 100;
  if (pct < 1) notes.push(`stop chỉ cách entry ${pct.toFixed(2)}% — quá sát so với biên độ biến động thường ngày của cổ phiếu Việt Nam (thường 1,5–3%), dễ bị chạm stop do biến động nhiễu`);
  if (pct > 15) notes.push(`stop cách entry ${pct.toFixed(1)}% — rất xa; rủi ro mỗi cổ phiếu lớn nên giảm quy mô; kiểm tra lại mức stop có thực sự là điểm vô hiệu hóa luận điểm không`);
  notes.push('chưa gồm phí giao dịch (~0.15–0.25% mỗi chiều tùy gói DNSE) và thuế bán 0.1% — chi phí thực cao hơn con số ở đây');
  notes.push('stop trong toán là mức giá tự hủy vị thế theo kế hoạch; có thể đặt lệnh dừng có điều kiện (STOP) qua relay (sell --type stop-limit hoặc stop) để tự động bán khi giá chạm ngưỡng — nhưng sát trần/sàn vẫn có thể không khớp ở đúng giá stop');

  return {
    entry,
    stop,
    riskBudget,
    riskPerShare,
    riskPctOfEntry: Math.round(pct * 100) / 100,
    rawShares,
    shares,
    capital: shares * entry,
    actualRisk,
    target: target ?? null,
    rewardRiskRatio: target ? Math.round(((target - entry) / riskPerShare) * 100) / 100 : null,
    notes,
    disclaimer: 'toán quản trị rủi ro thuần túy trên con số user nhập — không phải khuyến nghị mua/bán, không bao gồm phí/thuế/trượt giá',
  };
}
