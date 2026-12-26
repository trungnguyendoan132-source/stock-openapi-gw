# stock-openapi-gw — Hạ tầng trung gian giao dịch chứng khoán Việt Nam cho AI agent

**Hạ tầng tự host cho AI agent (Muse, Grok Bot…) giao dịch cổ phiếu Việt Nam qua tài khoản DNSE của chính bạn.**

Một yêu cầu bằng ngôn ngữ tự nhiên — *"mua 100 cổ HPG giá 25.500"* — được agent chuyển thành một bản xem
trước đầy đủ (giá trị lệnh, phí, sức mua, biên độ, cảnh báo). Người dùng phê duyệt thì lệnh mới được gửi;
không phê duyệt thì không có lệnh nào được đặt.

Trước giờ mở cửa, agent có thể đọc trạng thái thị trường, quét danh mục và cảnh báo rủi ro: mã nào sát trần,
vị thế nào tập trung quá mức, thị trường đang tăng hay đi ngang. Không cần HTS hay ứng dụng giao dịch —
chỉ cần AI agent và tài khoản DNSE của bạn qua hạ tầng trung gian tự host.

<sub>Talk to an AI agent such as Muse (Meta) or Grok Bot (xAI) to trade Vietnamese stocks (HOSE/HNX/UPCOM) through your own DNSE account: quotes, technical analysis, orders you preview and approve — via a self-hostable relay over the DNSE Open API.</sub>

> [!WARNING]
> ### Chỉ dùng cho mục đích cá nhân
> Dự án được thiết kế để chính bạn vận hành với tài khoản của chính bạn. Việc mở hạ tầng trung gian cho
> người khác hoặc cung cấp như một dịch vụ có thể vi phạm điều khoản sử dụng API của DNSE và quy định pháp
> luật chứng khoán Việt Nam. Mọi lệnh đều là **lệnh thật bằng tiền thật** — không có chế độ mô phỏng.

## Tính năng

| Nhóm | Nội dung |
|---|---|
| **Thị trường** | Giá hiện tại, biểu đồ nến ngày/tuần/phút, dư lệnh (sổ giá), thông tin niêm yết, tìm mã theo tên (1.515 mã HOSE/HNX/UPCOM nhúng sẵn), chỉ số VNINDEX/VN30/HNXINDEX/HNX30/UPCOM, giao dịch khối ngoại |
| **Decision-support** | Phân tích kỹ thuật định lượng một mã (`analyze`): điểm tín hiệu −100…+100 với từng thành phần giải thích được và cờ rủi ro đặc thù TTCK Việt Nam (sát trần/sàn, RSI quá nóng, phân kỳ độ rộng). Mô hình nến Nhật. Xu hướng khung tuần và cảnh báo phân kỳ đa khung. Thống kê lịch sử tín hiệu trên chính mã đó (số lần, win rate, lợi suất sau 5/10/20 phiên). Dòng khối ngoại. Ngữ cảnh phiên lấy từ sàn (ATO/liên tục/ATC/nghỉ lễ/halt). Ngữ cảnh intraday (gap, hướng đi, nhịp khối lượng, VWAP). Sức mạnh tương đối so với chỉ số đúng sàn (`relativeToIndex`, `beta60`, `correlation60`). Thanh khoản theo tỷ đồng. Breakout/breakdown 20 phiên có xác nhận khối lượng. Phân kỳ RSI. `levels` (hỗ trợ/kháng cự 60 phiên + ATR14) và `volumeProfile` (POC/nodes). Khối ngoại cộng vào điểm khi có dữ liệu. Trạng thái thị trường (`market-scan`): regime VNINDEX, độ rộng, bluechip, intraday toàn thị trường. Quét danh mục (`portfolio-scan`): cờ tập trung, margin, T+2, `suggestedStop`, `stressTest`. Toán size vị thế (`size`): ngân sách rủi ro → số cổ tối đa tròn lô 100 |
| **Tài khoản** | Danh mục (giá vốn, lãi/lỗ, số bán được ngay sau T+2), số dư tiền, sức mua/bán, lịch sử lệnh, khớp trong ngày. Khoản vay margin (`loans`): dư nợ, lãi suất, cảnh báo sắp đáo hạn/quá hạn — lãi phạt và nguy cơ force sell. Sự kiện quyền (`rights`): cổ tức tiền/cổ phiếu, cổ phiếu thưởng, quyền mua phát hành thêm — cảnh báo quyền mua chưa đăng ký (bỏ qua đồng nghĩa mất giá trị). `awaitingQty`: cổ chờ về T+2 trong từng vị thế. `breakEvenPrice`: giá hòa vốn đã gồm phí do broker tính |
| **Giao dịch** | Mua/bán: thị giá (MTL), giới hạn (LO), ATO, ATC và **lệnh dừng có điều kiện (STOP)** — `stop` (STOP thị giá) và `stop-limit` (STOP giới hạn); khi giá chạm `stopPrice` theo `conditionOperator` (`<=`/`>=`), DNSE tự sinh lệnh thường; hiệu lực GTD qua `durationDateTime` — xem trước → phê duyệt → mới đặt. Sửa lệnh (hủy-thay của DNSE), hủy lệnh. Sổ lệnh STOP riêng (`orders-stop`: chờ kích hoạt/đã kích hoạt/thất bại/hết hạn), hủy lệnh STOP khi đang chờ kích hoạt (DNSE không hỗ trợ sửa STOP). Chống gửi trùng, kiểm khớp sau khi đặt. Kiểm ngay từ xem trước: biên trần/sàn, bước giá theo sàn (HOSE 10/50/100đ, HNX/UPCOM 100đ, chứng quyền 10đ phẳng), UPCOM chỉ LO, lô lẻ chỉ LO, sức mua/bán chính xác từ ppse của DNSE (`qmaxBuy`/`qmaxSell` — đã trừ lệnh treo và cổ chờ về T+2). Xem trước kèm ước giá trị lệnh, biên trần/sàn/tham chiếu (`limits`), cảnh báo phiên (ATO/ATC cấm sửa hủy, nghỉ trưa lệnh chờ), giá khớp dự kiến phiên định kỳ cho lệnh ATO/ATC, và điều kiện kích hoạt lệnh STOP (cảnh báo khi điều kiện đã thoả sẵn — lệnh sẽ kích hoạt ngay) |
| **An toàn** | Mọi lệnh đều qua xem trước và phê duyệt. OTP trading token 8 giờ của DNSE (email/smart OTP). API key không bao giờ được lưu thô trên server |

## Nguyên lý thiết kế

- **Decision-support xác định (deterministic):** cùng chuỗi nến thì cùng kết quả; không dùng mô hình ngôn ngữ
  bên trong, mọi thành phần điểm đều truy vết được, không suy diễn số liệu.
- **Hợp đồng kỹ thuật rõ ràng (contract-first):** agent chỉ tải một file Python tiêu chuẩn và gọi REST; mọi
  đáp JSON có trường diễn giải tiếng Việt (`note`, `flags`, `warnings`) để agent đọc thẳng.
- **Thực thi có cổng an toàn (safety-gated execution):** xem trước → người dùng phê duyệt → `confirm`;
  chống gửi trùng 10 giây; gửi đúng một lần, trạng thái không xác định thì tuyệt đối không gửi lại.
- **Bí mật không lưu thô (zero-trust secrets):** combined key nằm trong kho bí mật của agent; server chỉ giữ
  sha256 của access token và vân tay sha256 của API key; OTP/trading token chỉ tồn tại trong RAM.
- **Phân tích đa lớp, hội tụ:** skill *Money Hunter* hướng dẫn agent kết hợp 6 lớp dữ liệu độc lập (bối cảnh
  thị trường → sàng lọc & thanh khoản → kỹ thuật đa khung → dòng tiền → kỳ vọng lịch sử & rủi ro → biên
  lợi nhuận/rủi ro & tính khả thi) trước khi đưa ra kế hoạch lệnh hoặc kết luận NO TRADE.

## Vì sao có lớp decision-support

AI agent (Muse) là bộ phận ra quyết định — nhưng chỉ quyết định tốt khi đầu vào đáng tin cậy. Thay vì để
agent tải hàng trăm nến và tự tính RSI/MACD (chậm, tốn token, dễ sai số), hạ tầng trung gian tính sẵn phía
server một cách xác định:

```
python3 stock_openapi_gw.py analyze HPG
→ score: 47 (khả quan)
  components: xu hướng +25 (giá trên MA20, MA20 trên MA50, MACD histogram dương…),
              động lượng +8 (RSI14 58.3 — động lượng mạnh)…
  riskFlags: ["giá cách kháng cự 28.900đ chỉ 1.2%"]
```

**Nguyên tắc: score không phải khuyến nghị mua/bán.** Mọi thành phần điểm đều kèm lý do đọc được bằng tiếng
Việt. Hạ tầng trung gian không dùng mô hình ngôn ngữ bên trong — cùng dữ liệu thì cùng một kết quả, kiểm
chứng được, không suy diễn số liệu. Agent đọc phân tích này, kết hợp nhu cầu của bạn rồi trình bày — **bạn**
là người quyết định cuối cùng.

**Skill cho agent — Money Hunter (`GET /skill`):** file Agent Skills `skills/stock-money-hunter/SKILL.md`
(phục vụ công khai ở `/skill`). Skill định nghĩa khung phân tích đa lớp hội tụ L0–L5, thang Money Score 100
điểm cùng ma trận veto, châm ngôn **tối đa hóa lợi nhuận kỳ vọng trên đơn vị rủi ro — rủi ro thấp, biên lợi
nhuận/R:R cao, bảo toàn vốn**, mẫu trình bày kết quả và playbook vào lệnh/cắt lỗ.

## Kiến trúc

```
Bạn  ⇄  AI agent (Muse / Grok Bot)
            │  một file Python tiêu chuẩn: stock_openapi_gw.py
            ▼  HTTPS + combined key
        RELAY (repo này, tự host)
            │  HMAC-SHA256 HTTP signature
            ▼
        DNSE Open API ── tài khoản chứng khoán của bạn
```

- **`stock_openapi_gw.py`:** file Python duy nhất agent tải về (thư viện tiêu chuẩn, không phụ thuộc). Đọc
  combined key từ biến môi trường/kho bí mật của agent, không bao giờ in ra. Phục vụ tại
  `GET /stock_openapi_gw.py`; hướng dẫn vận hành cho agent tại `GET /guide`; skill phân tích tại `GET /skill`.
- **Relay:** Hono + TypeScript, Node ≥ 22. Xác thực, phân quyền, xem trước/chống trùng/ghi nhật ký, ký HMAC
  và gọi DNSE.
- **DNSE Open API:** công ty chứng khoán Việt Nam có API mở đầy đủ hiện nay (giá, biểu đồ, đặt/sửa/hủy
  lệnh, OTP trading token).

## Bảo mật: không lưu khóa thô

- **Combined key** một giá trị: `<access token>.<base64url(api key)>.<base64url(api secret)>.<tiểu khoản>` —
  agent giữ trong kho bí mật và gửi kèm mỗi request qua HTTPS.
- Relay chỉ lưu **sha256 của access token** và **vân tay sha256 của API key** (key pin). Khóa thô chỉ tồn
  tại trong bộ nhớ trong thời gian xử lý request.
- **Key pin:** lần đầu sử dụng, relay ghim vân tay API key vào user. Khóa lạ bị từ chối. Xung đột khóa giữa
  hai user do operator xử lý.
- **OTP trading token:** DNSE yêu cầu OTP cho lệnh giao dịch. Agent không tự ý yêu cầu OTP — hỏi bạn đọc mã
  từ email DNSE, hoặc bạn duyệt smart OTP trong app EntradeX. Token có hiệu lực 8 giờ, chỉ giữ trong RAM.
- Đổi/vô hiệu access token bất kỳ lúc nào qua link cấp lại — khóa cũ trong kho bí mật hết hiệu lực ngay.

## Đặc thù TTCK Việt Nam đã được chuẩn hóa

- **Lô chẵn 100 cổ phiếu** — lô lẻ chỉ khớp bằng lệnh LO trong phiên liên tục; relay chặn market/ATO/ATC lô
  lẻ ngay từ xem trước.
- **Biên độ trần/sàn:** HOSE ±7%, HNX ±10%, UPCOM ±15% quanh giá tham chiếu — relay chặn trước lệnh giới
  hạn ngoài biên.
- **Phiên:** ATO 9:00–9:15 (HOSE), khớp liên tục 9:15–11:30 và 13:00–14:30, ATC 14:30–14:45. Lệnh thị giá
  chỉ trong phiên liên tục. Trạng thái phiên lấy từ sàn qua DNSE (gồm nghỉ lễ, halt, đóng bảng sớm) — chỉ
  khi mất kết nối mới ước lượng theo giờ.
- **T+2:** cổ phiếu mua về tài khoản sau 2 ngày giao dịch — `sellableQty` là số bán được ngay.
- Giá trong API là **đồng nguyên** (`25500` = 25.500đ, không phải nghìn đồng).
- Sửa lệnh DNSE là **hủy-thay:** tiếp nhận sửa thì mã lệnh trong kết quả là mã mới.

## Kết nối lần đầu (~15 phút)

1. **Tạo API key DNSE:** đăng nhập [Entrade X của DNSE](https://www.dnse.com.vn) → mục API/Open API → đăng
   ký nhận api key + api secret. Tài khoản cần đăng ký phương thức OTP qua email nếu muốn giao dịch.
2. **Chạy relay** (xem mục Tự host) — hoặc dùng relay do operator mở đăng ký.
3. **Đăng ký user:** mở trang chủ relay → điền form (email, tên, quyền mong muốn) → xác nhận email →
   operator duyệt → nhận email link mời.
4. **Nhập khóa qua link mời:** link chỉ dùng một lần. Nhập api key + api secret → relay kiểm chứng với DNSE
   → nếu nhiều tiểu khoản thì chọn một → nhận combined key hiển thị đúng một lần.
5. **Đưa combined key cho agent:** lưu vào kho bí mật của agent dưới tên `STOCK_OPENAPI_GW_CREDENTIAL`
   (không dán vào khung chat — giá trị sẽ nằm trong lịch sử hội thoại). Agent tải `stock_openapi_gw.py` và
   đọc `/guide` là sẵn sàng.
6. Thử: *"xem giá HPG"* — agent gọi relay và trả giá ngay.

Các lần sau: khi giao dịch, agent sẽ hỏi mã OTP bạn nhận qua email DNSE (hoặc bạn duyệt smart OTP trong app
EntradeX) — token có hiệu lực 8 giờ.

## Nói chuyện với agent

| Bạn nói | Agent thực hiện |
|---|---|
| "phân tích HPG" | `analyze HPG` → đọc score, thành phần, cờ rủi ro, trình bày kèm nhận định |
| "thị trường hôm nay thế nào" | `market-scan` + `index VNINDEX` → regime, độ rộng, điểm số |
| "danh mục của tôi có gì đáng lo" | `portfolio-scan` → cờ tập trung/margin/T+2, score từng mã |
| "mua 100 HPG giá 25.500" | xem trước lệnh → bạn phê duyệt → `--confirm` → kiểm khớp |
| "sửa lệnh 123456 thành giá 26.000" | xem trước → phê duyệt → cancel-replace |
| "cắt lỗ HPG dưới 24.000" | `sell` `--type stop-limit`/`stop` với `stopPrice`, `conditionOperator`, `durationDateTime` → xem trước → phê duyệt → `--confirm` |
| "khối ngoại đang làm gì với VNM" | `investors VNM` |

Agent được hướng dẫn trong `/guide`: không suy đoán số lượng/loại lệnh mà phải hỏi bạn; không bao giờ gửi
lại lệnh khi mất kết nối (kiểm tra `orders`/`fills` trước); luôn đọc `riskFlags` trước khi đề xuất.

## Tự host

Yêu cầu: Node.js ≥ 22, một máy chủ có HTTPS (khuyến nghị đặt sau Cloudflare — relay đọc `cf-connecting-ip`
để chống brute-force; IP server khai báo trong biến môi trường để vẫn chạy được khi không qua Cloudflare).

```bash
git clone https://github.com/<bạn>/stock-openapi-gw.git
cd stock-openapi-gw
npm ci
# cấu hình: cp pm2.config.example.cjs pm2.config.cjs rồi điền giá trị
npm start          # hoặc pm2 start pm2.config.cjs
```

Kiểm chứng: `npm run typecheck`, `npm test`, `npm run build`; kiểm tra sau triển khai bằng `scripts/smoke.mjs`.
Các biến môi trường, quy trình triển khai, sao lưu, xử lý xung đột khóa và nâng cấp:
**[docs/deploy.md](docs/deploy.md)**. Chuẩn văn phong và thuật ngữ của repo: **[docs/style-guide.md](docs/style-guide.md)**.

## Dữ liệu lưu trữ

Trong `users.json` (quyền file 600): id/tên/email user, quyền, trạng thái, **sha256(access token)**, **vân
tay sha256(api key)**, thời điểm đồng ý thông báo, lần dùng cuối. Trong `orders.jsonl`: nhật ký lệnh (mã, số
lượng, giá, trạng thái — không chứa khóa). **Không bao giờ** lưu api secret, access token thô, mã OTP hay
trading token (chỉ tồn tại trong RAM).

## Miễn trừ trách nhiệm

Phần mềm nguồn mở (MIT), không kèm bảo đảm. Phân tích kỹ thuật của lớp decision-support là tính toán định
lượng trên dữ liệu quá khứ — không phải khuyến nghị đầu tư, không dự báo tương lai. Giao dịch chứng khoán có
rủi ro mất vốn; mọi quyết định lệnh là của bạn. Tác giả không liên quan DNSE — DNSE là nhãn hiệu của CTCP
Chứng khoán DNSE.
