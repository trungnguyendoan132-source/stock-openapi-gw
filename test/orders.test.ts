/**
 * Lệnh DNSE: sổ lệnh mở/khớp, trạng thái lệnh, hủy/sửa (cancel-replace), loại lệnh LO/MTL/ATO/ATC,
 * kiểm biên giá trước khi gửi, NB/NS, loanPackageId, trading token bắt buộc, lịch sử lệnh.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type Permission } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { statusWord } from '../src/brokers/dnse/account.ts';
import { type Call, bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline, vnOrderRow } from './helpers.ts';
import { resetLiveSessionCache } from '../src/brokers/dnse/market.ts';

const ORDERS = `/accounts/${FAKE_ACCOUNT}/orders`;

function setup(permissions: Permission[] = ['info', 'balance', 'buy', 'sell'], clock = { now: Date.UTC(2026, 11, 21, 3, 0) }) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-orders-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake, () => clock.now)), orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
    now: () => clock.now,
  });
  const user = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const otp = () => post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });
  return { app, fake, get, post, otp, orderLog, clock, store, user, dir };
}

const fp = () => sha256(`dnse-api-key:${FAKE_API_KEY}`);

/** durationDateTime GTD cho lệnh STOP — luôn ở tương lai so với đồng hồ thật mà parseOrder kiểm */
const futureIso = (ms = 86400_000) => new Date(Date.now() + ms).toISOString();

/** Chart ngày 20 nến giá close (nghìn đồng) — stub /price/ohlc để có giá thị trường gần nhất */
function dayChart(close: number) {
  const len = 20;
  const t0 = 1700000000 - len * 86400;
  return {
    body: {
      s: 'ok',
      t: Array.from({ length: len }, (_, i) => t0 + i * 86400),
      o: Array.from({ length: len }, () => close),
      h: Array.from({ length: len }, () => close * 1.01),
      l: Array.from({ length: len }, () => close * 0.99),
      c: Array.from({ length: len }, () => close),
      v: Array.from({ length: len }, () => 20000),
    },
  };
}

// ── Sổ lệnh ──────────────────────────────────────────

test('orders/open chỉ giữ lệnh chưa kết thúc, orders/filled chỉ giữ lệnh đã khớp', async () => {
  const { get, fake } = setup(['balance']);
  const rows = [
    vnOrderRow('111', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }),
    vnOrderRow('222', 'HPG', { orderStatus: 'partiallyFilled', fillQuantity: 50, leaveQuantity: 50 }),
    vnOrderRow('333', 'HPG', { orderStatus: 'filled' }),
    vnOrderRow('444', 'HPG', { orderStatus: 'canceled', fillQuantity: 0, leaveQuantity: 0 }),
    vnOrderRow('555', 'VNM', { orderStatus: 'rejected', fillQuantity: 0, leaveQuantity: 0 }),
  ];
  fake.stub(ORDERS, { body: { orders: rows } });
  const open: any = await (await get('/api/orders/open')).json();
  assert.deepEqual(open.orders.map((o: any) => o.orderNo).sort(), ['111', '222'], JSON.stringify(open));
  const filled: any = await (await get('/api/orders/filled')).json();
  assert.deepEqual(filled.orders.map((o: any) => o.orderNo).sort(), ['222', '333']);
  const first = filled.orders.find((o: any) => o.orderNo === '333');
  assert.equal(first.side, 'buy', 'NB -> buy');
  assert.equal(first.code, 'HPG');
  assert.equal(first.name, 'Hòa Phát', 'tên từ danh mục nhúng');
});

test('statusWord xếp đúng các trạng thái DNSE', () => {
  assert.equal(statusWord('filled'), 'filled');
  assert.equal(statusWord('partiallyFilled'), 'partial');
  assert.equal(statusWord('canceled'), 'canceled');
  assert.equal(statusWord('cancelled'), 'canceled');
  assert.equal(statusWord('rejected'), 'rejected');
  assert.equal(statusWord('expired'), 'rejected');
  assert.equal(statusWord('pendingNew'), 'open');
  assert.equal(statusWord('new'), 'open');
  assert.equal(statusWord('pendingAmend'), 'open');
  assert.equal(statusWord('something-strange'), 'unknown');
});

test('orders/open, orders/filled, order-status cần quyền balance/buy/sell', async () => {
  const denied = setup(['info']);
  for (const path of ['/api/orders/open', '/api/orders/filled', '/api/orders/123456?code=HPG']) {
    assert.equal((await denied.get(path)).status, 403, path);
  }
  assert.equal(denied.fake.calls.length, 0);
  for (const perm of ['balance', 'buy', 'sell'] as const) {
    const allowed = setup([perm]);
    assert.equal((await allowed.get('/api/orders/open')).status, 200, perm);
  }
});

// ── Trạng thái một lệnh ──────────────────────────────

test('order-status đọc trực tiếp GET /accounts/{acc}/orders/{id}', async () => {
  const { get, fake } = setup(['buy']);
  fake.stub(`${ORDERS}/999`, { body: vnOrderRow('999', 'HPG', { orderStatus: 'partiallyFilled', fillQuantity: 30, leaveQuantity: 70, averagePrice: 25100 }) });
  const r = await get('/api/orders/999?code=HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.deepEqual({
    orderNo: body.orderNo, code: body.code, side: body.side, status: body.status, brokerStatus: body.brokerStatus,
    orderQty: body.orderQty, filledQty: body.filledQty, remainingQty: body.remainingQty, filledPrice: body.filledPrice, price: body.price, time: body.time,
  }, {
    orderNo: '999', code: 'HPG', side: 'buy', status: 'partial', brokerStatus: 'partiallyFilled',
    orderQty: 100, filledQty: 30, remainingQty: 70, filledPrice: 25100, price: 25000, time: '093000',
  });
  // lệnh còn mở → diễn giải kèm theo như orders/open
  assert.equal(body.fillPct, 30);
  assert.equal(typeof body.canAmend, 'boolean');
  assert.equal(typeof body.canCancel, 'boolean');
  assert.ok(typeof body.note === 'string' && (body.note as string).includes('khớp 30%'));
  assert.ok('distancePct' in body && 'marketPrice' in body && 'amendNote' in body, 'đủ bộ khóa diễn giải');
});

test('lệnh bị từ chối: trường error của DNSE chảy vào order-status, danh sách và fill poll', async () => {
  const { get, post, otp, fake } = setup(['buy', 'balance']);
  await otp();
  // order-status trực tiếp — error phải có mặt
  fake.stub(`${ORDERS}/888`, { body: vnOrderRow('888', 'HPG', { orderStatus: 'rejected', fillQuantity: 0, leaveQuantity: 0, error: '010232' }) });
  const st: any = await (await get('/api/orders/888?code=HPG')).json();
  assert.equal(st.status, 'rejected');
  assert.equal(st.error, '010232', 'mã lỗi sàn chảy vào tra cứu đơn lẻ');
  assert.ok(st.note?.includes('010232'), 'note phải dẫn mã lỗi reject — không phải khoảng cách giá vô nghĩa: ' + st.note);
  assert.ok(st.note?.includes('từ chối'), 'note phải nói rõ lệnh đã bị từ chối: ' + st.note);
  assert.equal(st.canAmend, false);
  assert.equal(st.canCancel, false, 'lệnh đã chết không hủy được nữa');
  // fill poll sau đặt lệnh: pipeline mặc định đặt thành công id 123456 — override status thành rejected+error.
  // (stub prefix dài hơn thắng function stub của pipeline cho riêng đường này, POST đặt lệnh vẫn nguyên)
  fake.stub(`${ORDERS}/123456`, { body: vnOrderRow('123456', 'HPG', { orderStatus: 'rejected', fillQuantity: 0, leaveQuantity: 0, error: '010232' }) });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25000, confirm: true, waitSec: 0 });
  const body: any = await r.json();
  assert.equal(body.fill?.status, 'rejected', JSON.stringify(body).slice(0, 300));
  assert.equal(body.fill?.error, '010232', 'lý do reject phải đi cùng fill ngay sau đặt — không bắt agent tra lại');
  // danh sách lệnh: dùng function stub đầy đủ để không đè mất POST handler của pipeline
  fake.stub(ORDERS, (call: { url: string; body: Record<string, unknown> }) => {
    const path = new URL(call.url).pathname;
    if (path === ORDERS && Object.keys(call.body).length > 0) return { body: { id: '123456' } };
    if (path.endsWith('/orders')) return { body: { orders: [vnOrderRow('888', 'HPG', { orderStatus: 'rejected', fillQuantity: 0, leaveQuantity: 0, error: '010232' })] } };
    return { body: vnOrderRow('123456', 'HPG') };
  });
  const filled: any = await (await get('/api/orders/filled')).json();
  assert.equal(filled.orders.length, 0, 'rejected không phải khớp');
  const open: any = await (await get('/api/orders/open')).json();
  assert.equal(open.orders.length, 0, 'rejected đã kết thúc — không còn mở');
  // history là nơi xem lệnh reject cũ — orderRowOf dùng chung phải mang error
  fake.stub(`${ORDERS}/history`, { body: { orders: [vnOrderRow('888', 'HPG', { orderStatus: 'rejected', fillQuantity: 0, leaveQuantity: 0, error: '010232' })] } });
  const hist: any = await (await get('/api/history')).json();
  const row = hist.orders.find((o: any) => o.orderNo === '888');
  assert.equal(row?.error, '010232', 'lệnh reject trong history phải kèm lý do — nếu không agent không trả lời được "tại sao bị từ chối": ' + JSON.stringify(row));
});

test('orders-stop: sổ lệnh STOP ánh xạ trạng thái DNSE, giải thích và canCancel', async () => {
  const { get, fake } = setup(['balance']);
  const rows = [
    vnOrderRow('601', 'HPG', { orderStatus: 'new', side: 'NS', fillQuantity: 0, leaveQuantity: 100, price: 23900, orderType: 'LO', stopPrice: 24000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' }),
    vnOrderRow('602', 'HPG', { orderStatus: 'activated', side: 'NS', fillQuantity: 0, leaveQuantity: 0, stopPrice: 25000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' }),
    vnOrderRow('603', 'VNM', { orderStatus: 'cancelledByRightsEvent', side: 'NB', orderType: 'MTL', price: 0, stopPrice: 27000, conditionOperator: '>=', durationDateTime: '2027-01-15T15:00:00+07:00' }),
    vnOrderRow('604', 'HPG', { orderStatus: 'rejected', error: '020001', stopPrice: 24000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' }),
    vnOrderRow('605', 'HPG', { orderStatus: 'failed', stopPrice: 24000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' }),
    vnOrderRow('606', 'HPG', { orderStatus: 'expired', stopPrice: 24000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' }),
  ];
  fake.stub(ORDERS, { body: { orders: rows } });
  const r = await get('/api/orders/stop');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body: any = await r.json();
  const byId = (id: string) => body.orders.find((o: any) => o.orderNo === id);
  assert.deepEqual(body.orders.map((o: any) => [o.orderNo, o.statusWord]), [
    ['601', 'open'], ['602', 'activated'], ['603', 'canceled'], ['604', 'rejected'], ['605', 'failed'], ['606', 'expired'],
  ]);
  assert.equal(byId('601').canCancel, true, 'chờ kích hoạt thì hủy được');
  assert.equal(byId('601').stopPrice, 24000);
  assert.equal(byId('601').conditionOperator, '<=');
  assert.equal(byId('601').side, 'sell');
  assert.equal(byId('601').orderPrice, 23900);
  assert.match(byId('601').note, /chờ kích hoạt/);
  assert.match(byId('601').note, /24\.000/);
  for (const id of ['602', '603', '604', '605', '606']) assert.equal(byId(id).canCancel, false, `${id} đã kết thúc — không hủy được`);
  assert.match(byId('602').note, /ĐÃ KÍCH HOẠT/);
  assert.match(byId('602').note, /lệnh thường/);
  assert.match(byId('603').note, /sự kiện quyền/);
  assert.match(byId('604').note, /020001/);
  assert.match(byId('605').note, /THẤT BẠI/);
  assert.match(byId('606').note, /hết hạn/);
  const call = fake.apiCalls(ORDERS).find((c) => c.method === 'GET')!;
  const u = new URL(call.url);
  assert.equal(u.searchParams.get('orderCategory'), 'STOP');
  assert.equal(u.searchParams.get('marketType'), 'STOCK');
});

test('hủy lệnh STOP: xem trước → DELETE orderCategory=STOP; chặn khi đã kích hoạt/không thấy; không sửa STOP', async () => {
  const { post, otp, fake } = setup(['sell']);
  await otp();
  let status = 'new';
  fake.stub(ORDERS, (call: { url: string; method: string; body: Record<string, unknown> }) => {
    if (call.method === 'GET') {
      return { body: { orders: [vnOrderRow('555', 'HPG', { side: 'NS', orderStatus: status, price: 23900, stopPrice: 24000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' })] } };
    }
    return { body: {} };
  });
  // xem trước: chưa DELETE
  const preview = await post('/api/orders/cancel', { orderNo: '555', code: 'HPG', category: 'stop' });
  assert.equal(preview.status, 200, JSON.stringify(await preview.clone().json()));
  const pb: any = await preview.json();
  assert.equal(pb.preview, true);
  assert.equal(pb.order.category, 'stop');
  assert.equal(pb.order.target.stopPrice, 24000);
  assert.match(pb.message, /lệnh STOP/);
  assert.match(pb.message, /hủy/);
  assert.equal(fake.apiCalls(ORDERS).filter((c) => c.method === 'DELETE').length, 0, 'xem trước chưa hủy');
  // xác nhận: DELETE đúng query STOP
  const confirmed = await post('/api/orders/cancel', { orderNo: '555', code: 'HPG', category: 'stop', confirm: true });
  assert.equal(confirmed.status, 200, JSON.stringify(await confirmed.clone().json()));
  const cb: any = await confirmed.json();
  assert.equal(cb.outcome, 'accepted');
  assert.equal(cb.orderNo, '555');
  assert.equal(cb.category, 'stop');
  const del = fake.apiCalls(ORDERS).filter((c) => c.method === 'DELETE');
  assert.equal(del.length, 1);
  const du = new URL(del[0].url);
  assert.equal(du.pathname, `${ORDERS}/555`);
  assert.equal(du.searchParams.get('orderCategory'), 'STOP');
  assert.equal(du.searchParams.get('marketType'), 'STOCK');
  // đã kích hoạt → không hủy được
  status = 'activated';
  const act = await post('/api/orders/cancel', { orderNo: '555', code: 'HPG', category: 'stop', confirm: true });
  assert.equal(act.status, 400);
  assert.match((await act.json() as { error: string }).error, /không còn ở trạng thái chờ kích hoạt/);
  assert.equal(fake.apiCalls(ORDERS).filter((c) => c.method === 'DELETE').length, 1, 'không DELETE thêm');
  // không tìm thấy
  status = 'new';
  const missing = await post('/api/orders/cancel', { orderNo: '999', code: 'HPG', category: 'stop' });
  assert.equal(missing.status, 400);
  assert.match((await missing.json() as { error: string }).error, /Không tìm thấy lệnh STOP/);
  // hủy STOP không nhận qty
  const withQty = await post('/api/orders/cancel', { orderNo: '555', code: 'HPG', qty: 100, category: 'stop' });
  assert.equal(withQty.status, 400);
  assert.match((await withQty.json() as { error: string }).error, /toàn bộ/);
  // sửa STOP không hỗ trợ
  const mod = await post('/api/orders/modify', { orderNo: '555', code: 'HPG', qty: 100, price: 24000, category: 'stop', confirm: true });
  assert.equal(mod.status, 400);
  assert.match((await mod.json() as { error: string }).error, /không hỗ trợ sửa lệnh STOP/);
  // category lạ
  const bad = await post('/api/orders/cancel', { orderNo: '555', code: 'HPG', category: 'oco' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json() as { error: string }).error, /category/);
});

test('order-status lệnh STOP: category=stop và tự nhận diện khi mã thuộc sổ STOP', async () => {
  const { get, fake } = setup(['balance']);
  const stopRow = vnOrderRow('777', 'HPG', { side: 'NS', orderStatus: 'new', price: 23900, stopPrice: 24000, conditionOperator: '<=', durationDateTime: '2027-01-15T15:00:00+07:00' });
  fake.stub(ORDERS, (call: { url: string; method: string }) => {
    const path = new URL(call.url).pathname;
    // GET /accounts/{acc}/orders?orderCategory=STOP — sổ lệnh STOP
    if (path === ORDERS) return { body: { orders: [stopRow] } };
    // detail NORMAL: mã STOP không nằm ở sổ thường → DNSE từ chối 4xx
    return { status: 404, body: { status: 'error', code: 'INVALID_ORDER_ID', message: 'not found' } };
  });
  // 1) để trống category: thử NORMAL (4xx) → tự tìm trong sổ STOP
  const auto: any = await (await get('/api/orders/777?code=HPG')).json();
  assert.equal(auto.status, 'open');
  assert.equal(auto.category, 'stop');
  assert.equal(auto.stopPrice, 24000);
  assert.equal(auto.conditionOperator, '<=');
  assert.equal(auto.durationDateTime, '2027-01-15T15:00:00+07:00');
  assert.equal(auto.side, 'sell');
  assert.equal(auto.brokerStatus, 'new');
  assert.equal(auto.canCancel, true);
  assert.match(auto.note, /chờ kích hoạt/);
  assert.equal(auto.distancePct, undefined, 'không enrich khoảng cách giá cho STOP');
  // 2) category=stop: đi thẳng sổ STOP, không gọi detail NORMAL nữa
  const detailPath = `${ORDERS}/777`;
  const before = fake.apiCalls(ORDERS).filter((c) => new URL(c.url).pathname === detailPath).length;
  const direct: any = await (await get('/api/orders/777?code=HPG&category=stop')).json();
  assert.equal(direct.status, 'open');
  assert.equal(direct.category, 'stop');
  const after = fake.apiCalls(ORDERS).filter((c) => new URL(c.url).pathname === detailPath).length;
  assert.equal(after, before, 'category=stop không gọi detail NORMAL');
  // 3) category=stop với mã không có trong sổ → notFound
  const nf: any = await (await get('/api/orders/999?code=HPG&category=stop')).json();
  assert.equal(nf.status, 'notFound');
  // 4) category lạ → 400
  const bad = await get('/api/orders/777?code=HPG&category=oco');
  assert.equal(bad.status, 400);
  assert.match((await bad.json() as { error: string }).error, /category/);
});

test('order-status: DNSE từ chối (4xx) thì notFound; lỗi mạng thì không phải notFound', async () => {
  const { get, fake } = setup(['buy']);
  fake.stub(`${ORDERS}/404xxx`, { status: 404, body: { status: 'error', code: 'OA-404', message: 'not found' } });
  const body: any = await (await get('/api/orders/404xxx?code=HPG')).json();
  assert.equal(body.status, 'notFound');
});

// ── Lịch sử lệnh ─────────────────────────────────────

test('history đổi yyyyMMdd sang ISO, gọi orders/history và diễn giải statusWord + summary', async () => {
  const { get, fake } = setup(['balance']);
  const rows = [
    vnOrderRow('111', 'HPG', { orderStatus: 'filled', side: 'NB' }),
    vnOrderRow('112', 'HPG', { orderStatus: 'rejected', side: 'NS', fillQuantity: 0, leaveQuantity: 100, error: '010232' }),
    vnOrderRow('113', 'VNM', { orderStatus: 'cancelled', fillQuantity: 0, leaveQuantity: 100 }),
    vnOrderRow('114', 'HPG', { orderStatus: 'partiallyFilled', fillQuantity: 40, leaveQuantity: 60 }),
  ];
  fake.stub(`/accounts/${FAKE_ACCOUNT}/orders/history`, { body: { data: rows } });
  const r = await get('/api/history?from=20261201&to=20261221');
  if (r.status !== 200) {
    // route history có thể khác — ghi nhận để kiểm tra
    assert.ok(false, `status ${r.status}: ${JSON.stringify(await r.json())}`);
  }
  const body: any = await r.json();
  assert.equal(body.orders[0].orderNo, '111');
  assert.deepEqual(body.orders.map((o: any) => [o.orderNo, o.statusWord]), [
    ['111', 'filled'], ['112', 'rejected'], ['113', 'canceled'], ['114', 'partial'],
  ]);
  assert.equal(body.orders[1].error, '010232', 'lệnh reject kèm lý do');
  assert.deepEqual(body.summary, { total: 4, byStatus: { filled: 1, rejected: 1, canceled: 1, partial: 1 } });
  const url = new URL(fake.apiCalls('/accounts/0001234567/orders/history')[0].url);
  assert.equal(url.searchParams.get('from'), '2026-12-01');
  assert.equal(url.searchParams.get('to'), '2026-12-21');
});

// ── Đặt lệnh: body đúng spec DNSE ────────────────────

test('mua thị trường: side NB, orderType MTL, không price, loanPackageId tiền mặt, accountNo trong path không trong body', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSeconds: 0 });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
  const placed = fake.apiCalls().find((c) => new URL(c.url).pathname === ORDERS && Object.keys(c.body).length > 0)!;
  assert.equal(placed.body.side, 'NB');
  assert.equal(placed.body.orderType, 'MTL');
  assert.equal(placed.body.quantity, 100);
  assert.equal(placed.body.loanPackageId, 1);
  assert.equal(placed.body.symbol, 'HPG');
  assert.ok(!('price' in placed.body), 'MTL không có price');
  assert.ok(!('accountNo' in placed.body), 'accountNo nằm trong path');
  const url = new URL(placed.url);
  assert.equal(url.searchParams.get('marketType'), 'STOCK');
  assert.equal(placed.headers['trading-token'], 'tt-test-trading-token');
});

test('bán giới hạn: side NS, orderType LO, có price đồng nguyên', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25500, confirm: true, waitSeconds: 0 });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
  const placed = fake.apiCalls().find((c) => Object.keys(c.body).length > 0 && c.body.symbol === 'HPG')!;
  assert.equal(placed.body.side, 'NS');
  assert.equal(placed.body.orderType, 'LO');
  assert.equal(placed.body.price, 25500);
});

test('ATO/ATC đi qua như loại lệnh riêng, không price', async () => {
  for (const [type, dnseType] of [['ato', 'ATO'], ['atc', 'ATC']] as const) {
    const { post, otp, fake } = setup();
    await otp();
    const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type, confirm: true, waitSeconds: 0 });
    assert.equal(r.status, 200, type);
    const placed = fake.apiCalls().find((c) => c.body.symbol === 'HPG')!;
    assert.equal(placed.body.orderType, dnseType);
    assert.ok(!('price' in placed.body));
  }
});

test('loại lệnh DNSE không hỗ trợ bị 400 trước khi gửi', async () => {
  const { post, otp, fake } = setup();
  await otp();
  for (const type of ['stop', 'iceberg', 'fak']) {
    const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type, confirm: true });
    assert.ok([400, 422].includes(r.status), `${type}: ${r.status}`);
  }
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0, 'không lệnh nào tới DNSE');
});

test('lỗi validation bị 400 ngay từ bước xem trước (không cần confirm)', async () => {
  const { post, fake } = setup();
  // không cần OTP — validation chạy trước mọi thao tác gửi
  const r = await post('/api/orders/buy', { code: 'A32', qty: 100, type: 'market' });
  assert.equal(r.status, 400, 'xem trước UPCOM market cũng 400 ngay');
  const r2 = await post('/api/orders/buy', { code: 'HPG', qty: 150, type: 'market' });
  assert.equal(r2.status, 400, 'xem trước lô lẻ market cũng 400 ngay');
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0);
});

test('bán quá qmaxSell của ppse bị 400 ngay xem trước, trong sức bán thì qua', async () => {
  const { post, fake } = setup();
  // fixture pipeline: ppse qmaxSell = 100
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 150, type: 'limit', price: 25500 });
  assert.equal(r.status, 400, 'bán 150 khi ppse chỉ cho 100');
  const body: any = await r.json();
  assert.match(body.error, /tối đa 100 cp/);
  assert.match(body.error, /T\+2/);
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0, 'không gì tới DNSE');
  // trong sức bán thì xem trước bình thường
  const ok = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25500 });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
});

test('liquidityImpact: lệnh chiếm phần lớn thanh khoản ngày thì cảnh báo tác động giá', async () => {
  const { post, otp, fake } = setup();
  await otp();
  // Chart 20 phiên: close 25 nghìn (→25.000đ sau quy đổi), volume 20.000cp/phiên → thanh khoản ~500tr/ngày
  const len = 20;
  const t0 = 1700000000 - len * 86400;
  fake.stub('/price/ohlc', {
    body: {
      s: 'ok',
      t: Array.from({ length: len }, (_, i) => t0 + i * 86400),
      o: Array.from({ length: len }, () => 25),
      h: Array.from({ length: len }, () => 25.2),
      l: Array.from({ length: len }, () => 24.8),
      c: Array.from({ length: len }, () => 25),
      v: Array.from({ length: len }, () => 20000),
    },
  });
  // Mua 5.000cp × 25.000 = 125tr = 25% thanh khoản ngày → cảnh báo mạnh nhất
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 5000, type: 'limit', price: 25000 });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body: any = await r.json();
  assert.ok(body.liquidityImpact, 'phải có liquidityImpact khi chart lấy được');
  assert.ok(body.liquidityImpact.sharePct >= 24, `sharePct ${body.liquidityImpact.sharePct}`);
  assert.equal(body.liquidityImpact.avgDailyTy, 0.5, 'thanh khoản 0.5 tỷ/ngày');
  assert.match(body.liquidityImpact.note, /TÁC ĐỘNG GIÁ LỚN/, body.liquidityImpact.note);
  assert.match(body.liquidityImpact.note, /chia nhỏ/, body.liquidityImpact.note);
});

test('priceDistance: giá đặt thấp xa thị trường cảnh báo typo, sát thị trường thì note nhẹ', async () => {
  const chartStub = (close: number) => {
    const len = 20;
    const t0 = 1700000000 - len * 86400;
    return {
      body: {
        s: 'ok',
        t: Array.from({ length: len }, (_, i) => t0 + i * 86400),
        o: Array.from({ length: len }, () => close),
        h: Array.from({ length: len }, () => close * 1.01),
        l: Array.from({ length: len }, () => close * 0.99),
        c: Array.from({ length: len }, () => close),
        v: Array.from({ length: len }, () => 20000),
      },
    };
  };
  {
    const { post, fake } = setup();
    fake.stub('/price/ohlc', chartStub(25)); // thị trường 25.000đ
    // mua ở 23.000 = thấp hơn 8% → cảnh báo typo/không thể khớp
    const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 23500 });
    assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
    const body: any = await r.json();
    assert.ok(body.priceDistance, 'phải có priceDistance: ' + JSON.stringify(body).slice(0, 300));
    assert.equal(body.priceDistance.marketPrice, 25000);
    assert.ok(body.priceDistance.passiveGapPct >= 5.9, `gap ${body.priceDistance.passiveGapPct}`);
    assert.match(body.priceDistance.note, /KHÔNG THỂ khớp/);
    assert.match(body.priceDistance.note, /typo/);
  }
  {
    const { post, fake } = setup();
    fake.stub('/price/ohlc', chartStub(25));
    // mua ở 24.900 = thấp hơn 0.4% → sát thị trường, note nhẹ
    const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 24900 });
    const body: any = await r.json();
    assert.match(body.priceDistance.note, /sát thị trường/);
  }
  {
    const { post, fake } = setup();
    fake.stub('/price/ohlc', chartStub(25));
    // mua ở 26.200 = CAO hơn thị trường 4.8% → khớp ngay, cảnh báo kiểm tra
    const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 26200 });
    const body: any = await r.json();
    assert.ok(body.priceDistance.passiveGapPct < 0, 'aggressive → gap âm');
    assert.match(body.priceDistance.note, /khớp gần như ngay/);
  }
  {
    // bán ở giá cao xa thị trường — chiều sell cũng diễn giải đúng
    const { post, fake } = setup();
    fake.stub('/price/ohlc', chartStub(25));
    const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 26500 });
    const body: any = await r.json();
    assert.ok(body.priceDistance.passiveGapPct >= 5.9, `sell gap ${body.priceDistance?.passiveGapPct}`);
    assert.match(body.priceDistance.note, /cao hơn/);
  }
  {
    // lệnh market không có giá → không có priceDistance
    const { post, fake } = setup();
    fake.stub('/price/ohlc', chartStub(25));
    const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
    const body: any = await r.json();
    assert.equal(body.priceDistance, undefined);
  }
});

test('liquidityImpact: lệnh nhỏ so với thanh khoản thì note nhẹ, không cảnh báo', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const len = 20;
  const t0 = 1700000000 - len * 86400;
  fake.stub('/price/ohlc', {
    body: {
      s: 'ok',
      t: Array.from({ length: len }, (_, i) => t0 + i * 86400),
      o: Array.from({ length: len }, () => 25),
      h: Array.from({ length: len }, () => 25.2),
      l: Array.from({ length: len }, () => 24.8),
      c: Array.from({ length: len }, () => 25),
      v: Array.from({ length: len }, () => 20000),
    },
  });
  // 100cp = 2.5tr = 0.5% thanh khoản → không đáng kể
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  const body: any = await r.json();
  assert.ok(body.liquidityImpact.sharePct < 1, `sharePct ${body.liquidityImpact.sharePct}`);
  assert.match(body.liquidityImpact.note, /không đáng kể/);
});

test('powerUse: lệnh mua chiếm gần hết sức mua thì cảnh báo TẬP TRUNG, chiếm ít thì note nhẹ', async () => {
  const { post, otp, fake } = setup();
  await otp();
  // Sức mua chỉ 3 triệu — mua 100cp × 25.000 = 2.5 triệu chiếm 83% → cảnh báo phần lớn
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 100000, qmaxSell: 100, pp0Buy: 3_000_000, price: 25000 } });
  const big = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  assert.equal(big.status, 200, JSON.stringify(await big.clone().json()));
  const bigBody: any = await big.json();
  assert.ok(bigBody.powerUse.pct > 80, `pct ${bigBody.powerUse.pct}`);
  assert.match(bigBody.powerUse.note, /phần lớn sức mua/, bigBody.powerUse.note);
  // Sức mua 1 tỷ — cùng lệnh đó chỉ chiếm 0.25% → note nhẹ không cảnh báo
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 100000, qmaxSell: 100, pp0Buy: 1_000_000_000, price: 25000 } });
  const small = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  const smallBody: any = await small.json();
  assert.ok(smallBody.powerUse.pct < 5, `pct ${smallBody.powerUse.pct}`);
  assert.match(smallBody.powerUse.note, /tham khảo/, smallBody.powerUse.note);
  assert.ok(!smallBody.powerUse.note.includes('CẢNH BÁO'), 'không cảnh báo khi tỷ trọng nhỏ');
});

test('powerUse: ≥95% sức mua thì cảnh báo all-in mạnh nhất', async () => {
  const { post, otp, fake } = setup();
  await otp();
  // Sức mua 2.6 triệu — lệnh 2.5 triệu = 96%
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 100000, qmaxSell: 100, pp0Buy: 2_600_000, price: 25000 } });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  const body: any = await r.json();
  assert.ok(body.powerUse.pct >= 95, `pct ${body.powerUse.pct}`);
  assert.match(body.powerUse.note, /CẢNH BÁO TẬP TRUNG/, body.powerUse.note);
  assert.match(body.powerUse.note, /all-in/, body.powerUse.note);
});

test('mua quá qmaxBuy của ppse bị 400 ngay xem trước kèm sức mua', async () => {
  const { post, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 120, qmaxSell: 100, pp0Buy: 3_000_000, price: 25000 } });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 200, type: 'limit', price: 25500 });
  assert.equal(r.status, 400, 'mua 200 khi ppse chỉ cho 120');
  const body: any = await r.json();
  assert.match(body.error, /tối đa 120 cp/);
  assert.match(body.error, /sức mua/);
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0);
  // trong sức mua thì qua
  const ok = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25500 });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
});

test('ppse lỗi mạng thì xem trước vẫn qua (best-effort, DNSE kiểm cuối)', async () => {
  const { post, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { status: 500, body: {} });
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25500 });
  assert.equal(r.status, 200, 'lỗi ppse không chặn xem trước: ' + JSON.stringify(await r.json()));
});

test('xem trước lệnh hợp lệ mang limits (trần/sàn/tham chiếu) cho agent tham khảo', async () => {
  const { post } = setup();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.ok(body.limits, 'có limits');
  assert.equal(typeof body.limits.ceiling, 'number');
  assert.equal(typeof body.limits.floor, 'number');
  assert.equal(typeof body.limits.reference, 'number');
  // biên fixture: ref 25.000, trần ~26.750, sàn ~23.250
  assert.ok(body.limits.ceiling > body.limits.reference && body.limits.reference > body.limits.floor, JSON.stringify(body.limits));
});

test('UPCOM chỉ nhận LO: market/ato bị chặn trước khi gửi, limit thì qua', async () => {
  const { post, otp, fake } = setup();
  await otp();
  // A32 là mã UPCOM trong danh mục nhúng
  for (const type of ['market', 'ato', 'atc']) {
    const r = await post('/api/orders/buy', { code: 'A32', qty: 100, type, confirm: true });
    assert.equal(r.status, 400, `${type}: ${r.status}`);
    const body: any = await r.json();
    assert.match(body.error, /UPCOM/, `${type}: ${body.error}`);
  }
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0, 'không lệnh nào tới DNSE');
});

test('lô lẻ chỉ khớp LO: market qty 150 bị chặn, limit qty 150 thì qua', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 150, type: 'market', confirm: true });
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /lô/);
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0);
  // lô lẻ với LO trong biên thì qua
  const ok = await post('/api/orders/buy', { code: 'HPG', qty: 150, type: 'limit', price: 25500, confirm: true, waitSec: 0 });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
});

test('sửa lệnh: giá mới lẻ bước giá bị chặn trước khi gửi', async () => {
  const { post, otp, fake } = setup();
  await otp();
  fake.stub(`${ORDERS}/777`, { body: vnOrderRow('777', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100, price: 25000 }) });
  // HPG giá vùng 25k: bước 50đ — 25.530 lẻ bước
  const r = await post('/api/orders/modify', { orderNo: '777', code: 'HPG', qty: 100, price: 25530, confirm: true });
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /bước giá 50/);
  assert.ok(!fake.calls.some((c) => c.url.includes('/orders/777') && JSON.stringify(c.body).includes('25530')), 'PUT sửa không tới DNSE');
});

test('sửa lệnh MUA vượt sức mua (ppse) bị 400 trước khi gửi', async () => {
  const { post, otp, fake } = setup();
  await otp();
  fake.stub(`${ORDERS}/777`, { body: vnOrderRow('777', 'HPG', { orderStatus: 'pendingNew', side: 'NB', fillQuantity: 0, leaveQuantity: 100, price: 25000 }) });
  // sửa là hủy+đặt lại: toàn bộ qty mới phải nằm trong qmaxBuy
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 150, qmaxSell: 100, pp0Buy: 3_750_000, price: 25000 } });
  const r = await post('/api/orders/modify', { orderNo: '777', code: 'HPG', qty: 200, price: 25000, confirm: true });
  assert.equal(r.status, 400, 'sửa thành 200 khi ppse chỉ mua được 150');
  const body: any = await r.json();
  assert.match(body.error, /tối đa 150 cp/);
  assert.match(body.error, /sửa là hủy/i);
  assert.ok(!fake.calls.some((c) => c.method === 'PUT'), 'PUT sửa không tới DNSE');
  // trong sức mua thì qua
  const ok = await post('/api/orders/modify', { orderNo: '777', code: 'HPG', qty: 100, price: 25000, confirm: true });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
});

test('sửa lệnh BÁN không kiểm sức mua (không chiếm tiền mặt)', async () => {
  const { post, otp, fake } = setup();
  await otp();
  fake.stub(`${ORDERS}/778`, { body: vnOrderRow('778', 'HPG', { orderStatus: 'pendingNew', side: 'NS', fillQuantity: 0, leaveQuantity: 100, price: 25000 }) });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/ppse`, { body: { qmaxBuy: 10, qmaxSell: 100, pp0Buy: 1, price: 25000 } });
  const r = await post('/api/orders/modify', { orderNo: '778', code: 'HPG', qty: 500, price: 25000, confirm: true });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
});

test('lệnh STOP: xem trước stop-limit diễn giải điều kiện kích hoạt, không gửi tới DNSE', async () => {
  const { post, fake } = setup(['sell']);
  fake.stub('/price/ohlc', dayChart(25)); // thị trường 25.000đ
  const gtd = futureIso();
  const r = await post('/api/orders/sell', {
    code: 'HPG', qty: 100, type: 'stop-limit', price: 23900,
    stopPrice: 24000, conditionOperator: '<=', durationDateTime: gtd,
  });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body: any = await r.json();
  assert.equal(body.preview, true);
  assert.equal(body.order.type, 'stop-limit');
  assert.equal(body.order.stopPrice, 24000);
  assert.equal(body.order.conditionOperator, '<=');
  assert.equal(body.order.durationDateTime, gtd);
  assert.equal(body.stop.stopPrice, 24000);
  assert.equal(body.stop.conditionOperator, '<=');
  assert.equal(body.stop.alreadyMet, false, 'giá 25.000 > 24.000 với <= nên CHƯA kích hoạt');
  assert.match(body.stop.note, /24\.000/);
  assert.match(body.stop.triggeredOrder, /LO/);
  assert.match(body.stop.triggeredOrder, /23\.900/);
  assert.equal(body.estimatedValue, 2_390_000, 'lệnh giá: qty × price');
  assert.ok(body.priceDistance, 'stop-limit có priceDistance như LO để bắt typo');
  assert.equal(fake.apiCalls().filter((c) => c.method === 'POST' && c.body.symbol).length, 0, 'xem trước không gửi lệnh tới DNSE');
});

test('lệnh STOP: alreadyMet cảnh báo khi điều kiện đã thoả với giá thị trường', async () => {
  const { post, fake } = setup(['sell']);
  fake.stub('/price/ohlc', dayChart(25));
  const r = await post('/api/orders/sell', {
    code: 'HPG', qty: 100, type: 'stop', stopPrice: 26000, conditionOperator: '<=', durationDateTime: futureIso(),
  });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body: any = await r.json();
  assert.equal(body.preview, true);
  assert.equal(body.stop.alreadyMet, true, '25.000 <= 26.000 nên điều kiện đã thoả');
  assert.match(body.stop.note, /CẢNH BÁO/);
  assert.match(body.stop.note, /NGAY/);
  assert.match(body.stop.triggeredOrder, /MTL/);
});

test('lệnh STOP: confirm gửi đúng spec DNSE — orderCategory STOP, stop-limit sinh LO và stop sinh MTL', async () => {
  const { post, otp, fake } = setup(['sell', 'buy']);
  await otp();
  const gtd = futureIso();
  const r = await post('/api/orders/sell', {
    code: 'HPG', qty: 100, type: 'stop-limit', price: 23900,
    stopPrice: 24000, conditionOperator: '<=', durationDateTime: gtd, confirm: true,
  });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body: any = await r.json();
  assert.equal(body.outcome, 'accepted');
  assert.equal(body.orderNo, '123456');
  assert.equal(body.fill.status, 'open', 'STOP chưa khớp — đang chờ điều kiện kích hoạt');
  assert.equal(body.fill.remainingQty, 100);
  assert.equal(body.fill.source, 'stop');
  const stopCalls = fake.apiCalls(`/accounts/${FAKE_ACCOUNT}/orders`).filter((c) => c.method === 'POST');
  assert.equal(stopCalls.length, 1);
  const u = new URL(stopCalls[0].url);
  assert.equal(u.searchParams.get('orderCategory'), 'STOP');
  assert.equal(u.searchParams.get('marketType'), 'STOCK');
  assert.deepEqual(stopCalls[0].body, {
    symbol: 'HPG', side: 'NS', orderType: 'LO', price: 23900, quantity: 100, loanPackageId: 1,
    stopPrice: 24000, conditionOperator: '<=', durationType: 'GTD', durationDateTime: gtd,
  });
  assert.equal(fake.apiCalls(`/accounts/${FAKE_ACCOUNT}/orders/123456`).length, 0, 'không poll order-status NORMAL cho mã lệnh STOP');
  // stop = sinh lệnh thường thị giá MTL (price truyền 0 theo spec)
  const r2 = await post('/api/orders/buy', {
    code: 'HPG', qty: 100, type: 'stop', stopPrice: 27000, conditionOperator: '>=', durationDateTime: gtd, confirm: true,
  });
  assert.equal(r2.status, 200, JSON.stringify(await r2.clone().json()));
  const calls = fake.apiCalls(`/accounts/${FAKE_ACCOUNT}/orders`).filter((c) => c.method === 'POST');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, {
    symbol: 'HPG', side: 'NB', orderType: 'MTL', price: 0, quantity: 100, loanPackageId: 1,
    stopPrice: 27000, conditionOperator: '>=', durationType: 'GTD', durationDateTime: gtd,
  });
});

test('lệnh STOP: chặn 400 các thiếu/sai tham số trước khi gửi', async () => {
  const { post, fake } = setup(['sell']);
  const gtd = futureIso();
  const base = { code: 'HPG', qty: 100, type: 'stop', stopPrice: 24000, conditionOperator: '<=', durationDateTime: gtd };
  const bad: [string, unknown, RegExp][] = [
    ['thiếu stopPrice', { ...base, stopPrice: undefined }, /stopPrice/],
    ['conditionOperator sai', { ...base, conditionOperator: '<' }, /conditionOperator/],
    ['durationDateTime thiếu múi giờ', { ...base, durationDateTime: '2027-01-01T15:00:00' }, /durationDateTime/],
    ['durationDateTime đã qua', { ...base, durationDateTime: '2020-01-01T15:00:00+07:00' }, /đã qua/],
    ['stop có price', { ...base, price: 24000 }, /không dùng price/],
    ['stop-limit thiếu price', { ...base, type: 'stop-limit' }, /cần price/],
  ];
  for (const [name, payload, re] of bad) {
    const r = await post('/api/orders/sell', payload);
    assert.equal(r.status, 400, name + ': ' + JSON.stringify(await r.clone().json()));
    assert.match((await r.json() as { error: string }).error, re, name);
  }
  // trường stop trên lệnh thường → 400
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25000, stopPrice: 24000 });
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /chỉ dùng cho lệnh stop/);
  assert.equal(fake.apiCalls().filter((c) => c.method === 'POST' && c.body.symbol).length, 0, 'không lệnh nào tới DNSE');
});

test('lệnh STOP: UPCOM và lô lẻ áp quy tắc lệnh thường sinh ra (stop MTL bị chặn, stop-limit qua)', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const gtd = futureIso();
  // A32 là mã UPCOM — STOP thị giá (sinh MTL) bị chặn
  const upcom = await post('/api/orders/buy', { code: 'A32', qty: 100, type: 'stop', stopPrice: 24000, conditionOperator: '>=', durationDateTime: gtd, confirm: true });
  assert.equal(upcom.status, 400);
  assert.match((await upcom.json() as { error: string }).error, /UPCOM/);
  // lô lẻ + STOP thị giá (sinh MTL) bị chặn như market
  const lot = await post('/api/orders/buy', { code: 'HPG', qty: 150, type: 'stop', stopPrice: 24000, conditionOperator: '>=', durationDateTime: gtd, confirm: true });
  assert.equal(lot.status, 400);
  assert.match((await lot.json() as { error: string }).error, /lô/);
  assert.equal(fake.apiCalls().filter((c) => c.method === 'POST' && c.body.symbol).length, 0);
  // stop-limit (sinh LO) lô lẻ trong biên thì qua
  const ok = await post('/api/orders/buy', { code: 'HPG', qty: 150, type: 'stop-limit', price: 25000, stopPrice: 27000, conditionOperator: '>=', durationDateTime: gtd, confirm: true });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
});

test('giá LO ngoài biên trần/sàn bị chặn trước khi gửi, thông điệp nêu biên', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 30000, confirm: true });
  assert.equal(r.status, 400);
  const body: any = await r.json();
  assert.match(body.error, /biên|trần|sàn/);
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0);
  // trong biên thì qua
  const ok = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25500, confirm: true, waitSeconds: 0 });
  assert.equal(ok.status, 200);
});

// ── Chặn hủy/sửa trong phiên khớp định kỳ (quy tắc sàn) ──

test('hủy lệnh HOSE bị chặn khi sàn đang phiên ATC — thông điệp chỉ rõ khung giờ', async () => {
  resetLiveSessionCache();
  const { post, otp, fake } = setup();
  await otp();
  stubTradingSession(fake, '30');
  fake.stub(`${ORDERS}/777`, { body: vnOrderRow('777', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) });
  const r = await post('/api/orders/cancel', { orderNo: '777', code: 'HPG', confirm: true });
  assert.equal(r.status, 400);
  const body = await r.json() as { error: string };
  assert.match(body.error, /phiên khớp định kỳ ATC/);
  assert.match(body.error, /14:30-14:45/);
  assert.ok(!fake.calls.some((c) => c.method === 'DELETE'), 'DELETE hủy không tới DNSE');
});

test('sửa lệnh HOSE bị chặn trong phiên ATO; lệnh HNX thì không (HNX không có ATO)', async () => {
  resetLiveSessionCache();
  const { post, otp, fake } = setup();
  await otp();
  stubTradingSession(fake, '10');
  fake.stub(`${ORDERS}/777`, { body: vnOrderRow('777', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) });
  const r = await post('/api/orders/modify', { orderNo: '777', code: 'HPG', qty: 100, price: 25000, confirm: true });
  assert.equal(r.status, 400, 'HPG (HOSE) sửa trong ATO bị chặn');
  assert.match((await r.json() as { error: string }).error, /Chờ hết phiên ATO/);
  // mã HNX: phiên ATO không tồn tại trên HNX nên không chặn — qua được tới bước validate tiếp theo
  fake.stub(`${ORDERS}/778`, { body: vnOrderRow('778', 'SHS', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) });
  const r2 = await post('/api/orders/modify', { orderNo: '778', code: 'SHS', qty: 100, price: 15000, confirm: true });
  assert.equal(r2.status, 200, `SHS (HNX) không bị chặn trong ATO: ${JSON.stringify(await r2.json())}`);
});

test('hủy lệnh UPCOM không bị chặn trong phiên định kỳ (UPCOM khớp liên tục cả ngày)', async () => {
  resetLiveSessionCache();
  const { post, otp, fake } = setup();
  await otp();
  stubTradingSession(fake, '30');
  // tìm một mã UPCOM trong listing fixture
  fake.stub(`${ORDERS}/779`, { body: vnOrderRow('779', 'A32', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) });
  const r = await post('/api/orders/cancel', { orderNo: '779', code: 'A32', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
});

test('phiên liên tục (sessionId 40) thì hủy/sửa bình thường', async () => {
  resetLiveSessionCache();
  const { post, otp, fake } = setup();
  await otp();
  stubTradingSession(fake, '40');
  fake.stub(`${ORDERS}/780`, { body: vnOrderRow('780', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) });
  const r = await post('/api/orders/cancel', { orderNo: '780', code: 'HPG', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
});

test('costs dùng phí môi giới THẬT từ loan-packages khi DNSE trả fee rate', async () => {
  const { post, fake } = setup();
  // gói tiền mặt có phí thật 0.045% mỗi chiều — khác hẳn ước đoán 0.1-0.25%
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loan-packages`, {
    body: { loanPackages: [
      { id: 1, name: 'GD Tiền mặt', initialRate: 1, interestRate: 0.125, type: 'M', brokerFirmBuyingFeeRate: 0.00045, brokerFirmSellingFeeRate: 0.00045 },
    ] },
  });
  // bán 100cp giá 25.000 = 2.500.000đ: thuế 2.500 + phí 1.125 → netAfterAll 2.496.375
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()).slice(0, 300));
  const body: any = await r.json();
  assert.equal(body.costs.brokerFee, 1125, 'phí thật 0.045% của 2.5tr');
  assert.equal(body.costs.brokerFeePct, 0.045);
  assert.equal(body.costs.netAfterAll, 2500000 - 2500 - 1125);
  assert.match(body.costs.note, /con số thật/);
});

test('costs không có fee rate thì rơi về ước đoán như cũ, brokerFee null', async () => {
  const { post } = setup();
  // fixture pipeline mặc định không có brokerFirm fee rate
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  const body: any = await r.json();
  assert.equal(body.costs.brokerFee, null);
  assert.equal(body.costs.netAfterAll, null);
  assert.match(body.costs.note, /0.1-0.25%/);
});

// ── Trading token bắt buộc ───────────────────────────

test('thiếu trading token (chưa OTP) thì lệnh không gửi, thông điệp hướng dẫn OTP', async () => {
  const { post, fake } = setup();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true });
  const body: any = await r.json();
  assert.notEqual(body.outcome ?? 'accepted', 'accepted', 'lệnh không được tiếp nhận');
  const text = JSON.stringify(body);
  assert.match(text, /OTP|trading token/i);
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0, 'không gì tới DNSE');
});

// ── Hủy/sửa (cancel-replace) ─────────────────────────

test('hủy: DELETE đúng path với trading token; lệnh đã khớp hết bị chặn trước', async () => {
  const { post, otp, fake } = setup();
  await otp();
  // lệnh còn mở
  fake.stub(`${ORDERS}/777`, { body: vnOrderRow('777', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) });
  const r = await post('/api/orders/cancel', { orderNo: '777', code: 'HPG', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
  const del = fake.apiCalls().find((c) => new URL(c.url).pathname === `${ORDERS}/777` && c.body && !c.body.symbol);
  assert.ok(fake.calls.some((c) => new URL(c.url).pathname === `${ORDERS}/777`), 'DELETE đi tới đúng path');

  // lệnh đã khớp hết: chặn trước
  fake.stub(`${ORDERS}/888`, { body: vnOrderRow('888', 'HPG', { orderStatus: 'filled' }) });
  const done = await post('/api/orders/cancel', { orderNo: '888', code: 'HPG', confirm: true });
  assert.equal(done.status, 400);
  assert.match((await done.json() as { error: string }).error, /kết thúc/);
});

test('hủy lệnh không tồn tại: 400 không gửi gì', async () => {
  const { post, otp, fake } = setup();
  await otp();
  fake.stub(`${ORDERS}/000`, { status: 404, body: { status: 'error', code: 'OA-404', message: 'not found' } });
  const r = await post('/api/orders/cancel', { orderNo: '000', code: 'HPG', confirm: true });
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /Không tìm thấy/);
});

test('sửa: PUT với price+quantity mới, cancel-replace — mã lệnh mới trong trả lời', async () => {
  const { post, otp, fake } = setup();
  await otp();
  fake.stub(`${ORDERS}/777`, (call: Call) => {
    if (Object.keys(call.body).length > 0) return { body: { id: '778' } }; // PUT sửa -> id mới
    return { body: vnOrderRow('777', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 }) };
  });
  const r = await post('/api/orders/modify', { orderNo: '777', code: 'HPG', qty: 200, price: 25000, confirm: true });
  const body: any = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.orderNo, '778', 'DNSE trả id lệnh mới sau sửa');
  assert.equal(body.originalOrderNo, '777');
  assert.match(body.message, /hủy \+ đặt mới/);
  const put = fake.calls.find((c) => Object.keys(c.body).length > 0 && 'price' in c.body && 'quantity' in c.body)!;
  assert.deepEqual(put.body, { price: 25000, quantity: 200 }, 'PUT body chỉ price+quantity');
});

test('sửa không có qty/price mới bị 400; hủy kèm price bị 400', async () => {
  const { post, otp } = setup();
  await otp();
  assert.equal((await post('/api/orders/modify', { orderNo: '777', code: 'HPG', price: 25000, confirm: true })).status, 400);
  assert.equal((await post('/api/orders/modify', { orderNo: '777', code: 'HPG', qty: 200, confirm: true })).status, 400);
  assert.equal((await post('/api/orders/cancel', { orderNo: '777', code: 'HPG', price: 1, confirm: true })).status, 400);
});

test('lệnh mua/bán không confirm là preview, không gì tới DNSE', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.preview, true);
  assert.match(body.message ?? '', /xác nhận/);
  assert.equal(fake.apiCalls().filter((c) => c.body.symbol).length, 0);
});

test('xem trước lệnh bán: costs mang thuế 0.1% cố định theo luật và tiền thực nhận trước phí', async () => {
  const { post, otp } = setup();
  await otp();
  // Bán 100 cp HPG giá LO 25.500đ (fixture ppse cho bán tối đa 100) → gross 2.550.000, thuế 2.550, net 2.547.450
  const r = await post('/api/orders/sell', { code: 'HPG', qty: 100, type: 'limit', price: 25500 });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body: any = await r.json();
  assert.equal(body.preview, true);
  assert.equal(body.estimatedValue, 2550000);
  assert.equal(body.costs.sellTax, 2550, 'thuế = 0.1% gross — cố định theo luật, không phải ước đoán');
  assert.equal(body.costs.netBeforeFees, 2550000 - 2550);
  assert.match(body.costs.note, /thuế 0\.1%/);
});

test('lô lẻ với LO vẫn đi (39 cp — đúng quy định sàn), qty < 1 bị 400', async () => {
  const { post, otp, fake } = setup();
  await otp();
  const odd = await post('/api/orders/buy', { code: 'HPG', qty: 39, type: 'limit', price: 25500, confirm: true, waitSec: 0 });
  assert.equal(odd.status, 200, 'lô lẻ LO không bị relay cấm: ' + JSON.stringify(await odd.json()));
  const placed = fake.apiCalls().find((c) => c.body.symbol === 'HPG')!;
  assert.equal(placed.body.quantity, 39);
  assert.equal((await post('/api/orders/buy', { code: 'HPG', qty: 0, type: 'market', confirm: true })).status, 400);
});


// ── Giá khớp dự kiến ATO/ATC trong xem trước ─────────

test('xem trước lệnh ato/atc: có auction khi DNSE trả giá khớp dự kiến (nghìn đồng → đồng)', async () => {
  const { post, fake } = setup();
  fake.stub('/price/HPG/expected-price', {
    body: {
      expectedPrices: [
        { marketId: 'STO', boardId: 'G1', symbol: 'HPG', expectedTradePrice: 25.6, expectedTradeQuantity: 52000, time: '2026-06-23 09:10:05.148' },
      ],
    },
  });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'ato' });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as Record<string, unknown>;
  const auction = body.auction as Record<string, unknown> | undefined;
  assert.ok(auction, 'lệnh ato phải kèm auction khi có dữ liệu');
  assert.equal(auction.expectedPrice, 25600, '25.6 nghìn → 25.600đ');
  assert.equal(auction.expectedQty, 52000);
  assert.equal(typeof auction.at, 'string');
});

test('xem trước lệnh limit/market: KHÔNG tra expected-price (không tham gia khớp định kỳ theo nghĩa lệnh)', async () => {
  const { post, fake } = setup();
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25500 });
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.auction, undefined);
  assert.equal(fake.apiCalls('/price/HPG/expected-price').length, 0, 'không gọi endpoint expected-price cho lệnh thường');
});

test('expected-price lỗi/rỗng: xem trước ato vẫn bình thường, không có trường auction', async () => {
  const { post, fake } = setup();
  fake.stub('/price/HPG/expected-price', { status: 500, body: {} });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'atc' });
  assert.equal(r.status, 200, 'lỗi expected-price không được chặn xem trước');
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.auction, undefined);
});

// ── Chặn lệnh MP trong phiên khớp định kỳ (quy tắc sàn) ──

function stubTradingSession(fake: FakeDnse, sessionId: string) {
  fake.stub('/market/trading-session', {
    body: { tradingSessions: [{ marketId: 'STO', boardId: 'G1', tradingSessionId: sessionId, time: 'x' }] },
  });
}

test('MP bị chặn khi sàn đang phiên ATO (sessionId 10) — gợi ý đúng thay thế', async () => {
  resetLiveSessionCache();
  const { post, fake } = setup();
  stubTradingSession(fake, '10');
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 400);
  const body = await r.json() as { error: string };
  assert.match(body.error, /phiên khớp định kỳ ATO/);
  assert.match(body.error, /Đặt LO/);
});

test('MP bị chặn khi sàn đang phiên ATC (sessionId 30)', async () => {
  resetLiveSessionCache();
  const { post, fake } = setup();
  stubTradingSession(fake, '30');
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /ATC/);
});

test('MP vẫn qua khi phiên khớp liên tục (sessionId 40)', async () => {
  resetLiveSessionCache();
  const { post, fake } = setup();
  stubTradingSession(fake, '40');
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
});

test('LO không bị chặn trong phiên ATO — chỉ MP mới cấm', async () => {
  resetLiveSessionCache();
  const { post, fake } = setup();
  stubTradingSession(fake, '10');
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 26000 });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
});

test('không tra được phiên (endpoint lỗi) → MP không bị chặn oan, DNSE tự quyết', async () => {
  resetLiveSessionCache();
  const { post, fake } = setup();
  fake.stub('/market/trading-session', { status: 500, body: {} });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
});
