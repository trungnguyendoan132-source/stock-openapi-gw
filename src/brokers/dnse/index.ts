/**
 * Broker DNSE: hình thức key, vân tay, chứng minh key và bảng nối /api tới các hàm DNSE.
 * DNSE chỉ có tiền thật (không mô phỏng retail). Tính năng bật: tìm mã, giá, chart OHLC, dư lệnh,
 * hồ sơ mã, chỉ số VN, khối ngoại; số dư, tiền, sổ lệnh, sức mua; mua/bán (LO/MP/ATO/ATC + STOP có điều kiện), sửa/hủy;
 * OTP trading token. Không có: lệnh đặt trước, tin tức, theme/ngành (khác thị trường Hàn).
 * Lệnh OCO (chốt lời + cắt lỗ kết hợp) chỉ cho phái sinh — ngoài phạm vi relay cổ phiếu cơ sở này.
 * Giao dịch margin phái sinh không nằm trong phạm vi relay này — chỉ cổ phiếu cơ sở.
 */

import { AuthError } from '../../auth.ts';
import { vnCompactDate } from '../../input.ts';
import { sha256 } from '../../store.ts';
import { FEATURES, type Feature, type FeatureTable } from '../features.ts';
import type { Broker, OpCtx } from '../types.ts';
import { available, balance, filledOrders, fillsOn, loans, corporateActions, openOrders, orderHistory, orderStatus, cash, loanPackages, stopOrders } from './account.ts';
import type { DnseClient } from './client.ts';
import {
  indexChart, indexInfo, orderbook, parseIndexCode, searchStocks, stockChart, stockInfo, stockInvestors, stockProfile, type MarketCtx,
  liveSession,
  auctionInfo,
} from './market.ts';
import { ACCOUNT_NO, decodeKeyPart, DNSE_KEY_FORMAT_MESSAGE, dnseOnboarding } from './onboarding.ts';
import { amendOrder, beginOrder, makeLoanPackageLister, makeLoanPackagePicker, validateDnseOrder, type DnseFillTiming, type LoanCacheEntry } from './orders.ts';

export { DNSE_KEY_FORMAT_MESSAGE } from './onboarding.ts';

export interface DnseCreds {
  apiKey: string;
  apiSecret: string;
  /** Tiểu khoản chọn sẵn trong combined key; null = tự chọn nếu chỉ có một */
  accountNo: string | null;
}

export interface DnseBrokerDeps {
  client: DnseClient;
  now?: () => number;
  fillCheckWaitsMs?: number[];
  fillWaitTiming?: Partial<Omit<DnseFillTiming, 'waitsMs'>>;
}

/** Sau khi tiếp nhận: kiểm tra khớp lúc ~0.4s, 1.2s, 3s (waitSec = 0) */
const FILL_CHECK_WAITS_MS = [400, 800, 1800];
const FILL_WAIT_TIMING = { secondMs: 1000, pollMs: 2000, budgetMs: 40_000 };

/**
 * Tính năng DNSE. chart/index-chart: nến phút 1/3/5/15/30/60, ngày, tuần — DNSE không có tick/tháng/năm.
 * order: limit (LO), market (MP), ato, atc, stop (STOP thị giá có điều kiện), stop-limit (STOP giới hạn có điều kiện).
 * investors = khối ngoại (TTCK VN không công bố tự doanh theo phiên).
 */
const DNSE_FEATURES: FeatureTable = {
  ...(Object.fromEntries((Object.keys(FEATURES) as Feature[]).map((f) => [f, false])) as Record<Feature, false>),
  search: true,
  stock: true,
  chart: ['minute:1', 'minute:3', 'minute:5', 'minute:15', 'minute:30', 'minute:60', 'day', 'week'],
  orderbook: true,
  profile: true,
  index: true,
  'index-chart': ['minute:1', 'minute:3', 'minute:5', 'minute:15', 'minute:30', 'minute:60', 'day', 'week'],
  investors: true,
  analyze: true,
  balance: true,
  cash: true,
  orders: true,
  available: true,
  order: ['limit', 'market', 'ato', 'atc', 'stop', 'stop-limit'],
  amend: true,
  history: true,
  otp: true,
};

export function dnseBroker(deps: DnseBrokerDeps): Broker<DnseCreds> {
  const { client } = deps;
  const now = deps.now ?? Date.now;
  const fillTiming: DnseFillTiming = { waitsMs: deps.fillCheckWaitsMs ?? FILL_CHECK_WAITS_MS, ...FILL_WAIT_TIMING, ...deps.fillWaitTiming };
  const loanCache = new Map<string, LoanCacheEntry>();
  const m = (ctx: OpCtx<DnseCreds>): MarketCtx => ({ client, user: ctx.user, creds: ctx.creds });
  return {
    id: 'dnse',
    name: 'DNSE',
    shortName: 'DNSE',
    modes: ['real'],
    parseCreds: (parts) => {
      const apiKey = decodeKeyPart(parts[0]);
      const apiSecret = decodeKeyPart(parts[1]);
      const accountNo = parts[2] ?? null;
      if ((parts.length !== 2 && parts.length !== 3) || apiKey === null || apiSecret === null || (accountNo !== null && !ACCOUNT_NO.test(accountNo))) {
        throw new AuthError(400, DNSE_KEY_FORMAT_MESSAGE);
      }
      return { apiKey, apiSecret, accountNo };
    },
    fingerprint: (creds) => sha256(`dnse-api-key:${creds.apiKey}`),
    prove: async (user, creds) => {
      // Chứng minh key bằng một cuộc gọi thật nhẹ nhất: danh sách tiểu khoản
      await client.accounts(user.id, creds);
    },
    dropUser: (userId) => {
      client.dropUser(userId);
      for (const key of [...loanCache.keys()]) if (key.startsWith(`${userId}\n`)) loanCache.delete(key);
    },
    features: DNSE_FEATURES,
    ops: {
      accountNumbers: async ({ user, creds }) => (await client.accounts(user.id, creds)).map((a) => a.accountNo),
      stockInfo: (ctx, code) => stockInfo(m(ctx), code),
      stockChart: (ctx, code, q) => stockChart(m(ctx), code, q),
      orderbook: (ctx, code) => orderbook(m(ctx), code),
      stockProfile: (ctx, code) => stockProfile(m(ctx), code),
      searchStocks: (ctx, q) => Promise.resolve(searchStocks(m(ctx), q)),
      stockInvestors: (ctx, code, q, today) => stockInvestors(m(ctx), code, q, today),
      indexInfo: (ctx, code) => indexInfo(m(ctx), parseIndexCode(code)),
      indexChart: (ctx, code, q) => indexChart(m(ctx), parseIndexCode(code), q),
      balance: (ctx) => balance(m(ctx)),
      loans: (ctx) => loans(m(ctx)),
      corporateActions: (ctx) => corporateActions(m(ctx)),
      cash: (ctx) => cash(m(ctx)),
      openOrders: (ctx) => openOrders(m(ctx)),
      filledOrders: (ctx) => filledOrders(m(ctx)),
      fillsOn: (ctx, date) => fillsOn(m(ctx), date),
      stopOrders: (ctx) => stopOrders(m(ctx)),
      orderStatus: (ctx, orderNo, code, category) => orderStatus(m(ctx), orderNo, code, category),
      orderHistory: (ctx, q) => orderHistory(m(ctx), q, vnCompactDate(now())),
      otpStatus: async (ctx) => {
        const t = client.tradingToken(ctx.user.id, ctx.creds);
        return { valid: t !== null, expiresAt: t !== null ? new Date(t.expiresAt).toISOString() : null };
      },
      otpRequestEmail: async (ctx) => {
        await client.sendEmailOtp(ctx.user.id, ctx.creds);
        return { sent: true as const, message: 'DNSE đã gửi mã OTP về email đăng ký của tài khoản. Hỏi user lấy mã 6 số rồi gọi otp verify với otpType email_otp.' };
      },
      otpVerify: async (ctx, body) => {
        const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        const otpType = b.otpType === 'smart_otp' ? 'smart_otp' : b.otpType === 'email_otp' ? 'email_otp' : null;
        if (otpType === null) throw new AuthError(400, "otpType phải là 'email_otp' hoặc 'smart_otp' (phương thức tài khoản đăng ký với DNSE).");
        const passcode = typeof b.passcode === 'string' ? b.passcode.trim() : '';
        if (!/^\d{6,8}$/.test(passcode)) throw new AuthError(400, 'passcode là mã OTP 6 số (email) hoặc mã Smart OTP trong app EntradeX.');
        const { expiresAt } = await client.verifyOtp(ctx.user.id, ctx.creds, otpType, passcode);
        return { valid: true as const, expiresAt: new Date(expiresAt).toISOString(), message: 'Trading token đã sẵn sàng, hiệu lực khoảng 8 giờ. Giờ có thể đặt/sửa/hủy lệnh.' };
      },
      otpSmartHandoff: async (ctx) => {
        const { expiresAt } = await client.verifySmartOtpHandoff(ctx.user.id, ctx.creds);
        return { valid: true as const, expiresAt: new Date(expiresAt).toISOString(), message: 'User đã duyệt trong app EntradeX. Trading token sẵn sàng, hiệu lực khoảng 8 giờ.' };
      },
      available: (ctx, q) => available(m(ctx), q, makeLoanPackagePicker(m(ctx), loanCache)),
      loanPackages: async (ctx, code) => {
        try {
          const acc = await client.accountNo(ctx.user.id, ctx.creds);
          return await loanPackages(m(ctx), acc, code);
        } catch {
          return null; // best-effort — mã lạ/tiểu khoản lỗi thì null thay vì 5xx
        }
      },
      beginOrder: (ctx, side, order) => beginOrder(m(ctx), side, order, fillTiming, makeLoanPackagePicker(m(ctx), loanCache)),
      validateOrder: (ctx, side, order) => validateDnseOrder(m(ctx), side, order, makeLoanPackagePicker(m(ctx), loanCache), makeLoanPackageLister(m(ctx), loanCache)),
      liveSession: (ctx) => liveSession(m(ctx)),
      auctionInfo: (ctx, code) => auctionInfo(m(ctx), code),
      amendOrder: (ctx, action, body) => amendOrder(m(ctx), action, body, makeLoanPackagePicker(m(ctx), loanCache)),
    },
    ...dnseOnboarding(client),
  };
}
