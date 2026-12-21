/**
 * Sức mạnh tương đối (relative strength) so với VNINDEX — chuyên biệt TTCK Việt Nam.
 * Mã tăng 5% khi VNINDEX tăng 7% là YẾU hơn thị trường; mã giảm 1% khi VNINDEX giảm 5%
 * là MẠNH hơn thị trường. Đây là phép so sánh nền của mọi quyết định chọn mã trên TTCK VN.
 * Căn ngày chính xác: hai chuỗi nến ngày khớp nhau theo ngày giao dịch (bỏ ngày chỉ một bên có —
 * mã bị halt hoặc treo giò vẫn so được trên các ngày cả hai cùng giao dịch).
 */

export interface RelativeStrength {
  /** Biên độ mã TRỪ biên độ VNINDEX cùng kỳ, chênh biên độ phần trăm — dương là mạnh hơn thị trường */
  diff20: number | null;
  diff60: number | null;
  diff5: number | null;
  /** Biên độ tuyệt đối của mã các kỳ tương ứng (để agent trình bày ngữ cảnh) */
  stockRet20: number | null;
  indexRet20: number | null;
  /** Beta ước từ returns ngày các phiên khớp ngày (tối đa 60, tối thiểu 30 điểm): beta 1.4 nghĩa là
   * thị trường biên độ 1% thì mã thường biên độ 1.4%. null khi thiếu dữ liệu hoặc chỉ số không biến động. */
  beta60: number | null;
  /** Tương quan Pearson returns ngày với chỉ số (0..1 quen thuộc; thấp = mã đi nhịp riêng theo sự kiện) */
  correlation60: number | null;
  /** Số phiên khớp ngày được giữa hai chuỗi — nhỏ thì độ tin cậy thấp */
  alignedDays: number;
  /** Kết luận một câu tiếng Việt theo ngưỡng ±2% trên kỳ 20 phiên */
  verdict: 'mạnh hơn thị trường' | 'yếu hơn thị trường' | 'ngang thị trường' | 'không đủ dữ liệu';
  notes: string[];
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function normDate(date: string): string {
  return date.replace(/\D/g, '');
}

/**
 * @param stock nến ngày của mã: {date: yyyyMMdd (hoặc có gạch), close} — thứ tự bất kỳ
 * @param index nến ngày VNINDEX cùng hình thức
 */
export function relativeStrength(
  stock: { date: string; close: number }[],
  index: { date: string; close: number }[],
): RelativeStrength {
  // Căn ngày: map ngày -> close của từng chuỗi, giữ giao của hai tập
  const stockByDate = new Map(stock.map((d) => [normDate(d.date), d.close]));
  const indexByDate = new Map(index.map((d) => [normDate(d.date), d.close]));
  const common = [...stockByDate.keys()]
    .filter((d) => indexByDate.has(d))
    .sort();

  const ret = (closes: number[], days: number): number | null => {
    if (closes.length < days + 1) return null;
    const end = closes[closes.length - 1];
    const start = closes[closes.length - 1 - days];
    if (start <= 0) return null;
    return ((end - start) / start) * 100;
  };

  const stockCloses = common.map((d) => stockByDate.get(d)!);
  const indexCloses = common.map((d) => indexByDate.get(d)!);

  const diffOf = (days: number): number | null => {
    const s = ret(stockCloses, days);
    const i = ret(indexCloses, days);
    if (s === null || i === null) return null;
    return round2(s - i);
  };

  const diff5 = diffOf(5);
  const diff20 = diffOf(20);
  const diff60 = diffOf(60);
  const stockRet20raw = ret(stockCloses, 20);
  const indexRet20raw = ret(indexCloses, 20);
  const stockRet20 = stockRet20raw === null ? null : round2(stockRet20raw);
  const indexRet20 = indexRet20raw === null ? null : round2(indexRet20raw);

  let verdict: RelativeStrength['verdict'] = 'không đủ dữ liệu';
  if (diff20 !== null) {
    if (diff20 >= 2) verdict = 'mạnh hơn thị trường';
    else if (diff20 <= -2) verdict = 'yếu hơn thị trường';
    else verdict = 'ngang thị trường';
  }

  const notes: string[] = [];
  if (diff20 !== null) {
    if (diff20 >= 5) notes.push(`vượt trội thị trường ${diff20}% (chênh biên độ) trong 20 phiên — dòng tiền chọn riêng mã này`);
    else if (diff20 <= -5) notes.push(`thua thị trường ${Math.abs(diff20)}% (chênh biên độ) trong 20 phiên — mã bị bỏ lại phía sau`);
  }
  // Đảo chiều sức mạnh: 5 phiên gần ngược hẳn kỳ 20 phiên — tín hiệu chuyển pha tương đối
  if (diff5 !== null && diff20 !== null) {
    if (diff20 >= 2 && diff5 <= -2) notes.push('sức mạnh tương đối đang PHAI: 20 phiên mạnh hơn thị trường nhưng 5 phiên gần yếu đi — đà vượt trội chững lại');
    if (diff20 <= -2 && diff5 >= 2) notes.push('sức mạnh tương đối đang CẢI THIỆN: 20 phiên yếu hơn thị trường nhưng 5 phiên gần vượt lên — có thể bắt đầu được chú ý lại');
  }
  if (common.length < 30) notes.push(`chỉ khớp được ${common.length} ngày giao dịch giữa hai chuỗi — số liệu tương đối độ tin cậy thấp`);

  // Beta + tương quan trên returns ngày của các phiên khớp ngày (tối đa 60 phiên gần nhất)
  let beta60: number | null = null;
  let correlation60: number | null = null;
  {
    const windowDates = common.slice(-61); // 61 close → 60 returns
    if (windowDates.length >= 31) {
      const sCloses = windowDates.map((d) => stockByDate.get(d)!);
      const iCloses = windowDates.map((d) => indexByDate.get(d)!);
      const rets = (cs: number[]): number[] => {
        const out: number[] = [];
        for (let k = 1; k < cs.length; k++) {
          if (cs[k - 1] > 0) out.push((cs[k] - cs[k - 1]) / cs[k - 1]);
        }
        return out;
      };
      const sr = rets(sCloses);
      const ir = rets(iCloses);
      const n = Math.min(sr.length, ir.length);
      if (n >= 30) {
        const s = sr.slice(-n);
        const ii = ir.slice(-n);
        const mean = (xs: number[]) => xs.reduce((a2, x) => a2 + x, 0) / xs.length;
        const ms = mean(s);
        const mi = mean(ii);
        let cov = 0;
        let varI = 0;
        let varS = 0;
        for (let k = 0; k < n; k++) {
          cov += (s[k] - ms) * (ii[k] - mi);
          varI += (ii[k] - mi) ** 2;
          varS += (s[k] - ms) ** 2;
        }
        if (varI > 0) {
          beta60 = round2(cov / varI);
          if (varS > 0) correlation60 = round2(cov / Math.sqrt(varS * varI));
        }
      }
    }
  }
  if (beta60 !== null) {
    if (beta60 >= 1.3) notes.push(`beta ${beta60} — mã dao động mạnh hơn thị trường: VNINDEX biên độ 1% thì mã này thường ~${beta60}%, cả lên lẫn xuống`);
    else if (beta60 <= 0.7 && beta60 >= 0) notes.push(`beta ${beta60} — mã phòng thủ hơn thị trường: biên độ thường chỉ bằng ${beta60} lần biên độ chỉ số`);
    else if (beta60 < 0) notes.push(`beta âm (${beta60}) — mã hay đi NGƯỢC thị trường trong chuỗi: hiếm và thường do sự kiện riêng, không nên kỳ vọng bền`);
  }
  if (correlation60 !== null && correlation60 < 0.3 && correlation60 >= 0) {
    notes.push(`tương quan với VNINDEX chỉ ${correlation60} — mã đi theo nhịp riêng (sự kiện/ngành), phân tích thị trường chung ít áp dụng được cho mã này`);
  }

  return {
    diff5, diff20, diff60, stockRet20, indexRet20,
    beta60,
    correlation60,
    alignedDays: common.length,
    verdict,
    notes,
  };
}
