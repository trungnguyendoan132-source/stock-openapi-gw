/**
 * Smoke test tích hợp end-to-end: /api/me, không có đường passthrough tùy ý, vòng đời ghim key,
 * invariant mã trạng thái (không bao giờ 502/504), bí mật không bao giờ lọt vào nhật ký.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type Permission } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { b64url, bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

function setup(permissions: Permission[] = ['info', 'balance', 'buy', 'sell'], pinned = true) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-api-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const brokers = dnseOnly(fakeDnseDeps(fake));
  const app = createApp({
    store, brokers, orderLog, admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  if (pinned) store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { dir, store, fake, app, user, token, get, post, orderLog, features: brokers.dnse!.features };
}

test('GET /api/me trả tên, mode, quyền và số tiểu khoản', async () => {
  const { get, app, fake, features } = setup(['info']);
  const r = await get('/api/me');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { name: 'Nguyễn Văn A', mode: 'real', permissions: ['info'], accounts: [FAKE_ACCOUNT], features });
  const sent = fake.apiCalls('/accounts')[0];
  assert.equal(new URL(sent.url).pathname, '/accounts');
  assert.equal((await app.request('/api/me')).status, 401);
});

test('GET /api/me vẫn trả lời khi DNSE từ chối key: accounts null kèm lý do', async () => {
  const { get, fake, store, user } = setup([], false);
  fake.reply('/accounts', { status: 401, body: { status: 'error', code: 'OA-401', message: 'invalid api key' } });
  const r = await get('/api/me');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.name, 'Nguyễn Văn A');
  assert.equal(body.accounts, null);
  assert.match(body.accountsError, /invalid api key/);
  assert.equal(store.getUser(user.id)!.keyPin, null, 'DNSE từ chối key thì không ghim');
});

test('không có quyền → 403 và DNSE không bị gọi', async () => {
  const { get, fake } = setup(['balance']);
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 403);
  assert.equal(fake.calls.length, 0);
});

test('không có đường passthrough tùy ý tới API DNSE', async () => {
  const { get, post, fake } = setup();
  assert.equal((await get('/api/dnse?path=/accounts')).status, 404);
  assert.equal((await post('/api/call', { path: '/accounts/0001234567/orders' })).status, 404);
  assert.equal(fake.calls.length, 0);
});

test('key chỉ ghim sau khi DNSE chấp nhận — gõ nhầm lần đầu không bị khóa', async () => {
  const { app, store, user, token, fake } = setup(['info'], false);
  const withKey = (apiKey: string) =>
    app.request('/api/stocks/HPG', { headers: { authorization: `Bearer ${token}.${b64url(apiKey)}.${b64url(FAKE_API_SECRET)}` } });

  fake.stub('/price/HPG/secdef', { body: [{ basicPrice: 25, ceilingPrice: 26.75, floorPrice: 23.25 }] });
  fake.stub('/price/HPG/trades/latest', { body: { trades: [{ price: 25.5, quantity: 100, time: '10:00:00' }] } });

  fake.reply('/accounts', { status: 401, body: { status: 'error', code: 'OA-401', message: 'invalid api key' } });
  assert.equal((await app.request('/api/me', { headers: { authorization: `Bearer ${token}.${b64url('typo-key-typo-key')}.${b64url(FAKE_API_SECRET)}` } })).status, 200);
  assert.equal(store.getUser(user.id)!.keyPin, null, 'DNSE từ chối trên /me thì không ghim');

  fake.reply('/accounts', { status: 401, body: { status: 'error', code: 'OA-401', message: 'invalid api key' } });
  assert.equal((await withKey('typo-key-typo-key')).status, 422);
  assert.equal(store.getUser(user.id)!.keyPin, null, 'DNSE từ chối thì không ghim');

  assert.equal((await withKey(FAKE_API_KEY)).status, 200);
  assert.equal(store.getUser(user.id)!.keyPin, sha256(`dnse-api-key:${FAKE_API_KEY}`));
  assert.equal((await withKey('typo-key-typo-key')).status, 403);
});

test('mã chứng khoán sai hình thức là 400 không gọi DNSE', async () => {
  const { get, fake } = setup(['info']);
  for (const code of ['hp', 'HPG!', 'A', 'QUA-DAI-11-KY-TU']) {
    assert.equal((await get(`/api/stocks/${code}`)).status, 400, code);
  }
  assert.equal(fake.calls.length, 0);
});

test('DNSE không liên lạc được khi tra cứu là 503 chứ không phải 500 chung', async () => {
  const { get, fake } = setup(['info']);
  fake.reply('/price/HPG/secdef', new TypeError('fetch failed'));
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 503);
  assert.match(((await r.json()) as any).error, /DNSE không trả lời/);
});

test('relay không bao giờ trả 502/504: từ chối là 422, không trả lời là 503, lệnh không rõ là 500', async () => {
  // Cloudflare thay 502·504 của relay bằng trả lời của nó (agent không đọc được outcome/error)
  const { get, post, fake, orderLog } = setup();
  // OTP để có trading token
  await post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });

  const timeout = () => new Error('The operation was aborted due to timeout');
  // lệnh mua: DNSE từ chối rồi timeout. số lượng khác nhau để không dính chặn trùng (409)
  fake.reply('/accounts/0001234567/orders',
    { status: 400, body: { status: 'error', code: 'OA-1101', message: 'không đủ sức mua' } }, timeout());
  const orders = [
    await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSec: 0 }),
    await post('/api/orders/buy', { code: 'HPG', qty: 200, type: 'market', confirm: true, waitSec: 0 }),
  ];
  assert.deepEqual(orders.map((r) => r.status), [422, 500]);
  const bodies: any[] = await Promise.all(orders.map((r) => r.json()));
  assert.deepEqual(bodies.map((b) => [b.ok, b.outcome]), [[false, 'rejected'], [false, 'unknown']]);
  assert.match(bodies[0].error, /không đủ sức mua/);
  assert.match(bodies[1].error, /không rõ lệnh đã được tiếp nhận chưa/);
  assert.deepEqual(orderLog.recent(2).map((e) => [e.side, e.outcome]), [['buy', 'unknown'], ['buy', 'rejected']]);

  // tra cứu: DNSE từ chối bằng mã là 422, không trả lời hoặc 5xx không thân là 503
  fake.reply('/price/HPG/secdef',
    { status: 400, body: { status: 'error', code: 'OA-400', message: 'x' } },
    new TypeError('fetch failed'),
    { status: 502, body: { error: 'bad gateway' } });
  const lookups = [await get('/api/stocks/HPG'), await get('/api/stocks/HPG'), await get('/api/stocks/HPG')];
  assert.deepEqual(lookups.map((r) => r.status), [422, 503, 503]);
  assert.deepEqual(await lookups[0].json(), { error: 'DNSE từ chối yêu cầu: x (OA-400)', brokerCode: 'OA-400' });
  assert.match(((await lookups[1].json()) as any).error, /DNSE không trả lời/);
  assert.match(((await lookups[2].json()) as any).error, /DNSE trả lời lỗi: HTTP 502/);
});

test('key, secret và access token không bao giờ lọt vào nhật ký hay bản ghi lệnh', async () => {
  const { post, get, fake, dir, token } = setup();
  const printed: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) console[k] = (...a: unknown[]) => { printed.push(a.map(String).join(' ')); };
  try {
    await post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });
    fake.reply('/accounts/0001234567/orders', { body: { id: '1' } }, new Error('boom'));
    await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSec: 0 });
    // qty khác để không dính chặn trùng, đi tới đường lỗi boom
    await post('/api/orders/buy', { code: 'HPG', qty: 200, type: 'market', confirm: true, waitSec: 0 });
    fake.reply('/price/HPG/secdef', new Error('network down'));
    await get('/api/stocks/HPG');
  } finally {
    Object.assign(console, orig);
  }
  const record = readFileSync(join(dir, 'orders.jsonl'), 'utf8');
  for (const secret of [FAKE_API_KEY, FAKE_API_SECRET, token]) {
    assert.ok(!record.includes(secret), `bản ghi lệnh lọt bí mật: ${secret.slice(0, 8)}…`);
    assert.ok(!printed.some((l) => l.includes(secret)), `console lọt bí mật: ${secret.slice(0, 8)}…`);
  }
});
