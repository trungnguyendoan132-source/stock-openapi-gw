# Vận hành hạ tầng trung gian stock-openapi-gw (TTCK Việt Nam, đơn broker DNSE)

Tài liệu dành cho operator vận hành relay. Đọc toàn bộ một lần trước khi triển khai; các mục sau dùng để tra
cứu khi vận hành.

## 0. Kiến thức nền

- Relay là server Hono/TypeScript chạy trên Node ≥ 22, lắng nghe `HOST:PORT` (mặc định `127.0.0.1:8787`).
- Agent của người dùng gọi `PUBLIC_ORIGIN/api/...` qua **HTTPS** — bắt buộc, vì combined key được truyền
  trong header `Authorization`. Khuyến nghị đặt relay sau Cloudflare (relay đọc `cf-connecting-ip` để khóa
  brute-force theo IP thật).
- Relay ký HMAC-SHA256 cho từng request tới DNSE OpenAPI bằng api key/secret do người dùng cung cấp trong
  combined key — **không có dữ liệu bí mật nào của người dùng được lưu thô trên đĩa**.
- Dữ liệu nhạy cảm nhất trên server là `DATA_DIR/users.json` (sha256 token, vân tay khóa, email người dùng)
  và `DATA_DIR/orders.jsonl` (nhật ký lệnh). Quyền file phải là 600.

## 1. Triển khai lần đầu

```bash
# 1. Lấy mã nguồn
git clone <fork của bạn> stock-openapi-gw && cd stock-openapi-gw
npm ci

# 2. Kiểm chứng
npm run typecheck && npm test && npm run build

# 3. Cấu hình
cp pm2.config.example.cjs pm2.config.cjs
chmod 600 pm2.config.cjs          # bí mật chỉ nằm trong file này
# mở pm2.config.cjs và điền: PUBLIC_ORIGIN, SERVER_IP, ACCESS_*, ADMIN_EMAILS, EMAIL_*,
# OPERATOR_CONTACT, TURNSTILE_*

# 4. Khởi chạy
npm run build && pm2 start pm2.config.cjs
pm2 save                          # giữ danh sách process qua reboot — kiểm tra quyền file của pm2 dump
```

**Sao lưu trước mọi thay đổi sau này:**

```bash
cp -a data data.bak-$(date +%Y%m%d)    # users.json + orders.jsonl + mail.json
```

## 2. Biến môi trường

| Biến | Bắt buộc | Ý nghĩa |
|---|---|---|
| `PUBLIC_ORIGIN` | ✔ | `https://gw.example.com` — origin công khai, chỉ https |
| `SERVER_IP` | ✔ | IP công cộng của server — chống brute-force cho request không qua Cloudflare |
| `HOST` / `PORT` | | mặc định `127.0.0.1` / `8787` — KHÔNG expose trực tiếp ra internet, đặt sau reverse proxy |
| `DATA_DIR` | | mặc định `./data` |
| `DNSE_REST` | | mặc định `https://openapi.dnse.com.vn` — chỉ đổi khi kiểm thử |
| `DNSE_API_VERSION` | | mặc định `2026-07-23` — header version ghim hành vi DNSE |
| `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD` | admin | Cloudflare Access bảo vệ `/admin` — thiếu thì `/admin` đóng hoàn toàn |
| `ADMIN_EMAILS` | admin | email operator được phép vào `/admin` (phân tách bằng dấu phẩy) |
| `EMAIL_ACCOUNT_ID` + `EMAIL_API_TOKEN` + `EMAIL_FROM` | | Cloudflare Email Sending — thiếu thì không gửi được mail: operator tạo link mời thủ công để chuyển |
| `OPERATOR_CONTACT` | mở đăng ký | email/số điện thoại liên hệ hiển thị trong thư và trang — bắt buộc để bật nhận đăng ký công khai |
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | mở đăng ký | chống bot cho form đăng ký công khai |
| `MAIL_DAILY_CONFIRM/RECOVER/ADMIN`, `MAIL_MONTHLY` | | ngân sách email mặc định 50/20/30 theo ngày giờ Việt Nam, 2700/tháng |

**Điều kiện mở đăng ký công khai** (công tắc trong `/admin`): đủ cấu hình email, `OPERATOR_CONTACT`,
Turnstile và công tắc bật. Thiếu điều kiện nào, màn hình quản trị nêu rõ điều kiện còn thiếu.

## 3. Kiểm tra sau triển khai (theo thứ tự)

```bash
# 1. Process hoạt động, cổng lắng nghe
pm2 list && curl -s http://127.0.0.1:8787/ | head -c 200

# 2. HTTPS từ bên ngoài
curl -s https://gw.example.com/guide | head -c 200

# 3. Client script phục vụ đúng origin
curl -s https://gw.example.com/stock_openapi_gw.py | grep 'BASE = '

# 4. Admin: chỉ email operator truy cập được
#    mở https://gw.example.com/admin trong trình duyệt qua Cloudflare Access

# 5. End-to-end bằng tài khoản thật của operator — KHÔNG đặt lệnh:
(
read -rsp 'GW_TOKEN: ' GW_TOKEN; echo; export GW_TOKEN
read -rsp 'DNSE_API_KEY: ' DNSE_API_KEY; echo; export DNSE_API_KEY
read -rsp 'DNSE_API_SECRET: ' DNSE_API_SECRET; echo; export DNSE_API_SECRET
node scripts/smoke.mjs
)
#    Kỳ vọng: /api/me trả 200 kèm accounts; analyze trả score; market trả regime;
#    /api/orders/stop trả danh sách lệnh STOP (chỉ đọc).
```

## 4. Vận hành người dùng hằng ngày

- **Duyệt đơn:** `/admin` → bảng Đơn → chọn quyền đúng theo đơn đăng ký (`info`: đọc; `balance`: xem danh
  mục; `buy`/`sell`: giao dịch thật) → Duyệt. Email mời tự động gửi nếu mail đủ cấu hình; nếu không, bấm
  "Tạo link mời" và chuyển thủ công.
- **Đình chỉ / tiếp tục:** người dùng vi phạm → đình chỉ (mọi request trả 403 ngay, mọi khóa tạm vô hiệu).
  Tiếp tục vận hành thì bấm tiếp tục.
- **Xung đột khóa** (hai user nhập cùng một api key DNSE): không xóa vội — xác định chủ thật của tài khoản
  DNSE đó. Xóa user nhập nhầm, hoặc đình chỉ user nhầm rồi "gỡ ghim key" ở user đúng. Chỉ gỡ ghim không thôi
  thì user nhầm sẽ ghim lại ở request kế tiếp.
- **Người dùng mất combined key:** nút "email cấp lại" — link mới vô hiệu hóa token cũ ngay khi sử dụng.
- **Người dùng đổi email:** nhập email mới ở ô email — link gửi về địa chỉ cũ hết hiệu lực.

## 5. Nhật ký lệnh và audit

- `/admin` cuối trang: nhật ký lệnh của mọi user (100 dòng gần nhất), lọc theo user/mã/loại/kết quả. Bấm tên
  user để xem riêng của user đó.
- `data/orders.jsonl` append-only: mỗi lệnh một dòng JSON — đây là bằng chứng duy nhất khi người dùng hỏi
  "lệnh này do ai đặt". **Sao lưu file này cùng `users.json`.**
- Log của relay **không bao giờ** chứa key/secret/token — nếu phát hiện, đó là lỗi: báo cáo ngay.

## 6. Nâng cấp phiên bản

```bash
cp -a data data.bak-$(date +%Y%m%d)    # sao lưu TRƯỚC
git pull --ff-only
npm ci
npm run typecheck && npm test && npm run build
pm2 restart stock-openapi-gw
# Kiểm tra lại mục 3 (ít nhất bước 1, 2, 5)
```

`users.json` đọc tương thích ngược: bản mới đọc được file bản cũ (migration tự chạy). Khi rollback mã nguồn,
file đã migrate vẫn đọc được vì các trường cũ được giữ tương thích — xem `test/store-migration.test.ts`.

## 7. Sự cố thường gặp

| Triệu chứng | Xử lý |
|---|---|
| Người dùng báo 401 | access token sai/vô hiệu — cấp lại link. Hoặc api key DNSE bị thu hồi: người dùng tạo khóa mới, operator tạo link mời mới |
| Người dùng báo 403 pin mismatch | api key trong combined key không khớp vân tay đã ghim — đúng người thì "gỡ ghim key" rồi người dùng request lại để ghim mới; nghi xung đột khóa thì xử lý theo mục 4 |
| 502/504 từ relay | relay không bao giờ trả 502/504 thô — nếu người dùng thấy thì đó là Cloudflare/proxy phía trước (relay đã dừng hoặc quá thời gian). Kiểm tra `pm2 logs` |
| DNSE trả lỗi lạ | DNSE có header version ghim (`DNSE_API_VERSION`) — khi DNSE thay đổi API, xem changelog DNSE và cân nhắc ghim version mới sau khi kiểm thử |
| Email không đi | xem thẻ Gửi email trong `/admin`: hết ngân sách ngày/tháng, Cloudflare 429 (tự mở lại), hay chưa cấu hình |
| Lệnh không đi được dù đã xác nhận | người dùng chưa có OTP — `otp-status` báo hết hạn. Hướng dẫn người dùng đọc mã email DNSE cho agent, hoặc duyệt smart OTP trong app EntradeX |

## 8. Giới hạn đã biết

- DNSE rate-limit theo tài khoản — relay đã giãn nhịp gọi (`gapMs`), nhưng `portfolio-scan` với danh mục
  nhiều mã sẽ gọi dữ liệu nến từng mã một (tối đa 10 mã mỗi lượt quét).
- Biểu đồ DNSE: ngày/tuần/phút 1,3,5,15,30,60 — không có nến tick, tháng hoặc năm.
- Phân tích decision-support cần tối thiểu 20 nến ngày — mã mới niêm yết trả 422; đây là quy tắc có chủ
  đích (không suy diễn điểm khi thiếu dữ liệu).
- Giá trị khối ngoại phụ thuộc DNSE theo phiên — ngày nghỉ hoặc phiên chưa tổng hợp có thể trống.
