# Chuẩn văn phong và thuật ngữ — stock-openapi-gw

Tài liệu này là chuẩn bắt buộc cho toàn bộ nội dung chữ trong repo: README, docs, skill, guide cho agent,
docstring của client, chú thích mã nguồn và thông điệp người dùng. Mục tiêu là văn phong **chuyên nghiệp,
chính xác, nhất quán, có thể kiểm chứng** — đúng chuẩn tài liệu kỹ thuật tài chính.

## 1. Nguyên tắc văn phong

1. **Trang trọng, khẳng định, không khẩu ngữ.** Dùng câu trần thuật rõ ràng; tránh từ đệm, từ cảm thán,
   tiếng lóng và cách nói thân mật. Ngôi thứ hai dùng "người dùng" / "bạn" (trong hướng dẫn cho người đọc);
   với agent dùng "agent" / "bạn".
2. **Một ý — một câu.** Ưu tiên câu ngắn, chủ động. Không lồng nhiều mệnh đề phủ định.
3. **Số liệu phải có nguồn.** Mọi con số, trạng thái, cờ đều lấy từ kết quả công cụ. Không suy diễn khi dữ
   liệu thiếu; dữ liệu thiếu phải nói rõ là thiếu (null / không đủ dữ liệu).
4. **Không hứa hẹn kết quả.** Không dùng "chắc chắn", "bảo đảm lợi nhuận", "không thể thua". Phân tích là
   đầu vào định lượng, không phải khuyến nghị đầu tư.
5. **An toàn trước tiên.** Ngôn ngữ về giao dịch phải nhắc rõ đây là lệnh thật bằng tiền thật; quy trình
   xem trước → người dùng phê duyệt → xác nhận; không bao giờ gửi lại khi trạng thái không xác định.
6. **Thuật ngữ thống nhất.** Lần đầu nhắc một kênh/trường dữ liệu phải dùng đúng tên kỹ thuật (trong dấu
   backtick), sau đó mới dùng từ Việt tương ứng.
7. **Không trùng lặp.** Tài liệu dài phải phân lớp: tổng quan → tham chiếu → triển khai; tránh chép lại cùng
   một đoạn ở nhiều nơi.

## 2. Quy tắc cấm

Không dùng trong tài liệu, guide, skill hoặc thông điệp hướng tới người dùng/agent:

- Khẩu ngữ, thán từ, tiếng lóng: "mày", "tao", "cha nội", "kèo", "lởm", "ăn tiền", "săn tiền" (dùng **săn
  lợi nhuận** / **tối đa hóa lợi nhuận**), "bịa", "chơi", "ngon", "hét giá", "gồng lỗ", "lướt sóng T+0"
  khi không đặt trong ngoặc kép giải thích.
- Cách nói mệnh lệnh thân mật "đừng …", "nha", "nhé", "nó", "kiểu …". Dùng "không được …", "tuyệt đối
  không …", "tránh …".
- Từ ngữ khẳng định chắc chắn về lợi nhuận hoặc dự báo tương lai.
- Viết tắt tùy tiện không có trong bảng thuật ngữ.
- Nhắc lại các khái niệm đã bị loại khỏi sản phẩm (broker nước ngoài, chế độ mô phỏng…).

## 3. Bảng thuật ngữ chuẩn

| Khái niệm | Cách viết chuẩn | Tránh dùng |
|---|---|---|
| Lệnh thông thường | lệnh thường (NORMAL) | lệnh thường ngày |
| Lệnh dừng có điều kiện | lệnh dừng có điều kiện (STOP) | lệnh điều kiện, lệnh tự động |
| Lệnh STOP thị giá | `stop` — STOP thị giá, sinh lệnh thường MTL | stop market |
| Lệnh STOP giới hạn | `stop-limit` — STOP giới hạn, sinh lệnh thường LO | stop limit |
| Giá kích hoạt | `stopPrice` — giá kích hoạt | giá kích |
| Chiều kích hoạt | `conditionOperator` (`<=` / `>=`) | điều kiện so sánh |
| Hiệu lực GTD | `durationDateTime` — thời điểm hết hiệu lực (GTD, ISO 8601) | hạn dùng |
| Lợi nhuận kỳ vọng | biên lợi nhuận kỳ vọng `(target - entry)/entry` | lời hứa, bao lãi |
| Tỷ lệ lợi nhuận/rủi ro | `rewardRiskRatio` (R:R) | tỷ lệ ăn/thua |
| Ngân sách rủi ro | `riskBudget` — số tiền chấp nhận mất nếu chạm stop | tiền chơi |
| Bảo toàn vốn | bảo toàn vốn | giữ tiền làm gốc |
| Điểm hội tụ | Money Score (0–100) — thang điểm phân tích đa lớp | điểm săn tiền |
| Điều kiện loại | veto — điều kiện loại bắt buộc | cờ đỏ |
| Biên độ trần/sàn | biên độ trần/sàn (HOSE ±7%, HNX ±10%, UPCOM ±15%) | biên giá |
| Bước giá | bước giá (10/50/100đ theo sàn) | tick |
| Khối lượng chẵn | lô chẵn 100 cổ phiếu; lô lẻ | lô thường |
| Thanh khoản trung bình ngày | `liquidityTy` — thanh khoản trung bình 20 phiên (tỷ đồng) | thanh khoản ngày |
| Sức mua / sức bán | `qmaxBuy` / `qmaxSell` từ ppse | hạn mức mua |
| Trạng thái phiên | ATO / khớp liên tục / ATC / nghỉ | phiên chạy |
| Xác suất tương lai | thống kê quá khứ (không phải xác suất tương lai) | xác suất thắng |

Tên trường JSON, tên lệnh của client và tên endpoint là **hợp đồng kỹ thuật** — giữ nguyên trong backtick,
không dịch, không đổi.

## 4. Cấu trúc tài liệu

- README: tổng quan → tính năng → nguyên lý thiết kế → kiến trúc → bảo mật → quick start → nguồn dữ liệu →
  miễn trừ trách nhiệm.
- Skill (`skills/<name>/SKILL.md`): frontmatter → mục tiêu → luật an toàn → khung phân tích → thang điểm &
  veto → runbook → mẫu trình bày → bảng lỗi.
- Hướng dẫn cho agent (`src/guide.ts`): hợp đồng vận hành — quy tắc an toàn trước, sau đó lệnh, endpoint,
  mã lỗi. Mọi thông điệp cần tuân thủ văn phong của tài liệu này nhưng giữ **từ khóa an toàn** rõ ràng
  (ví dụ "TUYỆT ĐỐI không gửi lại") vì đó là hàng rào hành vi.
- Chú thích mã nguồn: nêu ý định thiết kế và điều kiện ràng buộc, không kể lại dòng mã; không dùng khẩu ngữ.

## 5. Checklist trước khi hợp nhất

- [ ] Không còn khẩu ngữ, thán từ, từ cảm thán hoặc tiếng lóng.
- [ ] Thuật ngữ đúng bảng; tên trường/lệnh trong backtick.
- [ ] Mọi con số/khẳng định lấy từ dữ liệu hoặc quy tắc kiểm chứng được.
- [ ] Có cảnh báo lệnh thật, xem trước → phê duyệt → xác nhận, và không gửi lại khi không xác định.
- [ ] Không hứa hẹn lợi nhuận; có câu "không phải khuyến nghị" khi nói về phân tích.
- [ ] Test tài liệu (docs.test, guide.test, skill.test) đạt.
