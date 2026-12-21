/**
 * Ngữ cảnh phiên giao dịch TTCK Việt Nam — thuần hàm theo giờ Việt Nam (UTC+7).
 * Lịch HOSE/HNX/UPCOM thống nhất:
 *   09:00–09:15  ATO (khớp định kỳ mở cửa — chỉ lệnh ATO/LO, không hủy trong phiên này)
 *   09:15–11:30  liên tục sáng
 *   11:30–13:00  nghỉ trưa (đặt được lệnh trên sàn nhưng không khớp — DNSE giữ/chuyển chiều)
 *   13:00–14:30  liên tục chiều
 *   14:30–14:45  ATC (khớp định kỳ đóng cửa — chỉ ATC/LO, không hủy)
 *   14:45–15:00  khớp sau giờ một số nghiệp vụ — với NĐT cá nhân coi như hết phiên
 * Thứ 7, Chủ nhật và ngày lễ nghỉ — relay không có lịch lễ (đổi mỗi năm), chỉ biết cuối tuần.
 * Agent cần ngữ cảnh này để biết dữ liệu đang live hay cũ, và nhắc user về loại lệnh hợp lệ.
 */

export type SessionPhase =
  | 'trước giờ mở cửa'
  | 'ATO'
  | 'liên tục sáng'
  | 'nghỉ trưa'
  | 'liên tục chiều'
  | 'ATC'
  | 'sau giờ'
  | 'cuối tuần';

export interface SessionContext {
  phase: SessionPhase;
  /** Đang trong giờ khớp liên tục hoặc định kỳ (lệnh có thể khớp ngay) */
  isMatchingHours: boolean;
  /** Đang trong phiên khớp liên tục (không phải ATO/ATC) */
  isContinuous: boolean;
  /** Giờ VN hiện tại dạng HH:MM — agent trình bày cho user */
  vnTime: string;
  /** Thứ trong tuần tiếng Việt */
  vnWeekday: string;
  /** Lời nhắc nghiệp vụ theo phiên — null ngoài các khung đặc thù */
  note: string | null;
}

const WEEKDAYS = ['Chủ nhật', 'thứ hai', 'thứ ba', 'thứ tư', 'thứ năm', 'thứ sáu', 'thứ bảy'];

/** Ngữ cảnh phiên tại một thời điểm (mặc định hiện tại). Thuần hàm — truyền `now` khi test. */
export function sessionContext(now: Date = new Date()): SessionContext {
  // Giờ VN = UTC+7 quanh năm, không đổi giờ mùa hè
  const vn = new Date(now.getTime() + 7 * 3600_000);
  const minutes = vn.getUTCHours() * 60 + vn.getUTCMinutes();
  const day = vn.getUTCDay();
  const vnTime = `${String(vn.getUTCHours()).padStart(2, '0')}:${String(vn.getUTCMinutes()).padStart(2, '0')}`;
  const vnWeekday = WEEKDAYS[day];

  const base = { vnTime, vnWeekday };
  if (day === 0 || day === 6) {
    return {
      ...base, phase: 'cuối tuần', isMatchingHours: false, isContinuous: false,
      note: 'cuối tuần không giao dịch — dữ liệu giá là của phiên cuối tuần trước, lệnh đặt giờ này chờ sáng thứ hai (và nhớ ngày lễ relay không biết: kiểm tra lịch nghỉ lễ của sàn)',
    };
  }
  if (minutes < 9 * 60) {
    return {
      ...base, phase: 'trước giờ mở cửa', isMatchingHours: false, isContinuous: false,
      note: 'chưa mở cửa — dữ liệu giá là của phiên trước; lệnh đặt giờ này chờ phiên ATO 09:00',
    };
  }
  if (minutes < 9 * 60 + 15) {
    return {
      ...base, phase: 'ATO', isMatchingHours: true, isContinuous: false,
      note: 'đang phiên ATO khớp định kỳ mở cửa — chỉ lệnh ATO/LO tham gia, KHÔNG sửa/hủy được trong khung này, giá khớp một lần cuối phiên ATO',
    };
  }
  if (minutes < 11 * 60 + 30) {
    return { ...base, phase: 'liên tục sáng', isMatchingHours: true, isContinuous: true, note: null };
  }
  if (minutes < 13 * 60) {
    return {
      ...base, phase: 'nghỉ trưa', isMatchingHours: false, isContinuous: false,
      note: 'nghỉ trưa 11:30–13:00 — không khớp; lệnh đặt giờ này xếp chờ tới phiên chiều',
    };
  }
  if (minutes < 14 * 60 + 30) {
    return { ...base, phase: 'liên tục chiều', isMatchingHours: true, isContinuous: true, note: null };
  }
  if (minutes < 14 * 60 + 45) {
    return {
      ...base, phase: 'ATC', isMatchingHours: true, isContinuous: false,
      note: 'đang phiên ATC khớp định kỳ đóng cửa — chỉ lệnh ATC/LO tham gia, KHÔNG sửa/hủy được trong khung này, giá khớp một lần cuối phiên ATC',
    };
  }
  return {
    ...base, phase: 'sau giờ', isMatchingHours: false, isContinuous: false,
    note: 'hết phiên — dữ liệu giá là chốt phiên hôm nay; lệnh đặt giờ này chờ phiên sáng mai',
  };
}

/** Cảnh báo một dòng cho preview lệnh — null khi đang giờ liên tục (không cần nhắc) */
export function orderSessionNote(now: Date = new Date()): string | null {
  const s = sessionContext(now);
  if (s.isContinuous) return null;
  return `đang ${s.phase} (${s.vnTime} giờ VN) — ${s.note}`;
}
