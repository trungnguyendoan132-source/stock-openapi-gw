/**
 * Kiểm kê route /api: mọi route đều có hàng trong bảng gating, mọi route (trừ /me) đều qua cổng tính năng,
 * kiểm tính năng chạy TRƯỚC kiểm quyền (501 thắng 403), preview không confirm không gửi gì.
 * Route nào thêm vào src/app.ts mà không có hàng ở đây sẽ làm test đầu tiên đỏ.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, PERMISSIONS, sha256, type Permission } from '../src/store.ts';
import { FEATURES, FEATURE_OPS, type Feature, type FeatureTable } from '../src/brokers/features.ts';
import type { Ops } from '../src/brokers/ops.ts';
import type { Broker, Brokers } from '../src/brokers/types.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps } from './helpers.ts';

interface Req {
  path: string;
  /** tên Ops phải trả lời request này */
  op: keyof Ops;
  body?: unknown;
}

interface Row {
  method: 'GET' | 'POST';
  /** pattern route như Hono đăng ký */
  route: string;
  /** null: không qua cổng tính năng (chỉ /api/me) */
  feature: Feature | null;
  /** route kiểm gì sau cổng tính năng (opOf chạy trước) và trước khi gọi op: quyền, rồi input */
  validates: string;
  /** chỉ hàng POST. order: request loại lệnh (chỉ gửi khi confirm: true, qua src/orders.ts); read: không gửi lệnh */
  kind?: 'order' | 'read';
  requests: Req[];
}

const ORDER = { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSec: 0 };
const AMEND = { orderNo: '123456', code: 'HPG', confirm: true };

/** Mỗi route /api một hàng. Route thêm vào src/app.ts mà không có hàng ở đây thì test đầu đỏ */
const TABLE: Row[] = [
  { method: 'GET', route: '/api/me', feature: null, validates: 'không gì', requests: [{ path: '/api/me', op: 'accountNumbers' }] },
  { method: 'GET', route: '/api/stocks/search', feature: 'search', validates: 'info; q', requests: [{ path: '/api/stocks/search?q=hpg', op: 'searchStocks' }] },
  { method: 'GET', route: '/api/stocks/:code', feature: 'stock', validates: 'info; mã VN', requests: [{ path: '/api/stocks/HPG', op: 'stockInfo' }] },
  { method: 'GET', route: '/api/stocks/:code/chart', feature: 'chart', validates: 'info; mã VN; period/unit theo bảng chart', requests: [{ path: '/api/stocks/HPG/chart?period=day', op: 'stockChart' }] },
  { method: 'GET', route: '/api/stocks/:code/orderbook', feature: 'orderbook', validates: 'info; mã VN', requests: [{ path: '/api/stocks/HPG/orderbook', op: 'orderbook' }] },
  { method: 'GET', route: '/api/stocks/:code/profile', feature: 'profile', validates: 'info; mã VN', requests: [{ path: '/api/stocks/HPG/profile', op: 'stockProfile' }] },
  { method: 'GET', route: '/api/stocks/:code/investors', feature: 'investors', validates: 'info; mã VN', requests: [{ path: '/api/stocks/HPG/investors', op: 'stockInvestors' }] },
  { method: 'GET', route: '/api/stocks/:code/packages', feature: 'available', validates: 'balance; mã VN', requests: [{ path: '/api/stocks/HPG/packages', op: 'loanPackages' }] },
  { method: 'GET', route: '/api/index/:code', feature: 'index', validates: 'info; mã chỉ số theo bảng index', requests: [{ path: '/api/index/VNINDEX', op: 'indexInfo' }] },
  { method: 'GET', route: '/api/analyze/stocks/:code', feature: 'analyze', validates: 'info; mã VN', requests: [{ path: '/api/analyze/stocks/HPG', op: 'stockChart' }] },
  { method: 'GET', route: '/api/analyze/market', feature: 'analyze', validates: 'info', requests: [{ path: '/api/analyze/market', op: 'indexChart' }] },
  { method: 'GET', route: '/api/analyze/portfolio', feature: 'analyze', validates: 'balance', requests: [{ path: '/api/analyze/portfolio', op: 'balance' }] },
  { method: 'GET', route: '/api/analyze/scan', feature: 'analyze', validates: 'info; codes không rỗng, tối đa 30 mã', requests: [{ path: '/api/analyze/scan?codes=HPG,VNM', op: 'stockChart' }] },
  { method: 'GET', route: '/api/analyze/size', feature: 'analyze', validates: 'info; entry/stop/risk số dương', requests: [{ path: '/api/analyze/size?entry=25500&stop=24000&risk=10000000', op: 'stockChart' }] },
  { method: 'GET', route: '/api/session', feature: 'analyze', validates: 'info', requests: [{ path: '/api/session', op: 'liveSession' }] },
  { method: 'GET', route: '/api/index/:code/chart', feature: 'index-chart', validates: 'info; mã chỉ số; period/unit theo bảng index-chart', requests: [{ path: '/api/index/VNINDEX/chart?period=day', op: 'indexChart' }] },
  { method: 'GET', route: '/api/balance', feature: 'balance', validates: 'balance', requests: [{ path: '/api/balance', op: 'balance' }] },
  { method: 'GET', route: '/api/loans', feature: 'balance', validates: 'balance', requests: [{ path: '/api/loans', op: 'loans' }] },
  { method: 'GET', route: '/api/rights', feature: 'balance', validates: 'balance', requests: [{ path: '/api/rights', op: 'corporateActions' }] },
  { method: 'GET', route: '/api/cash', feature: 'cash', validates: 'balance', requests: [{ path: '/api/cash', op: 'cash' }] },
  { method: 'GET', route: '/api/history', feature: 'history', validates: 'balance', requests: [{ path: '/api/history', op: 'orderHistory' }] },
  { method: 'GET', route: '/api/orders/open', feature: 'orders', validates: 'balance, buy hoặc sell', requests: [{ path: '/api/orders/open', op: 'openOrders' }] },
  {
    method: 'GET', route: '/api/orders/filled', feature: 'orders', validates: 'balance, buy hoặc sell; date tùy chọn (hôm nay/không có: filledOrders, ngày quá khứ: fillsOn)',
    requests: [{ path: '/api/orders/filled', op: 'filledOrders' }, { path: '/api/orders/filled?date=20200101', op: 'fillsOn' }],
  },
  { method: 'GET', route: '/api/orders/available', feature: 'available', validates: 'code, side, price đọc trước; rồi quyền theo side', requests: [{ path: '/api/orders/available?code=HPG&side=buy&price=25000', op: 'available' }] },
  { method: 'GET', route: '/api/orders/stop', feature: 'orders', validates: 'balance, buy hoặc sell', requests: [{ path: '/api/orders/stop', op: 'stopOrders' }] },
  { method: 'POST', route: '/api/orders/buy', feature: 'order', validates: 'buy; body đọc (code, qty, type)', kind: 'order', requests: [{ path: '/api/orders/buy', op: 'beginOrder', body: ORDER }] },
  { method: 'POST', route: '/api/orders/sell', feature: 'order', validates: 'sell; body đọc (code, qty, type)', kind: 'order', requests: [{ path: '/api/orders/sell', op: 'beginOrder', body: ORDER }] },
  { method: 'POST', route: '/api/orders/cancel', feature: 'amend', validates: 'buy hoặc sell; broker đọc body trong op', kind: 'order', requests: [{ path: '/api/orders/cancel', op: 'amendOrder', body: AMEND }] },
  { method: 'POST', route: '/api/orders/modify', feature: 'amend', validates: 'buy hoặc sell; broker đọc body trong op', kind: 'order', requests: [{ path: '/api/orders/modify', op: 'amendOrder', body: { ...AMEND, qty: 100, price: 25000 } }] },
  { method: 'GET', route: '/api/orders/:orderNo', feature: 'orders', validates: 'balance, buy hoặc sell', requests: [{ path: '/api/orders/123456?code=HPG', op: 'orderStatus' }] },
  { method: 'GET', route: '/api/otp', feature: 'otp', validates: 'buy hoặc sell', requests: [{ path: '/api/otp', op: 'otpStatus' }] },
  { method: 'POST', route: '/api/otp/email', feature: 'otp', validates: 'buy hoặc sell', kind: 'read', requests: [{ path: '/api/otp/email', op: 'otpRequestEmail', body: {} }] },
  { method: 'POST', route: '/api/otp/verify', feature: 'otp', validates: 'buy hoặc sell', kind: 'read', requests: [{ path: '/api/otp/verify', op: 'otpVerify', body: { otpType: 'email_otp', passcode: '123456' } }] },
  { method: 'POST', route: '/api/otp/smart', feature: 'otp', validates: 'buy hoặc sell', kind: 'read', requests: [{ path: '/api/otp/smart', op: 'otpSmartHandoff', body: {} }] },
];

const GATED = TABLE.filter((row) => row.feature !== null);

/** User đủ quyền (hoặc quyền cho sẵn) đã ghim key, nên không request nào tới DNSE trước request đang test */
function setup(change: (dnse: Broker<any>) => Broker<any>, permissions: Permission[] = [...PERMISSIONS]) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-gate-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const dnse = dnseOnly(fakeDnseDeps(fake));
  const brokers: Brokers = { dnse: change(dnse.dnse!) };
  const app = createApp({
    store, brokers, orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'a', mode: 'real', permissions });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')!, 'content-type': 'application/json' };
  const send = (method: 'GET' | 'POST', path: string, body?: unknown) =>
    app.request(path, method === 'GET' ? { headers } : { method, headers, body: JSON.stringify(body) });
  return { app, fake, send, orderLog };
}

const allOff = Object.fromEntries(Object.keys(FEATURES).map((f) => [f, false])) as FeatureTable;

test('mọi route /api đều có hàng trong bảng gating', () => {
  const { app } = setup((k) => k);
  // hai entry use('*') (thông báo, xác thực) là middleware không phải route
  const registered = new Set(
    app.routes
      .filter((r) => (r.path === '/api' || r.path.startsWith('/api/')) && !(r.method === 'ALL' && r.path === '/api/*'))
      .map((r) => `${r.method} ${r.path}`),
  );
  const rows = new Set(TABLE.map((row) => `${row.method} ${row.route}`));
  assert.equal(rows.size, TABLE.length, 'hai hàng cho cùng một route');
  assert.deepEqual([...registered].filter((r) => !rows.has(r)), [], 'đăng ký trong src/app.ts nhưng không có hàng trong bảng gating: gate bằng opOf rồi thêm hàng');
  assert.deepEqual([...rows].filter((r) => !registered.has(r)), [], 'hàng trong bảng gating cho route không đăng ký');
});

test('chỉ GET /api/me không gate, và không middleware nào trốn khỏi danh sách route', () => {
  assert.deepEqual(TABLE.filter((row) => row.feature === null).map((row) => `${row.method} ${row.route}`), ['GET /api/me']);
  const { app } = setup((k) => k);
  // test đầu bỏ qua `ALL /api/*`: đúng hai use('*') thông báo + xác thực. Cái thứ ba có thể trả lời path không có hàng
  assert.equal(app.routes.filter((r) => r.method === 'ALL' && r.path === '/api/*').length, 2, 'use(\'*\') hay all(\'*\') mới dưới /api');
  assert.deepEqual(app.routes.filter((r) => r.path === '/*' || r.path === '*').map((r) => `${r.method} ${r.path}`), [], 'route/use wildcard gốc');
});

test('mọi tính năng tắt thì mọi route /api trừ /me trả 501 NOT_SUPPORTED không gọi broker', async () => {
  const { send, fake, orderLog } = setup((k) => ({ ...k, features: allOff }));
  for (const row of GATED) {
    for (const { path, body } of row.requests) {
      const r = await send(row.method, path, body);
      const json: any = await r.json();
      assert.equal(r.status, 501, `${row.method} ${path} -> ${r.status} ${JSON.stringify(json)}`);
      const { error, ...rest } = json;
      assert.equal(typeof error, 'string', path);
      assert.deepEqual(rest, { code: 'NOT_SUPPORTED', broker: 'dnse', feature: row.feature }, path);
      assert.ok(Object.hasOwn(FEATURES, json.feature), path);
    }
  }
  assert.equal(fake.calls.length, 0, 'không request nào tới DNSE');
  assert.equal(orderLog.recent(10).length, 0);
});

test('không op nào thì mọi route trừ /me trả 501 và /me trả accounts null', async () => {
  const { send, fake, orderLog } = setup((k) => ({ ...k, ops: {} }));
  for (const row of GATED) {
    for (const { path, body } of row.requests) {
      const r = await send(row.method, path, body);
      const json: any = await r.json();
      assert.equal(r.status, 501, `${row.method} ${path} -> ${r.status} ${JSON.stringify(json)}`);
      assert.equal(json.code, 'NOT_SUPPORTED', path);
      assert.equal(json.feature, row.feature, path);
    }
  }
  const me = await send('GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(((await me.json()) as any).accounts, null);
  assert.equal(fake.calls.length, 0, 'không request nào tới DNSE');
  assert.equal(orderLog.recent(10).length, 0);
});

test('tính năng mỗi route báo sở hữu đúng op route gọi', async () => {
  for (const row of GATED) {
    const feature = row.feature!;
    assert.ok(FEATURE_OPS[feature].length > 0, `${feature} không sở hữu op nào`);
    for (const { path, body, op } of row.requests) {
      assert.ok(FEATURE_OPS[feature].includes(op), `${row.method} ${row.route}: ${op} không phải op của ${feature}`);
      // mọi tính năng bật, chỉ thiếu op của route này: route nêu đúng tính năng của nó
      const { send, fake } = setup((k) => {
        const ops: Partial<Ops<any>> = { ...k.ops };
        delete ops[op];
        return { ...k, ops };
      });
      const r = await send(row.method, path, body);
      const json: any = await r.json();
      assert.equal(r.status, 501, `${row.method} ${path} thiếu ${op} -> ${r.status} ${JSON.stringify(json)}`);
      assert.equal(json.feature, feature, path);
      assert.equal(fake.calls.length, 0, path);
    }
  }
});

test('mọi route POST đều đánh dấu order hoặc read, và không route read nào gửi lệnh', () => {
  const { app } = setup((k) => k);
  const posts = app.routes.filter((r) => r.method === 'POST' && r.path.startsWith('/api/')).map((r) => r.path).sort();
  const marked = TABLE.filter((row) => row.kind !== undefined).map((row) => row.route).sort();
  assert.deepEqual(posts, marked, 'route POST thiếu đánh dấu order/read');
  assert.deepEqual(TABLE.filter((row) => row.kind !== undefined && row.method !== 'POST').map((row) => row.route), [], 'chỉ hàng POST được đánh dấu');
  assert.deepEqual(TABLE.filter((row) => row.kind === 'read').map((row) => row.route).sort(), ['/api/otp/email', '/api/otp/smart', '/api/otp/verify'], 'chỉ các route OTP là read');
});

test('mọi route loại lệnh trả preview khi không confirm: không gửi không ghi', async () => {
  const { send, fake, orderLog } = setup((k) => k);
  // Preview kiểm sức mua/bán qua ppse: cần fixture đủ cho qty 100
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 100000, qmaxSell: 100, pp0Buy: 999000000, price: 25000 } });
  const orders = TABLE.filter((row) => row.kind === 'order');
  assert.equal(orders.length, 4, 'buy, sell, cancel, modify');
  for (const row of orders) {
    for (const { path, body } of row.requests) {
      const { confirm: _confirm, ...unconfirmed } = body as Record<string, unknown>;
      const before = fake.calls.length;
      const r = await send('POST', path, unconfirmed);
      const json: any = await r.json();
      assert.equal(r.status, 200, `${path} -> ${r.status} ${JSON.stringify(json)}`);
      assert.equal(json.preview, true, path);
      // preview được phép gọi đọc (secdef để kiểm biên giá, tra lệnh để hủy/sửa) nhưng TUYỆT ĐỐI không POST/PUT/DELETE lệnh
      const writes = fake.calls.slice(before).filter((c) => c.body.symbol !== undefined || 'price' in c.body || 'quantity' in c.body);
      assert.deepEqual(writes, [], `${path}: preview ghi lệnh`);
    }
  }
  assert.equal(orderLog.recent(10).length, 0);
});

// ── Kiểm tính năng chạy trước kiểm quyền ────────────────
// Tính năng broker không có trả 501 bất kể quyền user; tính năng có vẫn cần quyền (403)

test('mọi tính năng tắt và không quyền: mọi route trừ /me trả 501 chứ không phải 403', async () => {
  const { send, fake, orderLog } = setup((k) => ({ ...k, features: allOff }), []);
  for (const row of GATED) {
    for (const { path, body } of row.requests) {
      const r = await send(row.method, path, body);
      const json: any = await r.json();
      assert.equal(r.status, 501, `${row.method} ${path} -> ${r.status} ${JSON.stringify(json)}`);
      assert.equal(json.code, 'NOT_SUPPORTED', path);
      assert.equal(json.feature, row.feature, path);
    }
  }
  assert.equal(fake.calls.length, 0, 'không request nào tới DNSE');
  assert.equal(orderLog.recent(10).length, 0);
});

const NO_INFO = "Tài khoản này không có quyền 'info'.";
const NO_BALANCE = "Tài khoản này không có quyền 'balance'.";
const NO_BUY = "Tài khoản này không có quyền 'buy'.";
const NO_ORDER_VIEW = "Tài khoản này cần một trong các quyền 'balance', 'buy', 'sell'.";
const NO_BUY_OR_SELL = "Tài khoản này cần một trong các quyền 'buy', 'sell'.";

interface PermCase {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  feature: Feature;
  /** mọi quyền trừ quyền route kiểm */
  permissions: Permission[];
  /** 403 route trả khi thiếu quyền */
  denied: string;
}

/** Mỗi nhóm quyền một route: tính năng DNSE có nhưng user thiếu quyền thì 403 */
const PERMISSION_CASES: PermCase[] = [
  { method: 'GET', path: '/api/stocks/HPG', feature: 'stock', permissions: ['balance', 'buy', 'sell'], denied: NO_INFO },
  { method: 'GET', path: '/api/balance', feature: 'balance', permissions: ['info', 'buy', 'sell'], denied: NO_BALANCE },
  { method: 'GET', path: '/api/orders/open', feature: 'orders', permissions: ['info'], denied: NO_ORDER_VIEW },
  { method: 'GET', path: '/api/orders/stop', feature: 'orders', permissions: ['info'], denied: NO_ORDER_VIEW },
  { method: 'POST', path: '/api/orders/buy', body: ORDER, feature: 'order', permissions: ['info', 'balance', 'sell'], denied: NO_BUY },
  { method: 'POST', path: '/api/orders/cancel', body: AMEND, feature: 'amend', permissions: ['info', 'balance'], denied: NO_BUY_OR_SELL },
  { method: 'GET', path: '/api/otp', feature: 'otp', permissions: ['info', 'balance'], denied: NO_BUY_OR_SELL },
];

test('tính năng broker có mà user thiếu quyền thì đúng 403 đó, không gì tới broker', async () => {
  for (const c of PERMISSION_CASES) {
    const { send, fake, orderLog } = setup((k) => k, c.permissions);
    const r = await send(c.method, c.path, c.body);
    const json: any = await r.json();
    assert.equal(r.status, 403, `${c.method} ${c.path} -> ${r.status} ${JSON.stringify(json)}`);
    assert.deepEqual(json, { error: c.denied }, c.path);
    assert.equal(fake.calls.length, 0, c.path);
    assert.equal(orderLog.recent(10).length, 0, c.path);
  }
});

test('tính năng broker TẮT thì 501 thắng 403 kể cả khi user thiếu quyền', async () => {
  // Tắt từng tính năng một: user không quyền gì vẫn nhận 501 (không phải 403) trên route tính năng đó
  for (const c of PERMISSION_CASES) {
    const { send, fake, orderLog } = setup((k) => ({ ...k, features: { ...k.features, [c.feature]: false } }), []);
    const r = await send(c.method, c.path, c.body);
    const json: any = await r.json();
    assert.equal(r.status, 501, `${c.method} ${c.path} -> ${r.status} ${JSON.stringify(json)}`);
    assert.equal(json.feature, c.feature, c.path);
    assert.equal(fake.calls.length, 0, c.path);
    assert.equal(orderLog.recent(10).length, 0, c.path);
  }
});
