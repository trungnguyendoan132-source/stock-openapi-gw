/**
 * /stock_openapi_gw.py: client Python mà AI agent (Muse, Grok Bot…) tải về dùng nguyên văn.
 * Agent không tự viết code gọi API. Chỉ dùng thư viện chuẩn, không chứa bí mật.
 * Chuyên biệt TTCK Việt Nam (DNSE): giá đồng nguyên, lô 100, lệnh LO/MP/ATO/ATC, OTP trading token.
 */

export function clientScript(origin: string): string {
  return String.raw`#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Client trung gian chứng khoán Việt Nam (cho AI agent: Muse, Grok Bot…). Không sửa file này — dùng nguyên văn.

Bí mật duy nhất nhận qua biến môi trường STOCK_OPENAPI_GW_CREDENTIAL.
  Giá trị: combined key tạo ở màn hình mời (access token và key công ty chứng khoán nối bằng dấu chấm).
  Đưa giá trị trong kho bí mật của agent vào biến này (Muse: mục stock-openapi-gw, Grok Bot: secret tên này).
  Không ghi giá trị vào dòng lệnh, code, file, hội thoại; không in giá trị biến (echo, print, env).
  Script này không ghi giá trị đó ra màn hình hay file.

Lệnh (kết quả in ra JSON):
  python3 stock_openapi_gw.py me                          tên, chế độ (real), quyền, tính năng được dùng (features)
  python3 stock_openapi_gw.py stock HPG                   giá cổ phiếu hiện tại
  python3 stock_openapi_gw.py chart HPG day [--count 60] [--date 20261210]
                                                          chart nến (day, week, minute)
  python3 stock_openapi_gw.py chart HPG minute 5          nến 5 phút (minute: 1,3,5,15,30,60)
  python3 stock_openapi_gw.py orderbook HPG               dư lệnh (sổ giá các mức)
  python3 stock_openapi_gw.py search hoa phat             tìm mã theo tên (một phần) hoặc mã chính xác
  python3 stock_openapi_gw.py profile HPG                 thông tin niêm yết (sàn, trạng thái, số lượng niêm yết…)
  python3 stock_openapi_gw.py index VNINDEX               chỉ số hiện tại (VNINDEX, VN30, HNXINDEX, HNX30, UPCOM)
  python3 stock_openapi_gw.py index VNINDEX day [--count 60]   chart chỉ số (day, week, minute [đơn vị])
  python3 stock_openapi_gw.py investors HPG [--days 5]    giao dịch khối ngoại theo mã — days>1 kèm trend bán/mua ròng liên tiếp
  python3 stock_openapi_gw.py analyze HPG                   phân tích kỹ thuật định lượng một mã (điểm tín hiệu, cờ rủi ro)
  python3 stock_openapi_gw.py market-scan [HNXINDEX|UPCOM]  trạng thái thị trường (mặc định VNINDEX; chọn sàn nhà khác nếu cần)
  python3 stock_openapi_gw.py portfolio-scan                quét rủi ro danh mục (tập trung, margin, T+2)
  python3 stock_openapi_gw.py scan HPG HSG NKG                quét compact nhiều mã, xếp theo score — sàng lọc trước khi phân tích sâu
  python3 stock_openapi_gw.py size 25500 24000 10000000 [--target 28000] [--code HPG] [--stop-atr 2]
                                                          toán size vị thế: giá mua, giá cắt lỗ, ngân sách rủi ro (đồng)
                                                          -> số cổ tối đa tròn lô 100. KHÔNG phải khuyến nghị
  python3 stock_openapi_gw.py balance                     danh mục đầu tư
  python3 stock_openapi_gw.py cash                        số dư tiền và sức mua
  python3 stock_openapi_gw.py loans                       khoản vay margin + cảnh báo đáo hạn
  python3 stock_openapi_gw.py rights                      sự kiện quyền: cổ tức, thưởng, quyền mua + cảnh báo
  python3 stock_openapi_gw.py history [--from 20261101] [--to 20261211]
                                                          lịch sử lệnh (mọi trạng thái, mặc định 30 ngày gần nhất)
  python3 stock_openapi_gw.py available HPG buy 25000     sức mua/bán cho mã ở mức giá (buy hoặc sell, giá đồng)
  python3 stock_openapi_gw.py buy HPG 100                 xem trước mua thị giá (lệnh CHƯA đi; xem trước kèm cảnh báo phiên)
  python3 stock_openapi_gw.py buy HPG 100 25000           xem trước mua giới hạn 25.000đ
  python3 stock_openapi_gw.py buy HPG 100 --type atc      xem trước mua ATC (type: market, limit, ato, atc, stop, stop-limit)
  python3 stock_openapi_gw.py buy HPG 100 --type stop --stop-price 27000 --condition ">=" --gtd 2026-12-31T15:00:00+07:00
                                                          lệnh STOP thị giá: giá thị trường >= 27.000đ thì tự đặt lệnh thường (MTL)
  python3 stock_openapi_gw.py sell HPG 100 --type stop-limit 23900 --stop-price 24000 --condition "<=" --gtd 2026-12-31T15:00:00+07:00
                                                          cắt lỗ STOP giới hạn: giá <= 24.000đ thì tự đặt LO bán 23.900đ
                                                          --condition "<=" hoặc ">="; --gtd là thời điểm hết hiệu lực GTD (ISO 8601 kèm múi giờ)
  python3 stock_openapi_gw.py buy HPG 100 [giá] --confirm [--wait 20]
                                                          đặt lệnh thật. CHỈ sau khi user duyệt xem trước.
                                                          chờ khớp tối đa --wait giây (mặc định 20, 0~45). 0 = chỉ kiểm nhanh
  python3 stock_openapi_gw.py sell HPG 100 [giá] [--confirm] [--wait 20]   bán (giống mua)
  python3 stock_openapi_gw.py orders                      lệnh chưa khớp (đang chờ)
  python3 stock_openapi_gw.py orders-stop                 lệnh STOP có điều kiện hôm nay (chờ kích hoạt/đã kích hoạt/thất bại/hết hạn)
  python3 stock_openapi_gw.py fills                       lệnh đã khớp hôm nay
  python3 stock_openapi_gw.py fills --date 20261201       khớp ngày đó
  python3 stock_openapi_gw.py order-status 123456 HPG     trạng thái một lệnh (mã lệnh, mã CK); --category stop cho lệnh STOP (để trống tự nhận diện)
  python3 stock_openapi_gw.py cancel 123456 HPG [số lượng] [--confirm]
                                                          xem trước hủy lệnh (không có số lượng hoặc 0 = toàn bộ phần còn lại)
  python3 stock_openapi_gw.py cancel 555 HPG --category stop [--confirm]
                                                          hủy lệnh STOP có điều kiện (chỉ khi đang chờ kích hoạt; DNSE không sửa được STOP)
  python3 stock_openapi_gw.py modify 123456 HPG số_lượng giá [--confirm]
                                                          xem trước sửa lệnh (giá mới đồng; DNSE sửa theo cơ chế hủy-thay:
                                                          lệnh cũ bị hủy, lệnh mới nhận mã lệnh mới — số lượng là số lượng lệnh mới)
  python3 stock_openapi_gw.py otp-status                  trading token còn hạn không (đặt/sửa/hủy lệnh cần token)
  python3 stock_openapi_gw.py otp-email                   gửi mã OTP qua email đã đăng ký với DNSE
  python3 stock_openapi_gw.py otp-verify 123456           xác thực mã OTP -> trading token 8 giờ
  python3 stock_openapi_gw.py otp-smart                   smart OTP: chờ user duyệt trong app EntradeX (không cần gõ mã)

Đặt/sửa/hủy lệnh cần trading token (hiệu lực 8 giờ) có được sau xác thực OTP:
  Kiểm tra otp-status trước khi đặt lệnh. Hết hạn thì xin OTP: otp-email rồi hỏi user mã trong email
  và otp-verify, hoặc otp-smart để user duyệt trên app EntradeX.
  Mua/bán xem trước (--confirm chưa bật) vẫn xem được không cần token.

Mã thoát: 0 thành công / 1 server từ chối (chuyển nguyên văn error cho user)
          2 sai cách dùng hoặc thiếu bí mật / 3 không kết nối được server trung gian
          (lệnh --confirm mà outcome không có trong đáp 5xx cũng về 3: không biết lệnh đã vào chưa —
          TUYỆT ĐỐI không gửi lại, kiểm tra trước bằng orders, fills, balance)
          (đáp code NOT_SUPPORTED dù 501 vẫn về 1: tính năng/giá trị không có — server không gửi gì)
Gọi từ Python: import stock_openapi_gw; stock_openapi_gw.balance()  (lỗi thì raise stock_openapi_gw.GatewayError)
"""

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "${origin}/api"
TIMEOUT = 60


class UsageError(Exception):
    pass


class GatewayError(Exception):
    def __init__(self, status, body):
        message = body.get("error") if isinstance(body, dict) and body.get("error") else "HTTP %s" % status
        Exception.__init__(self, message)
        self.status = status
        self.body = body


def _credential():
    value = os.environ.get("STOCK_OPENAPI_GW_CREDENTIAL", "").strip()
    if not value:
        raise UsageError("Thiếu biến môi trường STOCK_OPENAPI_GW_CREDENTIAL. Đưa combined key (giá trị một dòng tạo ở màn hình mời) từ kho bí mật của agent vào biến này.")
    # Giá trị không bỏ vào header được thì python sẽ ghi nguyên giá trị vào thông báo lỗi: từ chối ở đây không lộ giá trị
    if re.fullmatch(r"[!-~]+", value):
        return value
    del value  # không để lại trong công cụ báo lỗi ghi cả biến cục bộ
    raise UsageError("Giá trị STOCK_OPENAPI_GW_CREDENTIAL có ký tự lạ (xuống dòng, khoảng trắng, dấu tiếng Việt…). Copy nguyên một dòng combined key từ màn hình mời nhập lại.")


def _hide(text):
    """Che combined key hoặc mảnh của nó nếu lỡ lẫn trong chữ (mảnh ngắn dễ trùng chữ thường nên giữ nguyên)"""
    key = _credential()
    for part in [key] + key.split("."):
        if len(part) >= 16:
            text = text.replace(part, "***")
    return text


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Không đi theo redirect (đi theo thì header chứa combined key đến cả địa chỉ lạ)"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


_notice_shown = False


def _show_notice(body):
    """Server đính notice (thông báo đổi điều khoản) thì in ra stderr đúng một lần"""
    global _notice_shown
    if not _notice_shown and isinstance(body, dict) and isinstance(body.get("notice"), str) and body["notice"]:
        _notice_shown = True
        sys.stderr.write("%s\n" % body["notice"])


def _send(req):
    """Gửi request, trả (HTTP status, chữ). Không nhận trọn đáp thì (0, lý do).
    Lỗi nội bộ python có kèm header chứa combined key nên không ném ra ngoài — chỉ trả chữ"""
    try:
        try:
            res = _opener.open(req, timeout=TIMEOUT)
        except urllib.error.HTTPError as e:
            res = e
        with res:
            return res.getcode(), _hide(res.read().decode("utf-8", "replace"))
    except Exception as e:
        return 0, _hide("Không kết nối được server trung gian: %s" % e)


def _parse(status, raw):
    try:
        return status, json.loads(raw)
    except ValueError:
        if status < 300:
            # Bảo thành công mà không đọc được: lệnh có thể đã vào — coi như không nhận được đáp (0)
            return 0, {"error": "Không đọc được đáp của server trung gian: %s" % raw[:200]}
        return status, {"error": "HTTP %d: %s" % (status, raw[:200])}


def _call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, headers={"Accept": "application/json", "User-Agent": "stock-openapi-gw-client/1"})
    if body is not None:
        req.data = json.dumps(body).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    # combined key không đặt biến cục bộ (công cụ báo lỗi ghi cả biến cục bộ)
    req.add_unredirected_header("Authorization", "Bearer " + _credential())
    status, raw = _send(req)
    if status == 0:
        raise GatewayError(0, {"error": raw})
    status, parsed = _parse(status, raw)
    _show_notice(parsed)
    if not 200 <= status < 300:
        raise GatewayError(status, parsed)
    return parsed


def _q(value):
    return urllib.parse.quote(str(value), safe="")


def _query(pairs):
    pairs = [(k, str(v)) for k, v in pairs if v is not None]
    return "?" + urllib.parse.urlencode(pairs) if pairs else ""


def me():
    """Tên, mode (real), permissions, features (tính năng được dùng)"""
    return _call("GET", "/me")


def stock(code):
    """Giá cổ phiếu hiện tại. code là mã TTCK Việt Nam (ví dụ "HPG", "VNM")"""
    return _call("GET", "/stocks/" + urllib.parse.quote(str(code), safe=""))


def chart(code, period, unit=None, count=None, date=None):
    """Chart nến. period: day, week, minute. unit chỉ cho minute (1,3,5,15,30,60 — mặc định 1).
    count 1~500 (mặc định 60), date là ngày mốc YYYYMMDD. rows mới nhất trước"""
    return _call("GET", "/stocks/" + _q(code) + "/chart" + _query([("period", period), ("unit", unit), ("count", count), ("date", date)]))


def orderbook(code):
    """Dư lệnh: asks (bên bán, rẻ trước), bids (bên mua, đắt trước)"""
    return _call("GET", "/stocks/" + _q(code) + "/orderbook")


def search_stocks(name):
    """Tìm theo tên một phần (không phân biệt hoa thường) hoặc mã chính xác (tối đa 20 mã)"""
    return _call("GET", "/stocks/search" + _query([("q", name)]))


def profile(code):
    """Thông tin niêm yết: sàn, trạng thái, số lượng niêm yết…"""
    return _call("GET", "/stocks/" + _q(code) + "/profile")


def index(code):
    """Chỉ số hiện tại. code: VNINDEX, VN30, HNXINDEX, HNX30, UPCOM"""
    return _call("GET", "/index/" + _q(code))


def index_chart(code, period, unit=None, count=None, date=None):
    """Chart chỉ số. period: day, week hoặc minute (minute có unit 1,3,5,15,30,60)"""
    return _call("GET", "/index/" + _q(code) + "/chart" + _query([("period", period), ("unit", unit), ("count", count), ("date", date)]))


def investors(code, days=None):
    """Giao dịch khối ngoại theo mã: mua/bán ròng phiên hiện tại; days=2..10 kèm chuỗi nhiều phiên + trend"""
    return _call("GET", "/stocks/" + _q(code) + "/investors" + _query([("days", days)]))


def analyze_stock(code):
    """Phân tích kỹ thuật định lượng một mã: điểm tín hiệu -100..+100, thành phần, cờ rủi ro"""
    return _call("GET", "/analyze/stocks/" + _q(code))


def packages(code):
    """GET /api/stocks/{code}/packages: gói vay của mã — marginable, tỷ lệ vay/lãi, phí thật tài khoản."""
    return api("GET", f"/api/stocks/{code.upper()}/packages")


def session():
    """GET /api/session: trạng thái phiên hiện tại — tên phiên, giờ VN, thao tác được/không được."""
    return api("GET", "/api/session")


def market_scan(index=None):
    """Trạng thái thị trường: regime, độ rộng, cấu trúc blue-chip; index mặc định VNINDEX, chọn HNXINDEX/UPCOM cho sàn nhà"""
    return _call("GET", "/analyze/market" + _query([("index", index)]))


def portfolio_scan():
    """Quét rủi ro danh mục: tập trung, margin, T+2, điểm từng vị thế"""
    return _call("GET", "/analyze/portfolio")


def scan_codes(codes):
    """Quét compact nhiều mã, xếp theo score — sàng lọc trước khi phân tích sâu; tối đa 30 mã"""
    return _call("GET", "/analyze/scan" + _query([("codes", ",".join(codes))]))


def position_size(entry, stop, risk, target=None, code=None, stop_atr=None):
    """Toán size vị thế: rủi ro tối đa risk đồng nếu chạm stop -> số cổ tối đa (tròn xuống lô 100); stop_atr=2 thì stop tự động = entry - 2xATR14 (cần code)"""
    params = [("entry", entry), ("risk", risk)]
    if stop_atr is not None:
        params.append(("stopAtr", stop_atr))
    else:
        params.append(("stop", stop))
    if target is not None:
        params.append(("target", target))
    if code:
        params.append(("code", code))
    return _call("GET", "/analyze/size" + _query(params))


def balance():
    """Danh mục đầu tư. truncated true nghĩa là danh sách bị cắt bớt"""
    return _call("GET", "/balance")


def cash():
    """Số dư tiền và sức mua (tiền mặt, tiền chờ về, sức mua…)"""
    return _call("GET", "/cash")


def loans():
    """Khoản vay margin: dư nợ, lãi suất (%/năm), ngày đáo hạn — ĐỌC KỸ warnings (sắp đáo hạn/quá hạn, lãi phạt, nguy cơ force sell)"""
    return _call("GET", "/loans")


def rights():
    """Su kien quyen: co tuc tien/co phieu, co phieu thuong, quyen mua + canh bao."""
    return _call("GET", "/rights")


def history(start=None, end=None):
    """Lịch sử lệnh theo khoảng ngày YYYYMMDD (mọi trạng thái). Mặc định 30 ngày gần nhất"""
    return _call("GET", "/history" + _query([("from", start), ("to", end)]))


def available(code, side, price):
    """Sức mua/bán. side "buy" hoặc "sell", price đồng nguyên (ví dụ 25000)"""
    return _call("GET", "/orders/available" + _query([("code", code), ("side", side), ("price", int(price))]))


def _order(side, code, qty, price=None, confirm=False, order_type=None, wait=20, stop_price=None, condition=None, gtd=None):
    if order_type is None:
        order_type = "market" if price is None else "limit"
    body = {"code": str(code), "qty": int(qty), "type": order_type, "waitSec": int(wait)}
    if price is not None:
        body["price"] = int(price)
    if stop_price is not None:
        body["stopPrice"] = int(stop_price)
    if condition is not None:
        body["conditionOperator"] = condition
    if gtd is not None:
        body["durationDateTime"] = gtd
    if confirm:
        body["confirm"] = True
    return _call("POST", "/orders/" + side, body)


def buy(code, qty, price=None, confirm=False, order_type=None, wait=20, stop_price=None, condition=None, gtd=None):
    """Mua. Không price thì thị giá (MP), có price thì giới hạn (LO, đồng nguyên).
    order_type: "market", "limit", "ato", "atc", "stop", "stop-limit" (ato/atc/stop không cần price).
    Lệnh STOP (stop hoặc stop-limit): cần stop_price (giá kích hoạt), condition ("<=" hoặc ">="),
    gtd (ISO 8601 kèm múi giờ) — khi giá thị trường thoả điều kiện, DNSE tự sinh lệnh thường.
    confirm=False chỉ xem trước, lệnh không đi. Chỉ confirm=True sau khi user duyệt xem trước.
    Tiếp nhận xong server chờ khớp tối đa wait giây (mặc định 20, 0~45) rồi mới đáp. Khớp hết thì đáp ngay.
    Trong lúc chờ không gửi lại lệnh. wait=0 chỉ kiểm nhanh vài giây. Lệnh STOP không chờ khớp (fill.status "open").
    fill.status: filled, partial, open, notFound, unknown, rejected (bị từ chối sau tiếp nhận, fill.error có mã lỗi sàn/DNSE).
    Đặt/sửa/hủy lệnh cần trading token còn hạn (otp-status). Xem trước thì không cần."""
    return _order("buy", code, qty, price, confirm, order_type, wait, stop_price, condition, gtd)


def sell(code, qty, price=None, confirm=False, order_type=None, wait=20, stop_price=None, condition=None, gtd=None):
    """Bán. Giống buy() (confirm=False chỉ xem trước, chờ khớp wait giây).
    Ví dụ cắt lỗ: sell("HPG", 100, 23900, order_type="stop-limit", stop_price=24000, condition="<=", gtd="2026-12-31T15:00:00+07:00")"""
    return _order("sell", code, qty, price, confirm, order_type, wait, stop_price, condition, gtd)


def open_orders():
    """Lệnh chưa khớp đang chờ: {"orders": [...], "truncated"}"""
    return _call("GET", "/orders/open")


def stop_orders():
    """Lệnh STOP có điều kiện hôm nay: trạng thái chờ kích hoạt/đã kích hoạt/hủy/thất bại/hết hạn
    kèm stopPrice, conditionOperator, durationDateTime, note, canCancel"""
    return _call("GET", "/orders/stop")


def fills(date=None):
    """Lệnh đã khớp: không date hoặc hôm nay thì khớp hôm nay, ngày quá khứ (YYYYMMDD) thì khớp ngày đó"""
    return _call("GET", "/orders/filled" + _query([("date", date)]))


def order_status(order_no, code, category=None):
    """Trạng thái một lệnh. status: open, partial, filled, canceled, rejected, replaced, notFound, unknown
    Lệnh STOP có điều kiện: category="stop" (hoặc để trống — tự nhận diện) → kèm category "stop",
    stopPrice, conditionOperator, durationDateTime, note, canCancel"""
    return _call("GET", "/orders/" + _q(order_no) + _query([("code", code), ("category", category)]))


def cancel(order_no, code, qty=0, confirm=False, category=None):
    """Hủy lệnh. qty 0 = toàn bộ khối lượng còn lại. confirm=False chỉ xem trước.
    DNSE không hủy từng phần: hủy là hết lệnh. Kết quả có orderNo của lệnh đã hủy.
    category="stop": hủy lệnh STOP có điều kiện (chỉ khi đang chờ kích hoạt — xem orders-stop).
    DNSE không sửa được lệnh STOP."""
    body = {"orderNo": str(order_no), "code": str(code), "qty": int(qty)}
    if category is not None:
        body["category"] = category
    if confirm:
        body["confirm"] = True
    return _call("POST", "/orders/cancel", body)


def modify(order_no, code, qty, price, confirm=False):
    """Sửa lệnh (giá mới price đồng). DNSE sửa theo cơ chế hủy-thay (cancel-replace):
    lệnh cũ bị hủy, lệnh mới nhận orderNo MỚI trong kết quả — tra cứu/hủy sau đó dùng mã mới.
    qty là số lượng của lệnh mới (thường là remainingQty của lệnh cũ — xem orders hoặc order-status).
    confirm=False chỉ xem trước."""
    body = {"orderNo": str(order_no), "code": str(code), "qty": int(qty), "price": int(price)}
    if confirm:
        body["confirm"] = True
    return _call("POST", "/orders/modify", body)


def otp_status():
    """Trading token còn hạn không: {"valid": bool, "expiresAt": ISO hoặc null}.
    Đặt/sửa/hủy lệnh cần token còn hạn. Xem trước lệnh không cần"""
    return _call("GET", "/otp")


def otp_email():
    """Gửi mã OTP qua email user đã đăng ký với DNSE. Sau đó hỏi user mã và gọi otp_verify"""
    return _call("POST", "/otp/email")


def otp_verify(passcode):
    """Xác thực mã OTP (6 số trong email) -> trading token hiệu lực 8 giờ"""
    return _call("POST", "/otp/verify", {"otpType": "email_otp", "passcode": str(passcode)})


def otp_smart():
    """Smart OTP: server chờ user bấm duyệt trong app EntradeX (long-poll, không cần gõ mã).
    Bảo user mở app EntradeX và xác nhận thông báo smart OTP"""
    return _call("POST", "/otp/smart")


def _print(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def _warn_if_unknown(body):
    if isinstance(body, dict) and body.get("outcome") == "unknown":
        sys.stderr.write("Chú ý: không biết lệnh đã vào chưa. TUYỆT ĐỐI không gửi lại — kiểm tra trước bằng orders(lệnh chờ), fills(khớp), balance rồi hỏi user.\n")


def _not_supported(body):
    """Đáp "tính năng/giá trị không có" của server (501, hoặc 400 kèm allowed): không gửi gì cả"""
    return isinstance(body, dict) and body.get("code") == "NOT_SUPPORTED"


# Tùy chọn → lệnh được dùng
_OPTIONS = {
    "--confirm": ("buy", "sell", "cancel", "modify"),
    "--type": ("buy", "sell"),
    "--wait": ("buy", "sell"),
    "--stop-price": ("buy", "sell"),
    "--condition": ("buy", "sell"),
    "--gtd": ("buy", "sell"),
    "--category": ("cancel", "order-status"),
    "--count": ("chart", "index"),
    "--days": ("investors",),
    "--date": ("chart", "index", "fills"),
    "--from": ("history",),
    "--to": ("history",),
}


def _split_options(argv):
    """Tách --confirm và các tùy chọn "--tên giá_trị", trả phần đối còn lại"""
    opts = {}
    rest = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--confirm":
            opts[a] = True
        elif a in _OPTIONS:
            if i + 1 >= len(argv):
                raise UsageError("%s cần giá trị đi sau." % a)
            opts[a] = argv[i + 1]
            i += 1
        elif a.startswith("--"):
            raise UsageError("Tùy chọn không biết: %s" % a)
        else:
            rest.append(a)
        i += 1
    return opts, rest


def _ints(values, example):
    """Đọc số nguyên (số lượng, giá đồng — TTCK Việt Nam không dùng giá lẻ)"""
    try:
        return [int(v) for v in values]
    except ValueError:
        raise UsageError("Số lượng và giá là số nguyên đồng (ví dụ: %s)." % example)


def _wait(opts):
    try:
        n = int(opts.get("--wait", 20))
    except ValueError:
        raise UsageError("--wait là số giây chờ khớp (0~45 nguyên), ví dụ --wait 20.")
    if n < 0 or n > 45:
        raise UsageError("--wait trong khoảng 0~45 giây, ví dụ --wait 20.")
    return n


def _run(cmd, rest, opts):
    confirm = opts.get("--confirm", False)
    count, date = opts.get("--count"), opts.get("--date")
    if cmd == "me" and not rest:
        return me()
    if cmd == "stock" and len(rest) == 1:
        return stock(rest[0])
    if cmd == "chart" and len(rest) in (2, 3):
        return chart(rest[0], rest[1], rest[2] if len(rest) == 3 else None, count, date)
    if cmd == "orderbook" and len(rest) == 1:
        return orderbook(rest[0])
    if cmd == "search" and rest:
        return search_stocks(" ".join(rest))
    if cmd == "profile" and len(rest) == 1:
        return profile(rest[0])
    if cmd == "index" and len(rest) == 1:
        return index(rest[0])
    if cmd == "index" and len(rest) in (2, 3):
        return index_chart(rest[0], rest[1], rest[2] if len(rest) == 3 else None, count, date)
    if cmd == "investors" and len(rest) == 1:
        return investors(rest[0], count)
    if cmd == "analyze" and len(rest) == 1:
        return analyze_stock(rest[0])
    if cmd == "market-scan" and len(rest) <= 1:
        return market_scan(rest[0] if rest else None)
    if cmd == "portfolio-scan" and not rest:
        return portfolio_scan()
    if cmd == "scan" and rest:
        return scan_codes(rest)
    if cmd == "session" and not rest:
        return session()
    if cmd == "packages" and len(rest) == 1:
        return packages(rest[0])
    if cmd == "size" and len(rest) == 3:
        entry, stop, risk = _ints(rest, "size 25500 24000 10000000")
        target = opts.get("--target")
        stop_atr = opts.get("--stop-atr")
        return position_size(entry, stop, risk, int(target) if target else None, opts.get("--code"), stop_atr)
    if cmd == "balance" and not rest:
        return balance()
    if cmd == "cash" and not rest:
        return cash()
    if cmd == "loans" and not rest:
        return loans()
    if cmd == "rights" and not rest:
        return rights()
    if cmd == "history" and len(rest) <= 1:
        return history(opts.get("--from") or (rest[0] if rest else None), opts.get("--to"))
    if cmd == "available" and len(rest) == 3:
        (price,) = _ints(rest[2:], "available HPG buy 25000")
        return available(rest[0], rest[1], price)
    if cmd in ("buy", "sell") and len(rest) in (2, 3):
        nums = _ints(rest[1:], "buy HPG 100 25000")
        sp = opts.get("--stop-price")
        stop_price = _ints([sp], "buy HPG 100 --stop-price 24000")[0] if sp is not None else None
        return _order(cmd, rest[0], nums[0], nums[1] if len(nums) == 2 else None, confirm, opts.get("--type"), _wait(opts),
                      stop_price, opts.get("--condition"), opts.get("--gtd"))
    if cmd == "orders" and not rest:
        return open_orders()
    if cmd == "orders-stop" and not rest:
        return stop_orders()
    if cmd == "fills" and not rest:
        return fills(date)
    if cmd == "order-status" and len(rest) == 2:
        return order_status(rest[0], rest[1], opts.get("--category"))
    if cmd == "cancel" and len(rest) in (2, 3):
        (qty,) = _ints(rest[2:] or ["0"], "cancel 123456 HPG 100")
        return cancel(rest[0], rest[1], qty, confirm, opts.get("--category"))
    if cmd == "modify" and len(rest) == 4:
        qty, price = _ints(rest[2:], "modify 123456 HPG 100 26000")
        return modify(rest[0], rest[1], qty, price, confirm)
    if cmd == "otp-status" and not rest:
        return otp_status()
    if cmd == "otp-email" and not rest:
        return otp_email()
    if cmd == "otp-verify" and len(rest) == 1:
        if not rest[0].isdigit():
            raise UsageError("Mã OTP là các chữ số trong email (ví dụ: otp-verify 123456).")
        return otp_verify(rest[0])
    if cmd == "otp-smart" and not rest:
        return otp_smart()
    raise UsageError(__doc__)


def main(argv):
    cmd = ""
    try:
        opts, args = _split_options(argv)
        cmd, rest = (args[0], args[1:]) if args else ("", [])
        for name in opts:
            if cmd not in _OPTIONS[name]:
                raise UsageError("%s chỉ dùng cho %s." % (name, ", ".join(_OPTIONS[name])))
        result = _run(cmd, rest, opts)
    except UsageError as e:
        sys.stderr.write("%s\n" % e)
        return 2
    except GatewayError as e:
        _print(e.body)
        _warn_if_unknown(e.body)
        if e.status in (403, 503):
            # Quyền/đồng ý/đình chỉ/key đăng ký user khác (403): chuyển nguyên văn hướng dẫn của server
            sys.stderr.write("%s\n" % e)
        if _not_supported(e.body):
            # Tính năng/giá trị không có (501 hoặc 400): server không gửi gì — không phải đáp mất dấu
            allowed = e.body.get("allowed")
            sys.stderr.write("%s%s\n" % (e, " (allowed: %s)" % ", ".join(str(v) for v in allowed) if isinstance(allowed, list) and allowed else ""))
            return 1
        # Mất kết nối (0) hoặc 5xx không có outcome (đáp không phải của server trung gian — Cloudflare…):
        # có thể lệnh đã gửi mà chỉ mất đáp
        lost = e.status == 0 or (e.status >= 500 and not (isinstance(e.body, dict) and "outcome" in e.body))
        if lost and "--confirm" in opts:
            sys.stderr.write("Chú ý: không nhận được đáp của server nên không biết lệnh đã vào chưa. Dù thông báo bảo thử lại cũng TUYỆT ĐỐI không gửi lại. Kiểm tra trước bằng orders(lệnh chờ), fills(khớp), balance rồi hỏi user.\n")
            return 3
        return 3 if e.status == 0 else 1
    _print(result)
    _warn_if_unknown(result)
    return 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    sys.exit(main(sys.argv[1:]))
`;
}
