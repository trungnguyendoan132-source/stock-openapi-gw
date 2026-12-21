/**
 * Ghim key DNSE: một key một user, key sai không bao giờ bị ghim, unpin/delete/suspend của operator,
 * chứng minh key bằng cuộc gọi /accounts thật (không phải token endpoint như broker Hàn).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type Mode } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { DnseClient } from '../src/brokers/dnse/client.ts';
import { bearer, currentConsent, dnseOnly, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

const ORIGIN = 'https://gw.test';
const BUY = { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSec: 0 };
const KEY_TAKEN = 'API key DNSE này đã được đăng ký cho một user khác. Nếu đúng là key của bạn, liên hệ người vận hành.';

/** DNSE từ chối key: 401 kèm thân lỗi đọc được */
const refusedKey = { status: 401, body: { status: 'error', code: 'OA-401', message: 'invalid api key' } };

const pinOf = (apiKey: string) => sha256(`dnse-api-key:${apiKey}`);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kb-bind-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  /** Cửa giữ request tới path đó cho tới khi gate mở (test đổi trạng thái giữa chừng) */
  const hold: { path: string; gate: Promise<void> | null; waiting: number } = { path: '', gate: null, waiting: 0 };
  const fetchImpl: typeof fetch = async (input, init) => {
    if (hold.gate && new URL(String(input)).pathname === hold.path) {
      hold.waiting += 1;
      await hold.gate;
    }
    return fake.fetch(input, init);
  };
  const clock = { now: Date.UTC(2026, 11, 21, 3, 0) };
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const deps = fakeDnseDeps(fake, () => clock.now);
  const client = new DnseClient({ rest: 'http://dnse.fake', fetch: fetchImpl, gapMs: 0, now: () => clock.now });
  const app = createApp({
    store, brokers: dnseOnly({ ...deps, client }), orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: ORIGIN, serverIp: '127.0.0.1' },
    now: () => clock.now,
  });

  /** user một cái và request mang key của user đó (mặc định key riêng) */
  const addUser = (name: string, apiKey: string, o: { mode?: Mode } = {}) => {
    const user = store.createUser({ name, mode: o.mode ?? 'real', permissions: ['info', 'balance', 'buy', 'sell'] });
    const { token } = store.redeemInvite(store.createInvite(user.id))!;
    store.updateUser(user.id, { consent: currentConsent() });
    const headers = (key: string) => ({ authorization: bearer(token, key, `secret-${key}`).get('authorization')! });
    return {
      user,
      token,
      get: (path: string, key = apiKey) => app.request(path, { headers: headers(key) }),
      post: (path: string, body: unknown, key = apiKey) =>
        app.request(path, { method: 'POST', headers: { ...headers(key), 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    };
  };
  const adminPost = (path: string) =>
    app.request(path, {
      method: 'POST',
      headers: { 'cf-access-jwt-assertion': 'good', origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
      body: '',
    });
  /** số cuộc gọi tới đúng path /accounts (chứng minh key / lấy tiểu khoản) */
  const proofs = () => fake.calls.filter((c) => new URL(c.url).pathname === '/accounts').length;
  /** số lệnh đặt thật tới DNSE (POST có symbol) */
  const placed = () => fake.calls.filter((c) => typeof c.body.symbol === 'string').length;
  const userOf = (id: string) => store.getUser(id)!;
  return { store, fake, hold, app, addUser, adminPost, proofs, placed, userOf };
}

async function errorOf(r: Response): Promise<string> {
  return ((await r.json()) as { error: string }).error;
}

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ── Mỗi user một key ──────────────────────────────────

test('key đã ghim cho user khác bị từ chối sau chứng minh, không ai thay đổi gì', async () => {
  const { addUser, proofs, placed, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  const b = addUser('b', 'KEY-B');
  const aBefore = structuredClone(userOf(a.user.id));
  const bToken = userOf(b.user.id).tokenHash;
  const before = proofs();

  const r = await b.post('/api/orders/buy', BUY, 'KEY-A');
  assert.equal(r.status, 403);
  assert.equal(await errorOf(r), KEY_TAKEN);
  assert.equal(proofs(), before + 1, 'key được chứng minh trước');
  assert.equal(placed(), 0, 'lệnh mua không bao giờ tới DNSE');
  assert.deepEqual(userOf(a.user.id), aBefore, 'a nguyên vẹn');
  const now = userOf(b.user.id);
  assert.equal(now.status, 'active');
  assert.equal(now.keyPin, null);
  assert.equal(now.tokenHash, bToken);
});

test('người giữ key bị đình chỉ vẫn chặn chủ key thật', async () => {
  const { addUser, adminPost, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  assert.equal((await adminPost(`/admin/users/${a.user.id}/suspend`)).status, 303);
  const b = addUser('b', 'KEY-B');

  const r = await b.get('/api/stocks/HPG', 'KEY-A');
  assert.equal(r.status, 403);
  assert.equal(await errorOf(r), KEY_TAKEN);
  assert.equal(userOf(a.user.id).status, 'suspended');
  assert.equal(userOf(a.user.id).keyPin, pinOf('KEY-A'));
  assert.equal(userOf(b.user.id).status, 'active');
  assert.equal(userOf(b.user.id).keyPin, null);
});

test('chỉ unpin thì người giữ nhầm ghim lại; xóa hoặc đình chỉ+unpin thì chủ thật ghim được', async () => {
  // (a) chỉ unpin: request kế tiếp của người giữ nhầm ghim lại key đó
  {
    const { addUser, adminPost, userOf } = setup();
    const wrong = addUser('wrong', 'KEY-X');
    assert.equal((await wrong.get('/api/stocks/HPG')).status, 200);
    const owner = addUser('owner', 'KEY-O');
    assert.equal((await adminPost(`/admin/users/${wrong.user.id}/unpin`)).status, 303);
    assert.equal(userOf(wrong.user.id).keyPin, null);
    assert.equal((await wrong.get('/api/stocks/HPG')).status, 200);
    assert.equal(userOf(wrong.user.id).keyPin, pinOf('KEY-X'), 'ghim lại');
    const r = await owner.get('/api/stocks/HPG', 'KEY-X');
    assert.equal(r.status, 403);
    assert.equal(await errorOf(r), KEY_TAKEN);
    assert.equal(userOf(owner.user.id).keyPin, null);
    assert.equal(userOf(wrong.user.id).status, 'active');
  }
  // (b) xóa: request kế tiếp của chủ thật ghim
  {
    const { addUser, adminPost, store, userOf } = setup();
    const wrong = addUser('wrong', 'KEY-X');
    assert.equal((await wrong.get('/api/stocks/HPG')).status, 200);
    const owner = addUser('owner', 'KEY-O');
    assert.equal((await adminPost(`/admin/users/${wrong.user.id}/delete`)).status, 303);
    assert.equal(store.getUser(wrong.user.id), undefined);
    assert.equal((await owner.get('/api/stocks/HPG', 'KEY-X')).status, 200);
    assert.equal(userOf(owner.user.id).keyPin, pinOf('KEY-X'));
  }
  // (c) đình chỉ rồi unpin: chủ thật ghim, người giữ nhầm vẫn đình chỉ
  {
    const { addUser, adminPost, userOf } = setup();
    const wrong = addUser('wrong', 'KEY-X');
    assert.equal((await wrong.get('/api/stocks/HPG')).status, 200);
    const owner = addUser('owner', 'KEY-O');
    assert.equal((await adminPost(`/admin/users/${wrong.user.id}/suspend`)).status, 303);
    assert.equal((await adminPost(`/admin/users/${wrong.user.id}/unpin`)).status, 303);
    assert.equal((await owner.get('/api/stocks/HPG', 'KEY-X')).status, 200);
    assert.equal(userOf(owner.user.id).keyPin, pinOf('KEY-X'));
    assert.equal(userOf(wrong.user.id).status, 'suspended');
    assert.equal(userOf(wrong.user.id).keyPin, null);
  }
});

test('hai user cùng lúc một key: đúng một người ghim được', async () => {
  const { addUser, hold, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  const b = addUser('b', 'KEY-B');
  let release!: () => void;
  hold.path = '/accounts';
  hold.gate = new Promise((resolve) => { release = resolve; });
  const requests = [a.get('/api/stocks/HPG', 'KEY-X'), b.get('/api/stocks/HPG', 'KEY-X')];
  await until(() => hold.waiting === 2);
  release();
  const results = await Promise.all(requests);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 403]);
  assert.equal(await errorOf(results.find((r) => r.status === 403)!), KEY_TAKEN);
  const bound = [a.user.id, b.user.id].filter((id) => userOf(id).keyPin === pinOf('KEY-X'));
  assert.equal(bound.length, 1, 'đúng một user giữ key');
  for (const id of [a.user.id, b.user.id]) assert.equal(userOf(id).status, 'active');
});

test('key không ai giữ không bị kiểm trước chứng minh', async () => {
  // chứng minh thất bại thì dù key người khác đang giữ cũng trả lời từ chối của DNSE nguyên văn
  const { addUser, fake, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  const aBefore = structuredClone(userOf(a.user.id));
  const b = addUser('b', 'KEY-B');
  for (const key of ['KEY-NOBODY', 'KEY-A']) {
    fake.reply('/accounts', refusedKey);
    const r = await b.get('/api/stocks/HPG', key);
    assert.equal(r.status, 422, key);
    const error = await errorOf(r);
    assert.match(error, /invalid api key/, key);
    assert.notEqual(error, KEY_TAKEN, key);
  }
  assert.equal(userOf(b.user.id).keyPin, null);
  assert.equal(userOf(b.user.id).status, 'active');
  assert.deepEqual(userOf(a.user.id), aBefore, 'a nguyên vẹn');
});

// ── Ghim key ───────────────────────────────────────────

test('hai lệnh mua cùng lúc bằng key của người khác đều dừng, không cái nào tới DNSE', async () => {
  const { addUser, placed, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  const b = addUser('b', 'KEY-B');

  const results = await Promise.all([b.post('/api/orders/buy', BUY, 'KEY-A'), b.post('/api/orders/buy', BUY, 'KEY-A')]);
  assert.deepEqual(results.map((r) => r.status), [403, 403]);
  for (const r of results) assert.equal(await errorOf(r), KEY_TAKEN);
  assert.equal(placed(), 0);
  assert.equal(userOf(a.user.id).status, 'active');
  assert.equal(userOf(b.user.id).status, 'active');
  assert.equal(userOf(b.user.id).keyPin, null);
});

test('key sai không bao giờ bị ghim', async () => {
  const { addUser, fake, userOf, placed } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  const b = addUser('b', 'KEY-B');

  fake.reply('/accounts', refusedKey);
  const r = await b.get('/api/stocks/HPG', 'KEY-TYPOTYPOTYPO');
  assert.equal(r.status, 422);
  assert.match(await errorOf(r), /invalid api key/, 'lý do của DNSE nguyên văn');
  assert.equal(userOf(b.user.id).keyPin, null);
  assert.equal(userOf(b.user.id).status, 'active');
  assert.equal(userOf(a.user.id).status, 'active');
  assert.equal(placed(), 0);
});

test('key bị người khác ghim trong lúc request đầu còn đang chờ DNSE thì không ghim', async () => {
  const { addUser, store, hold, userOf } = setup();
  const c = addUser('c', 'KEY-C');
  const d = addUser('d', 'KEY-D');
  let release!: () => void;
  hold.path = '/accounts';
  hold.gate = new Promise((resolve) => { release = resolve; });
  const request = c.get('/api/stocks/HPG', 'KEY-X');
  await until(() => hold.waiting === 1);
  store.updateUser(d.user.id, { keyPin: pinOf('KEY-X') }); // trong lúc chờ chứng minh thì d đã ghim KEY-X
  release();
  const r = await request;
  assert.equal(r.status, 403);
  assert.equal(await errorOf(r), KEY_TAKEN);
  assert.equal(userOf(c.user.id).keyPin, null);
  assert.equal(userOf(c.user.id).status, 'active', 'c bị từ chối chứ không bị dừng');
  assert.equal(userOf(d.user.id).status, 'active');
});

// ── /me để kiểm tra lần dùng đầu ─────────────────────────────

test('GET /api/me trả lý do key bị từ chối lần đầu: không ghim gì, đúng một cuộc chứng minh', async () => {
  const { addUser, fake, userOf, proofs } = setup();
  const b = addUser('b', 'KEY-B');
  fake.reply('/accounts', refusedKey);
  const r = await b.get('/api/me', 'KEY-TYPOTYPOTYPO');
  assert.equal(r.status, 200);
  const body = (await r.json()) as { accounts: unknown; accountsError: string };
  assert.equal(body.accounts, null);
  assert.match(body.accountsError, /invalid api key/);
  assert.equal(proofs(), 1);
  assert.equal(userOf(b.user.id).keyPin, null);
});

test('đường /me rất hẹp: route khác vẫn 422 và DNSE không liên lạc được vẫn 503', async () => {
  const { addUser, fake } = setup();
  const b = addUser('b', 'KEY-B');
  fake.reply('/accounts', refusedKey);
  assert.equal((await b.get('/api/stocks/HPG', 'KEY-TYPOTYPOTYPO')).status, 422);
  fake.reply('/accounts', new TypeError('fetch failed'));
  const r = await b.get('/api/me', 'KEY-TYPOTYPOTYPO');
  assert.equal(r.status, 503);
  assert.match(await errorOf(r), /DNSE không trả lời/);
});

test('GET /api/me với key đã ghim cho người khác là 403 chứ không phải hand-off', async () => {
  const { addUser, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  const b = addUser('b', 'KEY-B');
  const r = await b.get('/api/me', 'KEY-A');
  assert.equal(r.status, 403);
  assert.equal(await errorOf(r), KEY_TAKEN);
  assert.equal(userOf(b.user.id).keyPin, null);
});

// ── Operator ────────────────────────────────────────────

test('unpin chỉ xóa ghim key', async () => {
  const { addUser, adminPost, userOf } = setup();
  const a = addUser('a', 'KEY-A');
  assert.equal((await a.get('/api/stocks/HPG')).status, 200);
  const before = structuredClone(userOf(a.user.id));
  assert.equal(before.keyPin, pinOf('KEY-A'));

  assert.equal((await adminPost(`/admin/users/${a.user.id}/unpin`)).status, 303);
  assert.deepEqual(userOf(a.user.id), { ...before, keyPin: null }, 'status, token và consent giữ nguyên');
});

test('thẻ admin hiện cách xử lý tranh key cạnh nút unpin', async () => {
  const { app, store } = setup();
  const a = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  store.updateUser(a.id, { keyPin: 'pin-a' });
  const html = await (await app.request('/admin', { headers: { 'cf-access-jwt-assertion': 'good' } })).text();
  assert.match(html, /gỡ ghim key<\/button><\/form> <span class="muted">Tranh key thì xóa user giữ nhầm, hoặc đình chỉ rồi gỡ ghim\. Chỉ gỡ ghim thì user đó ghim lại key ở request kế tiếp\.<\/span>/);
  store.updateUser(a.id, { keyPin: null });
  const unpinned = await (await app.request('/admin', { headers: { 'cf-access-jwt-assertion': 'good' } })).text();
  assert.ok(!unpinned.includes('Tranh key'), 'không gợi ý khi không có key ghim');
});

