/**
 * Ngữ cảnh intraday — chuyên biệt TTCK Việt Nam.
 * Nến ngày chỉ kể chuyện đến hôm qua; trong phiên, agent cần biết HÔM NAY thế nào:
 * mở gap ra sao, giá chạy theo hướng nào từ đầu phiên, khối lượng nhanh hay chậm
 * so với nhịp thường ngày. Tất cả tính từ nến phút của phiên gần nhất + nến ngày.
 *
 * Giờ khớp HOSE/HNX/UPCOM: 09:00–11:30 (150 phút) + 13:00–14:45 (105 phút) = 255 phút/ngày.
 * Pace khối lượng là xấp xỉ tuyến tính theo phút khớp đã trôi — thực tế phân phối
 * hình chữ U (đậm đầu/cuối phiên) nên con số chỉ để tham khảo, đã ghi trong note.
 */

export interface MinuteRow {
  time: string; // yyyyMMddHHMMSS giờ VN — hợp đồng intraday của chart (dung thức cả dạng có gạch/cách)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IntradayContext {
  /** Ngày VN của phiên mà dữ liệu mô tả */
  date: string;
  /** true khi đúng phiên hôm nay — false nghĩa là phiên gần nhất đã đóng (xem kèm session) */
  isToday: boolean;
  /** Mở cửa so với đóng cửa phiên trước, % — null khi thiếu giá tham chiếu */
  gapOpenPct: number | null;
  /** Giá mới nhất so với giá mở cửa, % — xu hướng trong phiên */
  changeFromOpenPct: number | null;
  /** Giá mới nhất so với đóng cửa phiên trước, % */
  dayChangePct: number | null;
  dayHigh: number;
  dayLow: number;
  lastPrice: number;
  volumeSoFar: number;
  /** Giá trị khớp của phiên tính theo TỶ đồng (sum close×volume các nến phút) — lăng kính quen thuộc của trader VN: "hôm nay khớp 450 tỷ" */
  valueTradedTy: number | null;
  /**
   * Khối lượng hiện tại so với nhịp trung bình 20 phiên tại cùng thời điểm trong ngày.
   * >1 chạy nhanh hơn thường ngày, <1 chậm hơn. null khi phiên quá non (<15 phút khớp)
   * hoặc thiếu nền khối lượng — con số xấp xỉ tuyến tính, không tính hình chữ U.
   */
  volumePaceRatio: number | null;
  /** Phút khớp đã trôi của phiên (không tính giờ nghỉ trưa) */
  minutesElapsed: number;
  /**
   * VWAP phiên (giá điển hình (H+L+C)/3 gia quyền khối lượng) — chuẩn mực thực thi của tổ chức:
   * mua dưới VWAP là mua tốt hơn trung bình thị trường trong phiên. null khi phiên không có khối lượng.
   */
  vwap: number | null;
  /** Giá mới nhất so VWAP, % — dương: bên mua đang thắng thế trong phiên; âm: bên bán chiếm ưu thế */
  vsVwapPct: number | null;
  notes: string[];
}

const round1 = (v: number): number => Math.round(v * 10) / 10;
const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Tổng phút khớp một ngày: 09:00–11:30 + 13:00–14:45 */
export const SESSION_MINUTES = 255;

/** Phút khớp đã trôi tính đến một thời điểm trong ngày (phút trong ngày, 0 = 09:00) */
export function sessionMinutesElapsed(minutesOfDay: number): number {
  const morning = 9 * 60; // 09:00
  const lunchStart = 11 * 60 + 30; // 11:30
  const afternoon = 13 * 60; // 13:00
  const close = 14 * 60 + 45; // 14:45
  if (minutesOfDay <= morning) return 0;
  if (minutesOfDay <= lunchStart) return minutesOfDay - morning;
  if (minutesOfDay <= afternoon) return 150;
  if (minutesOfDay <= close) return 150 + (minutesOfDay - afternoon);
  return SESSION_MINUTES;
}

/** Ngày compact yyyyMMdd + phút trong ngày từ time intraday — dung thức mọi dạng có tách hay không */
function parseRowTime(time: string): { date: string; minutes: number } | null {
  const digits = time.replace(/\D/g, '');
  if (digits.length < 12) {
    // Dạng chỉ có ngày yyyyMMdd (không giờ) — coi như 09:00, vẫn dùng được cho lọc ngày
    const dayOnly = /^(\d{8})/.exec(digits);
    if (!dayOnly) return null;
    return { date: dayOnly[1], minutes: 9 * 60 };
  }
  return { date: digits.slice(0, 8), minutes: Number(digits.slice(8, 10)) * 60 + Number(digits.slice(10, 12)) };
}

function vnTodayStr(now: Date): string {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
}

/** Chuẩn hóa ngày nến ngày về compact yyyyMMdd (chart contract là compact sẵn, nhưng dung thức dạng gạch) */
function normDate(date: string): string {
  return date.replace(/\D/g, '');
}

/**
 * Ngữ cảnh intraday từ nến phút (rows của chart minute — đã sắp xếp mới nhất trước hay sau đều được)
 * và nến ngày có ngày (để lấy đóng cửa phiên trước + nền khối lượng 20 phiên).
 * null khi không có nến phút nào đọc được.
 */
export function intradayContext(
  minuteRows: MinuteRow[],
  dailyRows: { date: string; close: number; volume: number | null }[],
  now: Date = new Date(),
): IntradayContext | null {
  const parsed = minuteRows
    .map((r) => ({ row: r, t: parseRowTime(r.time) }))
    .filter((x): x is { row: MinuteRow; t: { date: string; minutes: number } } => x.t !== null);
  if (parsed.length === 0) return null;

  // Phiên gần nhất = ngày mới nhất có trong chuỗi phút; chỉ dùng nến của ngày đó
  const date = parsed.map((x) => x.t.date).sort().reverse()[0];
  const dayRows = parsed.filter((x) => x.t.date === date).sort((a, b) => a.row.time < b.row.time ? -1 : 1);
  const first = dayRows[0].row;
  const last = dayRows[dayRows.length - 1].row;
  const lastMinutes = dayRows[dayRows.length - 1].t.minutes;
  const elapsed = sessionMinutesElapsed(lastMinutes);

  const dayHigh = Math.max(...dayRows.map((x) => x.row.high));
  const dayLow = Math.min(...dayRows.map((x) => x.row.low));
  const volumeSoFar = dayRows.reduce((s, x) => s + x.row.volume, 0);

  // VWAP phiên: giá điển hình từng nến phút gia quyền theo khối lượng nến đó
  let vwap: number | null = null;
  if (volumeSoFar > 0) {
    const weighted = dayRows.reduce((s, x) => s + ((x.row.high + x.row.low + x.row.close) / 3) * x.row.volume, 0);
    vwap = round2(weighted / volumeSoFar);
  }
  const vsVwapPct = vwap !== null && vwap > 0 ? round2(((last.close - vwap) / vwap) * 100) : null;

  // Giá trị khớp phiên theo tỷ — close nến phút đã quy đổi đồng (cổ phiếu) nên close×volume là đồng khớp
  const valueTraded = dayRows.reduce((s, x) => s + x.row.close * x.row.volume, 0);
  const valueTradedTy = valueTraded > 0 ? round2(valueTraded / 1e9) : null;

  // Đóng cửa phiên trước: nến ngày cuối cùng TRƯỚC ngày của chuỗi phút.
  // Nến ngày trùng ngày hiện tại là nến đang hình thành — không phải close phiên trước.
  const dailySorted = [...dailyRows].map((d) => ({ ...d, date: normDate(d.date) })).sort((a, b) => a.date < b.date ? -1 : 1);
  const prevDaily = [...dailySorted].reverse().find((d) => d.date < date) ?? null;
  const prevClose = prevDaily?.close ?? null;

  // Nền khối lượng: trung bình 20 phiên hoàn chỉnh gần nhất (loại nến đang hình thành)
  const completed = dailySorted.filter((d) => d.date < date);
  const vols = completed.slice(-20).map((d) => d.volume).filter((v): v is number => typeof v === 'number' && v > 0);
  const avgVol = vols.length >= 5 ? vols.reduce((s, v) => s + v, 0) / vols.length : null;

  const gapOpenPct = prevClose !== null && prevClose > 0 ? round2(((first.open - prevClose) / prevClose) * 100) : null;
  const dayChangePct = prevClose !== null && prevClose > 0 ? round2(((last.close - prevClose) / prevClose) * 100) : null;
  const changeFromOpenPct = first.open > 0 ? round2(((last.close - first.open) / first.open) * 100) : null;

  // Pace: so với kỳ vọng tuyến tính tại thời điểm này trong ngày — phiên non quá thì nhiễu, bỏ
  let volumePaceRatio: number | null = null;
  if (avgVol !== null && elapsed >= 15) {
    const expected = avgVol * (elapsed / SESSION_MINUTES);
    if (expected > 0) volumePaceRatio = round2(volumeSoFar / expected);
  }

  const notes: string[] = [];
  if (gapOpenPct !== null) {
    if (gapOpenPct >= 1.5) notes.push(`mở gap tăng ${gapOpenPct}% so với tham chiếu`);
    else if (gapOpenPct <= -1.5) notes.push(`mở gap giảm ${Math.abs(gapOpenPct)}% so với tham chiếu`);
  }
  // Đảo chiều trong phiên: gap một hướng nhưng giá chạy ngược lại từ đầu phiên
  if (gapOpenPct !== null && changeFromOpenPct !== null) {
    if (gapOpenPct >= 1.5 && changeFromOpenPct <= -1) notes.push('GAP UP BỊ BÁN NGƯỢC: mở gap tăng nhưng giá trong phiên đi xuống từ đầu phiên — lực chốt lời mạnh');
    if (gapOpenPct <= -1.5 && changeFromOpenPct >= 1) notes.push('gap down được hồi phục: mở gap giảm nhưng lực cầu kéo ngược lên trong phiên');
  }
  if (volumePaceRatio !== null) {
    if (volumePaceRatio >= 1.8) notes.push(`khối lượng chạy nhanh gấp ${volumePaceRatio} lần nhịp thường ngày — phiên đột biến thanh khoản`);
    else if (volumePaceRatio <= 0.45) notes.push(`khối lượng cạn: chỉ bằng ${Math.round(volumePaceRatio * 100)}% nhịp thường ngày — thị trường thờ ơ với mã này hôm nay`);
  }
  if (vsVwapPct !== null) {
    if (vsVwapPct >= 0.3) notes.push(`giá trên VWAP ${vsVwapPct}% — bên mua kiểm soát phiên, mua đuổi lúc này là trả giá cao hơn trung bình thị trường`);
    else if (vsVwapPct <= -0.3) notes.push(`giá dưới VWAP ${Math.abs(vsVwapPct)}% — bên bán chiếm ưu thế trong phiên`);
  }

  return {
    date,
    isToday: date === vnTodayStr(now),
    gapOpenPct,
    changeFromOpenPct,
    dayChangePct,
    dayHigh,
    dayLow,
    lastPrice: last.close,
    volumeSoFar,
    volumePaceRatio,
    minutesElapsed: elapsed,
    vwap,
    vsVwapPct,
    valueTradedTy,
    notes,
  };
}
