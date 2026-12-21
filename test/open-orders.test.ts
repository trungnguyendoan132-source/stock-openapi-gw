/**
 * Diễn giải lệnh mở: lệnh chờ khớp phải trả lời được "gần giá chưa, khớp bao
 * nhiêu rồi, chờ bao lâu rồi" — cơ sở để agent quyết định giữ/sửa/hủy thay vì
 * để lệnh trôi tới cuối phiên.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { interpretOpenOrder, minutesOfDay } from '../src/analyze/openorders.ts';
import { bearer, currentConsent, dnseOnly, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline, vnOrderRow, FAKE_ACCOUNT } from './helpers.ts';

const ORDERS = `/accounts/${FAKE_ACCOUNT}/orders`;

// ── Thuần hàm ────────────────────────────────────────

const base = { orderNo: '1', code: 'HPG', status: 'pendingNew', orderQty: 100, filledQty: 0, time: '093000' };

test('minutesOfDay parse HHMMSS và HH:MM:SS', () => {
  assert.equal(minutesOfDay('093000'), 570);
  assert.equal(minutesOfDay('09:30:00'), 570);
  assert.equal(minutesOfDay('143000'), 870);
  assert.equal(minutesOfDay(null), null);
  assert.equal(minutesOfDay(''), null);
  assert.equal(minutesOfDay('99'), null);
});

test('lệnh mua thấp hơn thị trường — distance dương, chờ giá giảm', () => {
  const r = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000 }, 26000, 600);
  assert.equal(r.distancePct, 4);
  assert.equal(r.marketPrice, 26000);
  assert.match(r.note, /chờ giá giảm/);
  assert.match(r.note, /sửa giá/, 'cách xa ≥2% thì gợi ý sửa giá');
});

test('lệnh bán cao hơn thị trường — distance dương, chờ giá tăng', () => {
  const r = interpretOpenOrder({ ...base, side: 'sell', orderPrice: 26000 }, 25500, 600);
  assert.ok(Math.abs(r.distancePct! - 1.9) < 0.05, String(r.distancePct));
  assert.match(r.note, /chờ giá tăng/);
});

test('giá thị trường vượt qua giá đặt — distance âm, đang trong vùng khớp', () => {
  const r = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000 }, 24800, 600);
  assert.ok(r.distancePct! < 0);
  assert.match(r.note, /trong vùng khớp/);
});

test('khớp từng phần — fillPct và note tiến độ', () => {
  const r = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000, filledQty: 50, status: 'partiallyFilled' }, 26000, 600);
  assert.equal(r.fillPct, 50);
  assert.match(r.note, /đã khớp 50%/);
});

test('lệnh chờ lâu ≥30 phút — nhắc sửa/hủy trước hết phiên', () => {
  const r = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000 }, 25000, 660); // đặt 9:30, giờ 11:00 = 90 phút
  assert.equal(r.openMinutes, 90);
  assert.match(r.note, /1 giờ 30 phút/);
  assert.match(r.note, /hết phiên/);
  const fresh = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000 }, 25000, 620);
  assert.equal(fresh.openMinutes, 50);
  assert.match(fresh.note, /50 phút/);
  const quick = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000 }, 25000, 590);
  assert.ok(!quick.note.includes('hết phiên'), 'mới 20 phút không nhắc hết phiên');
});

test('lệnh MP không có giá — không distance, note giải thích', () => {
  const r = interpretOpenOrder({ ...base, side: 'buy', orderPrice: null }, 25000, 600);
  assert.equal(r.distancePct, null);
  assert.match(r.note, /không có giá đặt/);
});

test('không có giá thị trường (best-effort fail) vẫn có tiến độ khớp', () => {
  const r = interpretOpenOrder({ ...base, side: 'buy', orderPrice: 25000, filledQty: 30 }, null, 600);
  assert.equal(r.marketPrice, null);
  assert.equal(r.distancePct, null);
  assert.equal(r.fillPct, 30);
});

// ── End-to-end ───────────────────────────────────────

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'gw-open-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'T', mode: 'real', permissions: ['balance'] as never });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  return { fake, get: (path: string) => app.request(path, { headers }) };
}

test('orders/open enrich khoảng cách giá + tiến độ + tuổi lệnh', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/trades/latest', { body: { trades: [{ price: 25, quantity: 1000, time: '10:00:00' }] } });
  fake.stub(ORDERS, {
    body: {
      orders: [
        vnOrderRow('111', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100, price: 24000 }),
        vnOrderRow('222', 'HPG', { orderStatus: 'partiallyFilled', fillQuantity: 50, leaveQuantity: 50, price: 24000 }),
      ],
    },
  });
  const body: any = await (await get('/api/orders/open')).json();
  assert.equal(body.orders.length, 2);
  const first = body.orders.find((o: any) => o.orderNo === '111');
  assert.equal(first.marketPrice, 25000, 'giá thị trường từ pipeline: ' + JSON.stringify(first));
  assert.ok(first.distancePct > 0, 'mua 24000 khi thị trường 25000 → chờ giá giảm');
  assert.ok(typeof first.note === 'string' && first.note.length > 10);
  const second = body.orders.find((o: any) => o.orderNo === '222');
  assert.equal(second.fillPct, 50);
});

test('orders/open best-effort — giá không lấy được vẫn 200, thiếu trường giá', async () => {
  const { get, fake } = setup();
  fake.stub(ORDERS, { body: { orders: [vnOrderRow('111', 'ZZZ', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 })] } });
  const r = await get('/api/orders/open');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.orders.length, 1);
  assert.equal(body.orders[0].marketPrice ?? null, null, 'không có giá cho mã lạ thì null chứ không 5xx');
});

test('orders/filled KHÔNG enrich — diễn giải chỉ cho lệnh đang chờ', async () => {
  const { get, fake } = setup();
  fake.stub(ORDERS, { body: { orders: [vnOrderRow('333', 'HPG', { orderStatus: 'filled' })] } });
  const body: any = await (await get('/api/orders/filled')).json();
  assert.equal(body.orders[0].note, undefined);
  assert.equal(body.orders[0].distancePct, undefined);
});
