/**
 * Nhật ký lệnh ở màn hình quản trị: lọc theo điều kiện (user, phía, kết quả, mã),
 * và mã lệnh dài được xuống dòng thay vì đẩy bảng
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';
import { OrderLog, parseOrderFilter, type OrderEntry } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { dnseOnly, FakeDnse, fakeDnseDeps } from './helpers.ts';

const ORIGIN = 'https://dnse-gw.example.com';
const LONG_NO = '0123456789012345678901';

function entry(over: Partial<OrderEntry>): OrderEntry {
  return {
    at: '2026-12-09T01:00:00.000Z', userId: 'u1', userName: 'Nguyễn Văn A', email: 'a@example.com', mode: 'real', broker: 'dnse', side: 'buy',
    code: 'HPG', qty: 100, type: 'market', price: null, outcome: 'accepted', orderNo: '0000001', message: '', ...over,
  };
}

/** Cũ trước: u1 Nguyễn Văn A 3 lệnh, u2 Trần Thị B 2 lệnh, một dòng cũ không có broker */
const ENTRIES: OrderEntry[] = [
  entry({ at: '2026-12-09T01:00:00.000Z', orderNo: '0000001' }),
  entry({ at: '2026-12-09T01:01:00.000Z', side: 'sell', code: 'VNM', orderNo: '0000002' }),
  entry({ at: '2026-12-09T01:02:00.000Z', side: 'sell', outcome: 'rejected', orderNo: null, message: 'không đủ sức mua' }),
  entry({ at: '2026-12-09T01:03:00.000Z', userId: 'u2', userName: 'Trần Thị B', email: 'b@example.com', side: 'buy', code: 'FPT', orderNo: LONG_NO }),
  entry({ at: '2026-12-09T01:04:00.000Z', userId: 'u2', userName: 'Trần Thị B', email: 'b@example.com', side: 'cancel', code: 'FPT', qty: 0, type: null, outcome: 'unknown', orderNo: null, originalOrderNo: LONG_NO }),
  (() => { const { broker: _b, ...old } = entry({ at: '2026-12-09T01:05:00.000Z', userId: 'u3', userName: 'user cũ', email: null, mode: 'real', orderNo: '0000006' }); return old as OrderEntry; })(),
];

function setup(entries: OrderEntry[] = ENTRIES) {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-filter-'));
  const store = new Store(join(dir, 'users.json'));
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  for (const e of entries) orderLog.append(e);
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(new FakeDnse())), orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  });
  const adminGet = (path: string) => app.request(path, { headers: { 'cf-access-jwt-assertion': 'good' } });
  return { orderLog, adminGet };
}

/** Dòng của bảng nhật ký lệnh (bỏ dòng đầu) */
const rowsOf = (html: string) => {
  const table = html.split('<h2 id="orders">')[1] ?? '';
  return [...table.matchAll(/<tr><td[ >][\s\S]*?<\/tr>/g)].map((m) => m[0]);
};
const formOf = (html: string) => /<form method="get" action="\/admin#orders"[\s\S]*?<\/form>/.exec(html)?.[0] ?? '';

// ── Lọc trong nhật ký ──────────────────────────────────

test('search: không điều kiện thì mới nhất trước tới limit, kèm tổng số', () => {
  const { orderLog } = setup();
  const all = orderLog.search({}, 100);
  assert.equal(all.total, 6);
  assert.deepEqual(all.orders.map((o) => o.at.slice(14, 16)), ['05', '04', '03', '02', '01', '00']);
  const two = orderLog.search({}, 2);
  assert.equal(two.total, 6, 'total đếm mọi khớp, không chỉ phần trả về');
  assert.deepEqual(two.orders.map((o) => o.at.slice(14, 16)), ['05', '04']);
});

test('search: từng điều kiện thu hẹp, các điều kiện kết hợp', () => {
  const { orderLog } = setup();
  const ats = (f: Parameters<OrderLog['search']>[0]) => orderLog.search(f, 100).orders.map((o) => o.at.slice(14, 16));
  assert.deepEqual(ats({ broker: 'dnse' }), ['05', '04', '03', '02', '01', '00'], 'dòng không có broker đọc là dnse');
  assert.deepEqual(ats({ userId: 'u1' }), ['02', '01', '00']);
  assert.deepEqual(ats({ side: 'sell' }), ['02', '01']);
  assert.deepEqual(ats({ outcome: 'unknown' }), ['04']);
  assert.deepEqual(ats({ code: 'FPT' }), ['04', '03']);
  assert.deepEqual(ats({ side: 'sell', outcome: 'rejected' }), ['02']);
  assert.deepEqual(ats({ userId: 'u1', outcome: 'unknown' }), []);
});

test('users: mỗi user trong nhật ký một lần, tên của dòng mới nhất (user đã xóa vẫn chọn được)', () => {
  const { orderLog } = setup([...ENTRIES, entry({ at: '2026-12-09T01:06:00.000Z', userName: 'Nguyễn Văn A2' })]);
  assert.deepEqual(orderLog.users(), [{ id: 'u1', name: 'Nguyễn Văn A2' }, { id: 'u2', name: 'Trần Thị B' }, { id: 'u3', name: 'user cũ' }]);
});

test('parseOrderFilter: đọc các điều kiện và loại giá trị không biết', () => {
  assert.deepEqual(parseOrderFilter({}), {});
  assert.deepEqual(parseOrderFilter({ broker: '', user: '', side: '', outcome: '', code: '' }), {}, 'form gửi giá trị rỗng cho "tất cả"');
  assert.deepEqual(
    parseOrderFilter({ broker: 'dnse', user: 'u2', side: 'sell', outcome: 'unknown', code: ' hpg ' }),
    { broker: 'dnse', userId: 'u2', side: 'sell', outcome: 'unknown', code: 'HPG' },
  );
  assert.deepEqual(parseOrderFilter({ broker: 'kiwoom', side: 'reserve-buy', outcome: 'ok', code: '' }), {}, 'giá trị broker/loại cũ không còn biết');
  assert.deepEqual(parseOrderFilter({ code: '<script>' }), { stockName: '<script>' }, 'không phải mã thì tìm trong tên');
  assert.deepEqual(parseOrderFilter({ code: 'vnm' }), { code: 'VNM' }, 'mã so hoa');
});

// ── Màn hình quản trị ──────────────────────────────────

test('/admin không điều kiện hiện mọi lệnh và form "tất cả" ở mọi ô', async () => {
  const { adminGet } = setup();
  const html = await (await adminGet('/admin')).text();
  assert.equal(rowsOf(html).length, 6);
  const form = formOf(html);
  assert.ok(form, 'form GET quay lại nhật ký lệnh');
  for (const name of ['user', 'side', 'outcome']) assert.match(form, new RegExp(`<select name="${name}"><option value="">tất cả</option>`), name);
  assert.ok(!form.includes('name="broker"'), 'mono-broker: không còn ô chọn CTCK');
  assert.match(form, /<input type="text" name="code" value=""/);
  assert.ok(!form.includes(' selected'), 'không gì được chọn');
  assert.match(form, /<option value="u2">Trần Thị B<\/option>/, 'user trong nhật ký');
  assert.match(form, /<option value="sell">bán<\/option>/);
  assert.match(form, /<option value="unknown">cần kiểm tra<\/option>/);
  assert.ok(!html.includes('lệnh khớp điều kiện'), 'không điều kiện thì không có dòng đếm');
  assert.ok(!html.includes('<script'), 'vẫn không script');
});

test('/admin có điều kiện chỉ hiện lệnh khớp, giữ lựa chọn trong form và nói số lượng', async () => {
  const { adminGet } = setup();
  const r = await adminGet('/admin?side=sell&outcome=rejected&broker=&user=&code=');
  assert.equal(r.status, 200);
  const html = await r.text();
  const rows = rowsOf(html);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].includes('không đủ sức mua'));
  const form = formOf(html);
  assert.match(form, /<option value="sell" selected>bán<\/option>/);
  assert.match(form, /<option value="rejected" selected>từ chối<\/option>/);
  assert.equal(form.split(' selected').length - 1, 2);
  assert.match(html, /1 lệnh khớp điều kiện[^<]*<a href="\/admin#orders">xóa điều kiện<\/a>/);

  const byUser = await (await adminGet('/admin?user=u1&code=VNM')).text();
  assert.equal(rowsOf(byUser).length, 1);
  assert.match(formOf(byUser), /<option value="u1" selected>Nguyễn Văn A<\/option>/);
  assert.match(formOf(byUser), /name="code" value="VNM"/);
});

test('/admin không gì khớp thì nói vậy và đề nghị xóa điều kiện; giá trị không phải điều kiện bị bỏ qua', async () => {
  const { adminGet } = setup();
  const none = await (await adminGet('/admin?side=modify&outcome=accepted')).text();
  assert.equal(rowsOf(none).length, 0);
  assert.ok(none.includes('Không có lệnh khớp điều kiện.'));
  assert.ok(!none.includes('Chưa có lệnh nào.'));
  assert.match(none, /<a href="\/admin#orders">xóa điều kiện<\/a>/);

  const bad = await (await adminGet('/admin?side=%3Cscript%3E&outcome=nope')).text();
  assert.equal(rowsOf(bad).length, 6, 'giá trị không biết không lọc');
  assert.ok(!bad.includes('<script>') && !bad.includes('lệnh khớp điều kiện'));
});

test('/admin có điều kiện hiện 100 mới nhất trong số khớp và nói tổng', async () => {
  const many = Array.from({ length: 130 }, (_, i) => entry({ at: new Date(Date.UTC(2026, 11, 9, 1, 0, i)).toISOString(), side: i % 2 ? 'sell' : 'buy', orderNo: String(i) }));
  const { adminGet } = setup([...many, ...Array.from({ length: 150 }, (_, i) => entry({ at: new Date(Date.UTC(2026, 11, 9, 2, 0, i)).toISOString(), side: 'buy', code: 'VNM', orderNo: `b${i}` }))]);
  const html = await (await adminGet('/admin?code=VNM')).text();
  assert.equal(rowsOf(html).length, 100);
  assert.match(html, /150 lệnh khớp điều kiện — 100 gần nhất/);
  const sells = await (await adminGet('/admin?side=sell')).text();
  assert.equal(rowsOf(sells).length, 65, 'khớp ở dòng cũ hơn 100 dòng mới nhất của nhật ký vẫn tìm thấy');
});

// ── Mã lệnh dài ────────────────────────────────────────

test('mã lệnh dài nằm trong ô xuống dòng thay vì làm bảng rộng ra, ở cột mã lệnh lẫn cột lệnh gốc', async () => {
  const { adminGet } = setup();
  const html = await (await adminGet('/admin')).text();
  assert.ok(html.includes(`<td class="no">${LONG_NO}</td>`), 'ô mã lệnh');
  assert.ok(html.includes(`<td class="kind">lệnh gốc ${LONG_NO}</td>`), 'mã lệnh bị hủy');
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  assert.match(css, /td\.no,td\.kind\{[^}]*max-width:\d+ch[^}]*overflow-wrap:anywhere/, 'hẹp và ngắt ở mọi nơi');

  const user = await (await adminGet('/admin/users/u2/orders')).text();
  assert.ok(user.includes(`<td class="no">${LONG_NO}</td>`), 'trang một user cũng vậy');
});
