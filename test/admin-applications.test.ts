import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type Application, type ApplicationInput, type User } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp, type Deps } from '../src/app.ts';
import { Mailer, type MailMessage, type SendFn } from '../src/mailer.ts';
import { MAIL_OUTCOME_LABELS, type AdminMailOutcome } from '../src/admin-pages.ts';
import { purgeAndNotify } from '../src/link-mail.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import { esc } from '../src/pages.ts';
import { dnseOnly, FakeDnse, fakeDnseDeps } from './helpers.ts';

const NOTICE_ITEMS = DNSE_NOTICE.items;
const NOTICE_VERSION = DNSE_NOTICE.version;

const ORIGIN = 'https://gw.test';
const CONTACT = 'help@example.com';
/** 2026-12-11 12:00:00 giờ VN */
const T0 = Date.UTC(2026, 11, 11, 3, 0, 0);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const EVIL = '<form action="https://evil.example"><button>x';

type Budget = { confirm: number; recover: number; admin: number; monthly: number };
type Form = Record<string, string | string[]>;

interface Opts {
  mailer?: boolean;
  budget?: Partial<Budget>;
  turnstile?: boolean;
  contact?: boolean;
  /** id user không có mail seed sẵn trong file lưu (tên cũng vậy). Không mail/consent, có access token */
  noMail?: string[];
}

function setup(o: Opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-admin-apps-'));
  const file = join(dir, 'users.json');
  if (o.noMail) {
    writeFileSync(file, JSON.stringify({
      users: o.noMail.map((id) => ({
        id, name: id, mode: 'real', permissions: ['info'], status: 'active', tokenHash: sha256(`kgw_${id}`), keyPin: null,
        createdAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null,
      })),
      invites: [],
    }));
  }
  const clock = { t: T0 };
  const now = () => clock.t;
  const store = new Store(file, now);
  const sent: MailMessage[] = [];
  /** fail: không gửi được (trả status). gate: giữ ở trạng thái đang gửi */
  const mail: { fail: boolean; status: number; gate: Promise<void> | null } = { fail: false, status: 500, gate: null };
  const send: SendFn = async (m) => {
    if (mail.fail) return { ok: false, status: mail.status };
    sent.push(m);
    if (mail.gate) await mail.gate;
    return { ok: true, status: 200 };
  };
  const mailer = new Mailer({ file: join(dir, 'mail.json'), send, now, budget: { confirm: 50, recover: 20, admin: 30, monthly: 2700, ...o.budget } });
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const deps: Deps = {
    store,
    brokers: dnseOnly(fakeDnseDeps(new FakeDnse(), now)),
    orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
    now,
    mailer: o.mailer === false ? undefined : mailer,
    verifyTurnstile: o.turnstile === false ? undefined : async () => true,
    turnstileSiteKey: 'site-key-test',
    hasMailDomain: async () => true,
    operatorContact: o.contact === false ? null : CONTACT,
  };
  const app = createApp(deps);
  const get = (path: string) => app.request(path, { headers: { 'cf-access-jwt-assertion': 'good' } });
  const post = (path: string, form: Form = {}, origin: string | null = ORIGIN) => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) for (const x of [v].flat()) body.append(k, x);
    const headers: Record<string, string> = { 'cf-access-jwt-assertion': 'good', 'content-type': 'application/x-www-form-urlencoded' };
    if (origin !== null) headers.origin = origin;
    return app.request(path, { method: 'POST', headers, body });
  };
  const adminHtml = async () => (await get('/admin')).text();
  return { file, store, clock, sent, mail, mailer, app, get, post, adminHtml };
}

function input(email: string, over: Partial<ApplicationInput> = {}): ApplicationInput {
  return {
    email, name: 'Người đăng ký', mode: 'real', permissions: ['info', 'buy'], reason: 'lý do thử',
    consent: { version: NOTICE_VERSION, at: new Date(T0).toISOString() }, ...over,
  };
}

/** Đơn đã xác nhận mail xong (đang chờ) */
function pending(store: Store, email: string, over: Partial<ApplicationInput> = {}): Application {
  const a = store.upsertApplication(input(email, over));
  store.confirmApplication(a.id);
  return store.findApplicationByEmail(email)!;
}

/** Đưa user từ đơn vào trạng thái đó */
function userWith(store: Store, email: string, status: User['status']): User {
  const u = store.approveApplication(pending(store, email).id, 'mock', ['info', 'balance']);
  if (status !== 'approved') store.issueToken(u.id);
  if (status === 'suspended') store.updateUser(u.id, { status: 'suspended' });
  return store.getUser(u.id)!;
}

function tokenIn(m: MailMessage): string | null {
  const x = new RegExp(`${ORIGIN}/l/([A-Za-z0-9_-]+)`).exec(m.text);
  return x ? x[1] : null;
}

function linkOnPage(html: string): string {
  const x = new RegExp(`${ORIGIN}/l/([A-Za-z0-9_-]+)`).exec(html);
  assert.ok(x, 'one-time link on the page');
  return x[1];
}

/** Dòng của user đó trong bảng user màn hình admin */
function cardOf(html: string, id: string): string {
  const start = html.indexOf(`<tr id="user-${id}">`);
  assert.ok(start >= 0, `row for ${id}`);
  return html.slice(start, html.indexOf('</tr>', start));
}

/** Dòng của mail đó trong bảng đơn màn hình admin */
function applicationCardOf(html: string, email: string): string {
  const row = html.split('<tr class="app"').slice(1).map((part) => part.split('</tr>')[0]).find((part) => part.includes(email));
  assert.ok(row, `application row for ${email}`);
  return row;
}

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ── Duyệt ──────────────────────────────────────────────

test('approve makes an approved user with the chosen mode and permissions, deletes the application and mails a 7-day invite', async () => {
  const s = setup();
  const a = pending(s.store, 'ann@example.com');
  const r = await s.post(`/admin/applications/${a.id}/approve`, { mode: 'real', perm: ['info', 'balance', 'hack'] });
  assert.equal(r.status, 200);
  const html = await r.text();

  assert.equal(s.store.listApplications().length, 0);
  const u = s.store.findUserByEmail('ann@example.com')!;
  assert.equal(u.status, 'approved');
  assert.equal(u.mode, 'real');
  assert.deepEqual(u.permissions, ['info', 'balance']);
  assert.deepEqual(u.consent, a.consent, 'the consent moves to the user');
  assert.equal(u.tokenHash, null);

  assert.equal(s.sent.length, 1);
  const m = s.sent[0];
  assert.equal(m.to, 'ann@example.com');
  assert.equal(m.subject, '[Trung gian chứng khoán VN] Đăng ký được chấp thuận');
  assert.match(m.text, /chấp thuận/);
  assert.ok(m.text.includes('7 ngày'));
  assert.match(m.text, /Không đưa cho người khác hay AI agent/);
  assert.ok(!m.text.includes('Người đăng ký') && !m.text.includes('lý do thử'), 'no applicant text in the mail');
  const token = tokenIn(m)!;
  assert.equal(s.store.peekLink(token)?.kind, 'invite');
  assert.equal(s.store.peekLink(token)?.user?.id, u.id);
  assert.equal(s.mailer.stats().sent.admin, 1, 'the operator budget');

  assert.ok(html.includes(MAIL_OUTCOME_LABELS.sent));
  assert.ok(!html.includes(token), 'the result page never shows the mailed link');
  s.clock.t += 7 * DAY - MIN;
  assert.ok(s.store.peekLink(token), 'valid for 7 days');
  s.clock.t += 2 * MIN;
  assert.equal(s.store.peekLink(token), null);
});

test('approve answers 404 for an unknown application and 400 for an unconfirmed one or a bad mode, changing nothing', async () => {
  const s = setup();
  const unconfirmed = s.store.upsertApplication(input('new@example.com'));
  const a = pending(s.store, 'a@example.com');
  assert.equal((await s.post('/admin/applications/nope/approve', { mode: 'real', perm: 'info' })).status, 404);
  assert.equal((await s.post(`/admin/applications/${unconfirmed.id}/approve`, { mode: 'real', perm: 'info' })).status, 400);
  assert.equal((await s.post(`/admin/applications/${a.id}/approve`, { mode: 'paper', perm: 'info' })).status, 400);
  assert.equal(s.store.listUsers().length, 0);
  assert.equal(s.store.listApplications().length, 2);
  assert.equal(s.sent.length, 0);
});

test('when the invite mail does not go out the user is still approved and the page offers the on-screen invite link', async () => {
  const cases: { o: Opts; fail?: boolean; outcome: AdminMailOutcome }[] = [
    { o: {}, fail: true, outcome: 'failed' },
    { o: { budget: { admin: 0 } }, outcome: 'budget' },
    { o: { mailer: false }, outcome: 'nomailer' },
  ];
  for (const { o, fail, outcome } of cases) {
    const s = setup(o);
    s.mail.fail = fail ?? false;
    const a = pending(s.store, 'a@example.com');
    const r = await s.post(`/admin/applications/${a.id}/approve`, { mode: 'real', perm: 'info' });
    assert.equal(r.status, 200, outcome);
    const html = await r.text();
    const u = s.store.findUserByEmail('a@example.com');
    assert.equal(u?.status, 'approved', outcome);
    assert.equal(s.store.listApplications().length, 0, outcome);
    assert.ok(html.includes(MAIL_OUTCOME_LABELS[outcome]), outcome);
    assert.match(html, /Email mời không gửi được|không gửi được/, outcome);
    assert.ok(html.includes(`action="/admin/users/${u!.id}/invite"`), `${outcome}: offers the on-screen invite`);

    const link = await (await s.post(`/admin/users/${u!.id}/invite`)).text();
    assert.equal(s.store.peekLink(linkOnPage(link))?.kind, 'invite', outcome);
  }
});

test('approving the same application twice at once makes one user and sends one mail', async () => {
  const s = setup();
  const a = pending(s.store, 'a@example.com');
  const rs = await Promise.all([1, 2].map(() => s.post(`/admin/applications/${a.id}/approve`, { mode: 'real', perm: 'info' })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 404]);
  assert.equal(s.store.listUsers().length, 1);
  assert.equal(s.sent.length, 1);
});

test('the approve form defaults to what the applicant asked for', async () => {
  const s = setup();
  pending(s.store, 'a@example.com', { mode: 'real', permissions: ['balance', 'sell'] });
  const card = applicationCardOf(await s.adminHtml(), 'a@example.com');
  assert.match(card, /<option value="real" selected>/);
  assert.doesNotMatch(card, /<option value="mock" selected>/);
  assert.match(card, /value="balance" checked/);
  assert.match(card, /value="sell" checked/);
  assert.doesNotMatch(card, /value="info" checked/);
});

// ── Từ chối ──────────────────────────────────────────────

test('reject deletes the application and mails a rejection with the contact line and no link', async () => {
  const s = setup();
  const a = pending(s.store, 'a@example.com', { name: EVIL, reason: EVIL });
  const r = await s.post(`/admin/applications/${a.id}/reject`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.equal(s.store.listApplications().length, 0);
  assert.equal(s.store.listUsers().length, 0);

  assert.equal(s.sent.length, 1);
  const m = s.sent[0];
  assert.equal(m.to, 'a@example.com');
  assert.equal(m.subject, '[Trung gian chứng khoán VN] Kết quả đăng ký');
  assert.match(m.text, /từ chối/);
  assert.ok(m.text.includes(CONTACT), 'the contact line');
  assert.equal(tokenIn(m), null);
  assert.ok(!m.text.includes('evil.example'), 'no applicant text in the mail');
  assert.equal(s.mailer.stats().sent.admin, 1);

  assert.ok(html.includes(MAIL_OUTCOME_LABELS.sent));
  assert.ok(!html.includes('<form action="https://evil.example">'), 'applicant name escaped');
  assert.equal((await s.post(`/admin/applications/${a.id}/reject`)).status, 404);
  assert.equal(s.sent.length, 1);
});

test('reject still deletes when the mail does not go out, and says so', async () => {
  const cases: { o: Opts; fail?: boolean; outcome: AdminMailOutcome }[] = [
    { o: {}, fail: true, outcome: 'failed' },
    { o: { budget: { admin: 0 } }, outcome: 'budget' },
    { o: { mailer: false }, outcome: 'nomailer' },
  ];
  for (const { o, fail, outcome } of cases) {
    const s = setup(o);
    s.mail.fail = fail ?? false;
    const a = pending(s.store, 'a@example.com');
    const r = await s.post(`/admin/applications/${a.id}/reject`);
    assert.equal(r.status, 200, outcome);
    assert.equal(s.store.listApplications().length, 0, outcome);
    assert.ok((await r.text()).includes(MAIL_OUTCOME_LABELS[outcome]), outcome);
  }
});

test('only confirmed applications can be rejected one by one', async () => {
  const s = setup();
  const unconfirmed = s.store.upsertApplication(input('new@example.com'));
  assert.equal((await s.post(`/admin/applications/${unconfirmed.id}/reject`)).status, 400);
  assert.equal(s.store.listApplications().length, 1);
  assert.equal(s.sent.length, 0);
});

test('reject-all deletes every pending application, keeps unconfirmed ones, and counts the mails that went out', async () => {
  const s = setup({ budget: { admin: 12 } }); // mail từ chối không dùng 10 bức cuối: chỉ tới 2 bức
  const unconfirmed = s.store.upsertApplication(input('new@example.com'));
  for (const e of ['a@example.com', 'b@example.com', 'c@example.com']) pending(s.store, e);
  const r = await s.post('/admin/applications/reject-all', { confirm: 'on' });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.deepEqual(s.store.listApplications().map((a) => a.id), [unconfirmed.id]);
  assert.equal(s.sent.length, 2);
  assert.match(html, /từ chối 3 đơn/);
  assert.match(html, /gửi được 2/);
  assert.match(html, /không gửi được 1/);
  assert.ok(html.includes(`${MAIL_OUTCOME_LABELS.reserve} 1`));

  const again = await s.post('/admin/applications/reject-all', { confirm: 'on' });
  assert.equal(again.status, 200);
  assert.match(await again.text(), /Không có đơn chờ nào/);
  assert.equal(s.sent.length, 2);
});

test('a full queue empties even with the mail budget spent', async () => {
  const s = setup({ budget: { admin: 0 } });
  for (let i = 0; i < 30; i++) pending(s.store, `p${i}@example.com`);
  const r = await s.post('/admin/applications/reject-all', { confirm: 'on' });
  assert.equal(r.status, 200);
  assert.equal(s.store.listApplications().length, 0);
  assert.match(await r.text(), /không gửi được 30/);
});

test('rejection notices never use the last 10 operator mails of the day; approvals and user mails still go out', async () => {
  const s = setup(); // operator gửi 30 bức/ngày
  for (let i = 0; i < 31; i++) pending(s.store, `p${i}@example.com`);
  const r = await s.post('/admin/applications/reject-all', { confirm: 'on' });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.equal(s.store.listApplications().length, 0, 'every application is still deleted');
  assert.equal(s.sent.length, 20, 'at most 20 rejection notices');
  assert.match(html, /gửi được 20/);
  assert.match(html, /không gửi được 11/);
  assert.ok(html.includes(`${MAIL_OUTCOME_LABELS.reserve} 11`), 'says how many were kept back for the reserve');
  assert.equal(MAIL_OUTCOME_LABELS.reserve, 'không gửi để giữ phần dự trữ của operator');

  // một đơn từ chối cũng không dùng phần dự trữ
  const one = pending(s.store, 'one@example.com');
  const single = await (await s.post(`/admin/applications/${one.id}/reject`)).text();
  assert.equal(s.store.listApplications().length, 0);
  assert.ok(single.includes(MAIL_OUTCOME_LABELS.reserve));
  assert.equal(s.sent.length, 20);

  // mail duyệt và cấp lại thì dùng phần dự trữ
  const a = pending(s.store, 'approve@example.com');
  const approved = await (await s.post(`/admin/applications/${a.id}/approve`, { mode: 'real', perm: 'info' })).text();
  assert.ok(approved.includes(MAIL_OUTCOME_LABELS.sent), 'the approval mail went out');
  const active = userWith(s.store, 'c@example.com', 'active');
  assert.ok((await (await s.post(`/admin/users/${active.id}/reissue-mail`)).text()).includes(MAIL_OUTCOME_LABELS.sent), 'the reissue mail went out');
  assert.equal(s.sent.length, 22);
  assert.equal(s.mailer.stats().sent.admin, 22);
});

test('reject-all sends its notices at most 5 at a time, after deleting everything', async () => {
  const s = setup();
  for (let i = 0; i < 8; i++) pending(s.store, `p${i}@example.com`);
  let release!: () => void;
  s.mail.gate = new Promise<void>((resolve) => { release = resolve; });
  const answer = s.post('/admin/applications/reject-all', { confirm: 'on' });
  await until(() => s.sent.length === 5);
  assert.equal(s.store.listApplications().length, 0, 'deleted before any notice went out');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(s.sent.length, 5, 'no more than 5 in flight');
  release();
  const html = await (await answer).text();
  assert.equal(s.sent.length, 8);
  assert.match(html, /gửi được 8/);
});

test('auto-reject keeps the same reserve', async () => {
  const s = setup();
  for (let i = 0; i < 25; i++) pending(s.store, `old${i}@example.com`);
  s.clock.t += 31 * DAY;
  await purgeAndNotify({ store: s.store, mailer: s.mailer, publicOrigin: ORIGIN, operatorContact: CONTACT });
  assert.equal(s.store.listApplications().length, 0, 'every expired application is deleted');
  assert.equal(s.sent.length, 20, 'the last 10 operator mails are kept');
  const active = userWith(s.store, 'c@example.com', 'active');
  assert.equal((await s.post(`/admin/users/${active.id}/reissue-mail`)).status, 200);
  assert.equal(s.sent.length, 21, 'a reissue mail still goes out');
});

// ── Thêm mail (user chưa có mail) ─────────────────────────

test('email: a user without one gets an address normalised and checked like /apply, once', async () => {
  const s = setup({ noMail: ['old'] });
  for (const bad of ['', 'not-an-email', 'a@b', `${'x'.repeat(250)}@example.com`, 'a b@example.com']) {
    assert.equal((await s.post('/admin/users/old/email', { email: bad })).status, 400, bad);
  }
  assert.equal(s.store.getUser('old')?.email, null);
  assert.equal((await s.post('/admin/users/old/email', { email: '  Old.Person@Example.COM ' })).status, 303);
  assert.equal(s.store.getUser('old')?.email, 'old.person@example.com');
  // địa chỉ đã thêm một lần thì không đổi (link gửi tới địa chỉ đó còn nguyên)
  const again = await s.post('/admin/users/old/email', { email: 'fixed@example.com' });
  assert.equal(again.status, 400);
  assert.match(await again.text(), /User đã có email/);
  assert.equal(s.store.getUser('old')?.email, 'old.person@example.com');
  assert.equal((await s.post('/admin/users/nope/email', { email: 'x@example.com' })).status, 404);
});

test('email: refused when any user or application has the address, or the user already has one', async () => {
  const s = setup({ noMail: ['old'] });
  const member = userWith(s.store, 'taken@example.com', 'active');
  pending(s.store, 'pending@example.com');
  s.store.upsertApplication(input('unconfirmed@example.com'));
  for (const email of ['taken@example.com', 'TAKEN@example.com', 'pending@example.com', 'unconfirmed@example.com']) {
    const r = await s.post('/admin/users/old/email', { email });
    assert.equal(r.status, 400, email);
    assert.match(await r.text(), /đã/, email);
  }
  assert.equal(s.store.getUser('old')?.email, null);

  assert.equal((await s.post(`/admin/users/${member.id}/email`, { email: 'other@example.com' })).status, 400, 'a user with an address keeps it');
  assert.equal(s.store.getUser(member.id)?.email, 'taken@example.com');

  // user không mail (user tạo từ màn hình admin) cũng thêm được
  const noMail = s.store.createUser({ name: 'n', mode: 'real', permissions: [] });
  assert.equal((await s.post(`/admin/users/${noMail.id}/email`, { email: 'n@example.com' })).status, 303);
  assert.equal(s.store.getUser(noMail.id)?.email, 'n@example.com');
});

test('an address once set is not replaced, and the links mailed to it stay', async () => {
  const s = setup({ noMail: ['old'] });
  assert.equal((await s.post('/admin/users/old/email', { email: 'first@example.com' })).status, 303);
  assert.equal((await s.post('/admin/users/old/consent-mail')).status, 200);
  const consent = tokenIn(s.sent[0])!;
  for (const email of ['First@Example.com', 'right@example.com']) {
    assert.equal((await s.post('/admin/users/old/email', { email })).status, 400, email);
  }
  assert.equal(s.store.getUser('old')?.email, 'first@example.com');
  assert.equal(s.store.peekLink(consent)?.kind, 'consent');
});

test('two users cannot get the same address at once', async () => {
  const s = setup({ noMail: ['one', 'two'] });
  const rs = await Promise.all(['one', 'two'].map((id) => s.post(`/admin/users/${id}/email`, { email: 'same@example.com' })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [303, 400]);
  assert.equal(s.store.listUsers().filter((u) => u.email === 'same@example.com').length, 1);
});

// ── Mail gửi user ──────────────────────────────

test('consent mail goes to a user with an email on the operator budget, with a 7-day consent link', async () => {
  const s = setup({ noMail: ['old'] });
  await s.post('/admin/users/old/email', { email: 'old@example.com' });
  const r = await s.post('/admin/users/old/consent-mail');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].to, 'old@example.com');
  assert.match(s.sent[0].text, /đồng ý/);
  assert.ok(s.sent[0].text.includes('7 ngày'));
  const token = tokenIn(s.sent[0])!;
  assert.equal(s.store.peekLink(token)?.kind, 'consent');
  assert.equal(s.mailer.stats().sent.admin, 1, 'consent mail uses the admin budget');
  assert.equal(s.mailer.stats().sent.confirm + s.mailer.stats().sent.recover, 0);
  assert.ok(html.includes(MAIL_OUTCOME_LABELS.sent));
  assert.ok(!html.includes(token));
  s.clock.t += 7 * DAY - MIN;
  assert.ok(s.store.peekLink(token));

  const noMail = s.store.createUser({ name: 'n', mode: 'real', permissions: [] });
  assert.equal((await s.post(`/admin/users/${noMail.id}/consent-mail`)).status, 400);
  assert.equal((await s.post('/admin/users/nope/consent-mail')).status, 404);
  assert.equal(s.sent.length, 1);
});

test('reissue mail only to an active user with an email', async () => {
  const s = setup();
  const active = userWith(s.store, 'a@example.com', 'active');
  const approved = userWith(s.store, 'p@example.com', 'approved');
  const suspended = userWith(s.store, 's@example.com', 'suspended');
  const noMail = s.store.createUser({ name: 'n', mode: 'real', permissions: [] });
  s.store.issueToken(noMail.id);

  const reissue = await s.post(`/admin/users/${active.id}/reissue-mail`);
  assert.equal(reissue.status, 200);
  assert.equal(s.store.peekLink(tokenIn(s.sent[0])!)?.kind, 'reissue');
  assert.ok(s.sent[0].text.includes('24 giờ'));
  assert.ok(!(await reissue.text()).includes(tokenIn(s.sent[0])!));
  for (const u of [approved, suspended, noMail]) {
    assert.equal((await s.post(`/admin/users/${u.id}/reissue-mail`)).status, 400, u.name);
  }
  assert.equal(s.sent.length, 1);
  assert.equal(s.mailer.stats().sent.admin, 1);
});

test('the removed key re-entry routes answer 404 and change nothing', async () => {
  const s = setup();
  const u = userWith(s.store, 'a@example.com', 'active');
  s.store.updateUser(u.id, { status: 'suspended' });
  const before = readFileSync(s.file, 'utf8');
  for (const path of ['rekey-link', 'rekey-mail']) {
    assert.equal((await s.post(`/admin/users/${u.id}/${path}`)).status, 404, path);
  }
  assert.equal(readFileSync(s.file, 'utf8'), before);
  assert.equal(s.sent.length, 0);
});

test('a mail that went out while the user changed is reported, and its link is not saved', async () => {
  const s = setup();
  const u = userWith(s.store, 'a@example.com', 'active');
  let release!: () => void;
  s.mail.gate = new Promise<void>((resolve) => { release = resolve; });
  const answer = s.post(`/admin/users/${u.id}/consent-mail`);
  await until(() => s.sent.length === 1);
  s.store.updateUser(u.id, { email: 'b@example.com' });
  release();
  const html = await (await answer).text();
  assert.ok(html.includes(MAIL_OUTCOME_LABELS.unsaved));
  assert.equal(s.store.peekLink(tokenIn(s.sent[0])!), null);
});

test('every send outcome has its Korean label', () => {
  assert.equal(MAIL_OUTCOME_LABELS.sent, 'đã gửi');
  assert.equal(MAIL_OUTCOME_LABELS.budget, 'quá hạn mức hôm nay');
  assert.equal(MAIL_OUTCOME_LABELS.throttled, 'gửi quá thường xuyên tới cùng địa chỉ');
  assert.equal(MAIL_OUTCOME_LABELS.failed, 'gửi thất bại');
  assert.equal(MAIL_OUTCOME_LABELS.nomailer, 'không có cấu hình gửi email');
});

// ── Link chỉ hiện một lần trên màn hình ──────────────────────────

test('the invite button makes a 7-day /l/ link', async () => {
  const s = setup();
  const u = s.store.createUser({ name: EVIL, mode: 'real', permissions: [] });
  const html = await (await s.post(`/admin/users/${u.id}/invite`)).text();
  assert.ok(!html.includes(EVIL) && html.includes(esc(EVIL)), 'name escaped');
  assert.ok(html.includes('7 ngày'));
  const code = linkOnPage(html);
  assert.equal(s.store.peekLink(code)?.kind, 'invite');
  s.clock.t += 7 * DAY - MIN;
  assert.ok(s.store.peekLink(code));
  s.clock.t += 2 * MIN;
  assert.equal(s.store.peekLink(code), null);
});

// ── Đình chỉ/mở lại ─────────────────────────────────────────

test('resume acts only on a suspended user: active with a token, approved otherwise', async () => {
  const s = setup();
  const withToken = userWith(s.store, 'a@example.com', 'suspended');
  const neverKeyed = userWith(s.store, 'c@example.com', 'approved');
  s.store.updateUser(neverKeyed.id, { status: 'suspended' });

  for (const u of [withToken, neverKeyed]) assert.equal((await s.post(`/admin/users/${u.id}/resume`)).status, 303);
  assert.equal(s.store.getUser(withToken.id)?.status, 'active');
  assert.equal(s.store.getUser(neverKeyed.id)?.status, 'approved');

  const others = [userWith(s.store, 'e@example.com', 'approved'), userWith(s.store, 'f@example.com', 'active')];
  for (const u of others) {
    assert.equal((await s.post(`/admin/users/${u.id}/resume`)).status, 400, u.status);
    assert.equal(s.store.getUser(u.id)?.status, u.status);
  }
});

// ── Màn hình admin ─────────────────────────────────────────

test('the user card shows one label per status and the consent', async () => {
  const s = setup({ noMail: ['old'] });
  const approved = userWith(s.store, 'p@example.com', 'approved');
  const active = userWith(s.store, 'a@example.com', 'active');
  const suspended = userWith(s.store, 's@example.com', 'suspended');
  const html = await s.adminHtml();

  assert.match(cardOf(html, approved.id), /đã duyệt \(trước nhập key\)/);
  assert.match(cardOf(html, active.id), /đang dùng/);
  assert.match(cardOf(html, suspended.id), /<b class="warn">đình chỉ<\/b>/);
  for (const u of [approved, active]) assert.doesNotMatch(cardOf(html, u.id), /<b class="warn">đình chỉ<\/b>/, u.status);

  const old = cardOf(html, 'old');
  assert.match(old, /<button>Nhập email<\/button>/, 'no address: the mail cell asks for one');
  assert.ok(old.includes('chưa đồng ý thông báo (nhận qua checkbox trong link mời hoặc email đồng ý)'), 'no consent: says where it is taken');
  assert.match(old, /name="email"/, 'a user without an address gets the email form');
  assert.match(old, /<input type="email" name="email" placeholder="địa chỉ email" required/, 'an empty field, no value to fill in');
  const label = `đồng ý thông báo(checkbox: thông báo trách nhiệm ${NOTICE_ITEMS.length} mục, thu thập/sử dụng thông tin cá nhân, từ 18 tuổi) bản ${NOTICE_VERSION}`;
  assert.ok(cardOf(html, active.id).includes(label), 'the consent label names the checkboxes');
  assert.ok(!cardOf(html, active.id).includes('bản cũ nên cần đồng ý lại'), 'current version: nothing to redo');
  assert.match(cardOf(html, active.id), /a@example\.com/);
  assert.doesNotMatch(cardOf(html, active.id), /name="email"/, 'a user with an address keeps it');

  // mở lại chỉ cho user đang bị đình chỉ
  assert.match(cardOf(html, suspended.id), />tiếp tục<\/button>/);
  for (const u of [approved, active]) {
    assert.doesNotMatch(cardOf(html, u.id), />tiếp tục<\/button>/, u.status);
    assert.match(cardOf(html, u.id), />đình chỉ<\/button>/, u.status);
  }
  // nút mail theo trạng thái
  assert.match(cardOf(html, active.id), /\/reissue-mail"/);
  for (const u of [approved, suspended]) assert.doesNotMatch(cardOf(html, u.id), /\/reissue-mail"/, u.status);
});

test('the applications list shows confirmed applications first, everything escaped', async () => {
  const s = setup();
  s.store.upsertApplication(input('later@example.com', { name: 'Unconfirmed Person' }));
  pending(s.store, 'evil@example.com', { name: EVIL, reason: EVIL, mode: 'real', permissions: ['sell'] });
  const html = await s.adminHtml();
  assert.ok(!html.includes(EVIL), 'applicant text never raw');
  assert.ok(!html.includes('<form action="https://evil.example">'));
  assert.ok(html.includes(esc(EVIL)));
  assert.ok(html.indexOf('evil@example.com') < html.indexOf('later@example.com'), 'pending before unconfirmed');

  const card = applicationCardOf(html, 'evil@example.com');
  assert.match(card, /thật/);
  assert.match(card, /bán/);
  assert.ok(card.includes(NOTICE_VERSION));
  assert.match(card, /2026-12-11 10:00/);
  assert.match(card, /\/approve"/);
  assert.match(card, /\/reject"/);
  const later = applicationCardOf(html, 'later@example.com');
  assert.match(later, /chưa xác nhận email/);
  assert.doesNotMatch(later, /\/approve"|\/reject"/, 'no actions before the email is confirmed');
  assert.match(html, /\/admin\/applications\/reject-all"/);
  assert.match(html, /chờ xử lý 1/);

  // màn hình kết quả sau duyệt và thẻ user cũng escape
  const a = s.store.findApplicationByEmail('evil@example.com')!;
  const result = await (await s.post(`/admin/applications/${a.id}/approve`, { mode: 'real', perm: 'info' })).text();
  assert.ok(!result.includes(EVIL) && result.includes(esc(EVIL)));
  const after = await s.adminHtml();
  assert.ok(!after.includes(EVIL));
});

test('sign-up switch: on and off, and whether sign-up is really open with the missing conditions by name', async () => {
  const s = setup({ contact: false });
  let html = await s.adminHtml();
  assert.match(html, /<td>DNSE<\/td><td><b>không nhận<\/b>.*?<\/td><td>tắt<\/td>/, 'hàng DNSE: không nhận, công tắc tắt');
  assert.match(html, /thiếu: OPERATOR_CONTACT, công tắc/);

  assert.equal((await s.post('/admin/apply/open', { open: 'on' })).status, 303);
  assert.equal(s.store.meta().applyOpen, true);
  html = await s.adminHtml();
  assert.match(html, /<td>DNSE<\/td><td>.*?<\/td><td>bật<\/td>/, 'hàng DNSE: công tắc bật');
  assert.match(html, /thiếu: OPERATOR_CONTACT</);

  assert.equal((await s.post('/admin/apply/open', { open: 'maybe' })).status, 400);
  assert.equal(s.store.meta().applyOpen, true);
  assert.equal((await s.post('/admin/apply/open', { open: 'off' })).status, 303);
  assert.equal(s.store.meta().applyOpen, false);

  const all = setup({ mailer: false, turnstile: false });
  html = await all.adminHtml();
  assert.match(html, /thiếu: cấu hình gửi email, cấu hình Turnstile, công tắc/);
  assert.ok(!html.includes(CONTACT), 'names only, never values');

  const open = setup();
  open.store.setMeta({ applyOpen: true });
  html = await open.adminHtml();
  assert.match(html, /<td>DNSE<\/td><td><b>đang nhận<\/b><\/td>/);
  assert.doesNotMatch(html, /thiếu/);
  assert.ok(!html.includes(CONTACT));
});

test('the admin page shows today\'s and this month\'s mail counts and what is left per kind', async () => {
  const s = setup();
  const msg = (to: string): MailMessage => ({ to, subject: 's', text: 't', html: 'h' });
  await s.mailer.send('confirm', msg('a@example.com'));
  await s.mailer.send('confirm', msg('b@example.com'));
  await s.mailer.send('admin', msg('c@example.com'));
  let html = await s.adminHtml();
  assert.match(html, /xác nhận đăng ký: hôm nay 2 \/ 50 email, còn 48 email/);
  assert.match(html, /cấp lại\/yêu cầu ngừng: hôm nay 0 \/ 20 email, còn 20 email/);
  assert.match(html, /operator gửi: hôm nay 1 \/ 30 email, còn 29 email/);
  assert.match(html, /tháng này \(2026-12\): 3 \/ 2700 email, còn 2697 email/);
  assert.doesNotMatch(html, /429/);

  // Cloudflare trả 429 thì hôm đó dừng gửi công khai, chỉ còn gửi operator
  s.mail.fail = true;
  s.mail.status = 429;
  await s.mailer.send('recover', msg('d@example.com'));
  html = await s.adminHtml();
  assert.match(html, /429/);
  assert.match(html, /xác nhận đăng ký: hôm nay 2 \/ 50 email, còn 0 email/);
  assert.match(html, /operator gửi: hôm nay 1 \/ 30 email, còn 29 email/);

  assert.match(await setup({ mailer: false }).adminHtml(), /không có cấu hình gửi email/);
});

// ── POST cùng nguồn, GET chỉ xem ───────────────────────

function newRoutes(s: ReturnType<typeof setup>): { path: string; form: Form }[] {
  const a = pending(s.store, 'a@example.com');
  const active = userWith(s.store, 'u@example.com', 'active');
  const suspended = userWith(s.store, 's@example.com', 'suspended');
  return [
    { path: '/admin/apply/open', form: { open: 'on' } },
    { path: `/admin/applications/${a.id}/approve`, form: { mode: 'real', perm: 'info' } },
    { path: `/admin/applications/${a.id}/reject`, form: {} },
    { path: '/admin/applications/reject-all', form: { confirm: 'on' } },
    { path: '/admin/users/fine/email', form: { email: 'new@example.com' } },
    { path: `/admin/users/${active.id}/consent-mail`, form: {} },
    { path: `/admin/users/${active.id}/reissue-mail`, form: {} },
    { path: `/admin/users/${suspended.id}/resume`, form: {} },
    { path: `/admin/users/${active.id}/invite`, form: {} },
  ];
}

test('a cross-site POST to any of the new admin routes is refused and changes nothing', async () => {
  const s = setup({ noMail: ['fine'] });
  const routes = newRoutes(s);
  const before = readFileSync(s.file, 'utf8');
  for (const { path, form } of routes) {
    for (const origin of ['https://evil.test', null]) {
      assert.equal((await s.post(path, form, origin)).status, 403, `${path} from ${origin}`);
    }
  }
  assert.equal(readFileSync(s.file, 'utf8'), before, 'store file unchanged');
  assert.equal(s.sent.length, 0);
});

test('GET on the new admin routes changes nothing', async () => {
  const s = setup({ noMail: ['fine'] });
  const routes = newRoutes(s);
  const before = readFileSync(s.file, 'utf8');
  for (const { path } of routes) assert.equal((await s.get(path)).status, 404, path);
  assert.equal(readFileSync(s.file, 'utf8'), before);
  assert.equal(s.sent.length, 0);
});

test('a user card marks a consent for an older notice version as needing a new consent', async () => {
  const s = setup();
  const u = userWith(s.store, 'o@example.com', 'active');
  s.store.updateUser(u.id, { consent: { version: '2000-01-01', at: '2026-12-11T03:00:00.000Z' } });
  const card = cardOf(await s.adminHtml(), u.id);
  assert.ok(card.includes('bản 2000-01-01'), 'the old version is shown');
  assert.ok(card.includes('bản cũ nên cần đồng ý lại'), 'and marked');
});

test('an application card names what was consented to, like the user card', async () => {
  const s = setup();
  s.store.confirmApplication(s.store.upsertApplication(input('c@example.com')).id);
  const html = await s.adminHtml();
  const card = applicationCardOf(html, 'c@example.com');
  assert.ok(card.includes(`đồng ý thông báo(checkbox: thông báo trách nhiệm ${NOTICE_ITEMS.length} mục, thu thập/sử dụng thông tin cá nhân, từ 18 tuổi) bản ${NOTICE_VERSION}`), card);
});
