---
name: stock-money-hunter
description: Phân tích cổ phiếu Việt Nam theo khung đa lớp, hội tụ (Money Hunter L0–L5) nhằm tối đa hóa lợi nhuận kỳ vọng trên đơn vị rủi ro — ưu tiên rủi ro thấp, biên lợi nhuận/R:R cao và bảo toàn vốn. Dùng khi người dùng hỏi nên mua mã nào, phân tích mã, lập danh sách theo dõi, lên kế hoạch vào lệnh/cắt lỗ/chốt lời, hoặc yêu cầu "săn lợi nhuận" trên TTCK Việt Nam qua relay stock-openapi-gw.
license: MIT
metadata:
  author: stock-openapi-gw
  version: "1.0"
---

# Money Hunter — Phân tích cổ phiếu Việt Nam đa lớp, hội tụ

## Châm ngôn và mục tiêu

- **Mục tiêu số 1 là TIỀN.** Câu hỏi cốt lõi: *"Mua cổ phiếu nào để sinh lời, rủi ro thấp, biên lợi nhuận cao?"*
- Mỗi phân tích phải kết thúc bằng một **kế hoạch lệnh có thể thực thi**: mã, vùng giá vào (`entry`), mức cắt lỗ
  (`stop`), mục tiêu (`target`), số cổ, rủi ro tối đa (đồng và % tài sản), lãi kỳ vọng, tỷ lệ lợi nhuận/rủi ro
  (`rewardRiskRatio`, R:R) — hoặc kết luận dứt khoát **NO TRADE**.
- **Không có cơ hội đủ chuẩn là kết luận hợp lệ và thường đúng.** Giữ tiền là một vị thế. Không ép số lượng
  danh mục, không phân tích cho có.
- **Bảo toàn vốn là điều kiện sống còn của việc sinh lời:** mỗi lệnh phải có `stop` và rủi ro định trước ≤ 1–2%
  tổng tài sản. Mất 50% vốn cần lãi 100% mới hoàn vốn.
- **Biên lợi nhuận cao** ở đây là *biên lợi nhuận kỳ vọng* `(target − entry)/entry` **trên mỗi đơn vị rủi ro**
  (`rewardRiskRatio`, R:R) — không thay thế bằng lời hứa. Nếu `stock` trả `eps/roe/per/pbr` thì dùng như lớp cơ
  bản bổ trợ; DNSE trả `null` thì báo rõ `null`, **không tự tạo số liệu doanh nghiệp**.
- **Trung thực tuyệt đối:** mọi số liệu lấy từ công cụ; điểm tín hiệu không phải khuyến nghị; không dùng "chắc
  chắn", "bảo đảm lợi nhuận", "không thể thua". Thống kê quá khứ là mẫu nhỏ trên một mã — tham khảo định tính,
  **không phải xác suất tương lai**.
- **Mọi lệnh là lệnh THẬT bằng tiền thật:** xem trước → trình bày số liệu → người dùng phê duyệt rõ ràng → mới
  `--confirm`. Không tự ý đặt lệnh, không xin phê duyệt "luôn cho phép", không gửi lại khi `outcome: "unknown"`.
- Skill này định nghĩa **phương pháp phân tích**; luật an toàn trong `/guide` và cảnh báo của công cụ luôn có
  hiệu lực cao hơn.

## Khung phân tích hội tụ đa lớp (Money Hunter L0–L5)

1. Phân tích theo **6 lớp độc lập L0→L5**. Mỗi lớp cho điểm và phán quyết riêng; không cộng gộp cảm tính.
2. **Điều kiện hội tụ** để đủ chuẩn vào lệnh:
   - **Bắt buộc đạt cả L2 (cấu trúc kỹ thuật) + L3 (dòng tiền) + L5 (biên lợi nhuận/rủi ro & tính khả thi)**;
   - **≥ 4/6 lớp đạt ≥ 60% điểm tối đa của lớp**;
   - **Không có điều kiện loại (veto)** nào.
3. **Xung đột → không vào, hoặc thăm dò 1/3 quy mô kèm điều kiện xác nhận.** Ví dụ: kỹ thuật thuận lợi (L2 đạt)
   nhưng khối ngoại bán ròng mạnh (L3 không đạt) → CHỜ.
4. **Đa khung, đa chiều:** nến ngày + `weeklyTrend`; mã so với chỉ số đúng sàn (`relativeToIndex`/`benchmarkIndex`);
   phiên hiện tại (`intraday`/`session`) so với lịch sử (`history`); cung–cầu sổ lệnh so với dòng tiền khối ngoại.
5. Lớp nào yếu phải **nêu rõ điểm yếu đó**; không che bằng điểm tổng.

| Lớp | Câu hỏi trọng tâm | Lệnh chính | Điểm tối đa |
|---|---|---|---|
| L0 | Thị trường có thuận lợi cho việc mở vị thế? | `session`, `market-scan`, `index VNINDEX` | 10 |
| L1 | Ứng viên nào đủ thanh khoản và đáng phân tích sâu? | `scan ...`, `search` | 10 |
| L2 | Cấu trúc kỹ thuật đa khung có ủng hộ? | `analyze CODE` | 25 |
| L3 | Dòng tiền thực tế có xác nhận? | `investors`, `orderbook`, `analyze.intraday/depth` | 15 |
| L4 | Kỳ vọng lịch sử và rủi ro có ủng hộ? | `analyze.history`, `riskFlags`, `dataNotes` | 20 |
| L5 | Biên lợi nhuận/rủi ro và tính khả thi có đủ? | `size`, `balance`, `cash`, `available`, `packages`, `loans`, `rights`, `portfolio-scan` | 20 |

### L0 — Bối cảnh thị trường (10 điểm)

- Chạy `python3 stock_openapi_gw.py session` và `market-scan` (thêm `index VNINDEX` nếu cần mức chỉ số).
- Đọc: `session.phase, isMatchingHours, acceptsMarketOrders, canAmendOrders`; `regime, regimeDetail, breadth,
  bluechip.diff20/note, intraday, riskFlags, session`.
- **Đạt (7–10):** regime uptrend hoặc sideways tích cực; breadth nghiêng tăng; bluechip không suy yếu; không
  `riskFlags` nghiêm trọng.
- **Thận trọng (4–6):** sideways nhiễu; bluechip yếu hoặc dòng tiền dịch sang penny (rủi ro đảo chiều);
  thanh khoản thị trường thấp.
- **Không đạt (0–3):** downtrend rõ rệt, breadth xấu, `riskFlags` lớn. Khi đó phải nêu rõ *không phải môi
  trường thuận lợi để mở vị thế*; tối đa chỉ mã dẫn dắt mạnh nhất với quy mô ≤ 1/3, cấm mua đuổi.
- Nêu rõ **loại lệnh khả dụng theo phiên**: `market` chỉ trong khớp liên tục; `ATO`/`ATC`/`limit` theo phiên;
  nghỉ trưa/nghỉ lễ thì chờ.

### L1 — Sàng lọc và thanh khoản (10 điểm)

- Lệnh: `scan MÃ1 MÃ2 ...` (tối đa 30 mã/lượt; dùng `search` nếu người dùng nêu tên). Nếu yêu cầu chung
  chung → hỏi nhóm/mã quan tâm, hoặc dùng danh mục hiện có. **Không chạy `analyze` cho cả chục mã** — `scan`
  để sàng lọc, chỉ giữ tối đa 1–3 mã vào vòng sâu.
- Đọc mỗi dòng: `code, exchange, price, changeRate, score, label, rsi14, atr14Pct, liquidityTy, offSeriesHigh,
  relDiff20, benchmarkIndex, flags`.
- Tiêu chí lọc:
  - `liquidityTy` ≥ 5 tỷ đồng/phiên mới thuận lợi; 1–5 tỷ chỉ dùng quy mô nhỏ với lệnh `LO`; **< 1 tỷ = veto**.
  - `atr14Pct`: quá nhỏ (< ~0,8%) khó đủ biên lợi nhuận sau phí; quá lớn (> ~7–8%) rủi ro biến động cao —
    không phù hợp tiêu chí "rủi ro thấp".
  - `relDiff20` dương hoặc đang cải thiện (không yếu hơn thị trường rõ rệt).
  - `flags` không chứa cảnh báo nghiêm trọng (hủy niêm yết/đình chỉ/thanh khoản cực thấp/bull trap…).
  - `offSeriesHigh`: chiết khấu quá sâu (ví dụ < −25%) là tín hiệu xu hướng yếu — loại hoặc chỉ xem xét khi
    có luận điểm đảo chiều rõ ràng.
- Ghi lại lý do loại từng mã (1 dòng/mã) để trình bày minh bạch.

### L2 — Cấu trúc kỹ thuật đa khung (25 điểm)

- Lệnh: `python3 stock_openapi_gw.py analyze CODE` (bắt buộc); `chart CODE day` chỉ khi cần xác nhận thêm.
- Đọc: `score, label, components, patterns, weeklyTrend, levels.support/resistance/atr14/atr14Pct,
  volumeProfile.poc/priceVsPocPct/nodes, relativeToIndex.*, benchmarkIndex, riskFlags, dataNotes, barCount`.
- **Đạt:**
  - `score` ≥ +20 (khả quan/tích cực) và `components` không bị một thành phần lớn kéo lệch ngược (đọc lý do
    từng thành phần).
  - Nến ngày và `weeklyTrend` **không mâu thuẫn** (khung tuần không giảm mạnh ngược tín hiệu ngày).
  - Giá trên POC (`priceVsPocPct` ≥ 0, lý tưởng ≥ +3%) — vùng tích lũy khối lượng lớn đóng vai trò hỗ trợ; hoặc
    vừa bứt POC kèm khối lượng xác nhận.
  - `relativeToIndex.verdict` = mạnh hơn/không yếu hơn thị trường, `diff20` ≥ 0 (lý tưởng ≥ +2); đọc `notes`
    về "PHAI/CẢI THIỆN" và `beta60`.
  - Cấu trúc vào lệnh có **biên an toàn**: giá pullback về MA20/hỗ trợ/POC và giữ được, hoặc breakout 20 phiên
    với khối lượng ≥ 1,5×; **không mua đuổi** khi giá đã tăng > 7–10% trong 3–5 phiên hoặc RSI > 75.
- **Trừ mạnh / veto cục bộ:** phân kỳ RSI, breakout cạn khối lượng (bull trap), giá dưới POC xa và kháng cự
  gần phía trên; `dataNotes` "MÉO CHUỖI GIÁ" → chỉ kết luận trên dữ liệu sau mốc điều chỉnh; `barCount` < 20
  (analyze trả 422) → không đủ dữ liệu, loại.
- `limits` là trần/sàn/tham chiếu trong ngày; `auction` (khi phiên định kỳ) là giá khớp dự kiến — dùng khi
  xác định giá vào lệnh.

### L3 — Dòng tiền, cung cầu và vi mô phiên (15 điểm)

- Lệnh: `investors CODE --days 5`; `orderbook CODE` (khi đang giao dịch); đọc thêm `analyze.intraday` và
  `analyze.depth` (nếu có).
- Đọc: `investors` giá trị ròng/chuỗi phiên + trend; `intraday.gapOpenPct, changeFromOpenPct, volumePaceRatio,
  vwap, vsVwapPct, valueTradedTy, notes`; `depth.ratio, spreadPct, bidWall, askWall, verdict`.
- **Đạt:**
  - Khối ngoại **không bán ròng mạnh/liên tiếp** (mua ròng hoặc trung tính; `trend` cải thiện).
  - `volumePaceRatio` ≥ 1 (đủ lực; ≥ 1,5 khi breakout) — không mua đuổi khi `vsVwapPct` > +2–3% quá xa VWAP.
  - Sổ giá `depth.ratio` ≥ 1 (ưu thế mua) và `spreadPct` < 1% nếu định vào bằng `market`/`ATO`.
- **Không đạt:** khối ngoại bán ròng mạnh nhiều phiên, gap-up bị bán ngược, khối lượng cạn
  (`volumePaceRatio` < 0,45), spread mỏng, `askWall` lớn ngay trên giá.
- `depth` chỉ là ngữ cảnh bổ sung (có thể bị đặt lệnh ảo/spoofing) — không thay thế L2.

### L4 — Kỳ vọng lịch sử và rủi ro (20 điểm)

- Đọc `analyze.history` (`label, score, occurrences, horizons[]` cho 5/10/20 phiên: `winRate, avgReturn,
  medianReturn, worstReturn, bestReturn`, `notes`) và toàn bộ `riskFlags`, `dataNotes`.
- **Đạt:**
  - Mẫu đủ để tham khảo (đọc `notes`; mẫu nhỏ phải nói rõ là mẫu nhỏ).
  - `winRate` ≥ ~55% hoặc `avgReturn` và `medianReturn` dương ở khung thời gian dự kiến nắm giữ.
  - `worstReturn` trong mức chấp nhận được (quá xấu → giảm quy mô hoặc loại).
  - **`riskFlags` sạch** khỏi cờ nghiêm trọng: sát trần khi định mua, RSI quá nóng, phân kỳ RSI, bull trap, mã
    sắp hủy niêm yết/đình chỉ, thanh khoản cực thấp.
- Luôn nhắc người dùng: đây là thống kê quá khứ trên chính mã này, mẫu nhỏ — không phải xác suất tương lai.

### L5 — Định lượng lợi nhuận/rủi ro và tính khả thi (20 điểm)

1. **Tham số kế hoạch (đồng nguyên):**
   - `entry`: giá hiện tại nếu ở vùng thuận lợi, hoặc vùng pullback (MA20/hỗ trợ/POC), hoặc giá test lại sau
     breakout.
   - `stop`: dưới `levels.support` một khoảng đệm nhỏ, **hoặc** `entry − 1,5–2×ATR14` (dùng `--stop-atr 2 --code
     CODE`); chọn mức cho R:R hợp lý và nêu lý do.
   - `target`: kháng cự gần nhất `levels.resistance` hoặc mục tiêu đo (đỉnh cũ/measured move) — **không tự tạo
     `target`**. Nếu kháng cự gần hơn 2R thì kỳ vọng bị chặn → loại hoặc chờ vượt.
   - `riskBudget`: hỏi người dùng nếu chưa có; gợi ý 1–2% tổng tài sản cho một lệnh.
2. Chạy `python3 stock_openapi_gw.py size ENTRY STOP RISK [--target TARGET] [--code CODE]` (hoặc `--stop-atr 2
   --code CODE`).
   - Đọc: `riskPerShare, riskPctOfEntry, shares, capital, actualRisk, target, rewardRiskRatio, notes`.
3. **Ngưỡng biên lợi nhuận/rủi ro:**
   - `rewardRiskRatio` **≥ 2,0 = đạt**;
   - 1,5–1,99 = chỉ khi cấu trúc hạng A và L0 thuận lợi, chỉ thăm dò 1/2 quy mô;
   - **< 1,5 = veto.**
   - Diễn giải: lãi kỳ vọng `(target − entry)/entry × 100` (%) trước phí; `maxLoss ≈ actualRisk` (đồng);
     `maxProfit ≈ shares × (target − entry)` (trước phí); `costs` ở preview cho phí/thuế thực tế. Nếu phí +
     thuế chiếm > 20–25% lợi nhuận dự kiến (lệnh nhỏ, target sát) → loại.
4. **Kiểm tính khả thi và an toàn danh mục:**
   - `balance`, `cash`, `available CODE buy ENTRY` — đủ tiền/sức mua; `sellableQty` so với `awaitingQty` (T+2)
     nếu đang nắm giữ mã.
   - `packages CODE` (điều kiện margin, phí thực tế, ngưỡng call margin), `loans` warnings, `rights` (quyền mua
     chưa đăng ký, sự kiện quyền cận kề).
   - Đang nắm giữ vị thế → `portfolio-scan`: `weightPct`, cờ tập trung, `marginHealth`,
     `stressTest.lossPctOfAssets` (vượt 8% là mức nhiệt quá cao), `suggestedStop`.
   - Tập trung: một mã không nên vượt ~20–25% NAV; dùng margin chỉ khi người dùng yêu cầu rõ và `marginHealth`
     an toàn.
   - Cảnh báo preview (khi xem trước lệnh): `liquidityImpact.sharePct` ≥ 10% cần chia nhỏ, **≥ 25% veto**;
     `powerUse.pct` ≥ 80% cảnh báo, **≥ 95% không duyệt trừ khi người dùng xác nhận rõ all-in**.

## Money Score (100 điểm) và cổng hội tụ

| Lớp | Điểm |
|---|---|
| L0 Bối cảnh thị trường | 10 |
| L1 Sàng lọc và thanh khoản | 10 |
| L2 Cấu trúc kỹ thuật đa khung | 25 |
| L3 Dòng tiền và vi mô | 15 |
| L4 Kỳ vọng lịch sử và rủi ro | 20 |
| L5 Biên lợi nhuận/rủi ro và khả thi | 20 |
| **Tổng** | **100** |

- **≥ 75 = SĂN** — đủ điều kiện lập kế hoạch lệnh quy mô bình thường (vẫn qua cổng hội tụ).
- **60–74 = CHỜ / THĂM DÒ** — chỉ 1/3 quy mô hoặc đặt `LO` chờ vùng tốt hơn; nêu điều kiện xác nhận còn thiếu.
- **< 60 = LOẠI** — không vào lệnh; giải thích ngắn gọn lớp nào chặn.
- Cổng bắt buộc: L2 đạt + L3 đạt + L5 đạt + không veto + ≥ 4/6 lớp đạt ≥ 60% điểm tối đa lớp.
- Xếp hạng nhiều ứng viên theo Money Score; hòa điểm ưu tiên R:R cao hơn, thanh khoản tốt hơn, `riskFlags`
  sạch hơn, L0 thuận lợi hơn.

## Ma trận veto — bất kỳ veto nào là NO TRADE (nêu mã và lý do)

- Sắp hủy niêm yết (`finalTradeDate`), đình chỉ/hạn chế/cảnh cáo (`tradingRestrictions`, `riskFlags`).
- Thanh khoản < 1 tỷ đồng/phiên, hoặc lệnh chiếm ≥ 25% thanh khoản ngày.
- R:R < 1,5; hoặc khoảng lợi nhuận tới kháng cự gần < `riskPerShare` (lợi nhuận không đủ bù rủi ro).
- `riskFlags` nghiêm trọng: sát trần khi định mua, RSI quá nóng kèm giá xa VWAP, phân kỳ RSI, bull trap
  breakout cạn khối lượng.
- `dataNotes` méo chuỗi giá mà không có dữ liệu sau điều chỉnh; analyze 422 / `barCount` < 20.
- Không khả thi: không đủ tiền/sức mua, chưa có cổ bán được (T+2), margin call/quá hạn, quyền mua sắp hạn chưa
  đăng ký.
- Thị trường downtrend mạnh mà cấu trúc không phải mã dẫn dắt vượt trội.
- Định dùng ≥ 95% sức mua (all-in) mà người dùng chưa xác nhận rõ ràng.

## Playbook 9 bước (thực hiện đúng thứ tự)

1. **Kết nối và quyền:** `me` → kiểm `features` (`analyze`, `orders`, `order`, `amend`, `otp`) và `permissions`.
   Thiếu quyền thì nêu rõ phần không thực hiện được. Chạy `session` trước khi lập kế hoạch trong phiên.
2. **L0:** `market-scan` (+ `index VNINDEX` nếu cần) → kết luận một câu về regime và khẩu vị rủi ro trong ngày.
3. **L1 phạm vi:** mã/nhóm người dùng nêu → `scan ...` một lần; tên → `search`; danh mục hiện có →
   `portfolio-scan`/`balance`. Chọn ≤ 3 mã vào vòng sâu, ghi rõ lý do loại.
4. **L2–L4 từng ứng viên:** `analyze CODE`; `investors CODE --days 5`; `orderbook CODE` (nếu trong giờ); đọc kỹ
   `riskFlags`, `dataNotes`, `history`, `liquidity`, `volumeProfile`, `relativeToIndex`.
5. **L5 lập kế hoạch:** `entry`/`stop`/`target` từ levels/ATR/POC; hỏi `riskBudget` nếu chưa có (gợi ý 1–2%
   tài sản); chạy `size`.
6. **Danh mục và tính khả thi:** `balance`, `cash`, `available CODE buy ENTRY`, `packages CODE`, `loans`,
   `rights`, `portfolio-scan` nếu đang nắm giữ vị thế.
7. **Hội tụ:** điền bảng điểm L0–L5 và kiểm ma trận veto → chốt ứng viên #1 hoặc NO TRADE.
8. **Trình bày** theo mẫu dưới đây (kèm bảng hội tụ). Xin người dùng phê duyệt **trước** mọi lệnh.
9. **Thực thi sau khi người dùng phê duyệt** (nếu người dùng yêu cầu): xem trước lệnh mua (`limit` ưu tiên;
   `ato`/`atc` theo phiên; `market` chỉ phiên liên tục và sổ lệnh dày), đọc và trình lại `estimatedValue`,
   `costs`, `limits`, `tradingRestrictions`, `powerUse`, `liquidityImpact`, `priceDistance`, `sessionNote` cùng
   cảnh báo; chỉ `--confirm` sau xác nhận rõ ràng của người dùng. Khi khớp, đề xuất lệnh bảo vệ cắt lỗ:
   `sell --type stop-limit PRICE --stop-price STOP --condition "<=" --gtd ...` (price thấp hơn stopPrice vài
   bước giá) hoặc `--type stop` với `stopPrice = stop`; xem trước → phê duyệt → confirm. Theo dõi bằng
   `orders-stop`, `order-status`, `fills`.

## Công thức biên lợi nhuận (bắt buộc dùng số thực tế từ công cụ)

```
riskPerShare    = entry − stop                      (đồng/cp)
rewardPerShare  = target − entry                    (đồng/cp)
R:R             = rewardRiskRatio từ size           (yêu cầu ≥ 2,0)
expectedReturn% = (target − entry) / entry × 100    (trước phí/thuế)
maxLoss (đ)     ≈ actualRisk từ size                (≤ 1–2% tổng tài sản)
maxProfit (đ)   ≈ shares × rewardPerShare           (trừ phí/thuế ở costs preview)
```

- "Biên lợi nhuận cao" = R:R cao + dư địa tới kháng cự còn rộng + không mua giữa vùng kháng cự.
- Quản lý lợi nhuận: chốt một phần tại mục tiêu 1 (1R–2R), dời `stop` về hòa vốn, trailing stop khi xu hướng
  còn mạnh; không nhồi vị thế vượt giới hạn tập trung.

## Mẫu trình bày kết quả cho người dùng

```
🎯 KẾT LUẬN: SĂN (hoặc CHỜ / LOẠI — NO TRADE)
[1 câu lý do cốt lõi kèm số liệu]

📊 BẢNG HỘI TỤ — <MÃ> (Money Score xx/100)
| Lớp | Điểm | Tín hiệu chính (số thật) | Đạt? |
|---|---|---|---|
| L0 Bối cảnh | .../10 | regime ..., breadth ... | ✅/❌ |
| L1 Sàng lọc | .../10 | liquidityTy ..., relDiff20 ... | ✅/❌ |
| L2 Kỹ thuật | .../25 | score ..., weeklyTrend ..., POC ..., levels ... | ✅/❌ |
| L3 Dòng tiền | .../15 | khối ngoại ..., volumePaceRatio ..., vsVwapPct ... | ✅/❌ |
| L4 Lịch sử/Rủi ro | .../20 | winRate ..., avgReturn ..., riskFlags ... | ✅/❌ |
| L5 Lãi/Rủi ro | .../20 | R:R ..., expectedReturn% ..., khả thi ... | ✅/❌ |

💰 KẾ HOẠCH LỆNH — <MÃ>
- Entry: ...đ | Stop: ...đ (lý do: ...) | Target: ...đ (kháng cự ...)
- Size: ... cp (~...đ) — rủi ro tối đa ...đ (~...% tài sản) — lãi kỳ vọng ...đ (~...%)
- R:R: ...× | Biên lợi nhuận kỳ vọng: ...% | Phí/thuế ước tính: ...đ
- Thực thi đề xuất: LO ...đ (hoặc ATO/ATC/market nếu phù hợp phiên); bảo vệ sau khớp: STOP bán ...đ

⚠️ RỦI RO & ĐIỀU KIỆN PHÁ VỠ: ...
❌ LOẠI / VETO: <mã> — <lý do ngắn>
ℹ️ Phân tích định lượng, không phải khuyến nghị; lệnh thật, quyết định là của bạn.
➡️ Bước tiếp: người dùng phê duyệt kế hoạch → xem trước lệnh (chưa đặt) → xác nhận mới đặt.
```

- Số liệu viết **đồng nguyên** (`25500` = 25.500đ), không tự đổi sang nghìn đồng.
- Nhiều ứng viên: xếp hạng theo Money Score, mỗi mã 1 dòng tóm tắt + 1 bảng chi tiết cho mã #1.
- Trường hợp NO TRADE: nêu lớp nào chặn và điều kiện cần xuất hiện để xem xét lại (ví dụ "chờ breakout có
  khối lượng ≥ 1,5×" hoặc "chờ regime cải thiện").

### Ví dụ minh họa (số GIẢ ĐỊNH — không dùng làm số liệu thực tế)

> Người dùng: "Hôm nay nên mua mã nào để sinh lời?"
> Agent chạy `market-scan` → VNINDEX uptrend, breadth 62% tăng, bluechip dẫn dắt (L0 8/10) → `scan HPG HSG NKG`
> → HPG score 52, liquidityTy 320, relDiff20 +3,4 (L1 9/10) → `analyze HPG` → score +47, weeklyTrend tăng, giá
> trên POC +4%, RSI 58, riskFlags sạch, history 10 phiên winRate 60%/avgReturn +2,1% (L2 22/25, L4 16/20) →
> `investors HPG --days 5` mua ròng nhẹ, `orderbook` ratio 1,3, spread 0,05%, volumePaceRatio 1,4, vsVwapPct
> +0,6% (L3 12/15) → entry 25500, stop 24300 (dưới hỗ trợ 24450), target 28900 (kháng cự), `size 25500 24300
> 500000 --target 28900` → shares 400, capital 10,2tr, actualRisk 480k, R:R 2,83, expectedReturn +13,3% (L5
> 18/20).
> **Money Score = 85/100 → SĂN.** Trình bày theo mẫu; chờ người dùng phê duyệt mới xem trước/xác nhận lệnh và
> đề xuất STOP bán 24200 kích hoạt khi giá <= 24300, GTD tới cuối tuần.

## Bẫy cần tránh (kiểm tra trước khi chốt kế hoạch)

- **Mua đuổi:** giá sát trần, RSI > 75, `vsVwapPct` > +3%, gap-up mạnh — chờ pullback/VWAP.
- **Bull trap:** breakout 20 phiên nhưng khối lượng < 1,5× hoặc cạn (`volumePaceRatio` thấp) — loại.
- **Thanh khoản thấp:** < 1–5 tỷ đồng/phiên khó thoát vị thế, lệnh tự đẩy giá — không đủ chuẩn lợi nhuận.
- **Chuỗi giá méo:** `dataNotes` MÉO CHUỖI GIÁ (chia tách/cổ tức/tái giao dịch) — chỉ kết luận trên dữ liệu gần
  nhất.
- **Sự kiện quyền / margin:** quyền mua chưa đăng ký, gần ngày GDKHQ, `loans` sắp/quá hạn, `marginHealth` sát
  call — xử lý/cảnh báo trước, không mở vị thế mới khi đang căng.
- **T+2:** cổ mua hôm nay chưa bán được ngay — không cam kết giao dịch trong ngày.
- **Phiên:** `market`/`ATO`/`ATC` bị chặn theo phiên/nghỉ trưa/lễ; UPCOM chỉ `LO`; lô lẻ chỉ `LO`.
- **Dàn trải quá nhiều mã:** 1–2 cơ hội tốt nhất hiệu quả hơn nhiều vị thế trung bình; không trải mỏng.
- **Không có stop / dời stop lùi vô hạn / gồng lỗ** — trái nguyên tắc bảo toàn vốn.
- **Ngôn từ:** không dùng "chắc chắn", "bảo đảm lợi nhuận", "không thể thua"; không trình bày score như khuyến
  nghị.

## Lệnh nhanh

```bash
python3 stock_openapi_gw.py me                                  # quyền và features
python3 stock_openapi_gw.py session                              # phiên hiện tại (ATO/liên tục/ATC/nghỉ)
python3 stock_openapi_gw.py market-scan [HNXINDEX|UPCOM]        # regime + breadth + bluechip + intraday
python3 stock_openapi_gw.py index VNINDEX                        # mức chỉ số
python3 stock_openapi_gw.py scan HPG HSG NKG                     # sàng lọc tối đa 30 mã
python3 stock_openapi_gw.py analyze HPG                          # phân tích sâu 1 mã
python3 stock_openapi_gw.py investors HPG --days 5               # khối ngoại + trend
python3 stock_openapi_gw.py orderbook HPG                        # sổ giá hiện tại
python3 stock_openapi_gw.py stock HPG                            # giá + limits hiện tại
python3 stock_openapi_gw.py portfolio-scan                       # rủi ro danh mục hiện có
python3 stock_openapi_gw.py size 25500 24300 500000 --target 28900 --code HPG
python3 stock_openapi_gw.py size 25500 24300 500000 --stop-atr 2 --code HPG --target 28900
python3 stock_openapi_gw.py balance / cash / available HPG buy 25500
python3 stock_openapi_gw.py packages HPG / loans / rights
python3 stock_openapi_gw.py buy HPG 400 25500                    # xem trước (CHƯA đặt)
python3 stock_openapi_gw.py buy HPG 400 25500 --confirm          # chỉ sau khi người dùng phê duyệt
python3 stock_openapi_gw.py sell HPG 400 --type stop-limit 24200 --stop-price 24300 --condition "<=" --gtd 2026-12-31T15:00:00+07:00
python3 stock_openapi_gw.py orders / orders-stop / fills / order-status 123456 HPG
```

## Xử lý lỗi và trạng thái đặc biệt

- `analyze` trả 422 / thiếu nến → báo không đủ dữ liệu, không suy diễn.
- Preview 400 (biên/bước giá/UPCOM/lô lẻ/sức mua) → đọc thông điệp, sửa tham số, xem trước lại; không bỏ qua
  cảnh báo.
- Preview lệnh STOP có `alreadyMet: true` → điều kiện đã thoả, lệnh sẽ kích hoạt ngay → hỏi lại người dùng
  trước khi xác nhận.
- `outcome: "unknown"` → TUYỆT ĐỐI không gửi lại; kiểm `orders`, `fills`, `balance` rồi hỏi người dùng.
- Thiếu trading token OTP → hướng dẫn người dùng kiểm tra `otp-status` rồi xin OTP/smart OTP trước khi đặt lệnh.

## Liên kết với guide

- Ở phiên mới: đọc `/guide` của relay (hợp đồng công khai về endpoint, quyền, cảnh báo, mã thoát). Skill này
  định hướng phương pháp phân tích — khi có xung đột, **`/guide` có hiệu lực cao hơn**.
- Không suy diễn số liệu, không tự đặt lệnh khi chưa được phê duyệt.
