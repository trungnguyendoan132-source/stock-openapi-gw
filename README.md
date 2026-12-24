# stock-openapi-gw — AI agent (Muse, Grok Bot…) giao dịch chứng khoán Việt Nam qua DNSE

**"Mua 100 cổ HPG giá 25.500 đi."** Một câu chat với AI agent — lệnh xem trước hiện ra đầy đủ giá, phí ước tính, sức mua. Bạn bảo "được" thì lệnh mới đi. Không duyệt thì không lệnh nào chạy.

**Trước giờ mở cửa**, agent đọc trạng thái thị trường, quét danh mục của bạn, báo cờ rủi ro: mã nào sát trần, danh mục tập trung quá mức nào, thị trường đang uptrend hay đi ngang.

Không HTS, không app chứng khoán — chỉ cần AI agent và tài khoản DNSE của chính bạn, qua một relay server tự host.

<sub>Talk to an AI agent such as Muse (Meta) or Grok Bot (xAI) to trade Vietnamese stocks (HOSE/HNX/UPCOM) through your own DNSE account: quotes, technical analysis, orders you preview and approve — via a self-hostable relay over the DNSE Open API.</sub>

> [!WARNING]
> ### Chỉ dùng cho mục đích cá nhân
> **Dự án này làm ra để chính bạn dùng tài khoản của chính bạn.** Mở relay cho người khác hoặc cung cấp như một dịch vụ có thể vi phạm điều khoản sử dụng API của DNSE và quy định pháp luật chứng khoán Việt Nam. Tự kiểm tra và tự chịu trách nhiệm. Mọi lệnh đều là **lệnh thật bằng tiền thật** — không có chế độ mô phỏng.

## Relay này làm được gì

| Nhóm | Tính năng |
|---|---|
| **Thị trường** | Giá hiện tại, chart nến ngày/tuần/phút, dư lệnh (sổ giá), thông tin niêm yết, tìm mã theo tên (1.515 mã HOSE/HNX/UPCOM nhúng sẵn), chỉ số VNINDEX/VN30/HNX/UPCOM, giao dịch khối ngoại |
| **Decision-support** ⭐ | Phân tích kỹ thuật định lượng một mã (`analyze`): điểm tín hiệu −100…+100 với từng thành phần giải thích được + cờ rủi ro chuyên biệt TTCK VN (sát trần/sàn, RSI quá nóng, phân kỳ độ rộng). Mô hình nến Nhật (doji, hammer, nhấn chìm, sao mai/hôm). Xu hướng khung tuần + cảnh báo phân kỳ đa khung. **Thống kê lịch sử tín hiệu** trên chính mã đó: trạng thái tương tự xảy ra bao nhiêu lần, win rate và lợi suất sau 5/10/20 phiên. Dòng khối ngoại cộng vào điểm. Ngữ cảnh phiên **trạng thái thật từ sàn** (ATO/liên tục/ATC/nghỉ lễ/halt — gồm cả lịch nghỉ lễ, không đoán theo giờ). **Ngữ cảnh intraday**: mở gap, hướng đi trong phiên, pace khối lượng so với nhịp thường ngày, cờ gap-up-bị-bán-ngược. **Sức mạnh tương đối so với VNINDEX** (diff5/20/60 căn đúng ngày giao dịch chung, cảnh báo chuyển pha). **Thanh khoản theo tỷ đồng** với cờ kẹt vị thế. **Breakout/breakdown 20 phiên** có xác nhận khối lượng (cảnh báo bull trap khi breakout cạn volume). **Phân kỳ RSI**: đỉnh sau cao hơn mà RSI thấp hơn = đà tăng cạn lực. **levels**: hỗ trợ/kháng cự 60 phiên + ATR14 — mốc tham chiếu đặt stop. Trạng thái thị trường (`market-scan`): regime VNINDEX + intraday toàn thị trường. Quét danh mục (`portfolio-scan`): cờ tập trung, margin, T+2. Toán size vị thế (`size`): ngân sách rủi ro → số cổ tối đa tròn lô 100 |
| **Tài khoản** | Danh mục (giá vốn, lãi/lỗ, số bán được ngay sau T+2), số dư tiền, sức mua/bán, lịch sử lệnh, khớp trong ngày. **Khoản vay margin** (`loans`): dư nợ, lãi suất, cảnh báo sắp đáo hạn/quá hạn — lãi phạt và nguy cơ force sell. **Sự kiện quyền** (`rights`): cổ tức tiền/cổ phiếu, cổ phiếu thưởng, quyền mua phát hành thêm — cảnh báo quyền mua chưa đăng ký (bỏ quên = mất giá trị). **awaitingQty**: cổ chờ về T+2 trong từng vị thế. **breakEvenPrice**: giá hòa vốn đã gồm phí do broker tính |
| **Giao dịch** | Mua/bán: thị giá (MTL), giới hạn (LO), ATO, ATC, **STOP có điều kiện** (`stop` = STOP thị giá, `stop-limit` = STOP giới hạn — khi giá chạm `stopPrice` theo `conditionOperator` <=/>=, DNSE tự sinh lệnh thường; hạn GTD `durationDateTime`; cắt lỗ tự động) — xem trước → duyệt → mới đặt. Sửa lệnh (hủy-thay của DNSE), hủy lệnh. Sổ lệnh STOP riêng (`orders-stop`, trạng thái chờ kích hoạt/đã kích hoạt/thất bại/hết hạn), hủy lệnh STOP khi đang chờ kích hoạt (DNSE không sửa được STOP). Chống gửi trùng, kiểm khớp sau đặt. Kiểm ngay từ xem trước: biên trần/sàn, bước giá theo sàn (HOSE 10/50/100đ, HNX/UPCOM 100đ, chứng quyền 10đ phẳng), UPCOM chỉ LO, lô lẻ chỉ LO, kiểm sức mua/bán chính xác bằng ppse của DNSE (qmaxBuy/qmaxSell — đã trừ lệnh treo và cổ chờ về T+2). Xem trước kèm ước giá trị lệnh, biên trần/sàn/tham chiếu (`limits`), cảnh báo phiên (ATO/ATC cấm sửa hủy, nghỉ trưa lệnh chờ), **giá khớp dự kiến phiên định kỳ** cho lệnh ATO/ATC, **điều kiện kích hoạt lệnh STOP** (cảnh báo khi điều kiện đã thoả sẵn — sẽ kích hoạt ngay) |
| **An toàn** | Mọi lệnh phải có xem trước và duyệt. OTP trading token 8 giờ của DNSE (email/smart OTP). Key API không bao giờ lưu thô trên server |

## Vì sao có lớp decision-support

AI agent (Muse) là bộ não ra quyết định — nhưng nó chỉ quyết tốt khi có đầu vào đáng tin. Thay vì để agent tự tải hàng trăm nến rồi tự tính RSI/MACD (chậm, tốn token, dễ tính sai), relay tính sẵn **xác định** phía server:

```
python3 stock_openapi_gw.py analyze HPG
→ score: 47 (khả quan)
  components: xu hướng +25 (giá trên MA20, MA20 trên MA50, MACD histogram dương…),
              động lượng +8 (RSI14 58.3 — động lượng mạnh)…
  riskFlags: ["giá cách kháng cự 28.900đ chỉ 1.2%"]
```

**Nguyên tắc: score không phải khuyến nghị mua/bán.** Mọi thành phần điểm đều kèm lý do đọc được bằng tiếng Việt. Relay không dùng mô hình ngôn ngữ bên trong — cùng dữ liệu nến thì cùng một kết quả, test được, không bịa số. Agent đọc phân tích này, kết hợp nhu cầu của bạn, rồi trình bày — **bạn** quyết định cuối cùng.

## Kiến trúc

```
Bạn  ⇄  AI agent (Muse / Grok Bot)
            │  chỉ một file python: stock_openapi_gw.py
            ▼  HTTPS + combined key
        RELAY (repo này, tự host)
            │  HMAC-SHA256 HTTP signature
            ▼
        DNSE Open API ── tài khoản chứng khoán của bạn
```

- **stock_openapi_gw.py**: file python duy nhất agent tải về. Đọc combined key từ biến môi trường/kho bảo mật của agent, không bao giờ in key ra. Relay phục vụ file này tại `GET /stock_openapi_gw.py` kèm hướng dẫn agent tại `GET /guide`.
- **Relay**: Hono + TypeScript, chạy Node ≥ 22 (strip types, không build step cho chạy thường). Xác thực, phân quyền, preview/chống trùng/ghi log, rồi ký HMAC gọi DNSE.
- **DNSE Open API**: broker Việt Nam có API mở đầy đủ nhất hiện nay (giá, chart, đặt/sửa/hủy lệnh, OTP trading token).

## Bảo mật: relay không lưu key thô của bạn

- **Combined key** một giá trị: `<access token>.<base64url(api key)>.<base64url(api secret)>.<tiểu khoản>` — agent giữ trong kho bảo mật của agent, gửi kèm mỗi request qua HTTPS.
- Relay chỉ lưu **sha256 của access token** và **vân tay sha256 của api key** (key pin). Key thô chỉ tồn tại trong bộ nhớ trong thời gian xử lý request.
- **Key pin**: lần đầu dùng, relay ghim vân tay api key vào user. Đổi key lạ → từ chối. Tranh key giữa hai user → operator xử lý.
- **OTP trading token**: DNSE yêu cầu OTP cho lệnh giao dịch. Agent không tự ý xin OTP — hỏi bạn đọc mã từ email DNSE, hoặc bạn duyệt smart OTP trong app EntradeX. Token sống 8 giờ, relay giữ trong RAM (không ghi đĩa).
- Đổi/vô hiệu access token bất cứ lúc nào qua link cấp lại — key trong kho bảo mật agent cũ hết dùng được ngay.

## TTCK Việt Nam — những điều agent và relay đã biết sẵn

- **Lô chẵn 100** cổ phần — lô lẻ (không chẵn 100) chỉ khớp bằng lệnh LO trong phiên liên tục, relay chặn market/ATO/ATC lô lẻ ngay từ xem trước.
- **Biên trần/sàn**: HOSE ±7%, HNX ±10%, UPCOM ±15% quanh giá tham chiếu — relay chặn trước lệnh giới hạn ngoài biên.
- **Phiên**: ATO 9:00–9:15 (HOSE), liên tục 9:15–11:30 & 13:00–14:30, ATC 14:30–14:45. Lệnh thị giá chỉ trong phiên liên tục. Trạng thái phiên lấy **thật từ sàn** qua DNSE (biết nghỉ lễ, halt, đóng bảng sớm) — chỉ khi mất kết nối mới ước lượng theo giờ.
- **T+2**: cổ phiếu mua về tài khoản sau 2 ngày giao dịch — `sellableQty` trong danh mục là số bán được ngay.
- Giá trong API là **đồng nguyên** (25.500đ = `25500`, không phải nghìn đồng như nhiều nguồn khác).
- Sửa lệnh DNSE là **hủy-thay**: tiếp nhận sửa thì mã lệnh trong kết quả là mã MỚI.

## Kết nối lần đầu (khoảng 15 phút)

1. **Tạo API key DNSE**: đăng nhập [Entrade X của DNSE](https://www.dnse.com.vn) → mục API/Open API → đăng ký nhận api key + api secret. Tài khoản cần đăng ký phương thức OTP qua email nếu muốn giao dịch.
2. **Chạy relay** (xem mục Tự host bên dưới) — hoặc dùng relay operator đã mở đăng ký.
3. **Đăng ký user**: mở trang chủ relay → điền form (email, tên, quyền muốn dùng) → xác nhận email → operator duyệt → nhận email link mời.
4. **Nhập key qua link mời**: link chỉ dùng một lần. Dán api key + api secret → relay kiểm chứng với DNSE → nếu nhiều tiểu khoản thì chọn một → nhận combined key hiển thị đúng một lần.
5. **Đưa combined key cho agent**: cất vào kho bảo mật của agent dưới tên `STOCK_OPENAPI_GW_CREDENTIAL` (đừng dán vào khung chat — nó sẽ nằm trong lịch sử hội thoại). Agent tải `stock_openapi_gw.py` và `/guide` là xong.
6. Thử: *"xem giá HPG"* — agent gọi relay, trả giá ngay.

Từ lần sau: muốn giao dịch, agent sẽ hỏi mã OTP bạn nhận qua email DNSE (hoặc bạn bấm duyệt smart OTP trong app EntradeX) — token có hiệu lực 8 giờ.

## Nói chuyện với agent thế nào

| Bạn nói | Agent làm |
|---|---|
| "phân tích HPG" | `analyze HPG` → đọc score, thành phần, cờ rủi ro, trình bày lại kèm nhận định |
| "thị trường hôm nay thế nào" | `market-scan` + `index VNINDEX` → regime, độ rộng, điểm số |
| "danh mục của tôi có gì đáng lo" | `portfolio-scan` → cờ tập trung/margin/T+2, score từng mã |
| "mua 100 HPG giá 25.500" | xem trước lệnh → bạn duyệt → `--confirm` → kiểm khớp |
| "sửa lệnh 123456 thành giá 26.000" | xem trước → duyệt → cancel-replace |
| "khối ngoại đang làm gì với VNM" | `investors VNM` |

Agent được hướng dẫn trong `/guide`: không bao giờ đoán số lượng/kiểu lệnh — phải hỏi bạn; không bao giờ gửi lại lệnh khi mất kết nối (kiểm tra `orders`/`fills` trước); luôn đọc `riskFlags` trước khi đề xuất.

## Tự host

Yêu cầu: Node.js ≥ 22, một máy chủ có HTTPS (khuyến nghị sau Cloudflare — relay đọc `cf-connecting-ip` để chống brute-force; IP server khai báo trong biến môi trường để vẫn chạy được không qua Cloudflare).

```bash
git clone https://github.com/<bạn>/stock-openapi-gw.git
cd stock-openapi-gw
npm ci
# cấu hình: cp pm2.config.example.cjs pm2.config.cjs rồi điền giá trị
npm start          # hoặc pm2 start pm2.config.cjs
```

Kiểm tra: `npm run typecheck`, `npm test` (428 test), `npm run build`.

Các biến môi trường, quy trình deploy, backup, xử lý tranh key, nâng cấp: **[docs/deploy.md](docs/deploy.md)**.

## Relay lưu gì

Trong `users.json` (quyền file 600): id/tên/email user, quyền, trạng thái, **sha256(access token)**, **vân tay sha256(api key)**, thời điểm đồng ý thông báo, lần dùng cuối. Trong `orders.jsonl`: nhật ký lệnh (mã, số lượng, giá, trạng thái — không key). **Không bao giờ** lưu api secret, access token thô, mã OTP, trading token (chỉ RAM).

## Miễn trừ trách nhiệm

Phần mềm nguồn mở (MIT), không kèm bảo đảm. Phân tích kỹ thuật của lớp decision-support là tính toán định lượng trên dữ liệu quá khứ — không phải khuyến nghị đầu tư, không dự báo tương lai. Giao dịch chứng khoán có rủi ro mất vốn; mọi quyết định lệnh là của bạn. Tác giả không liên quan DNSE — DNSE là nhãn hiệu của CTCP Chứng khoán DNSE.
