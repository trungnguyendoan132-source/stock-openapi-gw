/**
 * /api/balance: vị thế + tiền — trọng tâm là awaitingQty (cổ chờ về T+2 không bán được)
 * và warnings giải thích cho user mới.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type Deps } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FakeDnse, fakeDnseDeps, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-balance-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Balance', mode: 'real', permissions: ['info', 'balance'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const headers = bearer(token);
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/balances`, { body: { totalCash: 10_000_000, availableCash: 8_000_000 } });
  return { get, fake };
}


// ── awaitingQty: cổ chờ về T+2 ───────────────────────

test('cổ chờ về T+2: awaitingQty = qty − sellableQty và cảnh báo giải thích', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, { body: { positions: [
    { symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 600, costPrice: 24000, marketPrice: 25000 },
    { symbol: 'VNM', accumulateQuantity: 100, tradeQuantity: 100, costPrice: 60000, marketPrice: 61000 },
  ] } });
  const res = await get('/api/balance');
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  const hpg = body.holdings.find((h: any) => h.code === 'HPG');
  assert.equal(hpg.awaitingQty, 400);
  assert.equal(hpg.sellableQty, 600);
  const vnm = body.holdings.find((h: any) => h.code === 'VNM');
  assert.equal(vnm.awaitingQty, 0, 'đã về đủ thì awaiting = 0');
  const warn = body.warnings.find((w: string) => w.includes('HPG'));
  assert.ok(warn, 'phải có cảnh báo cổ chờ về');
  assert.match(warn, /400 cổ chờ về/);
  assert.match(warn, /T\+2/);
  assert.match(warn, /không phải lỗi/);
  assert.equal(body.warnings.filter((w: string) => w.includes('VNM')).length, 0, 'mã về đủ không cảnh báo');
});

test('không có cổ chờ về: warnings rỗng', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, { body: { positions: [
    { symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000 },
  ] } });
  const body = await (await get('/api/balance')).json() as any;
  assert.deepEqual(body.warnings, []);
});

test('thiếu tradeQuantity: awaitingQty null — không bịa số', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, { body: { positions: [
    { symbol: 'HPG', accumulateQuantity: 1000, costPrice: 24000, marketPrice: 25000 },
  ] } });
  const body = await (await get('/api/balance')).json() as any;
  assert.equal(body.holdings[0].awaitingQty, null);
  assert.deepEqual(body.warnings, []);
});

test('breakEvenPrice từ broker được surface — giá hòa vốn đã gồm phí', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, { body: { positions: [
    { symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000, breakEvenPrice: 24180 },
  ] } });
  const body = await (await get('/api/balance')).json() as any;
  assert.equal(body.holdings[0].breakEvenPrice, 24180, 'giá hòa vốn do broker tính — bán trên 24.180đ mới thật lãi');
});

test('thiếu breakEvenPrice: null không bịa', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, { body: { positions: [
    { symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000 },
  ] } });
  const body = await (await get('/api/balance')).json() as any;
  assert.equal(body.holdings[0].breakEvenPrice, null);
});

test('cash: cổ tức chờ về + lãi tiền gửi + tiền bán chờ về được surface', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/balances`, { body: {
    stock: {
      totalCash: 316338724, availableCash: 300000000, cashDividendReceiving: 11100000,
      depositInterest: 71570, receivableCash: 5200000, orderSecured: 7903713, totalDebt: 9491548,
      withdrawableCash: 312369318,
    },
  } });
  const res = await get('/api/cash');
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.dividendReceiving, 11100000);
  assert.equal(body.depositInterest, 71570);
  assert.equal(body.blocked, 7903713, 'tiền phong tỏa cho lệnh treo');
});
