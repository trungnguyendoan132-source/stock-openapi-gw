# Vận hành relay stock-openapi-gw (TTCK Việt Nam, mono-broker DNSE)

Tài liệu cho operator — người tự host relay. Đọc hết một lần trước khi deploy; các mục sau có thể tra khi cần.

## 0. Kiến thức nền cần có

- Relay là server Hono/TypeScript chạy Node ≥ 22, nghe `HOST:PORT` (mặc định `127.0.0.1:8787`).
- Agent của user gọi `PUBLIC_ORIGIN/api/...` qua **HTTPS** — bắt buộc, vì combined key đi trong header Authorization. Khuyến nghị đặt sau Cloudflare (relay đọc `cf-connecting-ip` để khóa brute-force theo IP thật).
- Relay ký HMAC-SHA256 từng request lên DNSE OpenAPI bằng api key/secret user gửi trong combined key — **không có gì của user được lưu thô trên đĩa**.
- Dữ liệu nhạy cảm nhất trên server là `DATA_DIR/users.json` (sha256 token, vân tay key, email user) và `DATA_DIR/orders.jsonl` (nhật ký lệnh). Quyền file phải là 600.

## 1. Deploy lần đầu

```bash
# 1. Lấy mã nguồn
git clone <fork của bạn> stock-openapi-gw && cd stock-openapi-gw
npm ci

# 2. Build + kiểm chứng
npm run typecheck && npm test && npm run build

# 3. Cấu hình
cp pm2.config.example.cjs pm2.config.cjs
chmod 600 pm2.config.cjs          # bí mật chỉ nằm trong file này
# mở pm2.config.cjs điền: PUBLIC_ORIGIN, SERVER_IP, ACCESS_*, ADMIN_EMAILS, EMAIL_*, OPERATOR_CONTACT, TURNSTILE_*

# 4. Chạy
npm run build && pm2 start pm2.config.cjs
pm2 save                          # giữ danh sách process qua reboot — kiểm tra quyền file của pm2 dump
```

**Backup trước khi làm bất cứ thay đổi nào sau này:**

```bash
cp -a data data.bak-$(date +%Y%m%d)    # users.json + orders.jsonl + mail.json
```

## 2. Từng biến môi trường

| Biến | Bắt buộc | Nghĩa |
|---|---|---|
| `PUBLIC_ORIGIN` | ✔ | `https://gw.example.com` — origin công khai, chỉ https |
| `SERVER_IP` | ✔ | IP công cộng server — chống brute-force khi request không qua Cloudflare |
| `HOST` / `PORT` | | mặc định `127.0.0.1` / `8787` — KHÔNG expose thẳng ra internet, đứng sau reverse proxy |
| `DATA_DIR` | | mặc định `./data` |
| `DNSE_REST` | | mặc định `https://openapi.dnse.com.vn` — chỉ đổi khi test |
| `DNSE_API_VERSION` | | mặc định `2026-07-23` — header version ghim hành vi DNSE |
| `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD` | admin | Cloudflare Access bảo vệ `/admin` — không có thì `/admin` đóng hoàn toàn |
| `ADMIN_EMAILS` | admin | email operator được vào `/admin` (phẩy cách nhau) |
| `EMAIL_ACCOUNT_ID` + `EMAIL_API_TOKEN` + `EMAIL_FROM` | | Cloudflare Email Sending — thiếu thì không gửi mail được: operator phải tự tạo link mời và chuyển tay cho user |
| `OPERATOR_CONTACT` | mở đăng ký | email/sđt liên hệ hiển thị trong thư và trang — bắt buộc để bật nhận đăng ký công khai |
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | mở đăng ký | chống bot form đăng ký công khai |
| `MAIL_DAILY_CONFIRM/RECOVER/ADMIN`, `MAIL_MONTHLY` | | ngân sách email mặc định 50/20/30 theo ngày giờ VN, 2700/tháng |

**Điều kiện mở đăng ký công khai** (công tắc trong `/admin`): đủ cấu hình email + OPERATOR_CONTACT + Turnstile + công tắc bật. Thiếu gì màn hình admin nói rõ tên điều kiện đó.

## 3. Kiểm tra sau deploy (theo thứ tự)

```bash
# 1. Process sống, port nghe
pm2 list && curl -s http://127.0.0.1:8787/ | head -c 200

# 2. HTTPS bên ngoài
curl -s https://gw.example.com/guide | head -c 200

# 3. Client script phục vụ đúng origin
curl -s https://gw.example.com/stock_openapi_gw.py | grep 'BASE = '

# 4. Admin: chỉ email operator vào được
#    mở https://gw.example.com/admin trong trình duyệt qua Cloudflare Access

# 5. End-to-end bằng tài khoản thật của operator — KHÔNG đặt lệnh:
(
read -rsp 'GW_TOKEN: ' GW_TOKEN; echo; export GW_TOKEN
read -rsp 'DNSE_API_KEY: ' DNSE_API_KEY; echo; export DNSE_API_KEY
read -rsp 'DNSE_API_SECRET: ' DNSE_API_SECRET; echo; export DNSE_API_SECRET
node scripts/smoke.mjs
)
#    Kỳ vọng: /api/me 200 với accounts, analyze trả score, market trả regime
```

## 4. Vận hành user hàng ngày

- **Duyệt đơn**: `/admin` → bảng Đơn → chọn quyền theo đúng người đăng ký xin (info là đọc, balance xem danh mục, buy/sell là giao dịch thật) → Duyệt. Email mời tự đi nếu cấu hình mail đủ; không thì bấm "Tạo link mời" và chuyển tay.
- **Đình chỉ/tiếp tục**: user vi phạm → đình chỉ (403 ngay, mọi key vô hiệu tạm thời). Tiếp tục thì bấm tiếp tục.
- **Tranh key** (hai user nhập cùng một api key DNSE): không xóa vội — xác định ai là chủ thật của tài khoản DNSE đó. Xóa user giữ nhầm, hoặc đình chỉ user nhầm rồi "gỡ ghim key" ở user đúng. Chỉ gỡ ghim không thì user nhầm ghim lại ở request kế tiếp.
- **User mất combined key**: nút "email cấp lại" — link mới vô hiệu token cũ ngay khi dùng.
- **User đổi email**: nhập email mới ở ô email — link gửi về địa chỉ cũ hết tác dụng.

## 5. Nhật ký lệnh và audit

- `/admin` cuối trang: nhật ký lệnh mọi user (100 gần nhất), lọc theo user/mã/loại/kết quả. Bấm tên user xem riêng của user đó.
- `data/orders.jsonl` append-only: mỗi lệnh một dòng JSON — đây là bằng chứng duy nhất khi user hỏi "lệnh này ai đặt". **Backup file này cùng users.json.**
- Log relay **không bao giờ** chứa key/secret/token — nếu thấy, đó là bug: báo cáo ngay.

## 6. Nâng cấp phiên bản

```bash
cp -a data data.bak-$(date +%Y%m%d)    # backup TRƯỚC
git pull --ff-only
npm ci
npm run typecheck && npm test && npm run build
pm2 restart stock-openapi-gw
# kiểm tra lại mục 3 (ít nhất bước 1, 2, 5)
```

`users.json` đọc tương thích ngược: bản mới đọc được file bản cũ (migration tự chạy, trường cũ của broker Hàn đọc thành `dnse`). Nếu phải rollback mã nguồn: file đã migrate vẫn đọc được vì các trường cũ được giữ tương thích — xem test/store-migration.test.ts.

## 7. Sự cố thường gặp

| Triệu chứng | Xử lý |
|---|---|
| User báo 401 | access token sai/vô hiệu — cấp lại link. Hoặc key DNSE bị DNSE thu hồi: user tạo key mới, operator tạo link mời mới |
| User báo 403 pin mismatch | api key trong combined key không khớp vân tay đã ghim — đúng người thì "gỡ ghim key" rồi user request lại để ghim mới; nghi tranh key thì theo mục 4 |
| 502/504 từ relay | relay không bao giờ trả 502/504 thô — nếu user thấy thì đó là Cloudflare/proxy phía trước (relay chết hoặc timeout). Kiểm tra `pm2 logs` |
| DNSE trả lỗi lạ | DNSE có version header ghim (`DNSE_API_VERSION`) — DNSE đổi API phía họ thì kiểm tra changelog DNSE, cân nhắc ghim version mới sau khi test |
| Email không đi | xem thẻ Gửi email trong `/admin`: hết ngân sách ngày/tháng, bị Cloudflare 429 (tự mở lại), hay chưa cấu hình |
| Lệnh không đi được dù đã confirm | user chưa OTP — `otp-status` báo hết hạn. Hướng dẫn user đọc mã email DNSE cho agent, hoặc smart OTP trong app EntradeX |

## 8. Giới hạn đã biết

- DNSE rate-limit theo tài khoản — relay đã giãn nhịp gọi (`gapMs`), nhưng portfolio-scan của danh mục nhiều mã gọi nến từng mã một (tối đa 10 mã/quét).
- Chart DNSE: ngày/tuần/phút 1,3,5,15,30,60 — không có tick, nến tháng/năm.
- Phân tích decision-support cần tối thiểu 20 nến ngày — mã mới niêm yết trả 422, đó là cố ý (không bịa điểm khi thiếu dữ liệu).
- Giá trị khối ngoại tùy DNSE cung cấp theo phiên — ngày nghỉ/phiên chưa tổng hợp có thể trống.
