/**
 * Ngữ cảnh phiên giao dịch TTCK Việt Nam — thuần hàm theo giờ Việt Nam (UTC+7).
 * Lịch HOSE/HNX/UPCOM thống nhất:
 *   09:00–09:15  ATO (khớp định kỳ mở cửa — chỉ lệnh ATO/LO, không hủy trong phiên này)
 *   09:15–11:30  liên tục sáng
 *   11:30–13:00  nghỉ trưa (đặt được lệnh trên sàn nhưng không khớp — DNSE giữ/chuyển chiều)
 *   13:00–14:30  liên tục chiều
 *   14:30–14:45  ATC (khớp định kỳ đóng cửa — chỉ ATC/LO, không hủy)
 *   14:45–15:00  khớp sau giờ một số nghiệp vụ — với NĐT cá nhân coi như hết phiên
 * Thứ 7, Chủ nhật nghỉ; ngày lễ và trạng thái halt/đóng bảng được override bởi trạng thái thật của sàn (LiveSessionInput) khi có.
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
  | 'cuối tuần'
  | 'nghỉ lễ'
  | 'tạm ngưng';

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

/**
 * Trạng thái phiên THẬT từ sàn (endpoint /market/trading-session + /market/working-dates của DNSE).
 * Khi có, nó chính xác hơn logic theo giờ: biết nghỉ lễ, halt, phiên bị ngắt giữa chừng.
 * sessionId theo tài liệu DNSE: 10=ATO, 30=ATC, 40=liên tục, 80=halt, 99=đóng bảng.
 */
export interface LiveSessionInput {
  /** tradingSessionId của bảng G1 — null/undefined khi không lấy được */
  sessionId?: string | null;
  /** hôm nay có phải ngày giao dịch theo lịch sàn — null/undefined khi không biết */
  isWorkingDay?: boolean | null;
}

/** Ngữ cảnh phiên tại một thời điểm (mặc định hiện tại). Thuần hàm — truyền `now` khi test. */
function timeSessionContext(now: Date): SessionContext {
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
      note: 'cuối tuần không giao dịch — dữ liệu giá là của phiên cuối tuần trước, lệnh đặt giờ này chờ sáng thứ hai',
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

/**
 * Ngữ cảnh phiên — logic theo giờ làm nền, trạng thái thật của sàn override khi có:
 * - nghỉ lễ (working-dates không chứa hôm nay) thắng mọi logic giờ
 * - sessionId 10/30/80/99 ánh xạ thẳng; 40 (liên tục) vẫn tôn trọng nghỉ trưa theo giờ
 * - không có dữ liệu live thì giữ nguyên logic theo giờ
 */
export function sessionContext(now: Date = new Date(), live: LiveSessionInput = {}): SessionContext {
  const base = timeSessionContext(now);
  if (live.isWorkingDay === false && base.phase !== 'cuối tuần') {
    return {
      ...base, phase: 'nghỉ lễ', isMatchingHours: false, isContinuous: false,
      note: 'hôm nay sàn nghỉ (lễ hoặc nghỉ bù theo lịch sàn) — không khớp lệnh; dữ liệu giá là của phiên giao dịch gần nhất',
    };
  }
  const id = live.sessionId;
  if (id === undefined || id === null) return base;
  // Cuối tuần vẫn là cuối tuần dù sàn báo gì (dữ liệu live lúc đó là của phiên cuối)
  if (base.phase === 'cuối tuần') return base;
  switch (id) {
    case '10':
      if (base.phase === 'ATO') return base;
      return {
        ...base, phase: 'ATO', isMatchingHours: true, isContinuous: false,
        note: 'đang phiên ATO khớp định kỳ mở cửa — chỉ lệnh ATO/LO tham gia, KHÔNG sửa/hủy được trong khung này, giá khớp một lần cuối phiên ATO',
      };
    case '30':
      if (base.phase === 'ATC') return base;
      return {
        ...base, phase: 'ATC', isMatchingHours: true, isContinuous: false,
        note: 'đang phiên ATC khớp định kỳ đóng cửa — chỉ lệnh ATC/LO tham gia, KHÔNG sửa/hủy được trong khung này, giá khớp một lần cuối phiên ATC',
      };
    case '40':
      // Liên tục: nghỉ trưa theo giờ vẫn đúng (sàn không đổi sessionId trong giờ nghỉ trưa)
      return base;
    case '80':
      return {
        ...base, phase: 'tạm ngưng', isMatchingHours: false, isContinuous: false,
        note: 'sàn đang TẠM NGƯNG bảng giao dịch (halt) — không khớp lệnh, chờ sàn mở lại',
      };
    case '99':
      // Đóng bảng — nhưng giữ phân biệt trước giờ/sau giờ theo đồng hồ cho note hợp lý
      if (base.phase === 'trước giờ mở cửa') return base;
      if (base.isMatchingHours || base.phase === 'nghỉ trưa') {
        return {
          ...base, phase: 'sau giờ', isMatchingHours: false, isContinuous: false,
          note: 'sàn đã đóng bảng hôm nay — dữ liệu giá là chốt phiên; lệnh đặt giờ này chờ phiên sau',
        };
      }
      return base;
    default:
      return base;
  }
}

/** Cảnh báo một dòng cho preview lệnh — null khi đang giờ liên tục (không cần nhắc) */
export function orderSessionNote(now: Date = new Date(), live: LiveSessionInput = {}): string | null {
  const s = sessionContext(now, live);
  if (s.isContinuous) return null;
  return `đang ${s.phase} (${s.vnTime} giờ VN) — ${s.note}`;
}
