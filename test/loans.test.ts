/**
 * /api/loans: khoản vay margin — giá trị cốt lõi là cảnh báo đáo hạn/quá hạn,
 * chuẩn hóa lãi suất sang phần trăm và daysToDue theo giờ VN.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type Deps } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FakeDnse, fakeDnseDeps, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-loans-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Margin', mode: 'real', permissions: ['info', 'balance'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const headers = bearer(token);
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  fake.stub('/accounts', { body: vnAccounts() });
  return { get, fake, store, app };
}

function loanRow(over: Record<string, unknown> = {}) {
  return {
    id: 8117, accountNo: FAKE_ACCOUNT, positionId: 8426, symbol: 'ACB',
    disbursementDate: '2026-09-10', dueDate: '2026-12-09',
    initialRate: 1, interestRate: 0.115, overdueInterestRate: 0.18,
    preferentialPeriod: 0, preferentialInterestRate: 0,
    principal: 1_191_245, remainPrincipal: 1_191_245, remainInterest: 1501,
    ...over,
  };
}

function seedLoans(fake: FakeDnse, loans: unknown[]) {
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loans`, { body: { loans, totalRecords: loans.length } });
}

/** Ngày YYYY-MM-DD cách hôm nay (giờ VN) n ngày — dương là tương lai */
function vnDateIn(days: number): string {
  return new Date(Date.now() + 7 * 3600_000 + days * 86400_000).toISOString().slice(0, 10);
}

test('khoản vay bình thường: parse đủ trường, lãi suất nhân 100, không cảnh báo khi còn xa hạn', async () => {
  const { get, fake } = setup();
  seedLoans(fake, [loanRow({ dueDate: vnDateIn(60) })]);
  const r = await get('/api/loans');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const loans = body.loans as Array<Record<string, unknown>>;
  assert.equal(loans.length, 1);
  const l = loans[0];
  assert.equal(l.code, 'ACB');
  assert.equal(l.remainPrincipal, 1_191_245);
  assert.equal(l.interestRatePct, 11.5, '0.115 → 11.5 phần trăm cho agent đọc');
  assert.equal(l.overdueInterestRatePct, 18);
  assert.equal(l.daysToDue, 60);
  assert.equal(l.overdue, false);
  assert.equal((body.warnings as unknown[]).length, 0, '60 ngày nữa mới đáo hạn thì chưa cảnh báo');
  assert.equal(body.totalRemainPrincipal, 1_191_245);
  assert.equal(body.totalRemainInterest, 1501);
});

test('sắp đáo hạn (≤7 ngày): cảnh báo chuẩn bị tiền', async () => {
  const { get, fake } = setup();
  seedLoans(fake, [loanRow({ dueDate: vnDateIn(5) })]);
  const body = await (await get('/api/loans')).json() as Record<string, unknown>;
  const warnings = body.warnings as string[];
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /sắp đáo hạn/);
  assert.match(warnings[0], /5 ngày/);
  assert.match(warnings[0], /18%/);
});

test('quá hạn: cảnh báo QUÁ HẠN nặng nhất, overdue true, daysToDue âm', async () => {
  const { get, fake } = setup();
  seedLoans(fake, [loanRow({ dueDate: vnDateIn(-3) })]);
  const body = await (await get('/api/loans')).json() as Record<string, unknown>;
  const loans = body.loans as Array<Record<string, unknown>>;
  assert.equal(loans[0].overdue, true);
  assert.equal(loans[0].daysToDue, -3);
  const warnings = body.warnings as string[];
  assert.match(warnings[0], /QUÁ HẠN/);
  assert.match(warnings[0], /force sell/);
});

test('không vay margin: mảng rỗng, note tiền mặt thuần, totals null', async () => {
  const { get, fake } = setup();
  seedLoans(fake, []);
  const body = await (await get('/api/loans')).json() as Record<string, unknown>;
  assert.equal((body.loans as unknown[]).length, 0);
  assert.equal(body.totalRemainPrincipal, null);
  assert.match(body.note as string, /tiền mặt thuần/);
});

test('nhiều khoản: totals cộng dồn, cảnh báo chỉ cho khoản sắp/quá hạn', async () => {
  const { get, fake } = setup();
  seedLoans(fake, [
    loanRow({ symbol: 'ACB', dueDate: vnDateIn(3), remainPrincipal: 1_000_000 }),
    loanRow({ symbol: 'HPG', dueDate: vnDateIn(90), remainPrincipal: 2_000_000, id: 8118 }),
    loanRow({ symbol: 'VNM', dueDate: vnDateIn(-1), remainPrincipal: 500_000, id: 8119 }),
  ]);
  const body = await (await get('/api/loans')).json() as Record<string, unknown>;
  assert.equal(body.totalRemainPrincipal, 3_500_000);
  const warnings = body.warnings as string[];
  assert.equal(warnings.length, 2, 'ACB sắp hạn + VNM quá hạn, HPG 90 ngày thì yên');
  assert.ok(warnings.some((w) => w.includes('ACB')));
  assert.ok(warnings.some((w) => w.includes('VNM') && w.includes('QUÁ HẠN')));
});

test('thiếu quyền balance: 403', async () => {
  const { app, fake, store } = setup();
  seedLoans(fake, []);
  const u2 = store.createUser({ name: 'InfoOnly', mode: 'real', permissions: ['info'] });
  store.updateUser(u2.id, { consent: currentConsent() });
  const t2 = store.issueToken(u2.id)!;
  const r = await app.fetch(new Request(`${ORIGIN}/api/loans`, { headers: bearer(t2) }));
  assert.equal(r.status, 403);
});
