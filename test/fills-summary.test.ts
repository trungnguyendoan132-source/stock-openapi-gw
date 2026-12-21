/**
 * Tổng hợp khớp trong ngày: "hôm nay tôi đã giao dịch gì" phải trả lời được
 * ngay mà không tự cộng tay — gom theo mã+chiều, giá bình quân, mua/bán ròng.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { summarizeFills } from '../src/analyze/fills.ts';
import { bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline, vnOrderRow } from './helpers.ts';

const ORDERS = `/accounts/${FAKE_ACCOUNT}/orders`;

// ── Thuần hàm ────────────────────────────────────────

test('summarizeFills gom theo mã+chiều, giá bình quân gia quyền', () => {
  const s = summarizeFills([
    { code: 'HPG', side: 'buy', filledQty: 100, filledPrice: 25000 },
    { code: 'HPG', side: 'buy', filledQty: 100, filledPrice: 26000 },
    { code: 'VNM', side: 'sell', filledQty: 50, filledPrice: 70000 },
  ]);
  assert.equal(s.bySymbol.length, 2);
  const hpg = s.bySymbol.find((x) => x.code === 'HPG')!;
  assert.equal(hpg.qty, 200);
  assert.equal(hpg.fills, 2, 'hai đợt khớp gom một dòng');
  assert.equal(hpg.avgPrice, 25500, 'bình quân (100×25000+100×26000)/200');
  assert.equal(hpg.valueVnd, 5_100_000);
  assert.equal(s.totalBuyVnd, 5_100_000);
  assert.equal(s.totalSellVnd, 3_500_000);
  assert.equal(s.netBuyVnd, 1_600_000, 'mua nhiều hơn bán → dương');
  assert.match(s.note, /mua ròng/);
  assert.match(s.note, /không phải lãi\/lỗ/, 'note phải chống hiểu nhầm thành P&L');
});

test('summarizeFills: bán ròng thì net âm, rỗng thì note rõ', () => {
  const s = summarizeFills([{ code: 'VNM', side: 'sell', filledQty: 100, filledPrice: 70000 }]);
  assert.ok(s.netBuyVnd < 0);
  assert.match(s.note, /bán ròng/);
  const empty = summarizeFills([]);
  assert.equal(empty.bySymbol.length, 0);
  assert.match(empty.note, /chưa có khớp/);
});

test('summarizeFills: dòng thiếu giá vẫn đếm qty, không vỡ', () => {
  const s = summarizeFills([
    { code: 'HPG', side: 'buy', filledQty: 100, filledPrice: null },
    { code: 'HPG', side: 'buy', filledQty: null, filledPrice: 25000 },
    { code: 'HPG', side: null, filledQty: 100, filledPrice: 25000 },
  ]);
  assert.equal(s.bySymbol.length, 1);
  assert.equal(s.bySymbol[0].qty, 100);
});

// ── End-to-end ───────────────────────────────────────

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'gw-fills-'));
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

test('orders/filled hôm nay kèm summary theo mã+chiều', async () => {
  const { get, fake } = setup();
  fake.stub(ORDERS, {
    body: {
      orders: [
        vnOrderRow('1', 'HPG', { orderStatus: 'filled', fillQuantity: 100, averagePrice: 25000, side: 'NB' }),
        vnOrderRow('2', 'HPG', { orderStatus: 'filled', fillQuantity: 100, averagePrice: 26000, side: 'NB' }),
        vnOrderRow('3', 'VNM', { orderStatus: 'partiallyFilled', fillQuantity: 50, leaveQuantity: 50, averagePrice: 70000, side: 'NS' }),
      ],
    },
  });
  const body: any = await (await get('/api/orders/filled')).json();
  assert.ok(body.summary, 'summary hiện diện');
  const hpg = body.summary.bySymbol.find((x: any) => x.code === 'HPG');
  assert.equal(hpg.qty, 200);
  assert.equal(hpg.avgPrice, 25500);
  assert.equal(hpg.side, 'buy');
  const vnm = body.summary.bySymbol.find((x: any) => x.code === 'VNM');
  assert.equal(vnm.side, 'sell', 'NS → sell');
  assert.equal(vnm.qty, 50, 'khớp một phần chỉ tính phần đã khớp');
  assert.ok(body.summary.note.includes('mua ròng'));
});

test('orders/open KHÔNG có summary — chỉ tổng hợp khớp', async () => {
  const { get, fake } = setup();
  fake.stub(ORDERS, { body: { orders: [vnOrderRow('1', 'HPG', { orderStatus: 'pendingNew', fillQuantity: 0, leaveQuantity: 100 })] } });
  const body: any = await (await get('/api/orders/open')).json();
  assert.equal(body.summary, undefined);
});

test('fillsOn ngày quá khứ cũng kèm summary', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/orders/history`, {
    body: {
      orders: [
        { ...vnOrderRow('9', 'HPG', { orderStatus: 'filled' }), fills: [{ quantity: 100, price: 25000, time: '10:00:00' }] },
      ],
      buyAmount: 2_500_000, amount: 2_500_000,
    },
  });
  const r = await get('/api/orders/filled?date=20260101');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.ok(body.summary, 'fillsOn kèm summary: ' + JSON.stringify(body).slice(0, 300));
  assert.ok(Array.isArray(body.summary.bySymbol));
  assert.ok(typeof body.summary.netBuyVnd === 'number');
});
