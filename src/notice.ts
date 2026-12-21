/**
 * Câu chữ thông báo trách nhiệm/thông tin cá nhân dùng chung (độc lập broker).
 * Thông báo trách nhiệm theo broker nằm ở brokers/dnse/notice.ts — đổi thông báo thì tăng version ở đó.
 * Relay chuyên biệt TTCK Việt Nam (DNSE).
 */

export const AGE_TEXT = 'Tôi từ 18 tuổi trở lên.';

export const PRIVACY_CONSENT_TEXT = 'Tôi đồng ý thu thập/sử dụng thông tin cá nhân và chuyển ra nước ngoài (Cloudflare, Hoa Kỳ).';

/** Các mục hiển thị ở /privacy. Liên hệ gắn riêng từ cấu hình (OPERATOR_CONTACT) */
export const PRIVACY_ITEMS: { title: string; text: string }[] = [
  {
    title: 'Thông tin thu thập',
    text: 'Địa chỉ email, tên, chế độ/tính năng mong muốn, lý do đăng ký, ghi nhận đồng ý (phiên bản thông báo/thời điểm), vân tay SHA-256 của DNSE api_key (không lưu api_key/api_secret nguyên văn), thời điểm dùng gần nhất, nhật ký lệnh, IP truy cập (chỉ dùng để giới hạn lượt đăng ký, giữ trong bộ nhớ một ngày), tín hiệu thiết bị mà Turnstile (chống nhập tự động) nhìn thấy.',
  },
  {
    title: 'Ủy thác xử lý/chuyển ra nước ngoài',
    text: 'Cloudflare (Hoa Kỳ): kết nối server, gửi email, xác nhận chống nhập tự động.',
  },
  {
    title: 'Thời gian lưu giữ',
    text: 'Đơn không xác nhận qua email xóa sau 24 giờ; đơn không được xử lý trong 30 ngày bị tự động từ chối và xóa; đơn bị từ chối/hủy xóa ngay. Thông tin user giữ tới khi yêu cầu xóa; nhật ký lệnh giữ 1 năm rồi server xóa.',
  },
  {
    title: 'Quyền của bạn',
    text: 'Hủy đăng ký: nhập email đã đăng ký ở /recover để nhận link hủy. Yêu cầu ngừng dùng/xóa: user đang dùng chọn "yêu cầu ngừng/xóa" ở /recover để nhận link qua email — xác nhận trong link là dừng sử dụng ngay; việc xóa do operator xử lý. Trường hợp đã duyệt nhưng chưa nhập key và các yêu cầu khác: liên hệ operator bên dưới.',
  },
];
