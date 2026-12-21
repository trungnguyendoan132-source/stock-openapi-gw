/**
 * Tên mã: relay học tên từ response đi ngang và tra thêm trong danh mục niêm yết nhúng,
 * ghi tên vào nhật ký lệnh và hiển thị ở màn hình quản trị
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';
import { OrderLog, parseOrderFilter, type OrderEntry } from '../src/audit.ts';
import { StockNames } from '../src/stock-names.ts';
import { sha256, Store } from '../src/store.ts';
import { searchListing } from '../src/brokers/dnse/listing.ts';
import { bearer, currentConsent, dnseOnly, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'kgw-names-'));

// ── Học ────────────────────────────────────────────────

test('learnFrom nhặt mọi mã có tên trong response dù sâu cỡ nào, trả response nguyên vẹn', () => {
  const names = new StockNames();
  const answer = {
    code: 'HPG', name: 'Tập đoàn Hòa Phát', price: 25500,
    holdings: [{ code: 'VNM', name: ' Vinamilk ', qty: 100 }, { code: 'FUEVFVND', name: 'ETF Diamond', qty: 200 }],
    nested: { rows: [{ code: 'FPT', name: 'FPT Corp' }] },
  };
  assert.equal(names.learnFrom(answer), answer, 'trả cùng object');
  assert.equal(names.get('HPG'), 'Tập đoàn Hòa Phát');
  assert.equal(names.get('VNM'), 'Vinamilk', 'trim');
  assert.equal(names.get('FUEVFVND'), 'ETF Diamond', 'mã dài');
  assert.equal(names.get('FPT'), 'FPT Corp');
  assert.equal(names.get('XXXXX'), undefined);
});

test('learnFrom bỏ qua cái không phải mã CK hoặc không có tên dùng được', () => {
  const names = new StockNames();
  names.learnFrom([
    { code: '12', name: 'quá ngắn' },
    { code: '123456', name: 'thuần số (mã lệnh?)' },
    { code: 'HPG', name: '' },
    { code: 'VNM', name: null },
    { code: 35720, name: 'số' },
    { code: 'FPT', name: 'x'.repeat(81) },
    { code: 'VCB', stockName: 'không phải trường name' },
    null, 'text', 7,
  ]);
  for (const code of ['12', '123456', 'HPG', 'VNM', 'FPT', 'VCB']) assert.equal(names.get(code), searchListing(code)?.name, code);
});

test('tên mới của cùng mã thay tên cũ trong bản đồ học', () => {
  const names = new StockNames();
  names.learnFrom({ code: 'HPG', name: 'Hòa Phát' });
  names.learnFrom({ code: 'HPG', name: 'Tập đoàn Hòa Phát' });
  assert.equal(names.get('HPG'), 'Tập đoàn Hòa Phát');
});

test('mã có trong danh mục nhúng thì get ra tên dù chưa học lần nào', () => {
  const names = new StockNames();
  assert.equal(names.get('HPG'), searchListing('HPG')?.name);
  assert.notEqual(names.get('HPG'), undefined);
});

// ── File ───────────────────────────────────────────────

test('tên giữ trong file và đọc lại được; chỉ ghi file khi học được cái mới', () => {
  const file = join(tmp(), 'stock-names.json');
  const names = new StockNames(file);
  assert.ok(!existsSync(file), 'chưa có gì để ghi');
  names.learnFrom({ code: '12', name: 'không phải mã' });
  assert.ok(!existsSync(file), 'không học được gì thì không ghi');
  names.learnFrom({ code: 'HPG', name: 'Tên học được' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { HPG: 'Tên học được' });

  writeFileSync(file, JSON.stringify({ HPG: 'Tên học được', VNM: 'Tên sửa tay' }));
  names.learnFrom({ code: 'HPG', name: 'Tên học được' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).VNM, 'Tên sửa tay', 'tên y hệt không ghi lại file');

  const again = new StockNames(file);
  assert.equal(again.get('HPG'), 'Tên học được', 'bản đồ học thắng danh mục nhúng');
  assert.equal(again.get('VNM'), 'Tên sửa tay');
});

test('file không đọc được thì bắt đầu rỗng thay vì dừng server', () => {
  const file = join(tmp(), 'stock-names.json');
  writeFileSync(file, '{ not json');
  const names = new StockNames(file);
  names.learnFrom({ code: 'HPG', name: 'Tên học được' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { HPG: 'Tên học được' });

  writeFileSync(file, JSON.stringify(['HPG', { VNM: 7 }]));
  assert.equal(new StockNames(file).get('HPG'), searchListing('HPG')?.name, 'file hình thức khác cũng vậy — rơi về danh mục nhúng');
});

// ── Server: học từ tra cứu, ghi vào nhật ký lệnh ───────

function setup() {
  const dir = tmp();
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const stockNames = new StockNames(join(dir, 'stock-names.json'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog, stockNames,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions: ['info', 'balance', 'buy', 'sell'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const adminGet = (path: string) => app.request(path, { headers: { 'cf-access-jwt-assertion': 'good' } });
  return { fake, orderLog, stockNames, user, token, get, post, adminGet };
}

test('lệnh đặt xong ghi tên mã (danh mục nhúng) vào nhật ký', async () => {
  const { fake, orderLog, post } = setup();
  seedOrderPipeline(fake);
  // Xác thực OTP trước để có trading token
  await post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(await r.json()));
  const entry = orderLog.recent(1)[0];
  assert.equal(entry.name, searchListing('HPG')?.name);
  });

test('tra cứu giá không hỏi thêm gì của broker để lấy tên', async () => {
  const { fake, get } = setup();
  fake.stub('/price/HPG/latest', { body: { price: 25.5, volume: 1000, time: '10:00:00' } });
  fake.stub('/price/HPG/secdef', { body: [{ boardId: 'G1', marketId: 'STO', basicPrice: 25, ceilingPrice: 26.75, floorPrice: 23.25 }] });
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 200);
  // DNSE market data không có endpoint tên riêng — tên lấy từ danh mục nhúng, không gọi thêm
  const paths = fake.apiCalls().map((c) => new URL(c.url).pathname);
  assert.ok(paths.every((p) => p.startsWith('/price/') || p === '/accounts'), JSON.stringify(paths));
});

// ── Màn hình quản trị ──────────────────────────────────

function line(over: Partial<OrderEntry>): OrderEntry {
  return {
    at: '2026-12-09T01:00:00.000Z', userId: 'u1', userName: 'Nguyễn Văn A', email: null, mode: 'real', broker: 'dnse', side: 'buy',
    code: 'HPG', qty: 100, type: 'market', price: null, outcome: 'accepted', orderNo: '1', message: '', ...over,
  };
}
const rowsOf = (html: string) => [...(html.split('<h2 id="orders">')[1] ?? html).matchAll(/<tr><td[ >][\s\S]*?<\/tr>/g)].map((m) => m[0]);

test('nhật ký lệnh hiện tên dưới mã: tên ghi trong dòng, không thì tên server biết (danh mục nhúng)', async () => {
  const { orderLog, stockNames, adminGet } = setup();
  orderLog.append(line({ at: '2026-12-09T01:00:00.000Z', code: 'HPG', name: 'Tên ghi trong dòng' }));
  orderLog.append(line({ at: '2026-12-09T01:01:00.000Z', code: 'HPG' }));
  orderLog.append(line({ at: '2026-12-09T01:02:00.000Z', code: 'ZZZZZ' }));
  orderLog.append(line({ at: '2026-12-09T01:03:00.000Z', code: 'HPG', name: '<b>tên cũ</b>' }));
  stockNames.learnFrom({ code: 'HPG', name: 'Tên học sau' });

  const html = await (await adminGet('/admin')).text();
  const rows = rowsOf(html);
  assert.ok(rows[3].includes('<td class="stock">HPG<br><span class="muted">Tên ghi trong dòng</span></td>'), 'tên ghi cùng lệnh thắng: ' + rows[3]);
  assert.ok(rows[2].includes('Tên học sau'), 'dòng cũ không tên lấy tên server biết (học được): ' + rows[2]);
  assert.ok(rows[1].includes('<td class="stock">ZZZZZ</td>'), 'không tên: chỉ mã');
  assert.ok(rows[0].includes('&lt;b&gt;tên cũ&lt;/b&gt;') && !rows[0].includes('<b>tên cũ'), 'escape');

  const user = await (await adminGet('/admin/users/u1/orders')).text();
  assert.ok(user.includes('Tên học sau'), 'trang một user cũng vậy');
});

test('ô mã trong bộ lọc tìm được cả theo một phần tên', async () => {
  const { orderLog, stockNames, adminGet } = setup();
  orderLog.append(line({ at: '2026-12-09T01:00:00.000Z', code: 'HPG', name: 'Tập đoàn Hòa Phát' }));
  orderLog.append(line({ at: '2026-12-09T01:01:00.000Z', code: 'VNM' }));
  stockNames.learnFrom({ code: 'VNM', name: 'Vinamilk' });

  assert.deepEqual(parseOrderFilter({ code: 'hòa phát' }), { stockName: 'hòa phát' });
  assert.deepEqual(parseOrderFilter({ code: 'HPG' }), { code: 'HPG' }, 'mã có trong danh mục niêm yết đọc là mã');
  assert.deepEqual(parseOrderFilter({ code: 'hpg' }), { code: 'HPG' }, 'không phân biệt hoa thường');
  assert.deepEqual(parseOrderFilter({ code: 'x'.repeat(41) }), {}, 'quá dài');

  const hp = await (await adminGet(`/admin?code=${encodeURIComponent('hòa phát')}`)).text();
  assert.equal(rowsOf(hp).length, 1);
  assert.ok(rowsOf(hp)[0].includes('HPG'));

  const vnm = await (await adminGet(`/admin?code=${encodeURIComponent('vina')}`)).text();
  assert.equal(rowsOf(vnm).length, 1, 'tên server học sau, không phân biệt hoa thường');
  assert.ok(rowsOf(vnm)[0].includes('VNM'));
});
