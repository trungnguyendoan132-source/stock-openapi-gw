/**
 * GET /api/stocks/:code/packages: gói vay của mã trên tiểu khoản —
 * marginable, tỷ lệ vay/lãi/ngưỡng call margin, phí giao dịch thật của tài khoản.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps } from './helpers.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'gw-pkg-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'Tester', mode: 'real', permissions: ['info', 'balance'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  return { get, fake };
}

const MARGIN_PACKAGES = {
  loanPackages: [
    { id: 1775, name: 'GD Tiền mặt', initialRate: 1, interestRate: 0.125, liquidRate: 0.3, maintenanceRate: 0.4, type: 'M', brokerFirmBuyingFeeRate: 0, brokerFirmSellingFeeRate: 0 },
    { id: 1769, name: 'RocketX', initialRate: 0.5, interestRate: 0.125, liquidRate: 0.3, maintenanceRate: 0.4, type: 'M', brokerFirmBuyingFeeRate: 0.00045, brokerFirmSellingFeeRate: 0.00045 },
  ],
};

test('mã marginable: marginable=true, diễn giải đủ tỷ lệ vay/lãi/fee theo phần trăm', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loan-packages`, { body: MARGIN_PACKAGES });
  const r = await get('/api/stocks/HPG/packages');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.marginable, true);
  assert.equal(body.cashPackageId, 1775, 'gói tiền mặt được nhận diện');
  const rocket = body.packages.find((p: any) => p.id === 1769);
  assert.equal(rocket.marginLoanPct, 50, 'initialRate 0.5 = vay 50%');
  assert.equal(rocket.interestRatePctYear, 12.5);
  assert.equal(rocket.maintenanceRatePct, 40);
  assert.equal(rocket.liquidRatePct, 30);
  assert.equal(rocket.buyingFeePct, 0.045, 'phí thật 0.00045 = 0.045%');
  assert.match(body.notes.join(' '), /ĐƯỢC margin/);
});

test('mã chỉ có gói tiền mặt: marginable=false, cảnh báo không vay được', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loan-packages`, { body: { loanPackages: [{ id: 1, name: 'Tiền mặt trong tài khoản', initialRate: 1, type: 'cash' }] } });
  const r = await get('/api/stocks/HPG/packages');
  const body: any = await r.json();
  assert.equal(body.marginable, false);
  assert.match(body.notes.join(' '), /KHÔNG được margin/);
});

test('DNSE lỗi/mã lạ: packages null + note, không phải 5xx', async () => {
  const { get, fake } = setup();
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loan-packages`, { status: 500, body: {} });
  const r = await get('/api/stocks/HPG/packages');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.packages, null);
  assert.match(body.note, /không lấy được gói vay/);
});

test('thiếu quyền balance thì 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-pkg403-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'NoBal', mode: 'real', permissions: ['info'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const r = await app.request('/api/stocks/HPG/packages', { headers: { authorization: bearer(token).get('authorization')! } });
  assert.equal(r.status, 403);
});
