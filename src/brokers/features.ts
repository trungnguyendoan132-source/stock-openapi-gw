/**
 * Bảng tính năng theo công ty chứng khoán: công ty nào làm được tính năng nào. Một bảng này quyết định
 * 501 (không có tính năng), 400 (chỉ nhận một số giá trị), và GET /api/me features.
 * Relay chuyên biệt TTCK Việt Nam: đã cắt các tính năng riêng của thị trường Hàn (theme, ngành Hàn, bán khống,
 * margin kiểu Hàn, lệnh điều kiện, lệnh đặt trước, tin tức…) vì TTCK Việt Nam/DNSE không có khái niệm tương đương qua API.
 */

import type { Ops } from './ops.ts';

/** Tên tính năng agent nhìn thấy (khớp tên lệnh trong stock_openapi_gw.py). Hợp đồng công khai — không đổi */
export const FEATURES = {
  search: 'tìm mã chứng khoán', stock: 'giá cổ phiếu', chart: 'chart nến', orderbook: 'dư lệnh (sổ giá)', profile: 'thông tin niêm yết',
  index: 'chỉ số', 'index-chart': 'chart chỉ số',
  investors: 'giao dịch khối ngoại',
  analyze: 'phân tích kỹ thuật decision-support',
  balance: 'danh mục', cash: 'số dư tiền', history: 'lịch sử lệnh',
  orders: 'tra cứu lệnh', available: 'sức mua/bán', order: 'mua·bán', amend: 'sửa·hủy lệnh',
  otp: 'xác thực OTP trading token',
} as const;

export type Feature = keyof typeof FEATURES;

/** true = được, false = không, mảng = chỉ những giá trị này */
export type FeatureSupport = boolean | readonly string[];

export type FeatureTable = Record<Feature, FeatureSupport>;

/** Tính năng → tên Ops xử lý nó (accountNumbers dùng cho GET /api/me nên không thuộc tính năng nào) */
export const FEATURE_OPS: Record<Feature, readonly (keyof Ops)[]> = {
  search: ['searchStocks'],
  stock: ['stockInfo'],
  chart: ['stockChart'],
  orderbook: ['orderbook'],
  profile: ['stockProfile'],
  index: ['indexInfo'],
  'index-chart': ['indexChart'],
  investors: ['stockInvestors'],
  analyze: ['stockChart', 'stockInfo', 'indexChart', 'indexInfo', 'balance', 'stockInvestors', 'liveSession', 'orderbook', 'loans', 'corporateActions'],
  balance: ['balance', 'loans', 'corporateActions'],
  cash: ['cash'],
  history: ['orderHistory'],
  orders: ['openOrders', 'filledOrders', 'fillsOn', 'orderStatus', 'stopOrders'],
  available: ['available', 'loanPackages'],
  order: ['beginOrder', 'validateOrder', 'auctionInfo'],
  amend: ['amendOrder'],
  otp: ['otpStatus', 'otpRequestEmail', 'otpVerify', 'otpSmartHandoff'],
};
