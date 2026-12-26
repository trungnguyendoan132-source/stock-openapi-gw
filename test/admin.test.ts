/**
 * Trang admin: xác thực Access, CSRF Origin, tạo/sửa/đình chỉ/xóa user, gỡ ghim key, link mời một lần,
 * form nhập key DNSE, và hợp đồng nội dung guide dành cho AI agent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import { currentConsent, combinedKey, dnseOnly, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, seedOrderPipeline, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';
const NOTICE_ITEMS = DNSE_NOTICE.items;

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kb-admin-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  });
  const adminGet = (path: string, jwt = 'good') =>
    app.request(path, { headers: { 'cf-access-jwt-assertion': jwt } });
  const adminPost = (path: string, form: Record<string, string | string[]> = {}, opts: { jwt?: string; origin?: string | null } = {}) => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) for (const x of [v].flat()) body.append(k, x);
    const headers: Record<string, string> = { 'cf-access-jwt-assertion': opts.jwt ?? 'good', 'content-type': 'application/x-www-form-urlencoded' };
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
    return app.request(path, { method: 'POST', headers, body });
  };
  const apiGet = (path: string, token: string, apiKey = FAKE_API_KEY) =>
    app.request(path, { headers: { authorization: `Bearer ${combinedKey(token, apiKey)}` } });
  // Tiêu thụ link mời: nhập api key và secret DNSE mới ra combined key.
  // POST link phải cùng origin, có cf-connecting-ip, đủ đồng ý thông báo·cá nhân·tuổi
  const redeem = (code: string, keys: Record<string, string> = { apiKey: FAKE_API_KEY, apiSecret: FAKE_API_SECRET }) =>
    app.request(`/invite/${code}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'cf-connecting-ip': '198.51.100.7' },
      body: new URLSearchParams({ ...consentForm(), ...keys }),
    });
  return { store, fake, app, adminGet, adminPost, apiGet, redeem, orderLog };
}

/** Đủ checkbox: mọi mục thông báo + cá nhân + tuổi */
function consentForm(): Record<string, string> {
  const form: Record<string, string> = { privacy: 'on', age: 'on' };
  for (const n of NOTICE_ITEMS) form[`notice_${n.id}`] = 'on';
  return form;
}

function inviteCodeFrom(html: string): string {
  const m = /\/l\/([A-Za-z0-9_-]+)/.exec(html);
  assert.ok(m, 'không thấy link mời trong trang');
  return m[1];
}

// ── Trang quản trị ────────────────────────────────────────

test('trang admin yêu cầu đăng nhập Access hợp lệ', async () => {
  const { adminGet, app } = setup();
  assert.equal((await adminGet('/admin', 'bad')).status, 403);
  assert.equal((await app.request('/admin')).status, 403);
  assert.equal((await adminGet('/admin')).status, 200);
});

test('trang admin liệt kê user với tên đã escape', async () => {
  const { store, adminGet } = setup();
  store.createUser({ name: '<script>alert(1)</script>', mode: 'real', permissions: [] });
  const html = await (await adminGet('/admin')).text();
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('trang admin cho trình duyệt gửi Origin thật trên POST form của chính nó', async () => {
  const { adminGet } = setup();
  const r = await adminGet('/admin');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
});

test('POST admin không khớp Origin bị từ chối (CSRF)', async () => {
  const { store, adminPost } = setup();
  assert.equal((await adminPost('/admin/users', { name: 'x', mode: 'real' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await adminPost('/admin/users', { name: 'x', mode: 'real' }, { origin: null })).status, 403);
  assert.equal(store.listUsers().length, 0);
});

test('POST admin không đăng nhập Access bị từ chối', async () => {
  const { store, adminPost } = setup();
  assert.equal((await adminPost('/admin/users', { name: 'x', mode: 'real' }, { jwt: 'bad' })).status, 403);
  assert.equal(store.listUsers().length, 0);
});

test('tạo user lưu tên, chế độ và chỉ quyền đã biết', async () => {
  const { store, adminPost } = setup();
  const r = await adminPost('/admin/users', { name: 'Nguyễn Văn A', mode: 'real', perm: ['info', 'buy', 'hack'] });
  assert.equal(r.status, 303);
  const [u] = store.listUsers();
  assert.equal(u.name, 'Nguyễn Văn A');
  assert.equal(u.mode, 'real');
  assert.deepEqual(u.permissions, ['info', 'buy']);
});

test('cập nhật quyền', async () => {
  const { store, adminPost } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: ['info'] });
  await adminPost(`/admin/users/${u.id}`, { name: 'a', mode: 'real', perm: ['balance', 'sell'] });
  assert.deepEqual(store.getUser(u.id)!.permissions, ['balance', 'sell']);
});

test('đình chỉ chặn API và xóa cache DNSE; mở lại thì dùng được', async () => {
  const { store, fake, adminPost, apiGet } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: ['info'] });
  const { token } = store.redeemInvite(store.createInvite(u.id))!;
  store.updateUser(u.id, { consent: currentConsent(), keyPin: null });
  fake.stub('/accounts', { body: vnAccounts() });

  assert.equal((await apiGet('/api/me', token)).status, 200);
  const accountsCalls = () => fake.apiCalls().filter((c) => new URL(c.url).pathname === '/accounts').length;
  const afterFirst = accountsCalls();
  assert.equal((await apiGet('/api/me', token)).status, 200);
  assert.equal(accountsCalls(), afterFirst, 'lần hai dùng cache, không gọi lại /accounts');
  await adminPost(`/admin/users/${u.id}/suspend`);
  assert.equal((await apiGet('/api/me', token)).status, 403);
  await adminPost(`/admin/users/${u.id}/resume`);
  assert.equal((await apiGet('/api/me', token)).status, 200);
  assert.ok(accountsCalls() > afterFirst, 'đình chỉ phải xóa cache tài khoản DNSE — mở lại phải gọi lại /accounts');
});

test('unpin xóa ghim key DNSE', async () => {
  const { store, adminPost } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  store.updateUser(u.id, { keyPin: 'abc' });
  await adminPost(`/admin/users/${u.id}/unpin`);
  assert.equal(store.getUser(u.id)!.keyPin, null);
});

test('xóa user: token ngừng hoạt động', async () => {
  const { store, adminPost, apiGet } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: ['info'] });
  const { token } = store.redeemInvite(store.createInvite(u.id))!;
  await adminPost(`/admin/users/${u.id}/delete`);
  assert.equal(store.getUser(u.id), undefined);
  assert.equal((await apiGet('/api/me', token)).status, 401);
});

test('tạo link mời hiện link /l/ một lần hiệu lực 7 ngày', async () => {
  const { store, adminPost } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const html = await (await adminPost(`/admin/users/${u.id}/invite`)).text();
  assert.ok(html.includes(`${ORIGIN}/l/`));
  assert.ok(html.includes('7 ngày'));
  assert.equal(store.peekInvite(inviteCodeFrom(html))?.user.id, u.id);
});

test('trang link mời copy một chạm: một inline script, CSP cho đúng sha256 của nó', async () => {
  const { store, adminPost } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const r = await adminPost(`/admin/users/${u.id}/invite`);
  const html = await r.text();
  const link = `${ORIGIN}/l/${inviteCodeFrom(html)}`;
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'một inline script');
  assert.ok(!/<script[^>]*\ssrc=/.test(html), 'không script ngoài');
  const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
  const csp = r.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes(`script-src 'sha256-${hash}'`), 'CSP cho đúng script đó');
  assert.ok(csp.includes("default-src 'none'") && !/script-src[^;]*unsafe/.test(csp), 'không mở gì khác');
  assert.match(scripts[0][1], /navigator\.clipboard\.writeText/, 'copy vào clipboard');
  assert.ok(!scripts[0][1].includes('/l/'), 'link không nằm trong script');
  const box = /<p class="token"([^>]*)>([^<]+)<\/p>/.exec(html);
  assert.ok(box, 'ô link');
  assert.equal(box![2], link, 'ô chứa đúng link nên copy được đúng link');
  assert.match(box![1], /role="button"/);
  assert.match(box![1], /tabindex="0"/, 'dùng được bằng bàn phím');
  assert.match(html, /<p[^>]*id="copy-status"[^>]*role="status"/, 'thông báo được đọc lên');
});

test('trang admin tự nó không mang script', async () => {
  const { adminGet } = setup();
  const r = await adminGet('/admin');
  assert.ok(!(await r.text()).includes('<script'));
  assert.ok(!(r.headers.get('content-security-policy') ?? '').includes('script-src'));
});

test('lệnh gần đây hiện trên trang admin', async () => {
  const { adminGet, orderLog } = setup();
  orderLog.append({
    at: '2026-12-09T01:31:00.000Z', userId: 'u', userName: 'Nguyễn Văn A', email: null, mode: 'real', side: 'buy',
    code: 'HPG', qty: 100, type: 'market', price: null, outcome: 'accepted', orderNo: '0000999', message: '',
  });
  const html = await (await adminGet('/admin')).text();
  assert.ok(html.includes('HPG'));
  assert.ok(html.includes('0000999'));
});

// ── Link mời ─────────────────────────────────────────

test('mở link mời (GET) hiện nút và không tiêu thụ link', async () => {
  const { store, app } = setup();
  const u = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions: [] });
  const code = store.createInvite(u.id);

  for (let i = 0; i < 2; i += 1) {
    const r = await app.request(`/invite/${code}`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes('<form method="post"'));
    assert.match(html, /<input type="text" name="apiKey"[^>]*autocomplete="off"[^>]*required/);
    assert.match(html, /<input type="text" name="apiSecret"[^>]*autocomplete="off"[^>]*required/);
    assert.ok(html.includes('203.0.113.10'), 'hiện IP server trước khi tạo key (DNSE có thể yêu cầu khai báo)');
    assert.ok(!/kgw_[A-Za-z0-9_-]{20,}/.test(html), 'GET không lộ token');
  }
  assert.ok(store.peekInvite(code));
});

test('POST với key DNSE hiện một combined key đúng một lần; dùng được làm Bearer; POST thứ hai 410', async () => {
  const { store, fake, app, redeem } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const code = store.createInvite(u.id);

  const r = await redeem(code);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store, no-transform');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
  const html = await r.text();
  const combined = new RegExp(`kgw_[A-Za-z0-9_-]{40,}\\.${b64(FAKE_API_KEY)}\\.${b64(FAKE_API_SECRET)}`).exec(html)?.[0];
  assert.ok(combined, 'hiện token.apiKey.apiSecret thành một giá trị');
  assert.ok(html.includes('203.0.113.10'), 'các bước cài đặt nhắc IP server');
  assert.ok(html.includes(`${ORIGIN}/api`));

  const me = await app.request('/api/me', { headers: { authorization: `Bearer ${combined}` } });
  assert.equal(me.status, 200);
  assert.equal((await redeem(code)).status, 410);
});

test('form mời cần đủ hai key DNSE; form bị từ chối không tiêu thụ link', async () => {
  const { store, fake, app, redeem } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const code = store.createInvite(u.id);
  for (const keys of [{}, { apiKey: FAKE_API_KEY }, { apiKey: 'A', apiSecret: 'S S' }, { apiKey: 'k\x07ey', apiSecret: FAKE_API_SECRET }] as Record<string, string>[]) {
    const r = await redeem(code, keys);
    assert.equal(r.status, 400, JSON.stringify(keys));
    const html = await r.text();
    assert.ok(html.includes('<form method="post"'), 'hiện lại form');
    assert.ok(!/kgw_[A-Za-z0-9_-]{20,}/.test(html), 'không token trên form bị từ chối');
  }
  assert.ok(store.peekInvite(code), 'link vẫn dùng được');
  assert.equal((await app.request(`/invite/${code}`)).status, 200);
});

test('mã mời không có là 404', async () => {
  const { app } = setup();
  assert.equal((await app.request('/invite/nope')).status, 404);
  assert.equal((await app.request('/invite/nope', { method: 'POST', headers: { origin: ORIGIN, 'cf-connecting-ip': '198.51.100.7' } })).status, 404);
});

test('dùng link mời mới xóa cache DNSE của user', async () => {
  const { store, fake, apiGet, redeem } = setup();
  const u = store.createUser({ name: 'a', mode: 'real', permissions: ['info'] });
  const first = store.redeemInvite(store.createInvite(u.id))!;
  seedOrderPipeline(fake);
  await apiGet('/api/stocks/HPG', first.token);

  // Lần dùng đầu đã ghim key nên link mời mới cũng phải cùng key đó (key khác cần operator gỡ ghim trước)
  const html = await (await redeem(store.createInvite(u.id), { apiKey: FAKE_API_KEY, apiSecret: FAKE_API_SECRET })).text();
  const second = /kgw_[A-Za-z0-9_-]{40,}/.exec(html)![0];
  assert.equal((await apiGet('/api/stocks/HPG', first.token)).status, 401);
  assert.equal((await apiGet('/api/stocks/HPG', second)).status, 200);
});

// ── Guide cho AI ─────────────────────────────────────

test('guide cho AI công khai và mô tả các endpoint', async () => {
  const { app } = setup();
  const r = await app.request('/guide');
  assert.equal(r.status, 200);
  const text = await r.text();
  for (const p of ['/api/me', '/api/stocks/', '/api/balance', '/api/orders/buy', 'confirm']) {
    assert.ok(text.includes(p), `guide nhắc ${p}`);
  }
});

test('địa chỉ gốc phục vụ cùng guide đó, nên AI chỉ cần domain', async () => {
  const { app } = setup();
  const r = await app.request('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/plain.*utf-8/i);
  assert.equal(await r.text(), await (await app.request('/guide')).text());
});

test('guide nói người đọc cách được dùng, và AI bắt đầu bằng /api/me', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /link mời/i);
  assert.match(text, /combined key[\s\S]{0,200}GET \/api\/me|GET \/api\/me[\s\S]{0,200}combined key/);
});

test('guide viết cho AI agent có kho bí mật (Muse, Grok Bot): bí mật chỉ ở đó, không bao giờ link mời', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /Muse/);
  assert.match(text, /Grok Bot/);
  assert.ok(text.includes('gw.test'), 'nêu host bí mật thuộc về');
  assert.match(text, /kho bí mật/);
  assert.match(text, /\/l\//, 'cảnh báo AI tránh link email');
  assert.ok(!text.includes('203.0.113.10'), 'guide công khai không hiện IP server');
});

test('guide dẫn user từng bước, để các bước của sàn cho trang user mở', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /Bước 1[\s\S]*Bước 2[\s\S]*Bước 3[\s\S]*Bước 4/, 'các bước đánh số theo thứ tự');
  assert.match(text, /Bước 1[\s\S]*\/apply/, 'bước 1 là đăng ký ở /apply');
  assert.match(text, /LightSpeed API/, 'nêu nơi lấy key DNSE');
  assert.ok(text.includes(`${ORIGIN}/stock_openapi_gw.py`), 'chỉ agent tới client sẵn có');
  assert.match(text, /Không được tự viết code/, 'bảo agent không tự viết code API');
  assert.ok(text.includes('STOCK_OPENAPI_GW_CREDENTIAL'));
});

test('guide theo flow mời: trang mời tạo combined key, không ai tự nối tay', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /Bước 3[\s\S]*combined key[\s\S]*Bước 4/, 'bước 3: user tạo key ở trang mời');
  assert.match(text, /Không được bắt người dùng tự nối/, 'AI không bắt người dùng nối các giá trị');
});

test('luật AI đầu tiên: thử me trước, thiếu credential hay 401 thì mở ngay màn hình nhập kho bí mật', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  const rules = text.split('## AI phải tuân thủ')[1].split('\n## ')[0];
  const first = rules.split('\n- ')[1];
  assert.match(first, /^Việc đầu tiên/, 'là luật đầu tiên');
  assert.match(first, /GET \/api\/me/);
  assert.match(first, /401/);
  assert.match(first, /màn hình nhập kho bí mật/);
  assert.match(first, /Không được chờ người dùng/);
  assert.match(first, /me chưa thành công thì không được gọi stock, balance/);
  const second = rules.split('\n- ')[2];
  assert.match(second, /^Luôn kèm số tiểu khoản/, 'luật hai: luôn kèm số tiểu khoản');
  assert.match(second, /không rõ/, 'accounts null thì nói không rõ');
  assert.match(second, /đoán/, 'không đoán');
  assert.ok(text.includes('"accounts"'), 'tài liệu mô tả trường accounts của me');
});

test('guide bắt AI hỏi số lượng khi user chưa nói', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  const rules = text.split('## AI phải tuân thủ')[1].split('\n## ')[0];
  assert.match(rules, /không nói số lượng thì bắt buộc hỏi/);
  assert.match(rules, /Không được đoán số lượng/);
  assert.match(rules, /Lô chẵn TTCK Việt Nam là 100/, 'nêu lô chẵn TTCK VN');
});

test('guide không bao giờ cho đọc notFound ngay sau lệnh là "không khớp gì", và bảo AI tải lại client cũ', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /"notFound": chưa thấy[^\n]*kiểm lại/, 'notFound nghĩa là kiểm lại, không phải bằng chứng không khớp');
  assert.match(text, /curl -fsSLO [^\n]*stock_openapi_gw\.py/, 'lệnh không biết nghĩa là client cũ: tải lại');
  assert.match(text, /TUYỆT ĐỐI không gửi lại/, 'không gửi lại khi không rõ');
});

test('guide liệt kê lệnh mới, giải thích kiểm khớp, tài liệu endpoint mới', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  for (const cmd of ['chart HPG', 'orderbook HPG', 'search', 'profile HPG', 'index VNINDEX', 'cash', 'orders', 'fills',
    'order-status', 'available HPG', 'cancel', 'modify', '--type']) {
    assert.ok(text.includes(cmd), `usage liệt kê ${cmd}`);
  }
  for (const s of ['filled', 'partial', 'open', 'unknown', 'notFound']) assert.ok(text.includes(`"${s}"`), `giải thích fill.status ${s}`);
  assert.match(text, /10 giây|duplicate/, 'nhắc chống trùng lệnh');

  for (const p of ['/api/stocks/search', '/api/stocks/', '/api/index/', '/api/cash', '/api/orders/open', '/api/orders/filled', '/api/orders/available',
    '/api/orders/cancel', '/api/orders/modify', '"fill"']) {
    assert.ok(text.includes(p), `tài liệu nhắc ${p}`);
  }
});

test('guide bảo AI gọi server này là "server trung gian", không bao giờ relay', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  const lines = text.split('\n').filter((l) => /relay|đấu nối trực tiếp/i.test(l) && !/server trung gian/i.test(l));
  assert.equal(lines.length, 0, `không chữ relay ngoài luật cấm: ${lines[0] ?? ''}`);
  assert.match(text, /server trung gian[^\n]*Không được dùng chữ relay/);
});

test('guide mô tả OTP: trading token 8 giờ, các lệnh otp, không hỏi mã OTP khi chưa cần', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /otp-verify/, 'có lệnh otp-verify');
  assert.match(text, /otp-email|otp-smart/, 'có lệnh xin OTP');
  assert.match(text, /trading token/i);
  assert.match(text, /8 giờ/);
});

test('trang combined key bảo người dùng dán vào màn hình nhập agent đang mở sẵn', async () => {
  const { store, fake, redeem } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const html = await (await redeem(store.createInvite(u.id))).text();
  assert.match(html, /màn hình nhập|kho bí mật/);
});

test('guide và trang mời đặt connector và bí mật cùng một tên cố định (Grok Bot: tên biến môi trường)', async () => {
  const { store, fake, app, redeem } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const guide = await (await app.request('/')).text();
  assert.match(guide, /connector[^\n]*stock-openapi-gw/, 'guide cố định tên connector');
  assert.match(guide, /STOCK_OPENAPI_GW_CREDENTIAL/, 'guide nêu tên biến môi trường');
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const reveal = await (await redeem(store.createInvite(u.id))).text();
  assert.match(reveal, /stock-openapi-gw/, 'trang mời dùng cùng tên');
});

test('trang mời bảo người dùng tự cài AI agent (Muse, Grok Bot)', async () => {
  const { store, fake, app, redeem } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const u = store.createUser({ name: 'a', mode: 'real', permissions: [] });
  const code = store.createInvite(u.id);
  const prompt = await (await app.request(`/invite/${code}`)).text();
  const reveal = await (await redeem(code)).text();
  for (const html of [prompt, reveal]) {
    assert.match(html, /Muse/);
    assert.match(html, /Grok Bot/);
  }
  assert.match(reveal, /kho bí mật/);
  assert.match(reveal, /chat/, 'nói không dán giá trị vào chat');
});

test('guide không dạy cách đăng nhập DNSE — đó là việc của user trên trang sàn', async () => {
  const { app } = setup();
  const text = await (await app.request('/')).text();
  assert.match(text, /Đăng nhập DNSE, xác thực, cấp key là việc của chính người dùng/);
  assert.doesNotMatch(text, /mật khẩu DNSE của user/, 'không hỏi mật khẩu');
});
