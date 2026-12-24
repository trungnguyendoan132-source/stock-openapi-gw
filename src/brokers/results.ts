/**
 * Hình thức kết quả của các tính năng /api — hợp đồng công khai agent đọc.
 * Relay chuyên biệt TTCK Việt Nam một broker (DNSE): mọi giá trị tiền là đồng (VND) nguyên,
 * giá cổ phiếu là đồng/cổ phần (đã nhân 1000 từ nghìn đồng của DNSE — chỉ số không nhân).
 * Không có chứng khoán ngoại/ngoại tệ: mọi mã đều VND, không có khái niệm currency.
 * Giá trị broker không cung cấp thì null (đơn vị và nghĩa là src/guide.ts nói cho agent).
 */

import type { AvailableQuery, ChartPeriod } from '../input.ts';

/** GET /api/stocks/{code} */
export interface StockInfoResult {
  code: string;
  name: string | null;
  /** Giá hiện tại (đồng) */
  price: number | null;
  /** Thay đổi so với tham chiếu (đồng, giữ dấu) */
  change: number | null;
  /** % thay đổi */
  changeRate: number | null;
  /** Khối lượng (cổ phần) */
  volume: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  /** Giá trần / sàn hôm nay (đồng) */
  upperLimit: number | null;
  lowerLimit: number | null;
  /** Cao/thấp nhất 52 tuần (đồng) */
  high250: number | null;
  low250: number | null;
  /** Vốn hóa (tỷ đồng). DNSE không cung cấp qua API giá — thường null */
  marketCap: number | null;
  per: number | null;
  pbr: number | null;
  eps: number | null;
  roe: number | null;
  /** Doanh thu/lợi nhuận (tỷ đồng). DNSE không cung cấp — null */
  sales: number | null;
  operatingProfit: number | null;
  netIncome: number | null;
  /** Cảnh báo trạng thái giao dịch của mã trên sàn (đình chỉ/hạn chế/cảnh cáo) — rỗng là bình thường */
  tradingRestrictions?: string[];
}

/** Kết quả tìm mã một dòng. market là "HOSE" | "HNX" | "UPCOM" */
export interface ListedStockResult {
  code: string;
  name: string;
  market: string;
}

/** GET /api/stocks/search */
export interface SearchStocksResult {
  query: string;
  items: ListedStockResult[];
  truncated: boolean;
}

/** GET /api/stocks/{code}/profile */
export interface StockProfileResult {
  code: string;
  name: string;
  /** Tên sàn (HOSE/HNX/UPCOM, không biết thì null) */
  market: string | null;
  /** Trạng thái mã (niêm yết/tạm ngừng… theo dữ liệu broker. Không có thì null) */
  state: string | null;
  auditInfo: string | null;
  /** Số cổ phần niêm yết */
  listedShares: number | null;
  /** Ngày niêm yết YYYYMMDD */
  listedDate: string | null;
  /** Giá đóng cửa hôm trước (đồng) */
  lastPrice: number | null;
  /** Cảnh báo đầu tư (mã bị đưa vào diện cảnh báo/hạn chế…) */
  orderWarning: string | null;
}

/** Nến intraday một dòng. time là YYYYMMDDHHMMSS (giờ Việt Nam) */
export interface IntradayChartRow {
  time: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

/** Nến ngày/tuần một dòng. date là YYYYMMDD, amount là giá trị khớp (triệu đồng, DNSE không cho thì null) */
export interface DailyChartRow {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  amount: number | null;
}

/** GET /api/stocks/{code}/chart. rows mới nhất trước. Giá đồng nguyên */
export interface StockChartResult {
  code: string;
  period: ChartPeriod;
  unit: number | null;
  rows: Array<IntradayChartRow | DailyChartRow>;
  /** Không lấy đủ count vì giới hạn trang */
  truncated: boolean;
}

/** Một mức giá dư lệnh */
export interface OrderbookLevel {
  price: number | null;
  qty: number | null;
}

/** GET /api/stocks/{code}/orderbook */
export interface OrderbookResult {
  code: string;
  /** Giờ dư lệnh HHMMSS */
  time: string | null;
  /** Dư bán, rẻ trước */
  asks: OrderbookLevel[];
  /** Dư mua, cao trước */
  bids: OrderbookLevel[];
  totalAskQty: number | null;
  totalBidQty: number | null;
}

/** GET /api/index/{code}. Chỉ số không nhân 1000 (điểm) */
export interface IndexInfoResult {
  code: string;
  name: string;
  /** Điểm chỉ số */
  price: number | null;
  change: number | null;
  /** % thay đổi */
  changeRate: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  /** Khối lượng toàn sàn (cổ phần) */
  volume: number | null;
  /** Giá trị khớp toàn sàn (triệu đồng) */
  amount: number | null;
  /** Độ rộng: số mã tăng/đứng/giảm */
  rising: number | null;
  unchanged: number | null;
  falling: number | null;
  upperLimit: number | null;
  lowerLimit: number | null;
}

/** GET /api/index/{code}/chart. Hình thức chart cổ phiếu + tên chỉ số */
export interface IndexChartResult extends StockChartResult {
  name: string;
}

// ── Tài khoản·lệnh ─────────────────────────────────────

/** Tổng danh mục (đồng). profitRate là % */
export interface BalanceTotals {
  purchase: number | null;
  evaluation: number | null;
  profit: number | null;
  profitRate: number | null;
  /** Tài sản ròng ước tính (tiền + cổ phiếu quy đổi) */
  estimatedAssets: number | null;
  /** Tổng nợ margin của tiểu khoản (đồng) — null khi DNSE không trả */
  debt: number | null;
  /** Tổng tiền (mặt + lãi gửi + chờ về) theo balances của DNSE (đồng) */
  cash: number | null;
}

/** Một mã trong danh mục. Tiền đồng, profitRate là % */
export interface Holding {
  code: string;
  name: string;
  qty: number | null;
  /** Số bán được ngay (đã qua T+2) */
  sellableQty: number | null;
  /** Số CHỜ VỀ (qty − sellableQty): cổ mua T/T+1 chưa về tài khoản — không bán được, không phải lỗi.
   * null khi thiếu một trong hai nguồn. Câu hỏi kinh điển của người mới: "sao không bán được cổ vừa mua?" */
  awaitingQty: number | null;
  avgPrice: number | null;
  /** Giá HÒA VỐN do broker tính đã gồm phí/thuế — bán trên giá này mới thật sự lãi.
   * Câu trả lời cho "lãi bao nhiêu mới đủ phí" mà không cần relay tự ước phí. null khi broker không trả. */
  breakEvenPrice: number | null;
  price: number | null;
  evalAmount: number | null;
  profit: number | null;
  profitRate: number | null;
}

/** Khoản vay margin một dòng — GET /api/loans */
export interface LoanRow {
  /** Mã chứng khoán liên kết vị thế vay — null khi vay không gắn mã cụ thể */
  code: string | null;
  /** Dư nợ gốc ban đầu (đồng) */
  principal: number | null;
  /** Dư nợ gốc còn lại (đồng) */
  remainPrincipal: number | null;
  /** Lãi vay còn lại chưa trả (đồng) */
  remainInterest: number | null;
  /** Lãi suất danh nghĩa, PHẦN TRĂM/năm (0.115 của DNSE → 11.5) */
  interestRatePct: number | null;
  /** Lãi suất quá hạn, phần trăm/năm — mức phạt khi không đáo hạn đúng hẹn */
  overdueInterestRatePct: number | null;
  /** Ngày giải ngân YYYY-MM-DD */
  disbursementDate: string | null;
  /** Ngày đến hạn YYYY-MM-DD */
  dueDate: string | null;
  /** Số ngày còn lại tới đáo hạn theo giờ VN — âm nghĩa là ĐÃ QUÁ HẠN; null khi thiếu dueDate */
  daysToDue: number | null;
  overdue: boolean;
}

/** GET /api/loans: danh sách khoản vay margin kèm cảnh báo đáo hạn */
export interface LoansResult {
  loans: LoanRow[];
  /** Tổng dư nợ gốc còn lại mọi khoản (đồng) — null khi không có khoản nào đọc được số */
  totalRemainPrincipal: number | null;
  totalRemainInterest: number | null;
  /** Cảnh báo nghiệp vụ tiếng Việt: sắp đáo hạn (≤7 ngày), đã quá hạn — rỗng khi không có gì đáng lo */
  warnings: string[];
  note: string;
}

/** Một sự kiện quyền — chuẩn hóa chung cho 4 loại của DNSE. Tiền trong sự kiện quyền là ĐỒNG NGUYÊN
 * (spec tự nhất quán: 600 cổ × 500đ/cổ = 300.000đ gross) — khác với giá chứng khoán vốn tính nghìn đồng. */
export interface CorporateActionEvent {
  /** cashDividend | stockDividend | stockBonus | rightsOffering */
  type: string;
  /** Nhãn tiếng Việt của loại sự kiện */
  typeLabel: string;
  symbol: string | null;
  /** pending | completed | canceled */
  status: string | null;
  /** Ngày đăng ký cuối cùng YYYY-MM-DD */
  recordDate: string | null;
  /** Ngày thanh toán/phân phối dự kiến YYYY-MM-DD */
  processDate: string | null;
  /** Số lượng nắm giữ tại ngày chốt quyền */
  holdingQuantity: number | null;
  /** Cổ tức tiền: đồng/cổ phiếu, tổng trước thuế, thuế, thực nhận */
  dividendPerShare: number | null;
  grossAmount: number | null;
  taxAmount: number | null;
  netAmount: number | null;
  /** Cổ tức/thưởng cổ phiếu & quyền mua: tỷ lệ dạng "5/3" (có 5 được nhận/mua 3), số cổ nhận được */
  ratio: string | null;
  receivedQuantity: number | null;
  /** Quyền mua phát hành thêm: giá mua (đồng), số quyền được phân bổ, số đã đăng ký */
  rightPrice: number | null;
  rightsQuantity: number | null;
  registeredQuantity: number | null;
}

/** GET /api/rights: sự kiện quyền của tiểu khoản kèm cảnh báo hành động */
export interface CorporateActionsResult {
  events: CorporateActionEvent[];
  /** Sự kiện đang pending — cái agent phải đọc kỹ vì có thể cần HÀNH ĐỘNG */
  pendingCount: number;
  /** Cảnh báo nghiệp vụ: quyền mua chưa đăng ký (bỏ quên = mất giá trị), cổ phiếu/tiền chờ về */
  warnings: string[];
  note: string;
}

/** GET /api/balance */
export interface BalanceResult {
  totals: BalanceTotals;
  holdings: Holding[];
  /** Cờ nghiệp vụ tiếng Việt — VD: vị thế có cổ chờ về T+2 không bán được ngay */
  warnings: string[];
  truncated: boolean;
}

/** GET /api/orders/available. Tiền (đồng) và số lượng theo request */
export interface AvailableResult extends AvailableQuery {
  orderableCash: number | null;
  deposit: number | null;
  d2Deposit: number | null;
  orderableQty: number | null;
  withdrawable: number | null;
}

/** Gói vay của một mã trên tiểu khoản — GET /api/stocks/{mã}/packages */
export interface LoanPackageInfo {
  id: number;
  name: string;
  /** Tỷ lệ ký quỹ ban đầu: 1 = tiền mặt 100%, 0.5 = được vay 50% giá trị */
  initialRate: number | null;
  /** Lãi vay năm (0.125 = 12.5%/năm) */
  interestRate: number | null;
  /** Tỷ lệ ký quỹ duy trì — chạm là bị call margin */
  maintenanceRate: number | null;
  /** Tỷ lệ xử lý — chạm là bị bán giải chấp (force sell) */
  liquidRate: number | null;
  type: string | null;
  /** Phí giao dịch chiều mua/bán của tài khoản theo gói (0.00045 = 0.045%) — null khi DNSE không trả */
  buyingFeeRate: number | null;
  sellingFeeRate: number | null;
}

/** Lệnh chưa khớp/khớp trong ngày một dòng */
export interface OrderRow {
  orderNo: string;
  code: string;
  name: string | null;
  /** "buy" | "sell" | null */
  side: string | null;
  /** Trạng thái lệnh nguyên văn của broker (pendingNew/partiallyFilled…) */
  status: string | null;
  orderQty: number | null;
  orderPrice: number | null;
  filledQty: number | null;
  filledPrice: number | null;
  remainingQty: number | null;
  /** Giờ đặt HHMMSS */
  time: string | null;
  /** Lệnh gốc của sửa/hủy (cancel-replace của DNSE) */
  originalOrderNo: string | null;
  /** Mã lỗi khi lệnh bị từ chối (trường "error" của DNSE) — null với lệnh bình thường.
   * Đây là lý do duy nhất trả lời được "tại sao lệnh bị reject" */
  error?: string | null;
  /** Trạng thái chuẩn hóa — chỉ có ở /api/history (orders/open diễn giải bằng canAmend/canCancel/note) */
  statusWord?: OrderStatusWord;
  /** Các trường diễn giải lệnh mở — chỉ có ở /api/orders/open */
  marketPrice?: number | null;
  distancePct?: number | null;
  fillPct?: number | null;
  openMinutes?: number | null;
  note?: string;
  /** Sửa/hủy được ngay lúc này không — false trong phiên khớp định kỳ HOSE/HNX, kèm lý do ở amendNote */
  canAmend?: boolean;
  canCancel?: boolean;
  amendNote?: string | null;
}

/** GET /api/orders/open, GET /api/orders/filled */
export interface OrderListResult {
  orders: OrderRow[];
  truncated: boolean;
  /** Tổng hợp khớp theo mã+chiều — chỉ có ở /api/orders/filled */
  summary?: unknown;
}

/** Khớp ngày trước một dòng */
export interface FillRow {
  orderNo: string;
  fillNo: string | null;
  code: string;
  name: string | null;
  side: string | null;
  orderType: string | null;
  orderQty: number | null;
  orderPrice: number | null;
  filledQty: number | null;
  filledPrice: number | null;
  /** Giờ khớp HHMMSS */
  time: string | null;
  originalOrderNo: string | null;
  exchange: string | null;
}

/** GET /api/orders/filled?date=YYYYMMDD (ngày không phải hôm nay) */
export interface FillsOnResult {
  date: string;
  /** Giá trị khớp (đồng) */
  totals: { buyAmount: number | null; sellAmount: number | null; amount: number | null };
  orders: FillRow[];
  truncated: boolean;
  /** Tổng hợp theo mã+chiều: avgPrice bình quân, mua/bán ròng toàn phiên */
  summary?: unknown;
}

/** Trạng thái lệnh chung */
export type OrderStatusWord = 'open' | 'partial' | 'filled' | 'rejected' | 'canceled' | 'replaced' | 'notFound' | 'unknown'
  /** Lệnh STOP đã kích hoạt — DNSE đã sinh lệnh thường (NORMAL) */
  | 'activated'
  /** Lệnh STOP kích hoạt thất bại — điều kiện xảy ra nhưng không tạo/gửi được lệnh thường */
  | 'failed'
  /** Lệnh STOP hết hạn GTD mà chưa kích hoạt */
  | 'expired';

/** Một lệnh STOP có điều kiện trong ngày — GET /api/orders/stop */
export interface StopOrderRow {
  orderNo: string;
  code: string;
  name: string | null;
  /** "buy" | "sell" | null — chiều của lệnh thường sẽ sinh khi kích hoạt */
  side: string | null;
  /** Trạng thái nguyên văn của DNSE: new, activated, cancelled, cancelledByRightsEvent, rejected, failed, expired */
  status: string | null;
  /** Chuẩn hóa trạng thái STOP (open = đang chờ kích hoạt) */
  statusWord: OrderStatusWord;
  orderQty: number | null;
  orderPrice: number | null;
  /** Giá kích hoạt điều kiện (đồng) */
  stopPrice: number | null;
  /** "<=" hoặc ">=" — chiều so sánh giữa giá thị trường và stopPrice */
  conditionOperator: string | null;
  /** Thời điểm hết hiệu lực GTD (ISO 8601) */
  durationDateTime: string | null;
  /** Mã lỗi khi DNSE từ chối tạo lệnh STOP */
  error?: string | null;
  /** Giờ đặt HHMMSS */
  time: string | null;
  /** Diễn giải trạng thái + điều kiện kích hoạt bằng tiếng Việt */
  note: string;
  /** Hủy được ngay lúc này không — DNSE chỉ hủy lệnh STOP đang chờ kích hoạt (new) */
  canCancel: boolean;
}

/** GET /api/orders/stop: sổ lệnh STOP có điều kiện trong ngày */
export interface StopOrderListResult {
  orders: StopOrderRow[];
  truncated: boolean;
}

/** GET /api/orders/{orderNo}?code= */
export interface OrderStatusResult {
  orderNo: string;
  code: string;
  /** Chiều lệnh gốc — sửa lệnh mua cần kiểm sức mua, sửa lệnh bán thì không */
  side?: 'buy' | 'sell' | null;
  status: OrderStatusWord;
  /** Trạng thái nguyên văn của DNSE */
  brokerStatus?: string | null;
  orderQty: number | null;
  filledQty: number | null;
  remainingQty: number | null;
  /** Giá khớp trung bình khi có khối lượng khớp */
  filledPrice: number | null;
  /** Giá đặt của lệnh (lệnh LO) — sửa lệnh chỉ đổi qty vẫn cần giá này để kiểm biên/sức mua */
  price?: number | null;
  /** Giờ đặt HHMMSS theo giờ VN — diễn giải tuổi lệnh chờ khớp */
  time?: string | null;
  /** Mã lỗi khi lệnh bị từ chối — lý do duy nhất trả lời "tại sao bị reject" */
  error?: string | null;
  /** "stop" khi là lệnh STOP có điều kiện (orderCategory=STOP) — vắng mặt là lệnh thường */
  category?: 'stop';
  /** Lệnh STOP: giá kích hoạt điều kiện (đồng) */
  stopPrice?: number | null;
  /** Lệnh STOP: "<=" hoặc ">=" — chiều so sánh giữa giá thị trường và stopPrice */
  conditionOperator?: string | null;
  /** Lệnh STOP: thời điểm hết hiệu lực GTD (ISO 8601) */
  durationDateTime?: string | null;
  /** Lệnh STOP: diễn giải trạng thái + điều kiện kích hoạt (lệnh thường dùng note do route bổ sung) */
  note?: string;
  /** Lệnh STOP: còn hủy được không (DNSE chỉ hủy khi đang chờ kích hoạt) */
  canCancel?: boolean;
}
