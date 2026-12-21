/** DNSE nhắc lại key/trading token trong câu trả lời thì response, file nhật ký lệnh, file user, màn hình operator đều không lưu/chứa chúng */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { type Call, bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

const TRADING_TOKEN = 'tt-secret-trading-token-0001';
const ECHO = `${FAKE_API_KEY} / ${FAKE_API_SECRET} / ${TRADING_TOKEN}`;

test('key và token DNSE nhắc lại trong trả lời không lọt vào response, file lưu trữ hay trang operator', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-residue-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  // trading token cố định để bị "nhắc lại"
  fake.stub('/registration/trading-token', { body: { 'trading-token': TRADING_TOKEN } });
  // đặt lệnh: DNSE từ chối và nhắc lại cả key lẫn token trong message
  fake.stub(`/accounts/${FAKE_ACCOUNT}/orders`, (call: Call) => {
    const path = new URL(call.url).pathname;
    if (path === `/accounts/${FAKE_ACCOUNT}/orders` && Object.keys(call.body).length > 0) {
      return { status: 400, body: { status: 'error', code: 'OA-400', message: `lỗi: ${ECHO}` } };
    }
    if (path.endsWith('/orders')) return { body: { orders: [] } };
    return { body: {} };
  });

  const app = createApp({
    store,
    brokers: dnseOnly(fakeDnseDeps(fake)),
    orderLog: new OrderLog(join(dir, 'orders.jsonl')),
    admin: { verify: async () => 'boss@example.com' }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'a', mode: 'real', permissions: ['buy'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  const auth = bearer(token).get('authorization')!;

  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  await post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSeconds: 0 });
  const text = await r.text();
  assert.equal(JSON.parse(text).outcome, 'rejected', text);

  // giá trị bị che phải xuất hiện trong nhật ký (chứng tỏ message được ghi — chỉ là đã che)
  const log = readFileSync(join(dir, 'orders.jsonl'), 'utf8');
  assert.ok(log.includes('***'), 'câu trả lời được ghi nhật ký với key đã che');

  const seen: string[] = [text];
  for (const f of readdirSync(dir)) seen.push(readFileSync(join(dir, f), 'utf8'));
  seen.push(await (await app.request('/admin', { headers: { 'cf-access-jwt-assertion': 'x' } })).text());
  for (const t of seen) {
    for (const secret of [FAKE_API_KEY, FAKE_API_SECRET, TRADING_TOKEN]) {
      assert.ok(!t.includes(secret), `${secret} lọt vào: ${t.slice(0, 300)}`);
    }
  }
});
