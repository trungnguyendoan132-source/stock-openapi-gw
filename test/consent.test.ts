/** Kiểm tra đồng ý thông báo: chặn user mới chưa đồng ý, gia hạn 14 ngày sau khi thông báo đổi và chặn mua sau đó, trường notice */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Store, sha256, type User } from '../src/store.ts';
import type { Broker } from '../src/brokers/types.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { KEY_TAKEN_MESSAGE } from '../src/auth.ts';
import { addNotice, BUY_BLOCKED_MESSAGE, CONSENT_REQUIRED_MESSAGE, NOTICE_TEXT } from '../src/consent.ts';
import { bearer, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline, vnOrderRow } from './helpers.ts';

const DAY = 86_400_000;
const VERSION = DNSE_NOTICE.version;
const CHANGED_AT = DNSE_NOTICE.changedAt;
const OLD = { version: '2026-01-01', at: '2026-01-02T00:00:00.000Z', broker: 'dnse' as const };
const CURRENT = { version: VERSION, at: '2026-12-21T00:00:00.000Z', broker: 'dnse' as const };
const IN_GRACE = CHANGED_AT + 3 * DAY;
const AFTER_GRACE = CHANGED_AT + 15 * DAY;
const BUY = { code: 'HPG', qty: 100, type: 'market', confirm: true };
const fp = (apiKey: string) => sha256(`dnse-api-key:${apiKey}`);

interface Opts {
  consent?: User['consent'];
  at?: number;
}

function setup(o: Opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-consent-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const clock = { now: o.at ?? IN_GRACE };
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  seedOrderPipeline(fake);
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake, () => clock.now)), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
    now: () => clock.now,
  });
  const user = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions: ['info', 'balance', 'buy', 'sell'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: o.consent ?? null, keyPin: fp(FAKE_API_KEY) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  const post = async (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** Lấy trading token (OTP) rồi mới đặt lệnh được */
  const otp = () => post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });
  return { app, store, fake, clock, user, get, post, otp };
}

test('user mới chưa đồng ý bị 403 ở mọi route /api, DNSE không bị hỏi và handler không chạy', async () => {
  const s = setup();
  for (const [method, path] of [['GET', '/api/me'], ['GET', '/api/balance'], ['POST', '/api/orders/sell'], ['POST', '/api/orders/buy']]) {
    const r = method === 'GET' ? await s.get(path) : await s.post(path, BUY);
    assert.equal(r.status, 403, path);
    assert.deepEqual(await r.json(), { error: CONSENT_REQUIRED_MESSAGE }, path);
  }
  assert.equal(s.fake.apiCalls().length, 0);
});

test('user đồng ý phiên bản hiện tại thì không có notice', async () => {
  const s = setup({ consent: CURRENT, at: AFTER_GRACE });
  const r = await s.get('/api/me');
  assert.equal(r.status, 200);
  assert.equal('notice' in ((await r.json()) as object), false);
  await s.otp();
  assert.equal((await s.post('/api/orders/buy', BUY)).status, 200);
});

test('đồng ý phiên bản cũ trong 14 ngày: mọi thứ chạy và mọi response JSON đính notice', async () => {
  const s = setup({ consent: OLD });
  const me = await s.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(((await me.json()) as { notice: string }).notice, NOTICE_TEXT);
  await s.otp();
  const bought = await s.post('/api/orders/buy', BUY);
  assert.equal(bought.status, 200);
  const body = (await bought.json()) as { outcome: string; notice: string };
  assert.equal(body.outcome, 'accepted');
  assert.equal(body.notice, NOTICE_TEXT);
  // response lỗi cũng vậy
  const bad = await s.get('/api/stocks/x');
  assert.equal(bad.status, 400);
  const badBody = (await bad.json()) as { error: string; notice: string };
  assert.ok(badBody.error);
  assert.equal(badBody.notice, NOTICE_TEXT);
  const unknown = await s.get('/api/nothing-here');
  assert.equal(unknown.status, 404);
  assert.equal(((await unknown.json()) as { notice: string }).notice, NOTICE_TEXT);
  assert.equal(me.headers.get('content-type')?.startsWith('application/json'), true);
});

test('gia hạn 14 ngày từ changedAt, đo bằng đồng hồ nạp vào', async () => {
  const s = setup({ consent: OLD, at: CHANGED_AT + 14 * DAY - 1 });
  await s.otp();
  assert.equal((await s.post('/api/orders/buy', BUY)).status, 200, 'mili giây cuối vẫn còn gia hạn');
  s.clock.now = CHANGED_AT + 14 * DAY;
  assert.equal((await s.post('/api/orders/buy', { ...BUY, qty: 200 })).status, 403);
});

test('hết gia hạn chỉ chặn mua; notice vẫn đính vào mọi thứ khác', async () => {
  const s = setup({ consent: OLD, at: AFTER_GRACE });
  const buy = await s.post('/api/orders/buy', BUY);
  assert.equal(buy.status, 403);
  const buyBody = (await buy.json()) as { error: string; notice: string };
  assert.equal(buyBody.error, BUY_BLOCKED_MESSAGE);
  assert.match(buyBody.error, /link trong email/);
  assert.equal(buyBody.notice, NOTICE_TEXT);
  assert.equal(s.fake.apiCalls().length, 0, 'mua bị chặn không bao giờ tới DNSE');

  await s.otp();
  const sell = await s.post('/api/orders/sell', BUY);
  assert.equal(sell.status, 200);
  assert.equal(((await sell.json()) as { notice: string }).notice, NOTICE_TEXT);
  for (const path of ['/api/me', '/api/balance', '/api/orders/open']) {
    const r = await s.get(path);
    assert.equal(r.status, 200, path);
    assert.equal(((await r.json()) as { notice: string }).notice, NOTICE_TEXT, path);
  }
  // lệnh còn mở mới hủy được — ghi đè trạng thái về pending
  s.fake.stub(`/accounts/${FAKE_ACCOUNT}/orders/123456`, { body: vnOrderRow('123456', 'HPG', { orderStatus: 'pending', fillQuantity: 0, leaveQuantity: 100 }) });
  assert.equal((await s.post('/api/orders/cancel', { orderNo: '123456', code: 'HPG', confirm: true })).status, 200);
});

test('user bị đình chỉ hoặc key ghim cho người khác thắng câu trả lời đồng ý', async () => {
  const suspended = setup();
  suspended.store.updateUser(suspended.user.id, { status: 'suspended' });
  const sus = await suspended.get('/api/me');
  assert.equal(sus.status, 403);
  assert.match(((await sus.json()) as { error: string }).error, /đình chỉ/);

  // ghim trước đồng ý: request đầu bằng key đã ghim cho user khác là 403 của key đó dù chưa đồng ý
  const taken = setup();
  taken.store.updateUser(taken.user.id, { keyPin: null });
  const holder = taken.store.createUser({ name: 'user khác', mode: 'real', permissions: ['info'] });
  taken.store.updateUser(holder.id, { keyPin: fp(FAKE_API_KEY) });
  const r = await taken.get('/api/me');
  assert.equal(r.status, 403);
  assert.equal(((await r.json()) as { error: string }).error, KEY_TAKEN_MESSAGE);
});

test('addNotice chỉ viết lại object JSON: text, mảng, body rỗng và hỏng đi nguyên vẹn', async () => {
  const user = { id: 'u', broker: 'dnse', consent: OLD } as User;
  const broker = { id: 'dnse', notice: DNSE_NOTICE } as Broker;
  const app = new Hono<{ Variables: { user: User; broker: Broker } }>();
  app.use('*', addNotice());
  app.use('*', async (c, next) => { c.set('user', user); c.set('broker', broker); await next(); });
  app.get('/object', (c) => c.json({ a: 1 }, 201));
  app.get('/array', (c) => c.json([1, 2]));
  app.get('/text', (c) => c.text('{"a":1}'));
  app.get('/html', (c) => c.html('<p>hi</p>', 400));
  app.get('/empty', (c) => c.body(null, 204));
  app.get('/broken', (c) => c.body('{nope', 200, { 'content-type': 'application/json' }));
  app.get('/null', (c) => c.json(null));

  const object = await app.request('/object');
  assert.equal(object.status, 201);
  assert.deepEqual(await object.json(), { a: 1, notice: NOTICE_TEXT });
  assert.equal(await (await app.request('/array')).text(), '[1,2]');
  const text = await app.request('/text');
  assert.equal(await text.text(), '{"a":1}');
  assert.match(text.headers.get('content-type') ?? '', /^text\/plain/);
  const html = await app.request('/html');
  assert.equal(html.status, 400);
  assert.equal(await html.text(), '<p>hi</p>');
  assert.equal((await app.request('/empty')).status, 204);
  assert.equal(await (await app.request('/broken')).text(), '{nope');
  assert.equal(await (await app.request('/null')).text(), 'null');
});

test('thông báo và trang privacy nói server lưu vân tay key (SHA-256), trong phiên bản thông báo mới', async () => {
  const transit = DNSE_NOTICE.items.find((n) => n.id === 'transit')?.text ?? '';
  assert.match(transit, /vân tay SHA-256/);
  assert.match(transit, /không lưu key thô/i);
  const { PRIVACY_ITEMS } = await import('../src/notice.ts');
  const collected = PRIVACY_ITEMS.find((p) => p.title === 'Thông tin thu thập')?.text ?? '';
  assert.match(collected, /vân tay SHA-256 của DNSE api_key/);
  assert.equal(VERSION, '2026-12-21');
  assert.equal(CHANGED_AT, Date.parse('2026-12-21T00:00:00+07:00'));
});

test('trang privacy nói trading token chỉ giữ trong bộ nhớ và OTP không lưu', async () => {
  const transit = DNSE_NOTICE.items.find((n) => n.id === 'transit')?.text ?? '';
  assert.match(transit, /Trading token.*bộ nhớ/);
  const otp = DNSE_NOTICE.items.find((n) => n.id === 'otp')?.text ?? '';
  assert.match(otp, /không bao giờ được lưu/);
});

test('thông báo nói rõ mọi lệnh đều là lệnh thật (DNSE không có mô phỏng)', async () => {
  const real = DNSE_NOTICE.items.find((n) => n.id === 'real-only')?.text ?? '';
  assert.match(real, /LỆNH THẬT/);
  assert.match(real, /tiền thật/);
});
