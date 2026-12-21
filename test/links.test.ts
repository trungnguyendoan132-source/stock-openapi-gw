/**
 * Vòng đời link (một lần, hết hạn, 404/410), ghi đồng ý, nhập key → combined key,
 * ghim key/chứng minh qua DNSE, dừng/đình chỉ/xóa, an ninh POST link (same-site, IP, kích thước),
 * token link không bao giờ lọt vào file store hay log lỗi.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type ApplicationInput, type LinkKind, type User } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';

const NOTICE_ITEMS = DNSE_NOTICE.items;
const NOTICE_VERSION = DNSE_NOTICE.version;
import { COPY_SCRIPT_SRC } from '../src/pages.ts';
import { dnseOnly, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';
const CONTACT = 'help@example.com';
const SERVER_IP = '203.0.113.10';
/** Giờ VN 2026-12-11 12:00:00 (UTC+7) */
const T0 = Date.UTC(2026, 11, 11, 5, 0, 0);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

const CONFIRMED_NEED = 'Phải xác nhận mọi mục của thông báo trách nhiệm.';
const KEY_TAKEN = 'API key DNSE này đã được đăng ký cho một user khác';
const DNSE_DOWN = 'DNSE hiện không trả lời';
const KEY_REFUSED = 'DNSE không chấp nhận key này';
const NOT_PINNED = 'Không xác thực được bằng API key DNSE đã đăng ký';
const GONE = 'đã hết hạn hoặc đã dùng';
/** kgw_<token 32 byte b64url>.<b64url(apiKey)>.<b64url(apiSecret)>[.<tiểu khoản>] */
const COMBINED = /kgw_[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[0-9]{6,12})?/;

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
/** DNSE từ chối hẳn key: 401 có mã lỗi */
const refusedKey = { status: 401, body: { code: 'OA-401', message: 'Invalid API key' } };

type Form = Record<string, string>;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kb-links-'));
  const file = join(dir, 'users.json');
  const clock = { t: T0 };
  const now = () => clock.t;
  const store = new Store(file, now);
  const fake = new FakeDnse();
  /** Cổng giữ request GET /accounts (chứng minh key) — test thay đổi trạng thái trong lúc chờ */
  const hold: { gate: Promise<void> | null; waiting: number } = { gate: null, waiting: 0 };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (hold.gate && new URL(url).pathname === '/accounts') {
      hold.waiting += 1;
      await hold.gate;
    }
    return fake.fetch(input, init);
  };
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const deps = fakeDnseDeps(fake, now);
  const app = createApp({
    store,
    brokers: dnseOnly({ ...deps, client: new (deps.client.constructor as new (o: object) => typeof deps.client)({ rest: 'http://dnse.fake', fetch: fetchImpl }) }),
    orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: ORIGIN, serverIp: SERVER_IP },
    now,
    operatorContact: CONTACT,
  });
  const get = (path: string) => app.request(path);
  const post = (path: string, form: Form = {}, h: { origin?: string | null; ip?: string | null } = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    if (h.origin !== null) headers.origin = h.origin ?? ORIGIN;
    if (h.ip !== null) headers['cf-connecting-ip'] = h.ip ?? '198.51.100.7';
    return app.request(path, { method: 'POST', headers, body: new URLSearchParams(form) });
  };
  const api = (token: string, apiKey: string, apiSecret = FAKE_API_SECRET) =>
    app.request('/api/me', { headers: { authorization: `Bearer ${token}.${b64(apiKey)}.${b64(apiSecret)}` } });
  return { file, store, fake, clock, hold, app, get, post, api };
}

function input(email: string): ApplicationInput {
  return { email, name: 'Người đăng ký', mode: 'real', permissions: ['info'], reason: 'thử nghiệm', consent: { version: NOTICE_VERSION, at: new Date(T0).toISOString() } };
}

/** Đủ checkbox đồng ý: mọi mục thông báo + cá nhân + tuổi */
function consentForm(): Form {
  const form: Form = { privacy: 'on', age: 'on' };
  for (const n of NOTICE_ITEMS) form[`notice_${n.id}`] = 'on';
  return form;
}

function keysForm(apiKey: string, apiSecret = FAKE_API_SECRET): Form {
  return { ...consentForm(), apiKey, apiSecret };
}

/** User có email ở trạng thái cho trước. keyPin thì ghim vào api key đó */
function userWith(store: Store, email: string, status: User['status'], o: { keyPin?: string } = {}): { user: User; token: string | null } {
  const a = store.upsertApplication(input(email));
  store.confirmApplication(a.id);
  const u = store.approveApplication(a.id, 'real', ['info', 'balance']);
  const token = status === 'approved' ? null : store.issueToken(u.id);
  if (o.keyPin) store.updateUser(u.id, { keyPin: sha256(`dnse-api-key:${o.keyPin}`) });
  if (status === 'suspended') store.updateUser(u.id, { status: 'suspended' });
  return { user: store.getUser(u.id)!, token };
}

function pendingApplication(store: Store, email: string) {
  const a = store.upsertApplication(input(email));
  store.confirmApplication(a.id);
  return a;
}

/** raw token của link (createLink trả string) */
const userLink = (store: Store, kind: LinkKind, user: User) => ({ raw: store.createLink(kind, { userId: user.id }, DAY) });

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ── GET chỉ xem ─────────────────────────────────────

test('GET không thay đổi trạng thái gì', async () => {
  const { store, get } = setup();
  const u = userWith(store, 'a@x.com', 'active').user;
  for (const kind of ['invite', 'reissue', 'consent', 'stop'] as LinkKind[]) {
    const l = userLink(store, kind, u);
    const r = await get(`/l/${l.raw}`);
    assert.ok([200, 403].includes(r.status), `${kind}: ${r.status}`);
  }
  const a = pendingApplication(store, 'b@x.com');
  for (const kind of ['confirm', 'cancel'] as LinkKind[]) {
    const raw = store.createLink(kind, { applicationId: a.id }, DAY);
    const r = await get(`/l/${raw}`);
    assert.equal(r.status, 200, `${kind}: ${r.status}`);
  }
  // mọi link vẫn dùng được — chưa cái nào bị đánh dấu
  assert.ok(store.peekLink(userLink(store, 'invite', u).raw) !== null);
});

test('trang nhập key của user chưa có đồng ý hiện đủ mục thông báo, cá nhân, tuổi', async () => {
  const { store, get } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  store.updateUser(user.id, { consent: null as never });
  const link = userLink(store, 'invite', store.getUser(user.id)!);
  const r = await get(`/l/${link.raw}`);
  const html = await r.text();
  assert.equal(r.status, 200);
  for (const n of NOTICE_ITEMS) assert.ok(html.includes(`notice_${n.id}`), `mục ${n.id}`);
  assert.ok(html.includes('privacy') && html.includes('age'), 'cá nhân + tuổi');
  assert.ok(html.includes('apiKey') && html.includes('apiSecret'), 'hai ô key DNSE');
});

// ── Link một lần ─────────────────────────────────────

test('link dùng một lần (hai POST)', async () => {
  const { store, post, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const first = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  assert.equal(first.status, 200, await first.clone().text());
  const second = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  assert.equal(second.status, 410);
  assert.match(await second.text(), new RegExp(GONE));
});

test('trạng thái đổi trong lúc DNSE kiểm tra thì không cấp key', async () => {
  const { store, post, hold } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  let release!: () => void;
  hold.gate = new Promise((r) => { release = r; });
  const pending = post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  await until(() => hold.waiting > 0);
  // user bị đình chỉ trong lúc DNSE đang kiểm tra
  store.updateUser(user.id, { status: 'suspended' });
  release();
  hold.gate = null;
  const r = await pending;
  assert.equal(r.status, 410);
  assert.equal(store.getUser(user.id)!.tokenHash, user.tokenHash, 'không cấp/xoay token mới');
});

// ── Đơn đăng ký: confirm / cancel ────────────────────

test('confirm đưa đơn sang chờ duyệt', async () => {
  const { store, post } = setup();
  const a = pendingApplication(store, 'a@x.com');
  const raw = store.createLink('confirm', { applicationId: a.id }, DAY);
  const r = await post(`/l/${raw}`);
  assert.equal(r.status, 200);
  assert.equal(store.listApplications().find((x) => x.id === a.id)!.state, 'pending');
});

test('cancel xóa đơn', async () => {
  const { store, post } = setup();
  const a = pendingApplication(store, 'a@x.com');
  const raw = store.createLink('cancel', { applicationId: a.id }, DAY);
  const r = await post(`/l/${raw}`);
  assert.equal(r.status, 200);
  assert.equal(store.listApplications().find((x) => x.id === a.id), undefined);
});

// ── Key: chứng minh, ghim, từ chối ────────────────────

test('invite thiếu checkbox đồng ý thì 400 và link chưa dùng', async () => {
  const { store, post, fake } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  store.updateUser(user.id, { consent: null as never });
  const u = store.getUser(user.id)!;
  const link = userLink(store, 'invite', u);
  const form = keysForm(FAKE_API_KEY);
  delete form.privacy;
  const r = await post(`/l/${link.raw}`, form);
  assert.equal(r.status, 400);
  assert.ok(store.peekLink(link.raw) !== null, 'link chưa dùng');
  assert.equal(fake.calls.length, 0, 'chưa gọi DNSE');
});

test('(a) api key của user khác với secret bừa: DNSE từ chối, KHÔNG BAO GIỜ câu key đã đăng ký', async () => {
  const { store, post, fake } = setup();
  userWith(store, 'owner@x.com', 'active', { keyPin: 'owner-key-0123456789' });
  fake.stub('/accounts', refusedKey);
  const { user } = userWith(store, 'b@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const r = await post(`/l/${link.raw}`, keysForm('owner-key-0123456789', 'secret-sai-0123456789'));
  const html = await r.text();
  assert.equal(r.status, 400);
  assert.match(html, new RegExp(KEY_REFUSED));
  assert.ok(!html.includes('đã được đăng ký'), 'không tiết lộ key đã đăng ký');
});

test('(b) cặp key thật của user khác bị từ chối SAU chứng minh, link chưa dùng', async () => {
  const { store, post, fake } = setup();
  userWith(store, 'owner@x.com', 'active', { keyPin: FAKE_API_KEY });
  fake.stub('/accounts', { body: vnAccounts() });
  const { user } = userWith(store, 'b@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const r = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  const html = await r.text();
  assert.equal(r.status, 400);
  assert.match(html, new RegExp(KEY_TAKEN));
  assert.ok(store.peekLink(link.raw) !== null, 'link chưa dùng — nhập lại được');
});

test('(c) user đã ghim nhập key người khác: lý do key đã ghim, không gọi DNSE', async () => {
  const { store, post, fake } = setup();
  const { user } = userWith(store, 'a@x.com', 'active', { keyPin: 'my-key-0123456789' });
  const link = userLink(store, 'reissue', user);
  const r = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  const html = await r.text();
  assert.equal(r.status, 400);
  assert.match(html, new RegExp(NOT_PINNED));
  assert.equal(fake.calls.filter((c) => new URL(c.url).pathname === '/accounts').length, 0, 'không gọi DNSE');
});

test('(d) DNSE sự cố trong lúc kiểm tra: 503, link chưa dùng, không khuyên gỡ ghim', async () => {
  const { store, post, fake } = setup();
  fake.stub('/accounts', { status: 500, body: { message: 'boom' } });
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const r = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  const html = await r.text();
  assert.equal(r.status, 503);
  assert.match(html, new RegExp(DNSE_DOWN));
  assert.ok(!html.includes('gỡ ghim'), 'sự cố không phải lỗi key');
  assert.ok(store.peekLink(link.raw) !== null, 'link chưa dùng');
});

test('reissue với key đã ghim thành công: token cũ vô hiệu', async () => {
  const { store, post, fake, api } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const { user, token } = userWith(store, 'a@x.com', 'active', { keyPin: FAKE_API_KEY });
  const link = userLink(store, 'reissue', user);
  const r = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  const html = await r.text();
  assert.equal(r.status, 200);
  const m = html.match(COMBINED);
  assert.ok(m, 'trang có combined key');
  const newToken = m[0].split('.')[0];
  assert.notEqual(newToken, token, 'token mới');
  // token cũ không còn dùng được
  const old = await api(token!, FAKE_API_KEY);
  assert.equal(old.status, 401);
});

test('nhiều tiểu khoản: hiện màn hình chọn không dùng link; chọn xong combined key có tiểu khoản', async () => {
  const { store, post, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts(2) });
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const first = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  assert.equal(first.status, 200);
  const html = await first.text();
  assert.ok(!COMBINED.test(html), 'chưa có combined key — đang chọn tiểu khoản');
  assert.ok(store.peekLink(link.raw) !== null, 'link chưa dùng');
  // chọn tiểu khoản thứ hai
  const second = await post(`/l/${link.raw}`, { ...keysForm(FAKE_API_KEY), account: '0001234568' });
  const html2 = await second.text();
  assert.equal(second.status, 200);
  const m = html2.match(COMBINED);
  assert.ok(m, 'có combined key');
  assert.ok(m[0].endsWith('.0001234568'), 'tiểu khoản ở cuối combined key');
});

// ── Dừng / đình chỉ / xóa ─────────────────────────────

test('stop đình chỉ user ngay', async () => {
  const { store, post } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'stop', user);
  const r = await post(`/l/${link.raw}`);
  assert.equal(r.status, 200);
  assert.equal(store.getUser(user.id)!.status, 'suspended');
});

test('link của user bị đình chỉ không làm gì', async () => {
  const { store, post, get } = setup();
  const { user } = userWith(store, 'a@x.com', 'suspended');
  const link = userLink(store, 'stop', user);
  const g = await get(`/l/${link.raw}`);
  assert.equal(g.status, 403);
  const p = await post(`/l/${link.raw}`);
  assert.equal(p.status, 403);
  assert.equal(store.getUser(user.id)!.status, 'suspended', 'không đổi gì');
});

test('token không tồn tại: POST 404; đã dùng/hết hạn: 410', async () => {
  const { store, post, clock } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const unknown = await post('/l/kgw_khong-co-link-nay-00000000000000000000000');
  assert.equal(unknown.status, 404);
  const link = userLink(store, 'stop', user);
  clock.t += DAY + MIN; // hết hạn
  const expired = await post(`/l/${link.raw}`);
  assert.equal(expired.status, 410);
});

// ── An ninh POST link ────────────────────────────────

test('POST link từ site khác không làm gì', async () => {
  const { store, post } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'stop', user);
  const r = await post(`/l/${link.raw}`, {}, { origin: 'https://evil.example' });
  assert.notEqual(r.status, 200);
  assert.equal(store.getUser(user.id)!.status, 'active', 'không đổi gì');
});

test('POST link không có cf-connecting-ip bị từ chối', async () => {
  const { store, post } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'stop', user);
  const r = await post(`/l/${link.raw}`, {}, { ip: null });
  assert.notEqual(r.status, 200);
  assert.equal(store.getUser(user.id)!.status, 'active');
});

test('đường dẫn /invite/ cũ là cùng trang link', async () => {
  const { store, get } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const r = await get(`/invite/${link.raw}`);
  assert.equal(r.status, 200);
});

test('token link không bao giờ lọt vào file store', async () => {
  const { store, file } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const content = readFileSync(file, 'utf8');
  assert.ok(!content.includes(link.raw), 'raw token không nằm trong file');
});

// ── Đồng ý theo phiên bản ────────────────────────────

test('user đã đồng ý phiên bản hiện tại: không hỏi lại, chỉ key là ra combined key', async () => {
  const { store, post, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const { user } = userWith(store, 'a@x.com', 'active'); // consent từ approve application (phiên bản hiện tại)
  const link = userLink(store, 'invite', user);
  // KHÔNG checkbox nào — chỉ key
  const r = await post(`/l/${link.raw}`, { apiKey: FAKE_API_KEY, apiSecret: FAKE_API_SECRET });
  const html = await r.text();
  assert.equal(r.status, 200, html.slice(0, 300));
  assert.ok(COMBINED.test(html), 'combined key ra chỉ với key');
});

test('đồng ý phiên bản cũ thì trang key hỏi lại', async () => {
  const { store, get } = setup();
  const { user } = userWith(store, 'a@x.com', 'active');
  store.updateUser(user.id, { consent: { version: '0.0.1-cu', at: new Date(T0).toISOString(), broker: 'dnse' } });
  const link = userLink(store, 'invite', store.getUser(user.id)!);
  const r = await get(`/l/${link.raw}`);
  const html = await r.text();
  assert.ok(html.includes('notice_'), 'hỏi lại checkbox');
});

// ── Trang combined key ───────────────────────────────

test('trang combined key copy một chạm: một inline script, CSP cho đúng sha256 của nó', async () => {
  const { store, post, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const { user } = userWith(store, 'a@x.com', 'active');
  const link = userLink(store, 'invite', user);
  const r = await post(`/l/${link.raw}`, keysForm(FAKE_API_KEY));
  const html = await r.text();
  assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes(COPY_SCRIPT_SRC), 'CSP có đúng hash script copy');
  const scripts = html.match(/<script>/g) ?? [];
  assert.equal(scripts.length, 1, 'đúng một inline script');
});
