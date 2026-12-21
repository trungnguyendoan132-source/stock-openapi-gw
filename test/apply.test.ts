import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type ApplicationInput, type LinkKind, type User } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp, type Deps } from '../src/app.ts';
import { Mailer, type MailMessage, type SendFn } from '../src/mailer.ts';
import type { HasMailDomain } from '../src/public-guard.ts';
import { applyBlockers, applyOpen } from '../src/apply.ts';
import { purgeAndNotify } from '../src/link-mail.ts';
import { AGE_TEXT, PRIVACY_ITEMS } from '../src/notice.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import { esc } from '../src/pages.ts';
import { combinedKey, dnseOnly, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

const NOTICE_ITEMS = DNSE_NOTICE.items;
const NOTICE_VERSION = DNSE_NOTICE.version;

const ORIGIN = 'https://gw.test';
const CONTACT = 'help@example.com';
const BUDGET = { confirm: 50, recover: 20, admin: 30, monthly: 2700 };
/** 2026-12-11 12:00:00 giờ VN */
const T0 = Date.UTC(2026, 11, 11, 3, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TURNSTILE = 'https://challenges.cloudflare.com';
const IGNORE = 'Nếu bạn không đăng ký, hãy bỏ qua email này.';

type Form = Record<string, string | string[]>;

interface Opts { open?: boolean; mailer?: boolean; turnstile?: boolean; contact?: boolean; mx?: HasMailDomain }

function setup(o: Opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-apply-'));
  const clock = { t: T0 };
  const now = () => clock.t;
  const store = new Store(join(dir, 'users.json'), now);
  store.setMeta({ applyOpen: o.open ?? true });
  const sent: MailMessage[] = [];
  /** gate: giữ ở trạng thái đang gửi (chưa trả 'sent' tới khi thả) */
  const mail: { fail: boolean; gate: Promise<void> | null } = { fail: false, gate: null };
  const send: SendFn = async (m) => {
    if (mail.fail) return { ok: false, status: 500 };
    sent.push(m);
    if (mail.gate) await mail.gate;
    return { ok: true, status: 200 };
  };
  const mailer = new Mailer({ file: join(dir, 'mail.json'), send, now, budget: BUDGET });
  const turnstile: { token: string; ip: string }[] = [];
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const deps: Deps = {
    store,
    brokers: dnseOnly(fakeDnseDeps(fake, now)),
    orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
    now,
    mailer: o.mailer === false ? undefined : mailer,
    verifyTurnstile: o.turnstile === false ? undefined : async (token, ip) => {
      turnstile.push({ token, ip });
      return token === 'pass';
    },
    turnstileSiteKey: 'site-key-test',
    hasMailDomain: o.mx ?? (async (domain) => domain !== 'nomail.example'),
    operatorContact: o.contact === false ? null : CONTACT,
  };
  const app = createApp(deps);
  let ipSeq = 0;
  /** mỗi request một IP khác nhau (không dính giới hạn IP) */
  const freshIp = () => `198.51.100.${++ipSeq}`;
  /** mail đi sau response: nhận response xong chờ gửi mail và lưu link hoàn tất rồi mới trả */
  const post = async (
    path: string,
    form: Form = {},
    h: { ip?: string | null; origin?: string | null; secFetchSite?: string } = {},
  ) => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) for (const x of [v].flat()) body.append(k, x);
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    const ip = h.ip === undefined ? freshIp() : h.ip;
    if (ip !== null) headers['cf-connecting-ip'] = ip;
    if (h.origin !== null) headers.origin = h.origin ?? ORIGIN;
    if (h.secFetchSite) headers['sec-fetch-site'] = h.secFetchSite;
    const r = await app.request(path, { method: 'POST', headers, body });
    await settle();
    return r;
  };
  return { store, clock, sent, mail, mailer, turnstile, fake, deps, app, post, freshIp };
}

function applyForm(email: string, over: Record<string, string | string[] | undefined> = {}): Form {
  const form: Record<string, string | string[] | undefined> = {
    email,
    name: 'Nguyễn Văn A',
    mode: 'real',
    perm: ['info', 'balance'],
    reason: 'xem tài khoản qua Muse',
    privacy: 'on',
    age: 'on',
    'cf-turnstile-response': 'pass',
  };
  for (const n of NOTICE_ITEMS) form[`notice_${n.id}`] = 'on';
  Object.assign(form, over);
  const out: Form = {};
  for (const [k, v] of Object.entries(form)) if (v !== undefined) out[k] = v;
  return out;
}

const recoverForm = (email: string, purpose = 'reissue'): Form => ({ email, purpose, 'cf-turnstile-response': 'pass' });

function input(email: string, name = 'Người đăng ký'): ApplicationInput {
  return { email, name, mode: 'real', permissions: ['info'], reason: 'thử nghiệm', consent: { version: NOTICE_VERSION, at: new Date(T0).toISOString() } };
}

function pending(store: Store, email: string) {
  const a = store.upsertApplication(input(email));
  store.confirmApplication(a.id);
  return a;
}

/** Đưa user có mail vào trạng thái đó. active/suspended trả kèm access token */
function userWith(store: Store, email: string, status: User['status']): { user: User; token: string | null } {
  const a = pending(store, email);
  const u = store.approveApplication(a.id, 'real', ['info', 'balance']);
  const token = status === 'approved' ? null : store.issueToken(u.id);
  if (status === 'suspended') store.updateUser(u.id, { status: 'suspended' });
  return { user: store.getUser(u.id)!, token };
}

function tokenIn(m: MailMessage): string | null {
  const x = new RegExp(`${ORIGIN}/l/([A-Za-z0-9_-]+)`).exec(m.text);
  return x ? x[1] : null;
}

function assertSent(r: Response) {
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/apply/sent');
}

/** Chờ mọi promise đang chờ xong (gửi giả, lưu link). Gửi giả không dùng timer */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// ── Điều kiện mở ─────────────────────────────────────────

test('closed unless mailer, turnstile, contact and the switch are all set', async () => {
  for (const missing of ['open', 'mailer', 'turnstile', 'contact'] as const) {
    const s = setup({ [missing]: false });
    assert.equal(applyOpen(s.deps), false, missing);
    const html = await (await s.app.request('/apply')).text();
    assert.match(html, /Hiện không nhận đăng ký/, missing);
    assert.ok(!html.includes('name="email"'), missing);
    const r = await s.post('/apply', applyForm('a@example.com'));
    assert.equal(r.status, 503, missing);
    assert.equal(s.sent.length, 0, missing);
    assert.equal(s.store.listApplications().length, 0, missing);
  }
  const s = setup();
  assert.equal(applyOpen(s.deps), true);
  const html = await (await s.app.request('/apply')).text();
  assert.match(html, /name="email"/);
  assertSent(await s.post('/apply', applyForm('a@example.com')));
  assert.equal(s.sent.length, 1);
});

test('/apply opens with the switch, mail, Turnstile and contact, without PIN_SECRET', async () => {
  const s = setup();
  assert.deepEqual(applyBlockers(s.deps), []);
  const r = await s.app.request('/apply');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /name="email"/);
});

test('the apply form has every notice item, privacy, age and the name help', async () => {
  const s = setup();
  const html = await (await s.app.request('/apply')).text();
  for (const n of NOTICE_ITEMS) {
    assert.ok(html.includes(`name="notice_${n.id}"`), n.id);
    assert.ok(html.includes(esc(n.text)), n.id);
  }
  assert.ok(html.includes('name="privacy"'));
  assert.ok(html.includes('href="/privacy" target="_blank" rel="noopener"'), 'the privacy page opens in a new tab and keeps the form');
  assert.ok(html.includes('name="age"'));
  assert.ok(html.includes(esc(AGE_TEXT)));
  assert.ok(html.includes('Họ tên (nên dùng tên thật)'));
  assert.ok(html.includes('Operator dùng để xác minh đơn và nhận ra bạn trong nhật ký lệnh. Nên dùng tên thật.'));
  assert.ok(html.includes('data-sitekey="site-key-test"'));
});

// ── Kiểm tra ─────────────────────────────────────────────

test('missing consent item → 400 and no mail', async () => {
  const s = setup();
  for (const field of [...NOTICE_ITEMS.map((n) => `notice_${n.id}`), 'privacy', 'age']) {
    const r = await s.post('/apply', applyForm('a@example.com', { [field]: undefined }));
    assert.equal(r.status, 400, field);
    const html = await r.text();
    assert.ok(html.includes('value="a@example.com"'), `${field}: the form is shown again with what was typed`);
  }
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.listApplications().length, 0);
  assert.equal(s.turnstile.length, 0, 'validation runs before Turnstile');
});

test('bad fields → 400 and no mail', async () => {
  const s = setup();
  const bad: Record<string, string | undefined>[] = [
    { email: 'not-an-email' },
    { name: '' },
    { name: 'a'.repeat(31) },
    { name: '\u202E\u0007' },
    { reason: '' },
    { reason: 'a'.repeat(201) },
    { mode: 'paper' },
    { perm: undefined },
  ];
  for (const over of bad) {
    const r = await s.post('/apply', applyForm('a@example.com', over));
    assert.equal(r.status, 400, JSON.stringify(over));
  }
  assert.equal(s.sent.length, 0);
});

test('an address longer than 254 characters → 400 and no mail', async () => {
  const s = setup();
  // cắt 254 ký tự vẫn là dạng địa chỉ mail (a@bbb…b.co): không được gửi tới địa chỉ cắt
  const long = `a@${'b'.repeat(249)}.com`;
  assert.equal(long.length, 255);
  const r = await s.post('/apply', applyForm(long));
  assert.equal(r.status, 400);
  assert.ok((await r.text()).includes(`value="${long.slice(0, 254)}"`), 'the form shows what fits in the field');
  userWith(s.store, long.slice(0, 254), 'active');
  assert.equal((await s.post('/recover', recoverForm(long))).status, 400);
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.listApplications().length, 0);
});

test('failed Turnstile or a domain without mail → 400 and no mail', async () => {
  const s = setup();
  assert.equal((await s.post('/apply', applyForm('a@example.com', { 'cf-turnstile-response': 'bot' }))).status, 400);
  assert.equal((await s.post('/apply', applyForm('a@nomail.example'))).status, 400);
  assert.equal((await s.post('/recover', { ...recoverForm('a@example.com'), 'cf-turnstile-response': 'bot' })).status, 400);
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.listApplications().length, 0);
});

test('an MX lookup that hangs counts as no mail domain after 3 seconds', async (t) => {
  let asked = false;
  const s = setup({ mx: () => { asked = true; return new Promise<boolean>(() => {}); } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = Promise.resolve(s.post('/apply', applyForm('a@slow.example')));
  while (!asked) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(2999);
  await new Promise((r) => setImmediate(r));
  let done = false;
  void request.then(() => { done = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false, 'still waiting just before 3 seconds');
  t.mock.timers.tick(1);
  const r = await request;
  assert.equal(r.status, 400);
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.listApplications().length, 0);
});

test('Turnstile gets the raw cf-connecting-ip', async () => {
  const s = setup();
  await s.post('/apply', applyForm('a@example.com'), { ip: '2001:db8:1:2::abcd' });
  assert.deepEqual(s.turnstile, [{ token: 'pass', ip: '2001:db8:1:2::abcd' }]);
});

// ── Lặp cùng địa chỉ ────────────────────────────────────

test('repeat applications send at most one mail', async () => {
  const s = setup();
  const responses: Response[] = [];
  for (let i = 0; i < 5; i++) {
    s.clock.t += 10_000;
    responses.push(await s.post('/apply', applyForm('Same@Example.com', { name: `Tên${i}` })));
  }
  for (const r of responses) assertSent(r);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].to, 'same@example.com');
});

test('a throttled resend leaves the delivered link working', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) {
    s.clock.t += 10_000;
    assertSent(await s.post('/apply', applyForm('same@example.com', { name: `Tên${i}` })));
  }
  assert.equal(s.sent.length, 1);
  const token = tokenIn(s.sent[0]);
  assert.ok(token);
  const found = s.store.peekLink(token);
  assert.equal(found?.kind, 'confirm');
  assert.equal(found?.application?.name, 'Tên0', 'throttled POSTs did not replace the application');
  assert.equal(s.store.listApplications().length, 1);
  assert.ok(s.store.useLink(token, 'confirm'), 'the link in the one mail still confirms');
});

test('five applications for one address at once send one mail, and its link confirms', async () => {
  const s = setup();
  const responses = await Promise.all(
    Array.from({ length: 5 }, (_, i) => s.post('/apply', applyForm('same@example.com', { name: `Tên${i}` }))),
  );
  for (const r of responses) assertSent(r);
  assert.equal(s.sent.length, 1);
  const token = tokenIn(s.sent[0]);
  assert.ok(token);
  assert.equal(s.store.listApplications().length, 1);
  const r = await s.post(`/l/${token}`);
  assert.equal(r.status, 200);
  assert.equal(s.store.findApplicationByEmail('same@example.com')?.state, 'pending');
});

test('a failed send changes nothing', async () => {
  const s = setup();
  s.mail.fail = true;
  assertSent(await s.post('/apply', applyForm('new@example.com')));
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.listApplications().length, 0, 'no application saved');

  s.mail.fail = false;
  assertSent(await s.post('/apply', applyForm('a@example.com', { name: 'Đầu tiên' })));
  const first = tokenIn(s.sent[0]);
  assert.ok(first);
  s.clock.t += 11 * MIN;
  s.mail.fail = true;
  assertSent(await s.post('/apply', applyForm('a@example.com', { name: 'Thứ hai' })));
  assert.equal(s.store.findApplicationByEmail('a@example.com')?.name, 'Đầu tiên', 'application not replaced');
  assert.equal(s.store.peekLink(first)?.kind, 'confirm', 'earlier link still works');
});

// ── Mail theo trạng thái ───────────────────────────────────────

test('pending applicant can cancel from the status mail', async () => {
  const s = setup();
  const a = pending(s.store, 'p@example.com');
  assertSent(await s.post('/apply', applyForm('p@example.com', { name: 'Tên khác' })));
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].text, /đã được tiếp nhận và đang chờ xử lý/);
  const token = tokenIn(s.sent[0]);
  assert.ok(token);
  const found = s.store.peekLink(token);
  assert.equal(found?.kind, 'cancel');
  assert.equal(found?.application?.id, a.id);
  const now = s.store.findApplicationByEmail('p@example.com');
  assert.equal(now?.state, 'pending');
  assert.equal(now?.name, 'Người đăng ký', 'the pending application is left as it was');

  const r = await s.post(`/l/${token}`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Đã hủy đăng ký/);
  assert.equal(s.store.findApplicationByEmail('p@example.com'), undefined, 'cancelled');
});

test('each state sends the mail from the table', async () => {
  const cases: { state: 'unconfirmed' | 'pending' | User['status']; subject: string; link: LinkKind | null; ttl?: number }[] = [
    { state: 'unconfirmed', subject: '[Trung gian chứng khoán VN] Xác nhận đăng ký', link: 'confirm', ttl: DAY },
    { state: 'pending', subject: '[Trung gian chứng khoán VN] Đăng ký đang được xem xét', link: 'cancel', ttl: DAY },
    { state: 'approved', subject: '[Trung gian chứng khoán VN] Link mời', link: 'invite', ttl: 7 * DAY },
    { state: 'active', subject: '[Trung gian chứng khoán VN] Nhận lại combined key', link: 'reissue', ttl: DAY },
    { state: 'suspended', subject: '[Trung gian chứng khoán VN] Thông báo tài khoản', link: null },
  ];
  for (const c of cases) {
    const s = setup();
    const email = 'who@example.com';
    let subjectId: string;
    let older: string | null = null;
    if (c.state === 'unconfirmed' || c.state === 'pending') {
      const a = c.state === 'unconfirmed' ? s.store.upsertApplication(input(email)) : pending(s.store, email);
      subjectId = a.id;
      if (c.link) older = s.store.createLink(c.link, { applicationId: a.id }, DAY);
    } else {
      const { user } = userWith(s.store, email, c.state);
      subjectId = user.id;
      if (c.link) older = s.store.createLink(c.link, { userId: user.id }, DAY);
    }

    assertSent(await s.post('/apply', applyForm(email, { name: 'Tên mới' })));
    assert.equal(s.sent.length, 1, c.state);
    const m = s.sent[0];
    assert.equal(m.to, email);
    assert.equal(m.subject, c.subject, c.state);
    assert.ok(m.text.includes(IGNORE), c.state);
    assert.ok(!m.text.includes('Tên mới') && !m.html.includes('Tên mới'), `${c.state}: no applicant text in the mail`);
    if (c.link === null) {
      assert.equal(tokenIn(m), null, c.state);
      assert.ok(m.text.includes(CONTACT), `${c.state}: names the operator contact`);
      continue;
    }
    const token = tokenIn(m);
    assert.ok(token, c.state);
    assert.ok(m.html.includes(`${ORIGIN}/l/${token}`), c.state);
    assert.ok(m.text.includes(c.ttl === DAY ? '24 giờ' : '7 ngày'), `${c.state}: says how long the link lasts`);
    const found = s.store.peekLink(token);
    assert.equal(found?.kind, c.link, c.state);
    assert.equal(found?.user?.id ?? found?.application?.id, subjectId, c.state);
    assert.equal(s.store.peekLink(older!), null, `${c.state}: the older link no longer works`);
    if (c.state === 'unconfirmed') {
      const a = s.store.findApplicationByEmail(email);
      assert.equal(a?.id, subjectId, 'same application id');
      assert.equal(a?.name, 'Tên mới', 'unconfirmed application takes the new content');
    }
    s.clock.t += c.ttl! - MIN;
    assert.ok(s.store.peekLink(token), `${c.state}: still valid just before ${c.ttl! / DAY} day(s)`);
    s.clock.t += 2 * MIN;
    assert.equal(s.store.peekLink(token), null, `${c.state}: expired after ${c.ttl! / DAY} day(s)`);
  }
});

test('a new address gets a confirm link and an unconfirmed application with the consent', async () => {
  const s = setup();
  assertSent(await s.post('/apply', applyForm(' New@Example.com ', { mode: 'real', perm: ['info', 'buy', 'hack'] })));
  const a = s.store.findApplicationByEmail('new@example.com');
  assert.ok(a);
  assert.equal(a.state, 'unconfirmed');
  assert.equal(a.mode, 'real');
  assert.deepEqual(a.permissions, ['info', 'buy']);
  assert.deepEqual(a.consent, { version: NOTICE_VERSION, at: new Date(T0).toISOString(), broker: 'dnse' });
  assert.equal(s.sent[0].subject, '[Trung gian chứng khoán VN] Xác nhận đăng ký');
  assert.equal(s.store.peekLink(tokenIn(s.sent[0])!)?.application?.id, a.id);
});

// ── /recover ──────────────────────────────────────────

test('recover with no record sends nothing', async () => {
  const s = setup();
  assertSent(await s.post('/recover', recoverForm('nobody@example.com')));
  assertSent(await s.post('/recover', recoverForm('nobody@example.com', 'stop')));
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.listApplications().length, 0);
});

test('recover mails a reissue or a stop link to an active user', async () => {
  const s = setup();
  const { user } = userWith(s.store, 'u@example.com', 'active');
  assertSent(await s.post('/recover', recoverForm('U@example.com')));
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].subject, '[Trung gian chứng khoán VN] Nhận lại combined key');
  assert.equal(s.store.peekLink(tokenIn(s.sent[0])!)?.kind, 'reissue');
  assert.equal(s.store.peekLink(tokenIn(s.sent[0])!)?.user?.id, user.id);

  s.clock.t += 11 * MIN;
  assertSent(await s.post('/recover', recoverForm('u@example.com', 'stop')));
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[1].subject, '[Trung gian chứng khoán VN] Yêu cầu ngừng sử dụng');
  assert.equal(s.store.peekLink(tokenIn(s.sent[1])!)?.kind, 'stop');
  assert.equal(s.mailer.stats().sent.recover, 2, 'both use the recover budget');
  assert.equal(s.mailer.stats().sent.confirm, 0);
});

test('recover follows the table for every other state', async () => {
  const cases: { state: 'unconfirmed' | 'pending' | User['status']; link: LinkKind | null }[] = [
    { state: 'unconfirmed', link: 'confirm' },
    { state: 'pending', link: 'cancel' },
    { state: 'approved', link: 'invite' },
    { state: 'suspended', link: null },
  ];
  for (const c of cases) {
    for (const purpose of ['reissue', 'stop']) {
      const s = setup();
      const email = 'who@example.com';
      if (c.state === 'unconfirmed') s.store.upsertApplication(input(email));
      else if (c.state === 'pending') pending(s.store, email);
      else userWith(s.store, email, c.state);
      assertSent(await s.post('/recover', recoverForm(email, purpose)));
      assert.equal(s.sent.length, 1, `${c.state}/${purpose}`);
      const token = tokenIn(s.sent[0]);
      assert.equal(token === null ? null : s.store.peekLink(token)?.kind, c.link, `${c.state}/${purpose}`);
      if (c.state === 'unconfirmed') assert.equal(s.store.findApplicationByEmail(email)?.name, 'Người đăng ký', 'recover does not touch the application');
    }
  }
});

test('recover restarts the 24 hours of an unconfirmed application', async () => {
  const s = setup();
  assertSent(await s.post('/apply', applyForm('a@example.com')));
  s.clock.t += 23 * HOUR;
  assertSent(await s.post('/recover', recoverForm('a@example.com')));
  assert.equal(s.sent.length, 2);
  const token = tokenIn(s.sent[1]);
  assert.ok(token);
  s.clock.t += 23 * HOUR;
  s.store.purgeExpired(); // server dọn mỗi giờ
  const a = s.store.findApplicationByEmail('a@example.com');
  assert.equal(a?.state, 'unconfirmed', 'still there 23 hours after the second mail');
  assert.equal(a?.name, 'Nguyễn Văn A', 'same content');
  assert.equal((await s.post(`/l/${token}`)).status, 200, 'the mailed link confirms');
  assert.equal(s.store.findApplicationByEmail('a@example.com')?.state, 'pending');
});

test('the answer does not wait for the mail send', async () => {
  for (const [path, form, kind] of [
    ['/recover', recoverForm('u@example.com'), 'reissue'],
    ['/apply', applyForm('new@example.com'), 'confirm'],
  ] as const) {
    const s = setup();
    userWith(s.store, 'u@example.com', 'active');
    let release!: () => void;
    s.mail.gate = new Promise((resolve) => { release = resolve; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<'waited'>((resolve) => { timer = setTimeout(() => resolve('waited'), 500); });
      const answer = await Promise.race([s.post(path, form), late]);
      assert.notEqual(answer, 'waited', `${path}: answered while the mail was still being sent`);
      assertSent(answer as Response);
      assert.equal(s.sent.length, 1, `${path}: the send had started before the answer`);
      const token = tokenIn(s.sent[0])!;
      assert.equal(s.store.peekLink(token), null, `${path}: the link is saved only after the send`);
      release();
      await settle();
      assert.equal(s.store.peekLink(token)?.kind, kind, `${path}: saved once sent`);
    } finally {
      clearTimeout(timer);
      release();
    }
  }
});

test('a mail error still answers 303 and logs no address or link', async () => {
  const s = setup();
  userWith(s.store, 'u@example.com', 'active');
  s.mailer.send = async () => {
    throw new Error('mail.json: disk full');
  };
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  try {
    assertSent(await s.post('/recover', recoverForm('u@example.com')));
    assertSent(await s.post('/apply', applyForm('new@example.com')));
  } finally {
    console.error = original;
  }
  assert.ok(logged.length > 0, 'the failure is logged');
  for (const line of logged) {
    assert.ok(!line.includes('@'), `no address in the log: ${line}`);
    assert.ok(!line.includes('/l/'), `no link in the log: ${line}`);
  }
  assert.equal(s.store.listApplications().length, 0);
});

test('recover works while applications are closed', async () => {
  const s = setup({ open: false });
  userWith(s.store, 'u@example.com', 'active');
  const html = await (await s.app.request('/recover')).text();
  assert.match(html, /name="email"/);
  assertSent(await s.post('/recover', recoverForm('u@example.com')));
  assert.equal(s.sent.length, 1);
});

test('recover is closed without mailer, turnstile or contact', async () => {
  for (const missing of ['mailer', 'turnstile', 'contact'] as const) {
    const s = setup({ [missing]: false });
    userWith(s.store, 'u@example.com', 'active');
    const html = await (await s.app.request('/recover')).text();
    assert.ok(!html.includes('name="email"'), missing);
    assert.equal((await s.post('/recover', recoverForm('u@example.com'))).status, 503, missing);
    assert.equal(s.sent.length, 0, missing);
  }
});

// ── Chống lạm dụng ─────────────────────────────────────────

test('other-site POST is refused', async () => {
  const s = setup();
  userWith(s.store, 'u@example.com', 'active');
  for (const [path, form] of [['/apply', applyForm('a@example.com')], ['/recover', recoverForm('u@example.com')]] as const) {
    assert.equal((await s.post(path, form, { origin: 'https://evil.example' })).status, 403, path);
    assert.equal((await s.post(path, form, { origin: null })).status, 403, path);
    assert.equal((await s.post(path, form, { origin: 'https://evil.example', secFetchSite: 'cross-site' })).status, 403, path);
  }
  assert.equal(s.sent.length, 0);
  assert.equal(s.turnstile.length, 0);
  // không có Origin mà browser bảo same-origin thì vẫn nhận
  assertSent(await s.post('/apply', applyForm('a@example.com'), { origin: null, secFetchSite: 'same-origin' }));
});

test('no cf-connecting-ip → 400', async () => {
  const s = setup();
  userWith(s.store, 'u@example.com', 'active');
  assert.equal((await s.post('/apply', applyForm('a@example.com'), { ip: null })).status, 400);
  assert.equal((await s.post('/recover', recoverForm('u@example.com'), { ip: null })).status, 400);
  assert.equal((await s.post('/apply', applyForm('a@example.com'), { ip: 'not-an-ip' })).status, 400);
  assert.equal(s.sent.length, 0);
  assert.equal(s.turnstile.length, 0);
});

test('fourth application from one IP in a day is refused', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) assertSent(await s.post('/apply', applyForm(`u${i}@example.com`), { ip: '198.51.100.200' }));
  const r = await s.post('/apply', applyForm('u3@example.com'), { ip: '198.51.100.200' });
  assert.equal(r.status, 429);
  assert.equal(s.sent.length, 3);
  assert.equal(s.store.findApplicationByEmail('u3@example.com'), undefined);

  // IPv6 cùng /64 tính chung
  for (let i = 0; i < 3; i++) assertSent(await s.post('/apply', applyForm(`v${i}@example.com`), { ip: `2001:db8:5:6::${i + 1}` }));
  assert.equal((await s.post('/apply', applyForm('v3@example.com'), { ip: '2001:db8:5:6:ffff::9' })).status, 429);
  assert.equal(s.turnstile.at(-1)?.ip, '2001:db8:5:6:ffff::9', 'Turnstile still got the raw address');

  // sang ngày hôm sau (giờ VN) thì nhận lại
  s.clock.t += DAY;
  assertSent(await s.post('/apply', applyForm('u4@example.com'), { ip: '198.51.100.200' }));
});

test('sixth recover from one IP in a day is refused', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) assertSent(await s.post('/recover', recoverForm(`n${i}@example.com`), { ip: '198.51.100.201' }));
  assert.equal((await s.post('/recover', recoverForm('n5@example.com'), { ip: '198.51.100.201' })).status, 429);
  // tính riêng với giới hạn đơn
  assertSent(await s.post('/apply', applyForm('a@example.com'), { ip: '198.51.100.201' }));
});

test('pending cap 30', async () => {
  const s = setup();
  for (let i = 0; i < 29; i++) pending(s.store, `p${i}@example.com`);
  assertSent(await s.post('/apply', applyForm('first@example.com')));
  assert.equal(s.sent.length, 1, '29 pending: still open');

  pending(s.store, 'p29@example.com');
  const r = await s.post('/apply', applyForm('second@example.com'));
  assert.equal(r.status, 503);
  assert.equal(s.sent.length, 1);
  assert.equal(s.store.findApplicationByEmail('second@example.com'), undefined);
  // địa chỉ đã đăng ký cũng cùng một trả lời (không lộ đã đăng ký hay chưa). User đó dùng /recover
  userWith(s.store, 'u@example.com', 'active');
  assert.equal((await s.post('/apply', applyForm('u@example.com'))).status, 503);
  assertSent(await s.post('/recover', recoverForm('u@example.com')));
  assert.equal(s.sent.length, 2);
  // người đang chờ duyệt nhận link hủy qua /recover
  assertSent(await s.post('/recover', recoverForm('p0@example.com')));
  assert.equal(s.sent.length, 3);
  assert.equal(s.store.peekLink(tokenIn(s.sent[2])!)?.kind, 'cancel');
});

test('Turnstile CSP only on /apply and /recover', async () => {
  const s = setup();
  const csp = (r: Response) => r.headers.get('content-security-policy') ?? '';
  for (const path of ['/apply', '/recover']) {
    const r = await s.app.request(path);
    assert.equal(r.status, 200, path);
    assert.ok(csp(r).includes(`script-src ${TURNSTILE}`), path);
    assert.ok(csp(r).includes(`frame-src ${TURNSTILE}`), path);
    assert.ok(csp(r).includes("default-src 'none'"), path);
    const html = await r.text();
    assert.ok(html.includes(`<script src="${TURNSTILE}/turnstile/v0/api.js"`), path);
  }
  // form đơn hiện lại cũng có widget
  const again = await s.post('/apply', applyForm('a@example.com', { age: undefined }));
  assert.equal(again.status, 400);
  assert.ok(csp(again).includes(`script-src ${TURNSTILE}`));

  for (const path of ['/apply/sent', '/privacy', '/invite/nope', '/admin']) {
    const r = await s.app.request(path);
    assert.ok(csp(r).includes("default-src 'none'"), path);
    assert.ok(!csp(r).includes(TURNSTILE), path);
  }
  const closed = setup({ open: false });
  assert.ok(!csp(await closed.app.request('/apply')).includes(TURNSTILE), 'closed page has no widget');
});

test('body over 8 KB → 413', async () => {
  const s = setup();
  userWith(s.store, 'u@example.com', 'active');
  const big = 'x'.repeat(9 * 1024);
  assert.equal((await s.post('/apply', applyForm('a@example.com', { reason: big }))).status, 413);
  assert.equal((await s.post('/recover', { ...recoverForm('u@example.com'), pad: big })).status, 413);
  assert.equal(s.sent.length, 0);
  assert.equal(s.turnstile.length, 0);
});

test('name with <form> is escaped', async () => {
  const s = setup();
  const evil = '<form action="https://evil.example"><button>x';
  const r = await s.post('/apply', applyForm('a@example.com', { name: evil, reason: evil, age: undefined }));
  assert.equal(r.status, 400);
  const html = await r.text();
  assert.ok(!html.includes('<form action="https://evil.example">'));
  assert.ok(!html.includes('<button>x'));
  assert.ok(html.includes(esc(evil)));
});

test('control and bidi characters are stripped from name and reason', async () => {
  const s = setup();
  assertSent(await s.post('/apply', applyForm('a@example.com', { name: 'A\u202Eb\u0007c\u2066', reason: 'r\u0000e\u007Fa\u202Asons' })));
  const a = s.store.findApplicationByEmail('a@example.com');
  assert.equal(a?.name, 'Abc');
  assert.equal(a?.reason, 'reasons');
});

test('the sent page tells the person to open the link in the mail', async () => {
  const s = setup();
  const r = await s.app.request('/apply/sent');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Đã gửi email/);
  assert.match(html, /Mở link trong email/);
});

test('privacy page lists the items and the operator contact', async () => {
  const s = setup();
  const r = await s.app.request('/privacy');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.ok(PRIVACY_ITEMS.length >= 4);
  for (const item of PRIVACY_ITEMS) {
    assert.ok(html.includes(esc(item.title)), item.title);
    assert.ok(html.includes(esc(item.text)), item.title);
  }
  assert.ok(html.includes(CONTACT));
  assert.match(html, /Cloudflare/);
  // link yêu cầu dừng của /recover chỉ gửi user đang dùng. Còn lại thì liên hệ operator
  const rights = PRIVACY_ITEMS.find((item) => item.title === 'Quyền của bạn')!.text;
  assert.match(rights, /user đang dùng[^.]*\/recover/);
  assert.match(rights, /chưa nhập key và các yêu cầu khác: liên hệ operator/);
});

// ── Key bị từ chối và tự động từ chối ───────────────────────────────

test('a key pinned to someone else stops nobody and mails nobody', async () => {
  const s = setup();
  seedOrderPipeline(s.fake);
  const api = (token: string, key: string) => s.app.request('/api/stocks/HPG', { headers: { authorization: `Bearer ${combinedKey(token, key)}` } });
  const a = userWith(s.store, 'a@example.com', 'active');
  const b = userWith(s.store, 'b@example.com', 'active');
  assert.equal((await api(a.token!, 'KEY-A')).status, 200);
  assert.equal((await api(b.token!, 'KEY-A')).status, 403);
  await settle();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.sent.length, 0);
  assert.equal(s.mailer.stats().sent.admin, 0);
  for (const u of [a.user, b.user]) assert.equal(s.store.getUser(u.id)?.status, 'active');
});

test('auto-rejected applications get a rejection mail', async () => {
  const s = setup();
  pending(s.store, 'old@example.com');
  s.store.upsertApplication(input('unconfirmed@example.com'));
  s.clock.t += 31 * DAY;
  await purgeAndNotify({ store: s.store, mailer: s.mailer, publicOrigin: ORIGIN, operatorContact: CONTACT });
  assert.equal(s.store.listApplications().length, 0);
  assert.equal(s.sent.length, 1, 'only the pending one was rejected; the unconfirmed one just expired');
  assert.equal(s.sent[0].to, 'old@example.com');
  assert.equal(s.sent[0].subject, '[Trung gian chứng khoán VN] Kết quả đăng ký');
  assert.equal(tokenIn(s.sent[0]), null);
  assert.equal(s.mailer.stats().sent.admin, 1);
});
