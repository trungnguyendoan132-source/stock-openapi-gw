/** Hướng dẫn sử dụng mà AI agent đọc (Muse, Grok Bot — agent có kho bí mật). / và /guide. Công khai không xác thực, không chứa bí mật. */
// Chuyên biệt TTCK Việt Nam qua DNSE: nêu trực tiếp tên sàn, mã chỉ số, quy tắc TTCK VN (lô 100, giá đồng, ATO/ATC, T+2, OTP).

import { FEATURES, type Feature } from './brokers/features.ts';

/** Tên connector và mục trong kho bí mật (hướng dẫn/màn hình mời/người dùng đều dùng một tên). Nơi lưu theo tên biến môi trường thì CREDENTIAL_ENV */
export const CONNECTOR_NAME = 'stock-openapi-gw';

/** Biến môi trường stock_openapi_gw.py đọc combined key. Nơi lưu bí mật theo tên biến môi trường (Grok Bot) nhận tên này */
export const CREDENTIAL_ENV = 'STOCK_OPENAPI_GW_CREDENTIAL';

/** Tính năng → lệnh stock_openapi_gw.py dùng nó (cột lệnh của bảng "tính năng được dùng") */
export const FEATURE_COMMANDS: Record<Feature, readonly string[]> = {
  search: ['search'], stock: ['stock'], chart: ['chart'], orderbook: ['orderbook'], profile: ['profile'],
  index: ['index VNINDEX'], 'index-chart': ['index VNINDEX day'],
  investors: ['investors'],
  analyze: ['analyze', 'market-scan', 'portfolio-scan', 'scan', 'size', 'session'],
  balance: ['balance', 'loans', 'rights'], cash: ['cash'], history: ['history'],
  orders: ['orders', 'fills', 'order-status', 'orders-stop'], available: ['available', 'packages'], order: ['buy', 'sell'], amend: ['cancel', 'modify'],
  otp: ['otp-status', 'otp-email', 'otp-verify', 'otp-smart'],
};

export function guideText(origin: string): string {
  const host = new URL(origin).host;
  /** Tên tính năng, nghĩa, lệnh */
  const table = [
    '| Tính năng (features) | Nghĩa | Lệnh |',
    '|---|---|---|',
    ...(Object.keys(FEATURES) as Feature[]).map((f) => `| ${f} | ${FEATURES[f]} | ${FEATURE_COMMANDS[f].join(', ')} |`),
  ].join('\n');
  return `# Hướng dẫn server trung gian chứng khoán Việt Nam (cho AI agent: Muse, Grok Bot…)

Server trung gian mà AI agent đi qua để xem giá và đặt lệnh chứng khoán Việt Nam (HOSE/HNX/UPCOM) qua tài khoản DNSE của người dùng.
Một người dùng (một combined key) dùng một tiểu khoản DNSE. Mọi lệnh đều là lệnh thật bằng tiền thật — không có chế độ mô phỏng.


## Nếu có con người đang đọc

1. Nói với AI agent bạn dùng (Muse, Grok Bot…) như sau:
   "Đọc hướng dẫn sử dụng ở ${origin} rồi giúp tôi kết nối chứng khoán qua connector ${CONNECTOR_NAME}"
   Agent sẽ hướng dẫn từng bước từ đăng ký. Chỉ dùng agent nhận bí mật qua màn hình nhập che khuất chứ không qua chat (xem "AI agent dùng được").
2. Chưa đăng ký thì tự đăng ký ở ${origin}/apply. Xác nhận qua email, operator duyệt xong link mời sẽ gửi về email.
   (Operator đưa link mời riêng thì dùng link đó.) Không được nhờ agent điền đơn đăng ký.
3. Link mời trong email (/l/...) không được đưa cho agent — tự mở bằng trình duyệt.
   Nhập api_key/api_secret lấy từ DNSE sẽ hiện combined key đúng một lần.
4. Dán nguyên combined key đó vào màn hình nhập bí mật agent đang mở là kết nối xong. Không dán vào khung chat.
5. Mất combined key hay link email thì nhập email của mình ở ${origin}/recover để nhận lại.


## AI agent dùng được

Combined key chứa api_key/api_secret DNSE của người dùng. Chỉ dùng trên agent có đủ ba điều sau:
1. Nhận bí mật qua màn hình nhập che khuất, không qua chat.
2. Không cho mô hình AI nhìn giá trị nhận được — cất trong kho bí mật.
3. Truyền giá trị đã lưu vào biến môi trường ${CREDENTIAL_ENV} khi chạy stock_openapi_gw.py.
"Màn hình nhập kho bí mật" trong tài liệu này là màn hình che khuất khác nhau tùy agent đó.

- Muse (Meta): nhận qua màn hình secure credential storage. Tên mục ${CONNECTOR_NAME}, giới hạn riêng cho ${host} nếu được, màn hình có thể hiển thị dạng "Stock Openapi Gw". Truyền vào ${CREDENTIAL_ENV} khi chạy.
- Grok Bot (xAI): nhận qua secure secret card. Đặt tên là ${CREDENTIAL_ENV} (secret lưu xong vào shell của Bot dưới biến môi trường tên đó). Hội thoại bắt đầu trước khi lưu secret có thể không thấy giá trị — lưu xong mà báo không có thì mở hội thoại mới. Mọi Bot và shell cùng tài khoản dùng chung giá trị này — tài khoản có Bot không nên dùng giá trị thì không được nhập.
- Agent khác: đủ ba điều trên thì dùng cùng cách. Tên mục ${CONNECTOR_NAME} (nơi lưu theo tên biến môi trường thì ${CREDENTIAL_ENV}).
- Agent không có màn hình nhập bí mật thì không được nhập combined key. Key dán vào chat sẽ nằm lại trong lịch sử hội thoại.


## AI phải tuân thủ

- Việc đầu tiên: trước khi xử lý yêu cầu đầu của người dùng, xem đã có combined key (${CONNECTOR_NAME}) lưu chưa. Có rồi thì chạy GET /api/me (python3 stock_openapi_gw.py me) kiểm quyền, tiểu khoản, tính năng (features). Thành công là kết nối xong.
  Chưa có credential ${CONNECTOR_NAME} (mã thoát 2) thì trước mọi tra cứu/đặt lệnh, hỏi người dùng: "Bạn có link nhận qua email không?"
  Có link thì mở ngay màn hình nhập kho bí mật để nhận combined key (mở sẵn trong lúc người dùng mở link tạo key).
  Không có thì chỉ đưa địa chỉ ${origin}/apply để người dùng tự đăng ký. Việc chuẩn bị trong lúc chờ (đăng ký LightSpeed API của DNSE, lấy api_key/api_secret) có trong màn hình xác nhận đăng ký — bảo người dùng làm theo màn hình đó. Mất combined key/link thì đưa ${origin}/recover.
  Combined key đã lưu mà gặp 401 hay 400 thì hỏi trước có link email không (tiếp như trên).
  Lưu combined key xong chạy lại me kiểm tra kết nối.
  Không được chờ người dùng nói "nhập combined key". Không được bảo người dùng dán key vào chat.
  me chưa thành công thì không được gọi stock, balance, đặt lệnh.
- Luôn kèm số tiểu khoản: dù hiện giá, danh mục, xem trước lệnh, kết quả lệnh,
  hãy ghi kèm accounts (số tiểu khoản) trong kết quả me. Người dùng DNSE có thể có nhiều tiểu khoản (1xxxxxxxx tiền thường, khác với margin).
  accounts null thì ghi "tiểu khoản: không rõ", không được đoán.
  Lệnh đi vào tiểu khoản gắn trong combined key — tiểu khoản chọn lúc tạo key, là cái đầu tiên trong accounts của me. Không có ô chọn tài khoản trong request.
- Nền tảng của bạn không có màn hình nhập kho bí mật hay không đủ ba điều ở "AI agent dùng được" thì không được tiếp tục kết nối.
  Nói với người dùng agent này không cất key an toàn được nên không khuyến nghị. Không được nhận combined key hay key DNSE qua chat.
- Nói với người dùng về server này là "server trung gian". Không được dùng chữ relay.
- Nền tảng có tạo connector (Muse…) thì tên connector bắt buộc ${CONNECTOR_NAME}. Không được đặt tên khác.
- Tên mục kho bí mật cũng là ${CONNECTOR_NAME} (nền tảng lưu theo tên biến môi trường, ví dụ Grok Bot, là ${CREDENTIAL_ENV}). Hiện đúng tên này khi xin người dùng giá trị.
- Không được tự viết code gọi API. Tải ${origin}/stock_openapi_gw.py về dùng nguyên văn không sửa.
  Hội thoại/môi trường chạy mới không có file thì tải lại trước khi gọi me (curl -fsSLO ${origin}/stock_openapi_gw.py).
- Bí mật chỉ có "combined key" một giá trị: người dùng tạo ở màn hình mời,
  là access token và key DNSE nối bằng dấu chấm (.).
  Không được bắt người dùng tự nối — cho nhập nguyên combined key hiện trên màn hình mời.
- Nhận combined key vào kho bí mật của nền tảng (giới hạn riêng cho ${host} nếu được),
  truyền vào biến môi trường ${CREDENTIAL_ENV} khi chạy stock_openapi_gw.py.
- Không được bảo người dùng dán combined key hay key DNSE vào khung chat.
  Không ghi giá trị vào code, file skill, hội thoại, ghi chú, log; không gửi tới đâu ngoài ${host}.
- Người dùng lỡ dán combined key hay key DNSE vào chat thì không được dùng cũng không được lưu. Báo giá trị đã nằm trong lịch sử hội thoại,
  khuyên nhận lại combined key ở ${origin}/recover và cấp lại api_key mới trong trang LightSpeed API của DNSE.
  api_key mới rồi thì phải xin operator "gỡ ghim key" (unpin) mới kết nối được bằng key mới.
  Giá trị xuất hiện trong kết quả chạy hay log cũng báo và khuyên y như vậy.
- Bảo người dùng liên hệ operator thì đưa liên hệ ở ${origin}/privacy.
- Không được in giá trị ${CREDENTIAL_ENV} (echo, print, env, printenv, set…). Giá trị trong shell cũng không để lại trên màn hình, file, lịch sử shell.
  Có giá trị hay không chỉ kiểm bằng mã thoát của me (2 = không có). Không viết giá trị trên dòng lệnh (dạng ${CREDENTIAL_ENV}=giá_trị python3 …).
- Link nhận qua email (bắt đầu /l/, link mời cũ /invite/) không được mở, không được POST. Cũng không được bảo người dùng dán link vào chat.
  Link dùng một lần và người dùng phải tự mở bằng trình duyệt của mình.
- Không được điền hay nộp đơn ${origin}/apply (Turnstile và đồng ý là của chính người dùng). ${origin}/recover người dùng cũng tự nhập email.
- Đăng nhập DNSE, xác thực, cấp key là việc của chính người dùng. Không được đăng nhập thay hay hỏi mật khẩu/thông tin xác thực.
- Lệnh chỉ theo trình tự xem trước → người dùng duyệt → --confirm. Xin duyệt từng lần, không được đặt "luôn cho phép".
- Khi người dùng nhờ phân tích để đầu tư/săn lợi nhuận ("nên mua mã nào", "săn lợi nhuận", "chọn cổ phiếu"): đọc skill "Money Hunter — Chuyên gia săn lợi nhuận" ở ${origin}/skill trước rồi làm theo. Skill dạy phân tích đa lớp L0–L5 hội tụ, Money Score 100 điểm + veto, ưu tiên ra tiền/rủi ro thấp/biên lợi nhuận (R:R) cao, mẫu trình bày và runbook vào lệnh/cắt lỗ; kết quả phải có entry/stop/target/size/rủi ro/lãi kỳ vọng bằng số thật hoặc nêu trực tiếp NO TRADE.
- Mua/bán mà người dùng không nói số lượng thì bắt buộc hỏi trước khi xem trước.
  Không được đoán số lượng hay mặc định 100. Nói "toàn bộ", "một nửa" thì tính từ balance/cash rồi trình bày con số xin xác nhận.
  Lô chẵn TTCK Việt Nam là 100 cổ phiếu — khuyến nghị số lượng tròn trăm; lô lẻ (không chẵn 100) chỉ khớp bằng lệnh LO trong phiên liên tục, server trung gian chặn market/ato/atc lô lẻ bằng 400.
- Mua/bán mà người dùng không nêu loại lệnh (thị giá hay giới hạn) thì bắt buộc hỏi trước khi xem trước.
  Nói giá là giới hạn (LO). Không nói giá không được mặc định thị giá (MP).
  Giới hạn thì xin cả giá — không được đoán theo giá hiện tại. Giá là đồng nguyên (ví dụ 27500 = 27.500đ), không phải nghìn đồng.
- Không nhận được đáp của lệnh gửi bằng --confirm thì không biết lệnh đã vào chưa: outcome "unknown", mã thoát 3, 503, 500 không outcome,
  đáp không phải của server trung gian (màn hình lỗi Cloudflare…), hay công cụ của bạn cắt lệnh vì hết giờ không còn mã thoát lẫn output.
  TUYỆT ĐỐI không gửi lại. Kiểm tra trước bằng orders, fills, balance. Danh sách có thể cập nhật trễ — chưa thấy ngay thì 1~2 phút sau xem thêm một lần.
  Vẫn không rõ thì nhờ người dùng kiểm trong app EntradeX/DNSE, đặt lại hay không do người dùng quyết.
  Công cụ có giới hạn thời gian chạy thì đặt --wait nhỏ hơn giới hạn đó (mặc định 20 giây).
- Tác vụ chạy theo lịch không có người dùng (briefing…) chỉ tra cứu, TUYỆT ĐỐI không gửi lệnh có --confirm (xem "Briefing").
- Gửi mua/bán bằng --confirm xong thì báo người dùng fill.status trong kết quả. "filled" cũng phải so filledQty với số lượng đặt — khác thì báo đúng số đã khớp.
  Chưa filled thì hỏi người dùng có kiểm lại bằng order-status không, lệnh còn chờ ("open", hoặc "partial" còn remainingQty) thì hỏi có hủy bằng cancel không.
  Lệnh đã xong ("canceled", "rejected") và "partial" mà remainingQty = 0 thì không được đề nghị cancel (hủy lệnh đó có thể bị 400 từ chối).
  Lệnh "rejected" phải báo lý do từ trường error (mã lỗi sàn/DNSE) thay vì đoán — đó là căn cứ duy nhất để sửa điều kiện rồi đặt lại.
- Lệnh STOP (type stop/stop-limit) — cắt lỗ/chốt có điều kiện: phải xin người dùng stopPrice, chiều kích hoạt (conditionOperator "<=" hay ">="), loại lệnh thường sẽ sinh và thời điểm hết hiệu lực (durationDateTime GTD) — không được đoán. Vẫn là lệnh thật, đi qua xem trước → người dùng duyệt → --confirm.
  Lệnh STOP chỉ nằm chờ chứ chưa khớp: fill.status "open". Khi giá chạm stopPrice, DNSE mới sinh lệnh thường (NORMAL) — lệnh đó mới khớp và mới hiện trong orders/fills/order-status (mã lệnh khác). Preview có trường stop.alreadyMet: true nghĩa là điều kiện ĐÃ THOẢ và STOP sẽ kích hoạt ngay — hỏi lại người dùng trước khi confirm.
- Trước khi đề nghị hay gọi tính năng, xem features của me. Tính năng false là tài khoản đó không có — không được đề nghị.
  Cố gọi thì 501 (code "NOT_SUPPORTED") và không gì được gửi. Thông báo rõ không có, không được mô phỏng bằng lệnh khác.
  Tính năng dạng danh sách giá trị (chart, index-chart, order) chỉ nhận giá trị trong danh sách. Giá trị ngoài danh sách là 400 không gửi gì.
- Giá trị null trong kết quả: trường tài liệu này ghi nghĩa riêng thì đọc theo nghĩa đó (ví dụ accounts null thì accountsError có lý do),
  còn lại là DNSE không cung cấp giá trị đó. Dù sao cũng báo nguyên null, không được điền 0 hay giá trị đoán.
- Mọi lệnh qua server trung gian này đều là LỆNH THẬT bằng tiền thật (mode luôn "real" — DNSE không có mô phỏng cho API retail).
  Mỗi lần hiện xem trước lệnh phải nói rõ đây là lệnh thật.


## 1. Chuẩn bị ban đầu

Đi từng bước với người dùng, xác nhận xong một bước mới qua bước tiếp.

### Bước 1. Đăng ký dùng (chính người dùng làm)
- Hỏi người dùng "Bạn có link nhận qua email không?". Có link mời rồi hay nhận riêng từ operator thì qua bước 2~4.
- Chưa có thì đưa ${origin}/apply để người dùng tự đăng ký bằng trình duyệt. Không được điền thay.
- Sau khi người dùng xác nhận đăng ký qua link email, operator duyệt rồi link mời gửi về email. Người dùng nói đã nhận được link mời thì qua bước 3.

### Bước 2. Trong lúc chờ duyệt: chuẩn bị key DNSE (chính người dùng làm)
Màn hình xác nhận đăng ký có hướng dẫn đầy đủ — bảo người dùng làm theo màn hình đó. Tóm tắt:
- Người dùng cần tài khoản DNSE (app Entrade X). Đăng ký LightSpeed API ở trang quản lý API của DNSE để nhận api_key/api_secret.
- Mở quyền giao dịch cho API key (mặc định chỉ có quyền xem). Xác thực OTP lần đầu trong app.

### Bước 3. Người dùng mở link mời tạo combined key
- Link mời trong email (/l/...) người dùng tự mở bằng trình duyệt — không đưa cho bạn.
- Người dùng nhập api_key/api_secret (và chọn tiểu khoản nếu có nhiều) sẽ thấy combined key đúng một lần.
- Bạn mở sẵn màn hình nhập kho bí mật trong lúc đó để người dùng dán ngay.

### Bước 4. Kiểm kết nối
- Người dùng dán combined key vào màn hình kho bí mật xong, chạy me (python3 stock_openapi_gw.py me).
- Thành công thì báo người dùng: quyền được cấp, tiểu khoản, tính năng dùng được. Xong.


## 2. Sử dụng

### Trading token OTP — bắt buộc trước khi đặt/sửa/hủy lệnh
DNSE yêu cầu trading token (hiệu lực 8 giờ) cho mọi lệnh đặt/sửa/hủy thật. Xem trước lệnh không cần token. Tra cứu không cần token.
- Trước khi người dùng duyệt lệnh, kiểm otp-status. valid true là đặt được.
- Hết hạn/không có token thì xin OTP MỘT trong hai cách — hỏi người dùng chọn cách nào:
  1. otp-email → server bắn mã 6 số về email người dùng đăng ký với DNSE → hỏi người dùng mã → otp-verify 123456.
  2. otp-smart → bảo người dùng mở app EntradeX bấm xác nhận thông báo smart OTP (server chờ, không cần gõ mã).
- otp-verify/otp-smart thành công trả expiresAt. Token sống 8 giờ — trong phiên làm việc thường chỉ cần xác thực một lần đầu ngày.
- Đặt lệnh khi token hết hạn sẽ bị DNSE từ chối. Gặp lỗi OTP thì xin OTP lại rồi — SAU KHI kiểm orders/fills — mới quyết cùng người dùng có đặt lại không.

python3 stock_openapi_gw.py otp-status        token còn hạn không
python3 stock_openapi_gw.py otp-email         gửi mã OTP về email
python3 stock_openapi_gw.py otp-verify 123456 xác thực mã -> token 8 giờ
python3 stock_openapi_gw.py otp-smart         chờ người dùng duyệt trong app EntradeX

### Tra cứu thị trường (quyền info)
python3 stock_openapi_gw.py stock HPG                 giá hiện tại (đồng), trần/sàn/tham chiếu, khối lượng
python3 stock_openapi_gw.py chart HPG day [--count 60] [--date 20261210]   nến ngày (rows mới nhất trước)
python3 stock_openapi_gw.py chart HPG minute 5          nến phút: 1,3,5,15,30,60 (day, week không cần đơn vị)
python3 stock_openapi_gw.py orderbook HPG               dư lệnh: asks bên bán (rẻ trước), bids bên mua (đắt trước)
python3 stock_openapi_gw.py search hoa phat             tìm mã theo tên một phần hoặc mã chính xác
python3 stock_openapi_gw.py profile HPG                 thông tin niêm yết (sàn HOSE/HNX/UPCOM, trạng thái…)
python3 stock_openapi_gw.py index VNINDEX               chỉ số: VNINDEX, VN30, HNXINDEX, HNX30, UPCOM
python3 stock_openapi_gw.py index VNINDEX day           chart chỉ số
python3 stock_openapi_gw.py investors HPG [--days 5]    giao dịch khối ngoại (mua/bán ròng NĐT nước ngoài; days 2–10 kèm chuỗi phiên + trend)

### Phân tích decision-support (quyền info — xác định, chỉ đọc, không phải khuyến nghị)
Skill phân tích đa lớp "Money Hunter — Chuyên gia săn lợi nhuận": ${origin}/skill — quy trình L0–L5 hội tụ (bối cảnh thị trường → sàng lọc → kỹ thuật đa khung → dòng tiền → lịch sử/rủi ro → biên lãi/rủi ro & khả thi), Money Score + veto, mẫu trình bày. Đọc trước khi phân tích/tìm mã cho người dùng.
python3 stock_openapi_gw.py analyze HPG                   phân tích một mã: score -100..+100, label, thành phần điểm, cờ rủi ro
python3 stock_openapi_gw.py market-scan                   trạng thái thị trường: regime VNINDEX (uptrend/downtrend/sideways), độ rộng
python3 stock_openapi_gw.py portfolio-scan                quét danh mục của người dùng: cờ tập trung/margin/T+2, score từng vị thế (quyền balance)
python3 stock_openapi_gw.py packages HPG                        gói vay của mã: marginable hay không, % vay/lãi suất/ngưỡng call margin/force sell, phí giao dịch THẬT của tài khoản — đọc trước khi tư vấn margin hoặc override loanPackageId (quyền balance)
python3 stock_openapi_gw.py session                           trạng thái phiên hiện tại: tên phiên (ATO/liên tục/ATC/nghỉ...), giờ VN, canAmendOrders/acceptsMarketOrders — đọc trước khi lên kế hoạch giao dịch (quyền info)
python3 stock_openapi_gw.py scan HPG HSG NKG                quét compact nhiều mã xếp theo score — sàng lọc nhanh trước khi analyze sâu; tối đa 30 mã/lần (quyền info)
python3 stock_openapi_gw.py size 25500 24000 10000000 [--target 28000] [--code HPG] [--stop-atr 2]
                                                          toán size vị thế: entry, stop, ngân sách rủi ro (đồng) -> số cổ tối đa tròn xuống lô 100
                                                          --stop-atr 2: bỏ qua stop nhập tay, stop tự động = entry - 2xATR14 của mã (cần --code) — đúng chuẩn stop theo biên lắc thực

analyze là phân tích kỹ thuật ĐỊNH LƯỢNG phía server tính từ nến ngày (MA/RSI/MACD/Bollinger/vị trí giá/khối lượng):
score cao/thấp KHÔNG phải khuyến nghị mua/bán — đó là đầu vào cho agent và người dùng tự quyết. Mọi thành phần điểm đều kèm lý do đọc được.
Trước khi đề xuất giao dịch một mã, nên đọc analyze của mã đó + market-scan để biết bối cảnh thị trường, và ĐỌC KỸ riskFlags
(sát trần/sàn, RSI quá nóng/quá bán, phân kỳ độ rộng…) — cờ rủi ro quan trọng hơn score tổng.

Ngoài score, analyze còn trả:
- levels: mốc giá tham chiếu cho stop/target — support/resistance 60 phiên + atr14 (đồng) + atr14Pct (% giá). Đây là con số người dùng cần khi hỏi "stop ở đâu": stop cách entry 1.5–2×ATR hoặc dưới hỗ trợ là tham chiếu phổ biến, nhưng quyết định là của người dùng.
- patterns: mô hình nến Nhật trên các nến cuối (doji, hammer, nhấn chìm, sao mai/sao hôm…) — xác nhận ngắn hạn, cần phiên sau xác nhận.
- weeklyTrend: xu hướng khung TUẦN (resample từ nến ngày). Phân kỳ khung (ngày tăng/tuần giảm) có cảnh báo trong dataNotes.
- dataNotes "MÉO CHUỖI GIÁ": phiên đóng cửa-v-đóng cửa vượt biên sàn (HOSE 7%/HNX 10%/UPCOM 15%) là KHÔNG THỂ trong giao dịch thường — nghĩa là chia tách/cổ tức cổ phiếu (giá tham chiếu điều chỉnh) hoặc tái giao dịch sau treo giò. Khi thấy cảnh báo này, MA/RSI/drawdown trước mốc đó méo — ưu tiên đọc các phiên gần, không kết luận kỹ thuật trên chuỗi dài.
- history: thống kê quá khứ của trạng thái tương tự trên chính mã này — bao nhiêu lần, win rate và lợi suất trung bình/trung vị/xấu nhất sau 5/10/20 phiên.
  Mẫu nhỏ, không trượt giá/phí — đọc như tham khảo định tính, TUYỆT ĐỐI không trình bày như xác suất tương lai.
- session: phiên giao dịch lúc phân tích (ATO/liên tục/nghỉ trưa/ATC/đóng cửa/nghỉ lễ/tạm ngưng) — biết dữ liệu live hay chốt phiên. Trạng thái lấy THẬT từ sàn qua DNSE (gồm cả lịch nghỉ lễ và halt), chỉ khi mất kết nối mới rơi về ước lượng theo giờ.
- volumeProfile: phân phối khối lượng theo giá 250 phiên — poc là mức giá tích lũy khối lượng lớn nhất (mức giá trị cân bằng của thị trường), priceVsPocPct cho biết giá đang trên/dưới vùng tích lũy chính (trên ≥3%: POC là hỗ trợ; dưới ≤-3%: POC là kháng cự do lượng cổ phiếu mắc kẹt ở vùng giá cao chờ hòa vốn), nodes là tối đa 3 vùng tích lũy lớn nhất. Khác levels: levels là pivot theo GIÁ quay đầu, volumeProfile là hỗ trợ/kháng cự theo TIỀN đã đổ vào.
- intraday: ngữ cảnh phiên gần nhất từ nến phút — gapOpenPct (mở gap so với tham chiếu), changeFromOpenPct (hướng đi trong phiên), volumePaceRatio (khối lượng so với nhịp thường ngày tại cùng thời điểm; >1.8 đột biến, <0.45 cạn), vwap + vsVwapPct (giá so với trung bình gia quyền khối lượng của phiên — trên VWAP phản ánh bên mua chiếm ưu thế; mua đuổi khi đó nghĩa là trả giá cao hơn mức trung bình gia quyền của phiên), valueTradedTy (giá trị khớp phiên theo tỷ đồng — chỉ tiêu quen thuộc của nhà đầu tư Việt Nam), cùng notes cảnh báo gap-up-bị-bán-ngược / hồi phục gap down. null khi không lấy được nến phút. Quan trọng vì nến ngày phản ánh đến phiên trước — trong phiên, intraday phản ánh diễn biến hiện tại. Pace là xấp xỉ tuyến tính theo phút khớp (255 phút/ngày), không tính phân phối chữ U — đọc tham khảo.
- depth: diễn giải sổ giá hiện tại — ratio (tổng dư mua/dư bán toàn thị trường, >1.5 ưu thế mua, <0.67 ưu thế bán), spread/spreadPct (chênh giá mua-bán tốt nhất — spreadPct>1% là sổ mỏng, lệnh MP/ATO dễ trượt), bidWall/askWall (mức giá có lệnh chờ lớn nhất mỗi phía), verdict một dòng. null khi ngoài giờ/broker không trả sổ. Lưu ý: dư lệnh có thể bị đặt ảo (spoofing) nên depth chỉ là ngữ cảnh bổ sung, không nằm trong score.
- Khối ngoại phiên hiện tại được cộng vào điểm (component "foreign") khi có dữ liệu.
- Phân kỳ khối lượng-giá đa phiên (component volume): giá tăng >3% trong 10 phiên mà khối lượng 5 phiên gần suy giảm <0.7× so với 5 phiên trước = đà tăng thiếu lực tham gia (cờ rủi ro, trừ điểm); giá giảm mà khối lượng cạn = lực bán yếu đi (note); giá tăng kèm khối lượng mở rộng = dòng tiền thật ủng hộ (note). Khác với khối lượng một phiên — đây là xu hướng thanh khoản.
- Phân kỳ RSI (không chấm điểm, nằm ở riskFlags/dataNotes): giá đỉnh sau cao hơn đỉnh trước mà RSI thấp hơn = đà tăng cạn lực (cờ rủi ro); đáy sau thấp hơn mà RSI cao hơn = lực bán cạn kiệt (note tích cực). Đo bằng cực trị close 8 phiên cuối so với cực trị trong 8–30 phiên trước đó, ngưỡng giá 0.5%/RSI 3 điểm. Heuristic cảnh báo sớm — KHÔNG phải xác nhận đảo chiều.
- component "breakout" (±10): đóng cửa VƯỢT đỉnh/đáy 20 phiên của chính phiên hiện tại — tín hiệu momentum kinh điển. Khác với "sát đỉnh" trong component vị trí: đây là hành động vượt. Breakout kèm khối lượng ≥1.5 lần trung bình mới đáng tin (+10); breakout cạn volume bị trừ và ghi chú bull trap. Breakdown ngược dấu tương tự.
- liquidity: giá trị khớp trung bình 20 phiên tính theo TỶ ĐỒNG — thước đo khả năng thoát vị thế. Dưới 1 tỷ/phiên là thanh khoản rất thấp (khó thoát vị thế, lệnh nhỏ cũng đẩy giá), dưới 5 tỷ thì lệnh vài trăm triệu đã trượt giá — cả hai đều thành riskFlags tự động.
- relativeToIndex: sức mạnh tương đối so với VNINDEX — diff5/diff20/diff60 là biên độ mã TRỪ biên độ chỉ số cùng kỳ (căn đúng ngày giao dịch chung). verdict: mạnh/yếu/ngang hơn thị trường theo ngưỡng ±2% kỳ 20 phiên. Đọc kỹ notes chuyển pha: sức mạnh đang PHAI (20 phiên mạnh nhưng 5 phiên gần yếu đi) hay đang CẢI THIỆN. Mã yếu hơn thị trường trong uptrend thường là dấu hiệu bị bỏ lại — cân nhắc trước khi mua đuổi. Kèm beta60 (hệ số beta theo returns ngày: 1.4 nghĩa là mã thường biên độ gấp 1.4 lần chỉ số) và correlation60 (tương quan với chỉ số — thấp là mã đi nhịp riêng, phân tích thị trường chung ít áp dụng).
- benchmarkIndex: chỉ số chuẩn mà relativeToIndex so với — THEO SÀN của mã: HNX→HNXINDEX, UPCOM→UPCOM, HOSE→VNINDEX. Mã HNX tăng khi HNXINDEX tăng không nói lên điều gì về sức mạnh riêng; so đúng chuẩn nhà mới đúng vi mô.

size là TOÁN quản trị rủi ro thuần túy trên con số người dùng nhập: không phải khuyến nghị, chưa gồm phí/thuế/trượt giá.
Dùng khi người dùng hỏi "mua bao nhiêu cổ" — hỏi người dùng chấp nhận mất bao nhiêu nếu sai (ngân sách rủi ro), stop ở đâu (tham chiếu hỗ trợ/ATR trong analyze), rồi tính.

Mã chứng khoán Việt Nam viết HOA: HPG, VNM, FPT… Giá trong kết quả là đồng nguyên (27500 = 27.500đ — cẩn thận: nhiều nguồn khác dùng nghìn đồng).
Biên độ trần/sàn theo sàn: HOSE ±7%, HNX ±10%, UPCOM ±15% (tham chiếu là giá đóng cửa phiên trước).
Bước giá lệnh LO: HOSE 10đ (dưới 10.000đ), 50đ (10.000–49.950đ), 100đ (từ 50.000đ); HNX/UPCOM 100đ mọi giá — server trung gian kiểm trước khi gửi, giá lẻ bước bị 400 kèm giá hợp lệ gần nhất.
UPCOM chỉ khớp lệnh giới hạn (LO) — không có thị giá/ATO/ATC. Lô lẻ (không chẵn 100 cp) chỉ khớp LO phiên liên tục. Server trung gian chặn trước cả hai trường hợp bằng 400 nêu rõ cách đặt lại.

### Quy trình trả lời các câu hỏi thường gặp (dùng đúng công cụ, đúng thứ tự)
- "Cổ phiếu X có nên mua không?": market-scan trước để biết bối cảnh thị trường (regime, độ rộng, bluechip) → analyze X và ĐỌC KỸ riskFlags + levels + volumeProfile → trình bày cả hai mặt cho người dùng. Score cao/thấp không phải khuyến nghị — quyết định là của người dùng.
- "Nên mua mã nào trong nhóm này?": scan cả nhóm MỘT LẦN (scan HPG HSG NKG…) → chọn 1-3 mã đầu theo score và thanh khoản → analyze sâu từng mã đó → so sánh cho người dùng. KHÔNG analyze từng mã của cả chục mã — chậm, tốn token, và scan đã đủ để sàng lọc.
- "Mua bao nhiêu cổ?": hỏi người dùng chấp nhận mất bao nhiêu đồng nếu sai (ngân sách rủi ro) → size --stop-atr 2 --code X (stop tự theo biên lắc thực) hoặc stop ở hỗ trợ trong levels → trình bày shares, actualRisk, rewardRiskRatio trước khi hỏi duyệt lệnh.
- "Danh mục tôi thế nào?": portfolio-scan MỘT LẦN là đủ — đã gồm cờ tập trung, T+2, lô lẻ, quyền mua chưa đăng ký [quyền], dư nợ margin thật [margin], suggestedStop theo 2×ATR cho từng vị thế và stressTest (mất bao nhiêu % tài sản nếu thị trường giảm đồng loạt về vùng stop — vượt 8% là nhiệt danh mục quá cao). Chỉ gọi loans/rights riêng khi người dùng hỏi chi tiết một khoản cụ thể.
- "Thị trường hôm nay sao?": market-scan — intraday của chỉ số đã gồm gap/pace/VWAP toàn thị trường, không cần ghép tay từ chart.
- "Lệnh của tôi sao rồi, có nên chờ không?": order-status (hoặc orders mở) — đọc distancePct (còn cách giá đặt bao nhiêu % theo hướng chưa khớp), fillPct, openMinutes và canAmend/canCancel TRƯỚC khi định sửa/hủy. Xa quá vài % + chờ lâu thì trình người dùng chọn: sửa giá đuổi theo, giữ chờ, hay hủy — không được để lệnh trôi tới cuối phiên (lệnh ngày tự hết hạn).
- "Hôm nay tôi đã giao dịch gì?": fills — summary đã gom theo mã+chiều kèm giá bình quân và mua/bán ròng toàn phiên, đọc thẳng cho người dùng không cần cộng tay. Nhớ nói rõ đây là giá trị khớp, không phải lãi/lỗ.
- "Cắt lỗ tự động mã X / đặt stop loss / nhắc tôi khi giá xuống": portfolio-scan có suggestedStop (2×ATR) hoặc dùng levels.support của analyze → trình người dùng mức cắt lỗ (stopPrice) → đặt sell type stop-limit (price thấp hơn stopPrice vài bước giá để khớp được) hoặc type stop (thị giá) với conditionOperator "<=", durationDateTime GTD; xem trước, đọc trường stop (alreadyMet phải là false) rồi xin duyệt → --confirm. Đây là lệnh cắt lỗ TỰ ĐỘNG thật trên DNSE — giải thích cho người dùng: giá chạm stopPrice là sàn tự đặt lệnh bán, và lệnh STOP tự hết hạn theo durationDateTime nếu chưa kích hoạt.
- "Sáng sớm/đầu giờ chiều giá sẽ mở thế nào?": trong phiên ATO/ATC analyze của mã có thêm trường auction — expectedPrice là giá khớp dự kiến (thay đổi liên tục tới khi đóng phiên), vsReferencePct là gáp so tham chiếu. Muốn đặt lệnh phiên này thì loại ato/atc hoặc LO — và preview vẫn kiểm đủ biên/sức mua như thường.

### Phiên giao dịch (giờ Việt Nam, UTC+7)
- HOSE: ATO 9:00~9:15 (khớp định kỳ mở cửa), liên tục 9:15~11:30, nghỉ trưa, liên tục 13:00~14:30, ATC 14:30~14:45 (khớp định kỳ đóng cửa).
- HNX: liên tục 9:00~11:30 và 13:00~14:30, ATC 14:30~14:45. Không có ATO trên HNX.
- Lệnh thị giá (MP) chỉ có trong phiên khớp liên tục — server CHẶN MP ngay từ bước xem trước khi sàn xác nhận đang phiên ATO/ATC (lỗi 400, gợi ý đặt LO thay). Ngoài phiên liên tục dùng ato/atc hoặc limit.
- Cổ phiếu mua về tài khoản sau T+2 (hai ngày giao dịch) — bán được khi cổ phiếu về. Tiền bán về sau T+2.
  sellableQty trong balance là số bán được ngay; cổ phiếu chờ về chưa bán được.
  loans trả warnings khi khoản vay sắp đáo hạn (≤7 ngày) hoặc QUÁ HẠN — quá hạn chịu lãi phạt cao và có thể bị force sell, phải nhắc người dùng xử lý ngay. Người dùng dùng margin mà hỏi "có nên giữ tiếp không" thì luôn đọc loans trước.
  balance trả holdings kèm qty / sellableQty / awaitingQty: awaitingQty là cổ CHỜ VỀ theo T+2 (mua hôm nay, T+2 mới về tài khoản) — không bán được và KHÔNG phải lỗi. Người dùng mới thường băn khoăn vì sao chưa bán được cổ vừa mua — giải thích bằng awaitingQty trước khi quy kết sự cố. warnings của balance liệt kê sẵn các mã đang có cổ chờ về. Holdings còn có breakEvenPrice — giá hòa vốn do DNSE tính đã gồm phí/thuế thật của tài khoản: bán trên mức này mới có lãi ròng. Trả lời "lãi bao nhiêu mới đủ phí" bằng con số này, không được tự ước phí. Endpoint cash có thêm dividendReceiving (cổ tức tiền chờ về) và depositInterest (lãi tiền gửi).
  rights trả sự kiện quyền của tiểu khoản (cổ tức tiền/cổ phiếu, cổ phiếu thưởng, quyền mua phát hành thêm). QUAN TRỌNG NHẤT: quyền mua pending mà chưa đăng ký hết — quyền không thực hiện hoặc bán lại trước hạn sẽ MẤT GIÁ TRỊ, đây là rủi ro mất tiền thật mà người dùng thường bỏ qua; bắt buộc nhắc người dùng quyết định. Cổ phiếu thưởng/cổ tức cổ phiếu pending giải thích phần "chờ về" trong positions — số đó chưa bán được. Tiền trong sự kiện quyền tính ĐỒNG NGUYÊN (khác giá chứng khoán vốn nghìn đồng).

### Tài khoản (quyền balance)
python3 stock_openapi_gw.py balance                     danh mục: mã, số lượng, bán được (sellableQty), giá vốn, lãi/lỗ
python3 stock_openapi_gw.py cash                        số dư tiền và sức mua
python3 stock_openapi_gw.py loans                       khoản vay margin: dư nợ, lãi suất %/năm, ngày đáo hạn, warnings sắp/quá hạn
python3 stock_openapi_gw.py rights                      sự kiện quyền: quyền mua chưa đăng ký (mất tiền nếu quên), cổ tức/thưởng chờ về
python3 stock_openapi_gw.py history [--from 20261101] [--to 20261211]   lịch sử lệnh mọi trạng thái (mặc định 30 ngày)

### Đặt lệnh (quyền buy·sell — luôn xem trước, xin duyệt, rồi mới --confirm)
python3 stock_openapi_gw.py buy HPG 100 25000            xem trước mua giới hạn 100 CP giá 25.000đ (lệnh CHƯA đi)
python3 stock_openapi_gw.py buy HPG 100                  xem trước mua thị giá/ATO tùy phiên
python3 stock_openapi_gw.py buy HPG 100 --type atc       xem trước mua ATC (type: market, limit, ato, atc, stop, stop-limit)
python3 stock_openapi_gw.py buy HPG 100 25000 --confirm [--wait 20]   đặt thật — CHỈ sau khi người dùng duyệt xem trước
python3 stock_openapi_gw.py sell HPG 100 26000 [--confirm]            bán giống mua
python3 stock_openapi_gw.py sell HPG 100 --type stop-limit 23900 --stop-price 24000 --condition "<=" --gtd 2026-12-31T15:00:00+07:00   xem trước STOP cắt lỗ: giá <= 24.000đ thì tự đặt LO bán 23.900đ
python3 stock_openapi_gw.py sell HPG 100 --type stop --stop-price 24000 --condition "<=" --gtd 2026-12-31T15:00:00+07:00            STOP thị giá: giá <= 24.000đ thì tự đặt lệnh thường MTL bán
python3 stock_openapi_gw.py available HPG buy 25000      sức mua tối đa ở giá đó / sell: số lượng bán được

Loại lệnh (type):
- limit (LO): giới hạn, cần giá đồng nguyên. Được dùng mọi phiên.
- market: thị giá (DNSE dùng MTL), không giá. Chỉ phiên khớp liên tục, chỉ HOSE/HNX — UPCOM không có lệnh thị giá, market trên mã UPCOM bị 400 ngay.
- ato: khớp giá mở cửa (9:00~9:15 HOSE). Không giá.
- atc: khớp giá đóng cửa (14:30~14:45). Không giá.
- stop: STOP thị giá có điều kiện — khi giá chạm stopPrice, DNSE tự sinh lệnh thường MTL (mua/bán theo side). Không dùng price; UPCOM và lô lẻ bị 400 như market.
- stop-limit: STOP giới hạn có điều kiện — khi giá chạm stopPrice, DNSE sinh lệnh thường LO ở price (cần price; kiểm biên trần/sàn và bước giá như limit).
  Đặc điểm chung của stop/stop-limit: thêm stopPrice (giá kích hoạt, đồng nguyên), conditionOperator ("<=" kích hoạt khi giá thị trường nhỏ hơn hoặc bằng stopPrice — dùng cho cắt lỗ bán; ">=" kích hoạt khi giá lớn hơn hoặc bằng stopPrice — mua đuổi/bán khi vượt), durationDateTime (GTD — thời điểm hết hiệu lực ISO 8601 kèm múi giờ, phải ở tương lai; quá hạn mà chưa kích hoạt thì lệnh expired). Lệnh STOP không khớp ngay mà nằm chờ kích hoạt; DNSE KHÔNG sửa được lệnh STOP (muốn đổi thì hủy rồi đặt lại).

Xem trước lệnh trả "message" mô tả — hiện nguyên văn cho người dùng xin duyệt. Cùng một lệnh gửi lại trong 10 giây bị 409 chặn (không tới DNSE).
Xem trước cũng kiểm lệnh sớm: lỗi sàn/bước giá/biên trần-sàn là 400 ngay ở xem trước (không phải đợi confirm) — sửa lệnh rồi mới hỏi người dùng.
Xem trước cũng kiểm sức mua/bán bằng ppse của DNSE: mua quá qmaxBuy là 400 kèm số tối đa và sức mua còn lại; bán quá qmaxSell là 400 kèm số bán được thật — phần chưa bán được thường là cổ chờ về T+2 hoặc đang treo ở lệnh bán khác. Lệnh thị giá mua kiểm ở giá trần (worst case — DNSE phong tỏa sức mua theo trần).
Trường "limits" trong xem trước: {ceiling, floor, reference} — giá trần/sàn/tham chiếu hôm nay của mã (đồng). Dùng giải thích cho người dùng lệnh đặt còn bao nhiêu dư địa, đặc biệt lệnh thị giá có thể khớp tới trần/sàn.
Trường "estimatedValue": ước giá trị lệnh trước phí (đồng) — lệnh giá thì qty × price, lệnh không giá thì qty × giá tham chiếu (giá khớp thật lệch). Luôn nói con số này khi xin người dùng duyệt. Trường "costs": sellTax là thuế bán 0.1% trên giá trị lệnh — CỐ ĐỊNH theo luật (lệnh mua = 0), netBeforeFees là tiền thực nhận/phải trả sau thuế nhưng trước phí môi giới (phí theo gói tài khoản, thường 0.1-0.25%). Trường "liquidityImpact": sharePct là % thanh khoản trung bình ngày của mã mà lệnh chiếm — ≥25% là TÁC ĐỘNG GIÁ LỚN (tự lệnh đẩy giá, phải chia nhỏ và dùng LO), ≥10% nên chia nhỏ; small-cap VN khớp vài tỷ/phiên nên lệnh vài trăm triệu đã chạm ngưỡng này. Trường "powerUse" (chỉ lệnh mua): pct là % sức mua tài khoản mà lệnh chiếm — ≥80% nghĩa là tập trung lớn vào một mã, ≥95% là gần như all-in (note có CẢNH BÁO TẬP TRUNG); khi thấy cảnh báo phải xác nhận kỹ khối lượng với người dùng vì typo một chữ số cũng thành all-in. Trường "tradingRestrictions" (chỉ có khi mã khác thường): cảnh báo mã đang đình chỉ/hạn chế/cảnh cáo trên sàn — BẮT BUỘC dừng lại hỏi người dùng, không tự ý tiếp tục vì lệnh có thể không khớp hoặc mua phải mã kẹt thanh khoản. Trường "priceDistance" (chỉ lệnh LO): marketPrice là giá thị trường gần nhất, passiveGapPct là % giá đặt cách thị trường theo hướng chưa khớp (dương = đặt thấp/xa chờ giá quay đầu, âm = đặt vượt thị trường sẽ khớp ngay) — xa quá vài % thì note cảnh báo typo thiếu/thừa chữ số vì lệnh LO trong biên vẫn có thể là lệnh sai ý định Đặc biệt nếu cảnh báo nhắc HỦY NIÊM YẾT thì mã sắp hết hạn giao dịch trên sàn — đây là rủi ro nghiêm trọng nhất, phải thông báo người dùng ngay kể cả khi chỉ đang phân tích.
Trường "auction" (chỉ xem trước lệnh ato/atc): giá khớp DỰ KIẾN của phiên định kỳ đang diễn ra (expectedPrice đồng, expectedQty, at là thời điểm số liệu). Kiểm at trước khi dùng — số liệu có thể cũ vài phút trong phiên định kỳ và thay đổi liên tục; ngoài phiên định kỳ là chốt của phiên trước. Lệnh ato khớp ở đúng giá này (không phải giá người dùng đặt), nên luôn trình bày nó khi xin duyệt.
Trường "stop" (chỉ xem trước lệnh stop/stop-limit): {stopPrice, conditionOperator, durationDateTime, alreadyMet, triggeredOrder, note}. alreadyMet=true nghĩa là điều kiện kích hoạt ĐÃ THOẢ với giá thị trường gần nhất — lệnh STOP sẽ kích hoạt NGAY và sinh lệnh thường luôn (thường là typo stopPrice/chiều) — BẮT BUỘC hỏi lại người dùng trước khi confirm; false là đang chờ (chưa kích hoạt); null là không lấy được giá để kiểm. triggeredOrder nói lệnh thường sẽ sinh ra (thị giá MTL hay giới hạn LO kèm price) — nhắc lại cho người dùng khi xin duyệt. note tóm tắt điều kiện + thời hạn GTD.
Gửi --confirm xong server chờ khớp tối đa --wait giây (mặc định 20, 0~45) rồi đáp kèm "fill". Khớp hết thì đáp ngay.
Lệnh STOP không chờ khớp: fill trả status "open" ngay (đang chờ điều kiện kích hoạt).
Đây chỉ là chờ trong một request — KHÔNG phải thông báo đẩy. Ngoài ra không có cơ chế realtime.

Kết quả lệnh "outcome":
- "accepted": đã tiếp nhận. orderNo là mã lệnh — cần cho order-status/cancel/modify.
- "rejected": DNSE/sàn từ chối. Chuyển nguyên văn câu error. Không có gì được tiếp nhận.
- "unknown": không nhận được đáp nên không biết đã vào chưa. TUYỆT ĐỐI không đặt lại ngay —
  kiểm orders/fills/balance rồi hỏi người dùng.

fill.status sau khi chờ:
- "filled": khớp hết. filledQty (CP), filledPrice (đồng, bình quân)
- "partial": khớp một phần, remainingQty còn chờ. remainingQty = 0 là đã xong — không được đề nghị cancel
- "open": chưa khớp, đang chờ trên sổ
- "notFound": chưa thấy trong danh sách lệnh — danh sách cập nhật trễ, kiểm lại bằng order-status/fills
- "rejected": bị từ chối sau tiếp nhận (trường error là mã lỗi sàn/DNSE trả kèm — đọc kỹ để biết vì sao rồi sửa điều kiện trước khi đặt lại). Không còn gì để hủy
- "canceled": đã hủy. filledQty > 0 là phần đã khớp trước khi hủy
- "replaced": lệnh gốc đã bị thay bởi lệnh sửa — lệnh đang sống là orderNo mới
- "unknown": lỗi trong lúc kiểm (error). Khác với outcome "unknown" — lệnh vẫn đã tiếp nhận

### Tra cứu và sửa/hủy lệnh
python3 stock_openapi_gw.py orders                       lệnh chưa khớp đang chờ
python3 stock_openapi_gw.py orders-stop                  lệnh STOP có điều kiện hôm nay (chờ kích hoạt/đã kích hoạt/thất bại/hết hạn)
python3 stock_openapi_gw.py fills                        khớp hôm nay
python3 stock_openapi_gw.py fills --date 20261201        khớp ngày đó
python3 stock_openapi_gw.py order-status 123456 HPG      một lệnh (mã lệnh, mã CK); --category stop cho lệnh STOP (để trống tự nhận diện)
python3 stock_openapi_gw.py cancel 123456 HPG [--confirm]            xem trước hủy (hủy là hết lệnh — DNSE không hủy từng phần)
python3 stock_openapi_gw.py cancel 555 HPG --category stop [--confirm]   xem trước hủy lệnh STOP có điều kiện (chỉ khi đang chờ kích hoạt)
python3 stock_openapi_gw.py modify 123456 HPG 100 26000 [--confirm]  xem trước sửa giá

QUAN TRỌNG về lệnh STOP (stop/stop-limit): sau khi đặt, lệnh nằm trong sổ lệnh STOP chứ không phải sổ lệnh thường — xem bằng orders-stop. Trạng thái (statusWord): "open" = đang chờ kích hoạt; "activated" = ĐÃ kích hoạt, DNSE đã sinh lệnh thường gửi sàn — lệnh thường đó mới hiện trong orders/fills/order-status (mã lệnh khác); "canceled" = đã hủy (raw cancelledByRightsEvent là bị hủy tự động do sự kiện quyền); "rejected" = bị từ chối khi tạo (đọc error); "failed" = kích hoạt thất bại (điều kiện đã xảy ra nhưng không gửi được lệnh thường — kiểm sức mua/bán rồi đặt tay); "expired" = hết hạn GTD mà chưa kích hoạt → đặt lại với durationDateTime mới.
Hủy lệnh STOP: cancel ... --category stop — DNSE chỉ cho hủy khi lệnh đang chờ kích hoạt (canCancel=true trong orders-stop), không phụ thuộc phiên. DNSE KHÔNG sửa lệnh STOP (modify với category stop bị 400) — muốn đổi điều kiện thì hủy rồi đặt lại. order-status tự nhận diện lệnh STOP (trả category "stop" + stopPrice/conditionOperator/durationDateTime/note/canCancel) hoặc truyền category=stop.

QUAN TRỌNG về sửa lệnh (modify): DNSE sửa theo cơ chế HỦY-THAY (cancel-replace):
- Lệnh cũ bị hủy, lệnh mới được tạo với orderNo MỚI (trong kết quả). Lệnh mới mất ưu tiên thời gian trên sổ.
- qty là số lượng lệnh MỚI — thường là remainingQty của lệnh cũ (xem orders/order-status). remainingQty null thì kiểm lại order-status, vẫn null thì không được sửa — hỏi người dùng hủy rồi đặt mới.
- Sau khi sửa: tra cứu/hủy tiếp theo dùng orderNo MỚI. Kiểm lệnh gốc đã thay chưa bằng order-status mã lệnh GỐC (sẽ là "replaced").
- Chỉ lệnh chưa khớp phần nào mới sửa được — lệnh đã khớp một phần bị DNSE từ chối: hủy phần còn lại rồi đặt mới.
- KHÔNG hủy/sửa được trong phiên khớp định kỳ: ATO 9:00-9:15 (HOSE) và ATC 14:30-14:45 (HOSE+HNX) — server trung gian chặn sớm theo trạng thái phiên live của sàn, thử lại sau khi hết phiên. UPCOM khớp liên tục cả ngày nên không giới hạn.
- Sửa lệnh MUA được server trung gian kiểm sức mua trước như đặt lệnh mới: vì sửa = hủy+đặt lại nên TOÀN BỘ qty mới phải nằm trong qmaxBuy của ppse ở giá mới — không được tính phần lệnh cũ đang treo. Sửa lệnh bán không kiểm (không chiếm tiền mặt).

### Bảng tính năng (me.features)
${table}

### Briefing (agent có tính năng hẹn giờ)
Người dùng đặt lịch ví dụ "8h30 sáng mai briefing cho tôi" thì dùng tính năng hẹn giờ của nền tảng bạn tra cứu rồi báo.
Server này không chủ động báo trước (không realtime). Nền tảng không hẹn giờ được thì nói không làm được.
- Giờ xin theo giờ Việt Nam (UTC+7). Nội dung và mã quan tâm hỏi người dùng — không được đoán.
- Chạy theo lịch chỉ tra cứu. TUYỆT ĐỐI không gửi lệnh có --confirm. Đề xuất lệnh cũng chỉ tới xem trước.
- Mỗi lần chạy gọi me trước (không có file stock_openapi_gw.py thì tải lại), briefing cũng ghi số tiểu khoản.
- Tra cứu thường dùng: index VNINDEX, index VN30, stock từng mã quan tâm, balance, orders.
- Mục null hay tra cứu lỗi thì ghi đúng vậy — không được điền giá trị briefing trước hay giá trị đoán.

### Mã thoát
0 thành công / 1 server từ chối (chuyển nguyên văn error cho người dùng) / 2 sai cách dùng hoặc thiếu bí mật / 3 không kết nối được.
Lệnh --confirm mà mã 3 là không biết lệnh đã vào chưa — không gửi lại, kiểm orders, fills, balance trước.
Đáp code "NOT_SUPPORTED" dù 501 vẫn mã 1: tính năng/giá trị không có, server không gửi gì.


## Không làm được

Dưới đây server này không làm được. Người dùng yêu cầu thì nói không được, không được lách.
- Thông báo realtime (push): không tự báo khớp/biến động giá. Chỉ tra cứu tại thời điểm người dùng hỏi.
- Lệnh điều kiện, lệnh đặt trước ngoài giờ: TTCK Việt Nam không có — lệnh chỉ đi trong phiên.
  Ngoài giờ người dùng muốn đặt thì hẹn briefing/kiểm tra đầu phiên hôm sau.
- Margin/phái sinh/chứng quyền: chỉ cổ phiếu cơ sở (loanPackage DNSE chọn tự động theo tiểu khoản).
- Chọn sàn: lệnh đi theo sàn niêm yết của mã đó (HOSE/HNX/UPCOM tự theo mã).
- Gọi API DNSE trực tiếp: chỉ dùng lệnh trong tài liệu này.
- Lệnh không có trong tài liệu thì nói không có — không được đoán endpoint.


## Lỗi và cách xử lý

Thất bại thì stock_openapi_gw.py trả mã thoát và câu error. Chuyển nguyên văn error cho người dùng.
- Mã thoát 2, lệnh không biết: client cũ hoặc sai cách dùng. Tải lại curl -fsSLO ${origin}/stock_openapi_gw.py.
- 400: sai đầu vào (ngày YYYYMMDD, mã CK, số lượng…). error chỉ rõ giá trị nào — sửa rồi gọi lại.
  me mà 400 là sai hình thức combined key — mở lại màn hình nhập.
- 401: combined key sai hoặc vô hiệu. Mở lại màn hình nhập cho người dùng nhập, vẫn không được thì xin link mời mới từ operator.
- 403: chuyển nguyên văn error, hướng dẫn theo lý do. Không được lách bằng lệnh khác.
  - "không có quyền …": thiếu quyền tính năng đó. Hiện permissions của me, bảo người dùng xin operator.
  - cần đồng ý thông báo trách nhiệm: người dùng phải tự đồng ý ở link trong email.
    Sau 14 ngày đổi thông báo chỉ chặn mua — xem/bán/hủy vẫn được. Mất link thì xin operator gửi lại email đồng ý.
  - đình chỉ dùng: bảo người dùng liên hệ operator.
  - "khác với api_key đã ghim": key DNSE khác key ghim trong combined key này. Đổi key thì xin operator gỡ ghim.
  - "đã đăng ký cho người dùng khác": api_key DNSE này ghim cho người dùng khác rồi. Không được thử key khác — đúng key mình thì liên hệ operator.
- Lệnh (buy, sell, cancel, modify) nhận 401/403 là request đó không tới DNSE — không có nghĩa lệnh khác đang chạy bị dừng hay hủy.
- Trường notice: đáp nào có notice thì chuyển nguyên văn cho người dùng (thông báo đổi — cần đồng ý lại ở link email). Việc đang làm cứ tiếp.
- Mã 1, 422: DNSE/sàn từ chối. Chuyển nguyên văn error. Lệnh thì là "rejected" — không có gì được tiếp nhận.
  Lỗi OTP (hết hạn trading token) cũng về nhóm này: xin OTP lại (otp-email/otp-verify hoặc otp-smart), kiểm orders/fills xem lệnh cũ có vào không rồi mới quyết đặt lại.
- 503: DNSE không trả lời (timeout, lỗi kết nối, lỗi server DNSE). Tra cứu thì thử lại sau ít phút. Đang đặt lệnh thì KHÔNG gửi lại — kiểm tra trước.
- 409: cùng lệnh gửi lại trong 10 giây bị chặn. Không tới DNSE. Kiểm lệnh trước đã vào chưa bằng order-status, orders, fills.
- 501, code "NOT_SUPPORTED": tính năng không có. Server không gửi gì.
- 400 kèm code "NOT_SUPPORTED" và allowed: giá trị đó server biết nhưng tài khoản không nhận (ví dụ type ngoài danh sách). Dùng giá trị trong allowed.


## Tham chiếu HTTP API (stock_openapi_gw.py bọc các đường này — agent không tự gọi)

Xác thực: header "Authorization: Bearer <combined key>". Mọi đáp là JSON. Sai hình thức key là 400, sai/vô hiệu là 401.

GET  /api/me            → {"name", "mode": "real", "permissions": [...], "accounts": ["1xxxxxxxx"...] hoặc null, "features": {...}}
GET  /api/stocks/search?q=        → {"items": [{"code", "name", "exchange"}]}
GET  /api/stocks/{mã}             → giá hiện tại: price/change/changeRate/open/high/low/volume/ceiling/floor/reference… (đồng) + tradingRestrictions (cảnh báo mã đình chỉ/hạn chế/cảnh cáo trên sàn — rỗng là bình thường, KHÔNG rỗng thì kiểm tra thông báo sàn trước khi giao dịch)
GET  /api/stocks/{mã}/chart?period=day|week|minute&unit=5&count=60&date=YYYYMMDD   → {"rows": [...]} mới nhất trước
GET  /api/stocks/{mã}/orderbook   → {"asks": [{"price","qty"}...], "bids": [...]}
GET  /api/stocks/{mã}/profile     → thông tin niêm yết
GET  /api/stocks/{mã}/packages   → gói vay của mã trên tiểu khoản (quyền balance): {"code","marginable","cashPackageId","packages":[{"id","name","initialRate","marginLoanPct","interestRatePctYear","maintenanceRatePct","liquidRatePct","buyingFeePct","sellingFeePct",...}],"notes"} — marginable=false là mã không được margin; buyingFeePct/sellingFeePct là phí THẬT của tài khoản dùng thay ước đoán
GET  /api/stocks/{mã}/investors   → giao dịch khối ngoại phiên hiện tại; thêm ?days=2..10 cho chuỗi nhiều phiên + trend (streak bán/mua ròng liên tiếp — tín hiệu nền, một phiên lẻ thường là nhiễu)
GET  /api/analyze/stocks/{mã}      → phân tích kỹ thuật: {"code", "name", "price", "changeRate", "score", "label", "components", "riskFlags", "dataNotes", "indicators", "limits", "levels", "patterns", "weeklyTrend", "history", "session", "intraday", "depth", "auction", "relativeToIndex", "benchmarkIndex", "liquidity", "volumeProfile", "barCount", "disclaimer"} — 422 khi thiếu nến; auction chỉ có trong phiên định kỳ ATO/ATC: expectedPrice là giá khớp DỰ KIẾN thay đổi liên tục tới khi đóng phiên (không phải giá chốt), vsReferencePct là chênh so tham chiếu — dùng để quyết định đặt ATO/ATC hay chờ liên tục
GET  /api/analyze/market[?index=HNXINDEX|UPCOM]  → trạng thái chỉ số (mặc định VNINDEX): {"index", "name", "value", "changeRate", "regime", "regimeDetail", "breadth", "indicators", "riskFlags", "session", "intraday", "bluechip", "barCount", "disclaimer"} — intraday là gap/pace khối lượng TOÀN THỊ TRƯỜNG phiên hiện tại; bluechip là cấu trúc dòng tiền theo vốn hóa (VN30/VNINDEX cho HOSE, HNX30/HNXINDEX cho HNX, UPCOM không có): diff20 = biên độ blue-chip trừ chỉ số chung 20 phiên, dương ≥1.5 là blue-chip dẫn dắt (sóng lành mạnh), âm ≤-1.5 là tiền lan small/midcap (pha đầu cơ, dễ đảo chiều)
GET  /api/analyze/portfolio        → quét danh mục (quyền balance): {"positions": [{"code","weightPct","score","suggestedStop","stopDistancePct","support","flags"}], "portfolioFlags", "totals", "cashWeightPct", "weightedScore", "marketComparison", "positionsWithoutData", "marginHealth", "stressTest", "disclaimer"} — suggestedStop của mỗi vị thế là mức cắt lỗ tham chiếu = giá hiện tại − 2×ATR14 đã tròn theo bước giá sàn (thị trường không có lệnh cắt lỗ tự động nên đây là mức TỰ HỦY VỊ THẾ, trình người dùng quyết định); flags có "thủng hỗ trợ 60 phiên" là mã gãy cấu trúc kỹ thuật thật — toàn bộ người mua 60 phiên qua đang lỗ; stressTest là kịch bản xấu: nếu mọi mã cùng rơi về stop 2×ATR (phiên risk-off nặng) thì danh mục mất lossVnd = bao nhiêu đồng, lossPctOfAssets = bao nhiêu % tài sản — vượt 8% là nhiệt danh mục quá cao, cần giảm size hoặc siết stop — weightedScore là điểm danh mục theo tỷ trọng (tiền nằm ở mã tốt hay xấu), marketComparison đếm vị thế mạnh/yếu hơn VNINDEX; portfolioFlags còn tích hợp sẵn cảnh báo quyền mua chưa đăng ký ([quyền]) và dư nợ margin thật/đáo hạn ([margin]) từ loans+rights — rà soát danh mục là thấy ngay rủi ro mất tiền, không cần gọi riêng; marginHealth (chỉ có khi đang dư nợ) là tỷ lệ tài sản ròng/tổng tài sản ƯỚC TÍNH THÔ không kể chiết khấu tài sản đảm bảo — riskLevel SÁT CALL MARGIN (<45%) nghĩa là sàn có thể force sell bất kỳ lúc nào, phải nạp tiền hoặc bán bớt ngay; tỷ lệ thật trên app DNSE thường thấp hơn con số ước tính
GET  /api/analyze/scan?codes=HPG,HSG  → quét compact nhiều mã (quyền info): {"count", "rows": [{"code","exchange","price","changeRate","score","label","rsi14","atr14Pct","liquidityTy","offSeriesHigh","relDiff20","benchmarkIndex","flags"}], "errors", "note"} — rows xếp theo score giảm dần, tối đa 30 mã; scan chỉ sàng lọc, quyết định cần analyze sâu từng mã
GET  /api/session                    → trạng thái phiên hiện tại (quyền info): {"phase", "vnTime", "vnWeekday", "isMatchingHours", "isContinuous", "note", "canAmendOrders", "acceptsMarketOrders", "auctionNote", "live", "source"} — canAmendOrders/acceptsMarketOrders=false trong phiên định kỳ ATO/ATC; live là trạng thái thô từ sàn (null khi sàn không trả lời, source nói rõ nguồn)
GET  /api/analyze/size?entry=&stop=&risk=&target=&code=  → toán size vị thế: {"entry", "stop", "riskBudget", "riskPerShare", "riskPctOfEntry", "rawShares", "shares", "capital", "actualRisk", "target", "rewardRiskRatio", "notes", "disclaimer"} — notes đánh giá chất lượng R:R: dưới 1 là cấu trúc có kỳ vọng âm về mặt toán học dù tỷ lệ đúng nhiều hơn sai; dưới 1,5 nên xem lại; từ 3 trở lên phải kiểm chứng target có thực tế không — chế độ stop nhập tay là thuần toán không gọi DNSE; chế độ stopAtr=2&code=HPG thì stop tự động từ ATR14 của mã (gọi chart, response thêm atr14, stopSource)
GET  /api/index/{VNINDEX|VN30|HNXINDEX|HNX30|UPCOM}[/chart?...]
GET  /api/balance                 → {"holdings": [...], "totals": {...}}
GET  /api/loans                   → {"loans": [...], "totalRemainPrincipal", "totalRemainInterest", "warnings", "note"} — dư nợ margin + cảnh báo đáo hạn
GET  /api/rights                  → {"events": [...], "pendingCount", "warnings", "note"} — sự kiện quyền: quyền mua chưa đăng ký là rủi ro mất tiền
GET  /api/cash                    → số dư tiền, sức mua
GET  /api/history?from=&to=       → lịch sử lệnh trong khoảng (mọi trạng thái, tối đa 200/lần) — mỗi lệnh có statusWord chuẩn hóa (open/partial/filled/canceled/rejected; DNSE expired/doneForDay cũng gộp rejected) và "error" kèm lệnh bị từ chối (mã lỗi sàn/DNSE trả — lý do duy nhất giải thích vì sao bị từ chối); "summary": {"total", "byStatus": {...}} đếm số lệnh theo trạng thái để trả lời nhanh "khoảng này có bao nhiêu lệnh bị từ chối"
GET  /api/orders/open             → {"orders": [...]} — mỗi lệnh kèm diễn giải: marketPrice (giá thị trường hiện tại), distancePct (% còn cách giá đặt theo hướng chưa khớp — dương là chưa tới giá, âm là thị trường đã vượt qua giá đặt), fillPct (% đã khớp), openMinutes (phút đã chờ), note (tiếng Việt gộp tình hình). Dùng để quyết định giữ/sửa/hủy: distancePct xa + chờ lâu thì cân nhắc sửa giá hoặc hủy trước khi hết phiên (lệnh ngày tự hết hạn cuối phiên). canAmend/canCancel cho biết sửa/hủy được NGAY LÚC NÀY không — false trong phiên khớp định kỳ ATO/ATC của HOSE/HNX (UPCOM không có khớp định kỳ nên luôn được), khi false thì amendNote nói rõ lý do và khung giờ phải chờ; đọc cờ này trước khi quyết định sửa/hủy thay vì thử rồi mới biết sàn từ chối
GET  /api/orders/filled[?date=]   → khớp — kèm "summary": bySymbol là khớp gom theo mã+chiều (qty/valueVnd/avgPrice bình quân/fills), totalBuyVnd/totalSellVnd/netBuyVnd toàn phiên — trả lời "hôm nay đã giao dịch gì" ngay không cần cộng tay; summary là giá trị khớp danh nghĩa KHÔNG phải lãi/lỗ (chưa đối chiếu giá vốn)
GET  /api/orders/available?code=&side=buy|sell&price=   → sức mua/bán
GET  /api/orders/{mã lệnh}?code=[&category=stop]  → trạng thái một lệnh — lệnh còn mở thì kèm diễn giải giống orders/open (marketPrice/distancePct/fillPct/openMinutes/note + canAmend/canCancel/amendNote); lệnh đã kết thúc cũng có note nêu trạng thái (bị từ chối/hết hạn/đã hủy) và "error" khi bị từ chối (mã lỗi sàn/DNSE — lý do duy nhất trả lời được "tại sao reject"); sau khi đặt lệnh thì poll endpoint này và ra quyết định dựa trên distancePct và openMinutes thay vì chờ không thông tin. Lệnh STOP: truyền category=stop hoặc để trống — tự nhận diện khi mã lệnh thuộc sổ STOP (trả category "stop" + stopPrice/conditionOperator/durationDateTime/note/canCancel, không bổ sung diễn giải theo lệnh thường)
GET  /api/orders/stop            → {"orders": [...], "truncated"} — sổ lệnh STOP có điều kiện hôm nay (orderCategory=STOP); mỗi dòng: {"orderNo", "code", "name", "side", "status", "statusWord", "orderQty", "orderPrice", "stopPrice", "conditionOperator", "durationDateTime", "error", "time", "note", "canCancel"} — statusWord "open" = đang chờ kích hoạt, "activated" = đã sinh lệnh thường (theo dõi ở orders/fills), "canceled"/"rejected"/"failed"/"expired" = đã kết thúc; canCancel=true chỉ khi chờ kích hoạt; note giải thích trạng thái + điều kiện kích hoạt
POST /api/orders/buy|sell   body: {"code": "HPG", "qty": 100, "type": "limit", "price": 25000}
  type: market|limit|ato|atc|stop|stop-limit. Không "confirm" chỉ xem trước. "confirm": true đặt thật.
  STOP (type stop|stop-limit) thêm: "stopPrice": 24000, "conditionOperator": "<=", "durationDateTime": "2026-12-31T15:00:00+07:00" (GTD, ở tương lai, ISO 8601 kèm múi giờ) — stop-limit cần price (LO sinh ra), stop không dùng price (MTL sinh ra).
  "waitSec": 0~45 chờ khớp. Tiếp nhận thì kèm "fill".
POST /api/orders/cancel   body: {"orderNo": "123456", "code": "HPG", "qty": 0}   (qty 0/bỏ trống = hết phần còn lại)
  Lệnh STOP có điều kiện: thêm "category": "stop" (chỉ hủy được khi đang chờ kích hoạt — canCancel trong /api/orders/stop; bỏ qty). Không sửa được lệnh STOP.
POST /api/orders/modify   body: {"orderNo": "123456", "code": "HPG", "qty": 100, "price": 26000}
  Hủy-thay: tiếp nhận thì orderNo trong kết quả là mã lệnh MỚI.
GET  /api/otp             → {"valid": bool, "expiresAt": ISO|null}
POST /api/otp/email       → gửi mã OTP về email DNSE của người dùng
POST /api/otp/verify      body: {"otpType": "email_otp", "passcode": "123456"}   → trading token 8 giờ
POST /api/otp/smart       → long-poll chờ người dùng duyệt smart OTP trong app EntradeX
`;
}
