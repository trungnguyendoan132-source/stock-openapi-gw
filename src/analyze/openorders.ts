/**
 * Diễn giải lệnh đang mở: lệnh chờ khớp không nói gì về khả năng khớp.
 * Khoảng cách giữa giá đặt và giá thị trường, tiến độ khớp từng phần và tuổi
 * lệnh là ba thứ agent cần để quyết định giữ/sửa/hủy — hiện phải tự ghép tay
 * từ nhiều endpoint. Module này gom thành một lần đọc.
 */

export interface OpenOrderLike {
  orderNo: string;
  code: string;
  side: string | null;
  status: string | null;
  orderQty: number | null;
  orderPrice: number | null;
  filledQty: number | null;
  /** Giờ đặt HHMMSS theo giờ VN */
  time: string | null;
  /** Mã lỗi sàn khi lệnh bị từ chối — lý do duy nhất trả lời được "tại sao reject" */
  error?: string | null;
}

export interface OpenOrderEnrichment {
  marketPrice: number | null;
  /**
   * % thị trường còn cách giá đặt theo hướng chưa khớp — DƯƠNG là chưa tới giá
   * (mua: thị trường cao hơn giá đặt, chờ giá giảm; bán: thị trường thấp hơn, chờ giá tăng),
   * ÂM là thị trường đã vượt qua giá đặt (lệnh đang trong vùng khớp).
   */
  distancePct: number | null;
  /** % khối lượng đã khớp (0-100) */
  fillPct: number | null;
  /** Số phút từ lúc đặt lệnh tới hiện tại (cùng ngày) */
  openMinutes: number | null;
  /** Diễn giải tiếng Việt gộp tình hình lệnh */
  note: string;
}

const fmt = (v: number) => Math.round(v).toLocaleString('vi-VN');
const pct1 = (v: number) => Math.round(v * 10) / 10;

/** Phút trong ngày từ chuỗi HHMMSS (hoặc HH:MM:SS) giờ VN — null nếu không parse được */
export function minutesOfDay(time: string | null): number | null {
  if (!time) return null;
  const digits = time.replace(/\D/g, '');
  if (digits.length < 4) return null;
  const hh = Number(digits.slice(0, 2));
  const mm = Number(digits.slice(2, 4));
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/**
 * Diễn giải một lệnh mở. marketPrice null (không lấy được giá) thì các trường
 * giá vắng mặt nhưng tiến độ khớp/tuổi lệnh vẫn có.
 */
export function interpretOpenOrder(row: OpenOrderLike, marketPrice: number | null, nowMinutesVn: number): OpenOrderEnrichment {
  const fillPct = row.orderQty && row.orderQty > 0 && row.filledQty !== null
    ? pct1((row.filledQty / row.orderQty) * 100)
    : null;

  const placedMinutes = minutesOfDay(row.time);
  const openMinutes = placedMinutes !== null && nowMinutesVn >= placedMinutes ? nowMinutesVn - placedMinutes : null;

  let distancePct: number | null = null;
  if (marketPrice !== null && row.orderPrice !== null && row.orderPrice > 0 && row.side) {
    const ratio = row.side === 'buy'
      ? (marketPrice - row.orderPrice) / row.orderPrice
      : (row.orderPrice - marketPrice) / row.orderPrice;
    distancePct = pct1(ratio * 100);
  }

  const parts: string[] = [];
  // Lệnh đã chết thì khoảng cách giá/tiến độ không còn nghĩa — agent cần biết TẠI SAO và làm gì tiếp
  if (row.status === 'rejected') {
    parts.push(`lệnh bị từ chối${row.error ? ` — mã lỗi sàn/DNSE: ${row.error}` : ''} — không còn hiệu lực và không cần hủy. Thường do sức mua/sức bán không đủ, giá ngoài biên, hoặc hạn mức; đọc kỹ mã lỗi (tra trên tài liệu DNSE hoặc hỏi user) rồi sửa điều kiện trước khi đặt lại`);
  } else if (row.status === 'expired' || row.status === 'doneForDay') {
    parts.push('lệnh đã hết hạn theo phiên — không còn hiệu lực, muốn giao dịch tiếp phải đặt lệnh mới');
  } else if (row.status === 'canceled') {
    parts.push('lệnh đã hủy — không còn hiệu lực');
  }
  if (fillPct !== null && fillPct > 0 && fillPct < 100) {
    parts.push(`đã khớp ${fillPct}% (${(row.filledQty ?? 0).toLocaleString('vi-VN')}/${(row.orderQty ?? 0).toLocaleString('vi-VN')}cp), phần còn lại đang chờ`);
  }

  if (distancePct !== null && marketPrice !== null && row.orderPrice !== null) {
    const sideWord = row.side === 'buy' ? 'mua' : 'bán';
    if (distancePct > 0) {
      const wait = row.side === 'buy' ? 'chờ giá giảm mới khớp' : 'chờ giá tăng mới khớp';
      const far = distancePct >= 2 ? ' — cách khá xa, nếu cần khớp gấp thì cân nhắc sửa giá' : '';
      parts.push(`giá thị trường ${fmt(marketPrice)}đ cách giá đặt ${sideWord} ${fmt(row.orderPrice)}đ khoảng ${distancePct}% (${wait})${far}`);
    } else {
      parts.push(`giá thị trường ${fmt(marketPrice)}đ đã vượt qua giá đặt ${sideWord} ${fmt(row.orderPrice)}đ — lệnh đang trong vùng khớp, nếu chưa khớp hết là do đang xếp hàng ở mức giá này`);
    }
  } else if (row.orderPrice === null || row.orderPrice === 0) {
    parts.push('lệnh thị trường/ATO/ATC không có giá đặt — khớp theo giá khả dụng của sàn');
  }

  if (openMinutes !== null && openMinutes >= 30) {
    parts.push(`lệnh đã chờ ${openMinutes >= 60 ? `${Math.floor(openMinutes / 60)} giờ ${openMinutes % 60} phút` : `${openMinutes} phút`} chưa khớp hết — cân nhắc giữ nguyên hay sửa/hủy trước khi hết phiên (lệnh ngày tự hết hạn cuối phiên)`);
  }

  return {
    marketPrice,
    distancePct,
    fillPct,
    openMinutes,
    note: parts.join('; ') || 'lệnh đang chờ khớp',
  };
}

/**
 * Lệnh mở có sửa/hủy được NGAY LÚC NÀY không — agent hiện phải thử gửi rồi mới
 * biết sàn từ chối. Hai chặn thật: lệnh đã kết thúc, và phiên khớp định kỳ
 * (ATO/ATC) của sàn HOSE/HNX (UPCOM khớp liên tục cả ngày nên miễn).
 * Mirror đúng logic chặn trong cancelOrAmend — chỉ chặn khi sàn XÁC NHẬN qua
 * trading-session live, không đoán theo đồng hồ.
 */
export function amendabilityOf(
  statusWord: string | null,
  phase: 'ATO' | 'ATC' | null,
  exchange: string | null,
): { canAmend: boolean; canCancel: boolean; reason: string | null } {
  if (statusWord === 'filled' || statusWord === 'canceled' || statusWord === 'rejected') {
    return { canAmend: false, canCancel: false, reason: 'lệnh đã kết thúc nên không sửa/hủy được nữa' };
  }
  const auctionFree = exchange === 'UPCOM';
  if (!auctionFree && phase !== null) {
    const applies = phase === 'ATC' || (phase === 'ATO' && exchange !== 'HNX');
    if (applies) {
      return {
        canAmend: false,
        canCancel: false,
        reason: `đang trong phiên khớp định kỳ ${phase} — sàn từ chối mọi hủy/sửa trong khung này, chờ hết phiên ${phase} rồi thao tác lại`,
      };
    }
  }
  return { canAmend: true, canCancel: true, reason: null };
}
