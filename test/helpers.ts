/** Server DNSE giả cho test (thay fetch). Không dùng mạng thật. */

import { DnseClient } from '../src/brokers/dnse/client.ts';
import { dnseBroker, type DnseBrokerDeps } from '../src/brokers/dnse/index.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import type { Brokers } from '../src/brokers/types.ts';

/** Danh sách broker chỉ có DNSE (brokers của createApp) */
export function dnseOnly(deps: Parameters<typeof dnseBroker>[0]): Brokers {
  return { dnse: dnseBroker(deps) };
}

/** User đã đồng ý thông báo phiên bản hiện tại của DNSE (cho test /api qua được kiểm tra đồng ý) */
export const currentConsent = () => ({ version: DNSE_NOTICE.version, at: '2026-12-21T00:00:00.000Z', broker: 'dnse' as const });

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

/** Tiểu khoản giao dịch mặc định của server giả */
export const FAKE_ACCOUNT = '0001234567';

export class FakeDnse {
  calls: Call[] = [];
  /** path (không query) → hàng đợi đáp một lần. Hết hàng thì tới stub bền rồi đáp mặc định */
  replies = new Map<string, Reply[]>();
  /** tiền tố path → đáp bền (gọi bao nhiêu lần cũng trả). Tiền tố dài nhất thắng */
  stubs = new Map<string, { status?: number; body?: unknown } | ((call: Call) => { status?: number; body?: unknown })>();

  reply(path: string, ...replies: Reply[]): void {
    this.replies.set(path, [...(this.replies.get(path) ?? []), ...replies]);
  }

  /** Đáp bền cho mọi gọi có path bắt đầu bằng prefix (ví dụ '/accounts/0001234567/orders/') */
  stub(prefix: string, bodyOrFn: unknown): void {
    this.stubs.set(prefix, bodyOrFn as never);
  }

  /** Cuộc gọi tới một endpoint (so khớp path không query, tiền tố được) */
  apiCalls(prefix = '/'): Call[] {
    return this.calls.filter((c) => new URL(c.url).pathname.startsWith(prefix));
  }

  private defaultBody(path: string): unknown {
    if (path === '/accounts') {
      return { investorId: 'tester', accounts: [{ id: FAKE_ACCOUNT, dealAccount: true, derivativeAccount: false }] };
    }
    return {};
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const call = { url, method: (init?.method ?? 'GET').toUpperCase(), headers, body };
    this.calls.push(call);
    const path = new URL(url).pathname;

    const queued = this.replies.get(path)?.shift();
    if (queued instanceof Error) throw queued;
    if (queued) {
      return new Response(JSON.stringify(queued.body ?? {}), {
        status: queued.status ?? 200,
        headers: { 'content-type': 'application/json', ...(queued.headers ?? {}) },
      });
    }
    let best: string | null = null;
    for (const prefix of this.stubs.keys()) {
      if (path.startsWith(prefix) && (best === null || prefix.length > best.length)) best = prefix;
    }
    if (best !== null) {
      const s = this.stubs.get(best)!;
      const out = typeof s === 'function' ? s(call) : s;
      return new Response(JSON.stringify(out.body ?? {}), {
        status: out.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return Response.json(this.defaultBody(path));
  };
}

/** Deps cho dnseBroker trong test: client với fetch giả, gapMs = 0 để không chờ nhịp rate-limit */
export function fakeDnseDeps(fake: FakeDnse, now: () => number = () => Date.now()): DnseBrokerDeps {
  return {
    client: new DnseClient({ rest: 'https://dnse.test', fetch: fake.fetch as typeof fetch, now, gapMs: 0 }),
    now,
  };
}

/** api_key/api_secret giả hợp lệ cho test */
export const FAKE_API_KEY = 'test-api-key-0123456789abcdef';
export const FAKE_API_SECRET = 'test-api-secret-0123456789abcdef0123456789abcdef';

/** base64url một chuỗi (giống encodeKeyPart của onboarding) */
export const b64url = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');

/** Combined key DNSE hợp lệ cho test: token.b64url(apiKey).b64url(apiSecret)[.accountNo] */
export function combinedKey(token: string, apiKey = FAKE_API_KEY, apiSecret = FAKE_API_SECRET, accountNo?: string): string {
  const parts = [token, b64url(apiKey), b64url(apiSecret)];
  if (accountNo) parts.push(accountNo);
  return parts.join('.');
}

/** Header Authorization Bearer cho combined key */
export function bearer(token: string, apiKey = FAKE_API_KEY, apiSecret = FAKE_API_SECRET, accountNo?: string): Headers {
  return new Headers({ authorization: `Bearer ${combinedKey(token, apiKey, apiSecret, accountNo)}` });
}

// ── Fixture pipeline lệnh DNSE ─────────────────────────

/** secdef đúng hình thức DNSE: giá NGHÌN đồng (server nhân 1000). ref là giá tham chiếu nghìn đồng, biên ±7% */
export function vnSecdef(ref: number, marketId = 'STO') {
  return [{ boardId: 'G1', marketId, ceilingPrice: Math.round(ref * 1.07 * 100) / 100, floorPrice: Math.round(ref * 0.93 * 100) / 100, basicPrice: ref, securityStatus: 'NO_HALT', symbolAdminStatusCode: 'NRM', symbolTradingMethodStatusCode: 'NRM', symbolTradingSanctionStatusCode: 'NRM' }];
}

/** Loan packages đúng hình thức DNSE: gói tiền mặt id 1 */
export const VN_LOAN_PACKAGES = { loanPackages: [{ id: 1, name: 'Tiền mặt trong tài khoản', initialRate: 1, type: 'cash' }] };

/** Danh sách tiểu khoản đúng hình thức DNSE (GET /accounts). count tiểu khoản deal liên tiếp từ 0001234567 */
export function vnAccounts(count = 1) {
  return Array.from({ length: count }, (_, i) => ({ id: `000123456${7 + i}`, dealAccount: true, derivativeAccount: false }));
}

/** Dòng trạng thái lệnh đúng hình thức DNSE */
export function vnOrderRow(id: string, symbol: string, over: Record<string, unknown> = {}) {
  return {
    id, symbol, side: 'NB', orderStatus: 'filled', quantity: 100, fillQuantity: 100, leaveQuantity: 0,
    price: 25000, averagePrice: 25000, createdDate: '2026-12-21T09:30:00', ...over,
  };
}

/**
 * Dựng sẵn stub cho pipeline đặt lệnh suôn sẻ: secdef, loan-packages, POST orders -> id, GET status -> filled.
 * Trả về mã lệnh giả. Ghi đè bằng reply()/stub() sau đó nếu cần.
 */
export function seedOrderPipeline(fake: FakeDnse, opts: { account?: string; orderNo?: string; symbol?: string; filled?: Record<string, unknown> } = {}): string {
  const acc = opts.account ?? FAKE_ACCOUNT;
  const orderNo = opts.orderNo ?? '123456';
  const symbol = opts.symbol ?? 'HPG';
  fake.stub(`/price/${symbol}/secdef`, { body: vnSecdef(25) });
  fake.stub(`/accounts/${acc}/loan-packages`, { body: VN_LOAN_PACKAGES });
  // ppse: sức mua rộng, sức bán đúng 100 cp của fixture positions
  fake.stub(`/accounts/${acc}/ppse`, { body: { qmaxBuy: 100000, qmaxSell: 100, pp0Buy: 999_000_000, price: 25000 } });
  fake.stub('/registration/trading-token', { body: { 'trading-token': 'tt-test-trading-token' } });
  // Tiền + vị thế: balance/cash dùng được ngay
  fake.stub(`/accounts/${acc}/balances`, { body: { stock: { totalCash: 50_000_000, availableCash: 45_000_000, receivableCash: 0, withdrawableCash: 45_000_000, totalDebt: 0 } } });
  fake.stub(`/accounts/${acc}/positions`, { body: { positions: [{ symbol, accumulateQuantity: 100, tradeQuantity: 100, openQuantity: 0, costPrice: 24000, marketPrice: 25000 }] } });
  const placed = vnOrderRow(orderNo, symbol, opts.filled);
  const post = `${FAKE_ACCOUNT}/orders`;
  // POST /accounts/{acc}/orders (đặt) và GET /accounts/{acc}/orders/{id} (trạng thái) phân biệt bằng hàm
  fake.stub(`/accounts/${acc}/orders`, (call: Call) => {
    const path = new URL(call.url).pathname;
    if (path === `/accounts/${acc}/orders` && Object.keys(call.body).length > 0) return { body: { id: orderNo } };
    if (path.endsWith('/orders')) return { body: { orders: [] } };
    return { body: placed };
  });
  void post;
  return orderNo;
}
