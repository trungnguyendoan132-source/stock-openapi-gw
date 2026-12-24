/**
 * Bảng tính năng công ty chứng khoán: một handler /api cho một tính năng. Tham số đầu là OpCtx,
 * còn lại là giá trị đã đọc độc lập với công ty chứng khoán. Giá trị có hình thức riêng theo công ty
 * (mã chỉ số, mã lệnh) truyền nguyên văn và công ty chứng khoán tự đọc.
 * Hình thức kết quả theo hợp đồng src/brokers/results.ts: cùng một hình thức, giá trị công ty không có thì null.
 * Relay chuyên biệt TTCK Việt Nam: chỉ còn các tính năng DNSE/TTCK VN có thật.
 */

import type { AmendAction, AvailableQuery, ChartQuery, OrderInput, Query } from '../input.ts';
import type { PreparedOrder } from '../orders.ts';
import type {
  AvailableResult, BalanceResult, LoansResult, CorporateActionsResult, LoanPackageInfo, FillsOnResult, IndexChartResult, IndexInfoResult, OrderbookResult, OrderListResult, OrderStatusResult,
  SearchStocksResult, StockChartResult, StockInfoResult, StockProfileResult, StopOrderListResult,
} from './results.ts';
import type { OpCtx } from './types.ts';

type Side = 'buy' | 'sell';

/**
 * Trạng thái phía công ty chứng khoán trong lúc gửi một lệnh. begin gọi trước khi gửi.
 * beginOrder và fill không gửi gì (gửi chỉ send một lần). fill và close được phép ném lỗi:
 * mã chung (src/orders.ts) giữ nguyên câu trả lời đã tiếp nhận và bỏ qua.
 */
export interface OrderSession {
  /** Gửi đúng một lần. Từ chối/thất bại thì ném (không gửi lại) */
  send(): Promise<{ orderNo: string | null; message: string }>;
  /** Kiểm tra khớp sau khi tiếp nhận (chỉ đọc). Ném thì fill là { status: 'unknown', error } */
  fill(orderNo: string | null, arrivedAt: number): Promise<unknown>;
  /** Ném hay trả promise reject đều không đổi được câu trả lời */
  close(): void;
}

/** Trạng thái trading token OTP của user */
export interface OtpStatusResult {
  /** Còn trading token hợp lệ không */
  valid: boolean;
  /** Hết hạn lúc nào (ISO 8601). Không có token thì null */
  expiresAt: string | null;
}

/**
 * beginOrder, fill của session, dựng PreparedOrder (amendOrder) không gửi gì.
 * Xem trước/chống trùng/ghi log/gửi đúng một lần là của src/orders.ts (placeOrder, runPrepared),
 * còn gửi hay không (confirm) là route đọc trực tiếp từ body request chứ không phải việc của công ty chứng khoán.
 * fill và close được phép ném và mã chung chịu được.
 */
export interface Ops<C = unknown> {
  accountNumbers: (ctx: OpCtx<C>) => Promise<string[]>;
  stockInfo: (ctx: OpCtx<C>, code: string) => Promise<StockInfoResult>;
  /** q: route đã đọc theo từ vựng chart public API (và đã kiểm giá trị có trong bảng của công ty đó) */
  stockChart: (ctx: OpCtx<C>, code: string, q: ChartQuery) => Promise<StockChartResult>;
  orderbook: (ctx: OpCtx<C>, code: string) => Promise<OrderbookResult>;
  stockProfile: (ctx: OpCtx<C>, code: string) => Promise<StockProfileResult>;
  searchStocks: (ctx: OpCtx<C>, q: string) => Promise<SearchStocksResult>;
  stockInvestors: (ctx: OpCtx<C>, code: string, q: Query, today: string) => Promise<unknown>;
  /** code: mã chỉ số nguyên văn */
  indexInfo: (ctx: OpCtx<C>, code: string) => Promise<IndexInfoResult>;
  /** code: mã chỉ số nguyên văn, q: chart query route đã đọc (như stockChart) */
  indexChart: (ctx: OpCtx<C>, code: string, q: ChartQuery) => Promise<IndexChartResult>;
  balance: (ctx: OpCtx<C>) => Promise<BalanceResult>;
  /** Khoản vay margin kèm cảnh báo đáo hạn/quá hạn */
  loans: (ctx: OpCtx<C>) => Promise<LoansResult>;
  corporateActions: (ctx: OpCtx<C>) => Promise<CorporateActionsResult>;
  cash: (ctx: OpCtx<C>) => Promise<unknown>;
  /** Lịch sử lệnh theo khoảng ngày (mọi trạng thái, kể cả chưa khớp) */
  orderHistory: (ctx: OpCtx<C>, q: Query, today: string) => Promise<unknown>;
  openOrders: (ctx: OpCtx<C>) => Promise<OrderListResult>;
  filledOrders: (ctx: OpCtx<C>) => Promise<OrderListResult>;
  fillsOn: (ctx: OpCtx<C>, date: string) => Promise<FillsOnResult>;
  /** Sổ lệnh STOP có điều kiện trong ngày (chờ kích hoạt/đã kích hoạt/hủy/thất bại/hết hạn) */
  stopOrders: (ctx: OpCtx<C>) => Promise<StopOrderListResult>;
  /** orderNo: mã lệnh nguyên văn, code: mã chứng khoán nguyên văn (đọc mã lệnh trước).
   * category: 'stop' = lệnh STOP có điều kiện; 'normal' = chỉ lệnh thường; undefined = lệnh thường, không thấy thì thử sổ STOP */
  orderStatus: (ctx: OpCtx<C>, orderNo: string, code: string, category?: 'normal' | 'stop') => Promise<OrderStatusResult>;
  available: (ctx: OpCtx<C>, q: AvailableQuery) => Promise<AvailableResult>;
  /**
   * Gói vay của một mã trên tiểu khoản (tùy chọn, best-effort): tỷ lệ ký quỹ/lãi vay/ngưỡng
   * call margin/force sell + phí giao dịch thật của tài khoản. Mã chỉ có gói tiền mặt
   * (initialRate = 1) là không được margin. null khi không lấy được.
   */
  loanPackages?: (ctx: OpCtx<C>, code: string) => Promise<LoanPackageInfo[] | null>;
  /** Session mua/bán của công ty. Xem trước/chống trùng/ghi log/gửi một lần là placeOrder của src/orders.ts */
  beginOrder: (ctx: OpCtx<C>, side: Side, order: OrderInput) => Promise<OrderSession>;
  /**
   * Kiểm tra lệnh sớm ở bước xem trước (tùy chọn). Ném InputError khi vi phạm rõ ràng (sàn/bước giá/biên).
   * Trả biên trần/sàn/tham chiếu hôm nay khi đọc được (đồng) — đưa vào câu trả lời xem trước cho agent tham khảo.
   * Lỗi mạng khi tra biên KHÔNG được ném: trả null phần biên, lệnh vẫn xem trước được (confirm sẽ kiểm lại).
   */
  validateOrder?: (ctx: OpCtx<C>, side: Side, order: OrderInput) => Promise<{ ceiling: number | null; floor: number | null; reference: number | null; ppBuy?: number | null; qmaxBuy?: number | null; avgDailyValue?: number | null; lastClose?: number | null; buyingFeeRate?: number | null; sellingFeeRate?: number | null; restrictions?: string[] } | null>;
  /**
   * Trạng thái phiên THẬT từ sàn (tùy chọn, best-effort): sessionId của bảng lô chẵn + hôm nay có phải ngày giao dịch.
   * null khi không lấy được — caller rơi về logic phiên theo giờ. Không được ném lỗi mạng.
   */
  liveSession?: (ctx: OpCtx<C>) => Promise<{ sessionId: string | null; isWorkingDay: boolean | null } | null>;
  /**
   * Giá khớp dự kiến phiên định kỳ ATO/ATC (tùy chọn, best-effort): chỉ gọi khi xem trước lệnh ato/atc.
   * null khi không lấy được hoặc mã không có chuỗi dự kiến. Không được ném lỗi mạng.
   */
  auctionInfo?: (ctx: OpCtx<C>, code: string) => Promise<{ expectedPrice: number | null; expectedQty: number | null; at: string | null } | null>;
  /** body: body request nguyên văn. Đọc rồi chỉ trả mô tả (gửi là runPrepared của src/orders.ts) */
  amendOrder: (ctx: OpCtx<C>, action: AmendAction, body: unknown) => PreparedOrder | Promise<PreparedOrder>;
  /** Trading token còn hạn không */
  otpStatus: (ctx: OpCtx<C>) => Promise<OtpStatusResult>;
  /** Bắn email OTP về địa chỉ đã đăng ký (tài khoản đăng ký phương thức email_otp) */
  otpRequestEmail: (ctx: OpCtx<C>) => Promise<{ sent: true; message: string }>;
  /** Xác thực passcode -> trading token 8 giờ. body: { otpType: 'email_otp'|'smart_otp', passcode } */
  otpVerify: (ctx: OpCtx<C>, body: unknown) => Promise<{ valid: true; expiresAt: string; message: string }>;
  /** Smart OTP handoff: long-poll chờ user duyệt trong app EntradeX, không cần gõ mã */
  otpSmartHandoff: (ctx: OpCtx<C>) => Promise<{ valid: true; expiresAt: string; message: string }>;
}
