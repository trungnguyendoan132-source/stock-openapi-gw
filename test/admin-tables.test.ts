/**
 * Ba danh sách của màn hình admin là bảng: nhận đăng ký, đơn (mỗi đơn một hàng), user (mỗi user một hàng).
 * Nút nằm trong ô của hàng. Form mở và đóng trong MỘT ô (form qua hai ô bị trình duyệt làm rỗng, nút không gửi gì).
 * Mono-broker: một mục DNSE duy nhất, không có hàng chọn công ty chứng khoán.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationsSection, signupSection, type SignupView } from '../src/admin-pages.ts';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import { adminPage } from '../src/pages.ts';
import { Store, type ApplicationInput } from '../src/store.ts';
import { currentConsent, dnseOnly, FakeDnse, fakeDnseDeps } from './helpers.ts';

const NOTICE_VERSION = DNSE_NOTICE.version;
const brokers = dnseOnly(fakeDnseDeps(new FakeDnse()));

const newStore = () => new Store(join(mkdtempSync(join(tmpdir(), 'kgw-tables-')), 'users.json'));

/** Một bảng: từ <table …> của class đó tới </table> */
const tableOf = (html: string, cls: string) => {
  const m = new RegExp(`<table class="list ${cls}">[\\s\\S]*?</table>`).exec(html);
  assert.ok(m, `bảng class "list ${cls}"`);
  return m[0];
};
const rowsOf = (table: string) => [...table.matchAll(/<tr[^>]*>(?:(?!<tr)[\s\S])*?<\/tr>/g)].map((m) => m[0]).filter((r) => r.includes('<td'));
const headsOf = (table: string) => [...table.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]);
const cellsOf = (row: string) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
const rowOf = (html: string, id: string) => {
  const m = new RegExp(`<tr[^>]*id="${id}"[^>]*>[\\s\\S]*?</tr>`).exec(html);
  assert.ok(m, `hàng id ${id}`);
  return m[0];
};

/** Mọi form mở trong một ô đều đóng trong ô đó, không form nào nằm ngoài ô */
function assertFormsInsideCells(table: string, what: string): void {
  const cells = cellsOf(table.replace(/<tr[^>]*>/g, '').replace(/<\/tr>/g, ''));
  let forms = 0;
  for (const cell of cells) {
    const opened = cell.split('<form').length - 1;
    assert.equal(opened, cell.split('</form>').length - 1, `${what}: form mở trong ô phải đóng trong ô đó`);
    forms += opened;
  }
  assert.equal(forms, table.split('<form').length - 1, `${what}: không form nào ngoài ô`);
  assert.ok(!/<td[^>]*>(?:(?!<\/td>)[\s\S])*<td/.test(table), `${what}: không ô trong ô`);
}

// ── User ────────────────────────────────────────────────

function users() {
  const store = newStore();
  const active = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions: ['info', 'buy'] });
  store.redeemInvite(store.createInvite(active.id));
  store.updateUser(active.id, { email: 'a@example.com', consent: currentConsent(), keyPin: 'pin' });
  const noMail = store.createUser({ name: 'Trần Văn B', mode: 'real', permissions: ['info'] });
  const suspended = store.createUser({ name: 'Lê Thị C', mode: 'real', permissions: [] });
  store.updateUser(suspended.id, { email: 'c@example.com', status: 'suspended' });
  return { store, active, noMail, suspended };
}

test('user là một bảng, mỗi user một hàng tám ô', () => {
  const { store, active, noMail, suspended } = users();
  const html = adminPage('boss@example.com', store.listUsers(), [], '', brokers, new Map([[active.id, 3]]));
  const table = tableOf(html, 'users');
  assert.deepEqual(headsOf(table), ['Tên', 'Email', 'Chế độ', 'Trạng thái', 'Quyền', 'Đồng ý', 'Truy cập', 'Quản lý']);
  assert.deepEqual(rowsOf(table).map((r) => /id="user-([^"]+)"/.exec(r)?.[1]), [active.id, noMail.id, suspended.id]);
  for (const r of rowsOf(table)) assert.equal(cellsOf(r).length, 8, 'tám ô mỗi hàng');
  assertFormsInsideCells(table, 'users');
});

test('hàng user chứa đủ thông tin và nút theo trạng thái', () => {
  const { store, active, noMail, suspended } = users();
  const html = adminPage('boss@example.com', store.listUsers(), [], '', brokers, new Map([[active.id, 3]]));

  const [name, mail, mode, status, perms, consent, access, manage] = cellsOf(rowOf(html, `user-${active.id}`));
  assert.ok(name.includes(`<form id="edit-${active.id}" method="post" action="/admin/users/${active.id}"></form>`), 'form sửa nằm trọn trong ô tên');
  assert.match(name, new RegExp(`<input type="text" name="name" value="Nguyễn Văn A" form="edit-${active.id}"`));
  assert.ok(mail.includes('a@example.com') && !mail.includes('name="email"'));
  assert.match(mode, new RegExp(`<select name="mode" form="edit-${active.id}"`));
  assert.match(perms, new RegExp(`name="perm" value="buy" form="edit-${active.id}" checked`));
  assert.ok(consent.includes(NOTICE_VERSION), 'trạng thái đồng ý ngắn');
  assert.ok(access.includes(`/admin/users/${active.id}/orders`), 'link nhật ký lệnh');
  // nút hay dùng ngay trong ô, phần còn lại gập trong "xem thêm"
  const [shown, folded] = manage.split('<details>');
  assert.match(shown, new RegExp(`action="/admin/users/${active.id}/invite"`));
  assert.match(shown, new RegExp(`action="/admin/users/${active.id}/suspend"`));
  assert.match(folded, /<summary>/);
  for (const path of ['unpin', 'delete']) assert.ok(folded.includes(`action="/admin/users/${active.id}/${path}"`), path);

  const m = cellsOf(rowOf(html, `user-${noMail.id}`));
  assert.match(m[1], new RegExp(`action="/admin/users/${noMail.id}/email"`), 'ô email nhận địa chỉ cho user chưa có');

  const s = cellsOf(rowOf(html, `user-${suspended.id}`));
  assert.ok(s[7].includes('/resume"') && !s[7].includes('/suspend"') && !s[7].includes('/invite"'), 'đình chỉ: chỉ nút tiếp tục');
});

test('không user nào: không bảng, chỉ ghi chú', () => {
  const html = adminPage('boss@example.com', [], [], '', brokers);
  assert.ok(!html.includes('<table class="list users">'));
  assert.ok(html.includes('Chưa có user'));
});

// ── Nhận đăng ký ──────────────────────────────────────────────

const view = (over: Partial<SignupView> = {}): SignupView => ({
  switchOn: true, blockers: [], mail: null, ...over,
});

test('công tắc đăng ký là bảng một hàng DNSE', () => {
  const html = signupSection(view());
  const table = tableOf(html, 'signup');
  const rows = rowsOf(table).map(cellsOf);
  assert.equal(rows.length, 1, 'mono-broker: đúng một hàng');
  const [k] = rows;
  assert.equal(k[0], 'DNSE');
  assert.ok(k[1].includes('đang nhận'));
  assert.equal(k[2], 'bật');
  assert.match(k[3], /action="\/admin\/apply\/open"><input type="hidden" name="open" value="off"><button>Tắt nhận đăng ký<\/button>/);
  assertFormsInsideCells(table, 'signup');
});

test('bảng đăng ký nói rõ còn thiếu gì', () => {
  const html = signupSection(view({ switchOn: false, blockers: ['công tắc'] }));
  const [k] = rowsOf(tableOf(html, 'signup')).map(cellsOf);
  assert.ok(k[1].includes('không nhận') && k[1].includes('thiếu: công tắc'));
  assert.equal(k[2], 'tắt');
  assert.ok(k[3].includes('Bật nhận đăng ký'));
});

// ── Đơn ─────────────────────────────────────────────────

function applications() {
  const store = newStore();
  const input = (email: string, over: Partial<ApplicationInput> = {}): ApplicationInput => ({
    email, name: 'Người đăng ký', mode: 'real', permissions: ['info', 'buy'], reason: 'lý do thử <b>',
    consent: { version: NOTICE_VERSION, at: '2026-12-10T00:00:00.000Z' }, ...over,
  });
  const waiting = store.upsertApplication(input('wait@example.com'));
  store.confirmApplication(waiting.id);
  const unconfirmed = store.upsertApplication(input('new@example.com', { name: 'Đơn mới' }));
  return { store, waiting, unconfirmed };
}

test('đơn là một bảng, mỗi đơn một hàng: chờ xử lý trước, có duyệt và từ chối trong hàng', () => {
  const { store, waiting, unconfirmed } = applications();
  const html = applicationsSection(store.listApplications(), 30, brokers);
  assert.match(html, /<h2>Đơn \(chờ xử lý 1 \/ hạn mức 30\)<\/h2>/);
  const table = tableOf(html, 'apps');
  assert.deepEqual(headsOf(table), ['Người đăng ký', 'Trạng thái', 'Công ty CK', 'Mong muốn', 'Đồng ý·thời điểm', 'Lý do', 'Xử lý']);
  const rows = rowsOf(table);
  assert.deepEqual(rows.map((r) => /id="app-([^"]+)"/.exec(r)?.[1]), [waiting.id, unconfirmed.id]);
  assertFormsInsideCells(table, 'applications');

  const [who, state, broker, wish, consent, reason, act] = cellsOf(rows[0]);
  assert.ok(who.includes('<b>Người đăng ký</b>') && who.includes('wait@example.com'));
  assert.equal(state, 'chờ xử lý');
  assert.ok(broker.includes('DNSE'));
  assert.ok(consent.includes('đăng ký'));
  assert.equal(reason, 'lý do thử &lt;b&gt;', 'lý do được escape');
  assert.match(act, new RegExp(`<form method="post" action="/admin/applications/${waiting.id}/approve">[\\s\\S]*<button>Duyệt</button>[\\s\\S]*</form>`));
  assert.match(act, new RegExp(`<form class="inline" method="post" action="/admin/applications/${waiting.id}/reject"><button>Từ chối</button></form>`));

  const second = cellsOf(rows[1]);
  assert.ok(second[1].includes('chưa xác nhận email'));
  assert.ok(!second[6].includes('<form'), 'chưa xác nhận email thì không có gì để quyết');
  assert.match(html, /<button>Từ chối toàn bộ chờ<\/button>/, 'từ chối tất cả nằm dưới bảng');
});

test('không đơn nào: ghi chú, không bảng', () => {
  const html = applicationsSection([], 30, brokers);
  assert.ok(html.includes('Không có đơn nào.') && !html.includes('<table'));
});
