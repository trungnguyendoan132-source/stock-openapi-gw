/**
 * /api/rights: sự kiện quyền — giá trị cốt lõi là cảnh báo quyền mua phát hành thêm
 * chưa thực hiện (bỏ quên = mất tiền thật) và giải thích cổ phiếu/tiền chờ về.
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
  const dir = mkdtempSync(join(tmpdir(), 'kgw-rights-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Rights', mode: 'real', permissions: ['info', 'balance'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const headers = bearer(token);
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  fake.stub('/accounts', { body: vnAccounts() });
  return { get, fake };
}

function caBody(data: Record<string, unknown[]>) {
  return { body: { accountNo: '0001', data } };
}

test('tiểu khoản không có sự kiện quyền: events rỗng, note rõ ràng', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({}));
  const res = await get('/api/rights');
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.events.length, 0);
  assert.equal(body.pendingCount, 0);
  assert.match(body.note, /không có sự kiện quyền/);
});

test('quyền mua pending chưa đăng ký hết: cảnh báo mất giá trị — rủi ro tiền thật', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    rightsOffering: [{
      id: 623428, symbol: 'OIL', caStatus: 'pending', recordDate: '2026-04-29', processDate: '2026-05-14',
      holdingQuantity: 5137, ratio: '3/1', rightPrice: 11000, rightsQuantity: 1712, registeredQuantity: 170,
    }],
  }));
  const body = await (await get('/api/rights')).json() as any;
  assert.equal(body.events.length, 1);
  const e = body.events[0];
  assert.equal(e.type, 'rightsOffering');
  assert.equal(e.typeLabel, 'quyền mua phát hành thêm');
  assert.equal(e.rightPrice, 11000);
  assert.equal(e.rightsQuantity, 1712);
  assert.equal(e.registeredQuantity, 170);
  const warn = body.warnings.find((w: string) => w.includes('QUYỀN MUA'));
  assert.ok(warn, 'phải có cảnh báo quyền mua');
  assert.match(warn, /1542 quyền chưa đăng ký/); // 1712 - 170
  assert.match(warn, /MẤT GIÁ TRỊ/);
  assert.match(warn, /11\.000đ\/cổ/);
});

test('quyền mua đã đăng ký HẾT: không cảnh báo hành động', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    rightsOffering: [{
      id: 1, symbol: 'OIL', caStatus: 'pending', recordDate: '2026-04-29', processDate: '2026-05-14',
      holdingQuantity: 100, ratio: '1/1', rightPrice: 10000, rightsQuantity: 100, registeredQuantity: 100,
    }],
  }));
  const body = await (await get('/api/rights')).json() as any;
  assert.equal(body.warnings.filter((w: string) => w.includes('MẤT GIÁ TRỊ')).length, 0);
});

test('cổ tức tiền pending: cảnh báo thông tin tiền sắp về, giá trị đồng nguyên không nhân 1000', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    cashDividend: [{
      id: 617210, symbol: 'MSB', caStatus: 'pending', recordDate: '2026-04-24', processDate: '2026-05-13',
      holdingQuantity: 600, dividendValue: 500, grossAmount: 300000, taxAmount: 15000, netAmount: 285000,
    }],
  }));
  const body = await (await get('/api/rights')).json() as any;
  const e = body.events[0];
  assert.equal(e.dividendPerShare, 500);
  assert.equal(e.netAmount, 285000);
  const warn = body.warnings[0];
  assert.match(warn, /cổ tức tiền chờ về/);
  assert.match(warn, /285\.000đ/);
  assert.match(warn, /2026-05-13/);
});

test('cổ tức cổ phiếu pending: giải thích số lượng chờ về', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    stockDividend: [{
      id: 618949, symbol: 'OIL', caStatus: 'pending', recordDate: '2026-04-29', processDate: '2026-05-14',
      holdingQuantity: 3211, ratio: '5/3', receivedQuantity: 1926,
    }],
  }));
  const body = await (await get('/api/rights')).json() as any;
  assert.match(body.warnings[0], /cổ tức cổ phiếu chờ về/);
  assert.match(body.warnings[0], /1926 cổ/);
  assert.match(body.warnings[0], /chờ về xong mới bán được/);
});

test('sự kiện completed: không cảnh báo — đã xong', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    cashDividend: [{
      id: 1, symbol: 'MSB', caStatus: 'completed', recordDate: '2025-04-24', processDate: '2025-05-13',
      holdingQuantity: 600, dividendValue: 500, grossAmount: 300000, taxAmount: 15000, netAmount: 285000,
    }],
  }));
  const body = await (await get('/api/rights')).json() as any;
  assert.equal(body.events.length, 1);
  assert.equal(body.warnings.length, 0);
  assert.equal(body.pendingCount, 0);
});

test('sắp xếp: pending trước completed, gần nhất trước trong cùng trạng thái', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    cashDividend: [
      { id: 1, symbol: 'AAA', caStatus: 'completed', recordDate: null, processDate: '2026-01-01', holdingQuantity: 1, dividendValue: 1, grossAmount: 1, taxAmount: 0, netAmount: 1 },
      { id: 2, symbol: 'BBB', caStatus: 'pending', recordDate: null, processDate: '2026-06-01', holdingQuantity: 1, dividendValue: 1, grossAmount: 1, taxAmount: 0, netAmount: 1 },
    ],
  }));
  const body = await (await get('/api/rights')).json() as any;
  assert.equal(body.events[0].symbol, 'BBB');
  assert.equal(body.events[1].symbol, 'AAA');
});

test('gộp nhiều loại quyền trong một response và đếm pending đúng', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, caBody({
    cashDividend: [{ id: 1, symbol: 'MSB', caStatus: 'pending', recordDate: null, processDate: null, holdingQuantity: 1, dividendValue: 1, grossAmount: 1, taxAmount: 0, netAmount: 1 }],
    stockBonus: [{ id: 2, symbol: 'HPG', caStatus: 'completed', recordDate: null, processDate: null, holdingQuantity: 1, ratio: '10/1', receivedQuantity: 1 }],
  }));
  const body = await (await get('/api/rights')).json() as any;
  assert.equal(body.events.length, 2);
  assert.equal(body.pendingCount, 1);
  assert.match(body.note, /2 sự kiện quyền/);
});

test('user không có quyền balance: 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-rights-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog: new OrderLog(join(dir, 'orders.jsonl')),
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'NoPerm', mode: 'real', permissions: ['info'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const res = await app.fetch(new Request(`${ORIGIN}/api/rights`, { headers: bearer(store.issueToken(u.id)!) }));
  assert.equal(res.status, 403);
});
