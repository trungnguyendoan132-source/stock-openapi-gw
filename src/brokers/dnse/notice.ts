/**
 * Thông báo trách nhiệm cho user DNSE và phiên bản của nó.
 * Đây là văn bản pháp lý user phải đồng ý trước khi dùng. Sửa nội dung = phải đổi version
 * (user sẽ được hỏi đồng ý lại, có 14 ngày gia hạn).
 */

import type { Notice } from '../types.ts';

export const DNSE_NOTICE: Notice = {
  version: '2026-12-21',
  /** Thời điểm phiên bản này có hiệu lực (gia hạn 14 ngày tính từ đây) */
  changedAt: Date.parse('2026-12-21T00:00:00+07:00'),
  items: [
    { id: 'unaffiliated', text: 'Server này do cá nhân vận hành, không liên quan gì tới DNSE, Meta hay xAI.' },
    {
      id: 'terms',
      text: 'Bạn tự chịu trách nhiệm tuân thủ điều khoản sử dụng DNSE OpenAPI (dữ liệu chỉ dùng cho mục đích giao dịch của chính mình, không phân phối cho bên thứ ba) và tự quyết định việc gửi API key cho server này có chấp nhận được hay không.',
    },
    {
      id: 'transit',
      text: 'Mỗi request đều mang api_key và chữ ký HMAC tạo từ api_secret đi qua server này tới DNSE. Server không lưu key thô — chỉ lưu vân tay SHA-256 của api_key (chặn hai user dùng chung một key và phát hiện key bị đổi; api_secret không nằm trong vân tay). Trading token (sau xác thực OTP) chỉ giữ trong bộ nhớ server tối đa 8 giờ.',
    },
    { id: 'real-only', text: 'DNSE không có tài khoản mô phỏng cho API này — mọi lệnh đặt qua server đều là LỆNH THẬT bằng tiền thật.' },
    {
      id: 'otp',
      text: 'Đặt/sửa/hủy lệnh cần trading token có được sau khi xác thực OTP (email hoặc Smart OTP), hiệu lực 8 giờ. Mã OTP không bao giờ được lưu — chỉ dùng một lần để lấy trading token.',
    },
    { id: 'liability', text: 'Mọi thua lỗ, lệnh nhầm, lỗi hệ thống, hiểu nhầm của AI agent khi dùng server này đều do bạn tự chịu. Server không tư vấn đầu tư.' },
    { id: 'change', text: 'Server có thể thay đổi, ngừng hoạt động hoặc đình chỉ user bất cứ lúc nào mà không cần báo trước.' },
  ],
};
