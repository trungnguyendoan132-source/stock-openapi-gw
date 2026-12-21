import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { CONSENT_REQUIRED_MESSAGE } from '../src/consent.ts';
import { b64url, dnseOnly, FakeDnse, fakeDnseDeps } from './helpers.ts';

/** vân tay key DNSE */
const keyFingerprint = (apiKey: string) => sha256(`dnse-api-key:${apiKey}`);

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'kb-store-mig-')), 'users.json');
}

const NOW = Date.parse('2026-12-10T00:00:00Z');

/** Trường user bản build hiện tại lưu (sắp xếp) */
const USER_KEYS = ['broker', 'consent', 'createdAt', 'email', 'id', 'keyPin', 'lastUsedAt', 'mode', 'name', 'permissions', 'status', 'tokenHash'];

/** Hình thức users.json của bản 2026-12-10 (chưa có email/consent/links…) */
function oldShape() {
  return {
    users: [
      {
        id: 'u-pinned', name: 'User ghim key', mode: 'real', permissions: ['info', 'buy'], status: 'active',
        tokenHash: sha256('kgw_token_one'), keyPin: 'pin-one', createdAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null,
      },
      {
        id: 'u-free', name: 'Không ghim', mode: 'mock', permissions: ['info'], status: 'suspended',
        tokenHash: sha256('kgw_token_two'), keyPin: null, createdAt: '2026-11-02T00:00:00.000Z', lastUsedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    invites: [
      { codeHash: sha256('unused-code'), userId: 'u-free', expiresAt: NOW + 3_600_000, usedAt: null },
      { codeHash: sha256('used-code'), userId: 'u-pinned', expiresAt: NOW + 3_600_000, usedAt: NOW - 1000 },
    ],
  };
}

test('loads the 2026-12-10 users.json shape', () => {
  const file = tempFile();
  writeFileSync(file, JSON.stringify(oldShape()));
  const s = new Store(file, () => NOW);

  for (const u of s.listUsers()) {
    assert.equal(u.email, null);
    assert.equal(u.consent, null);
    assert.deepEqual(Object.keys(u).sort(), USER_KEYS);
  }
  assert.equal(s.getUser('u-pinned')?.status, 'active');
  assert.equal(s.getUser('u-pinned')?.keyPin, 'pin-one');
  assert.equal(s.getUser('u-free')?.status, 'suspended');
  assert.equal(s.getUser('u-free')?.keyPin, null);

  assert.equal(s.peekInvite('unused-code')?.user.id, 'u-free');
  assert.equal(s.peekInvite('used-code'), null);
  assert.equal(s.findUserByToken('kgw_token_one')?.id, 'u-pinned');
  assert.equal(s.findUserByToken('kgw_token_two')?.id, 'u-free');
  assert.deepEqual(s.meta(), { applyOpen: false });
  assert.deepEqual(s.listApplications(), []);
});

test('the migration is saved once and a reload keeps it', () => {
  const file = tempFile();
  writeFileSync(file, JSON.stringify(oldShape()));
  new Store(file, () => NOW);

  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.invites, [], 'kept empty so the previous build can still run on this file');
  assert.deepEqual(Object.keys(onDisk.users[0]).sort(), USER_KEYS);
  assert.equal(onDisk.users[0].consent, null);

  const again = new Store(file, () => NOW);
  assert.equal(again.getUser('u-free')?.consent, null);
  assert.equal(again.peekInvite('unused-code')?.user.id, 'u-free');
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(onDisk, null, 2), 'a second load must not rewrite');
});

test('invites written by a rolled-back build are picked up on the next start', () => {
  const file = tempFile();
  writeFileSync(file, JSON.stringify(oldShape()));
  new Store(file, () => NOW);

  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  onDisk.invites.push({ codeHash: sha256('late-code'), userId: 'u-pinned', expiresAt: NOW + 3_600_000, usedAt: null });
  writeFileSync(file, JSON.stringify(onDisk));

  const s = new Store(file, () => NOW);
  assert.equal(s.peekInvite('late-code')?.user.id, 'u-pinned');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).invites, []);
});

test('a file from the undeployed public-apply build loads: removed fields are dropped and a stopped user reads as suspended', () => {
  const file = tempFile();
  const shape = oldShape();
  const consent = { version: '2026-12-11', at: '2026-12-11T00:00:00.000Z' };
  // đúng tên trường build đó dùng (build hiện tại bỏ qua khi đọc)
  Object.assign(shape.users[0], {
    status: 'conflict', tokenHash: null, keyPin: null, email: 'k@example.com', consent,
    legacy: false, accountPins: ['h1'], dupSuspect: false, conflictKeys: ['pin-one'], frozenTokenHash: sha256('kgw_token_one'),
  });
  writeFileSync(file, JSON.stringify({ ...shape, invites: [], links: [], applications: [], meta: { applyOpen: true, pinCheck: 'abc' } }));

  const s = new Store(file, () => NOW);
  const u = s.getUser('u-pinned')!;
  assert.equal(u.status, 'suspended');
  assert.equal(u.email, 'k@example.com');
  assert.deepEqual(u.consent, consent);
  assert.deepEqual(Object.keys(u).sort(), USER_KEYS);
  assert.equal(s.findUserByToken('kgw_token_one'), undefined);
  assert.deepEqual(s.meta(), { applyOpen: true });

  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(onDisk.users[0]).sort(), USER_KEYS, 'saved without the removed fields');
  assert.equal(onDisk.users[0].status, 'suspended');
  assert.deepEqual(onDisk.meta, { applyOpen: true });
  new Store(file, () => NOW);
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(onDisk, null, 2), 'a second load must not rewrite');
});

test('a 2026-12-10 users.json loads, and its users are refused for missing consent, not crashed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-store-mig-'));
  const file = join(dir, 'users.json');
  const shape = oldShape();
  Object.assign(shape.users[0], { keyPin: keyFingerprint('KEY-ONE') }); // ghim theo key lúc đó (key khác thì 403 key khác)
  writeFileSync(file, JSON.stringify(shape));
  const store = new Store(file, () => NOW);
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const cred = ['kgw_token_one', b64url('KEY-ONE'), b64url('SECRET-ONE')].join('.');
  const r = await app.request('/api/me', { headers: { authorization: `Bearer ${cred}` } });
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: CONSENT_REQUIRED_MESSAGE });
  assert.equal(fake.apiCalls().length, 0, 'the handler did not run');
});

test('a link of a kind this build no longer has is dropped on load, and its token answers like an unknown link', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-store-mig-'));
  const file = join(dir, 'users.json');
  const link = (raw: string, kind: string) => ({ hash: sha256(raw), kind, subject: { userId: 'u-pinned' }, expiresAt: NOW + 3_600_000, usedAt: null });
  // đúng loại link bản đăng ký công khai chưa deploy tạo
  writeFileSync(file, JSON.stringify({
    ...oldShape(), invites: [], applications: [], meta: { applyOpen: false },
    links: [link('old-kind-token', 'rekey'), link('consent-token', 'consent')],
  }));
  const store = new Store(file, () => NOW);
  assert.equal(store.peekLink('old-kind-token'), null);
  assert.equal(store.peekLink('consent-token')?.kind, 'consent', 'current kinds stay');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).links.map((l: { kind: string }) => l.kind), ['consent'], 'saved without it');

  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(new FakeDnse(), () => NOW)), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' }, now: () => NOW,
  });
  const r = await app.request('/l/old-kind-token');
  assert.equal(r.status, 404);
  assert.doesNotMatch(await r.text(), /undefined/);
});

test('refuses to start on an unreadable store', () => {
  const file = tempFile();
  writeFileSync(file, '{ "users": [ not json');
  assert.throws(() => new Store(file), /Không đọc được/);
  writeFileSync(file, '');
  assert.throws(() => new Store(file), /Không đọc được/);
  writeFileSync(file, '"just a string"');
  assert.throws(() => new Store(file), /Không đọc được/);
});

test('a missing store file starts empty', () => {
  const s = new Store(tempFile());
  assert.deepEqual(s.listUsers(), []);
  assert.deepEqual(s.listApplications(), []);
});

test('users.json viết trước khi có trường broker đọc mọi user/đơn là dnse, trường khác giữ nguyên', () => {
  const file = tempFile();
  const consent = { version: '2026-12-11', at: '2026-12-11T00:00:00.000Z' };
  const user = {
    id: 'u-now', name: 'Hình thức hiện tại', mode: 'mock', permissions: ['info', 'balance'], status: 'active',
    tokenHash: sha256('kgw_token_now'), keyPin: 'pin-now', createdAt: '2026-12-11T00:00:00.000Z', lastUsedAt: null,
    email: 'now@example.com', consent,
  };
  const application = {
    id: 'a-now', email: 'wait@example.com', name: 'Đang chờ', mode: 'real', permissions: ['info'], reason: 'Thử',
    consent, state: 'pending', createdAt: '2026-12-11T00:00:00.000Z', confirmedAt: '2026-12-11T01:00:00.000Z',
  };
  writeFileSync(file, JSON.stringify({ users: [user], applications: [application], links: [], invites: [], meta: { applyOpen: true } }));

  const s = new Store(file, () => NOW);
  const { broker, ...rest } = s.getUser('u-now')!;
  assert.equal(broker, 'dnse');
  assert.deepEqual(rest, user);
  const { broker: appBroker, ...appRest } = s.listApplications()[0]!;
  assert.equal(appBroker, 'dnse');
  assert.deepEqual(appRest, application);

  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(onDisk.users[0].broker, 'dnse', 'saved with it');
  assert.equal(onDisk.applications[0].broker, 'dnse', 'saved with it');
  new Store(file, () => NOW);
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(onDisk, null, 2), 'a second load must not rewrite');
});

test('mọi giá trị broker cũ (kiwoom/toss/không biết) đều đọc thành dnse', () => {
  const file = tempFile();
  const consent = { version: '2026-12-11', at: '2026-12-11T00:00:00.000Z' };
  const user = (id: string, broker: unknown) => ({
    id, name: id, mode: 'mock', permissions: ['info'], status: 'active', tokenHash: null, keyPin: null,
    createdAt: '2026-12-11T00:00:00.000Z', lastUsedAt: null, email: null, consent, broker,
  });
  const application = (id: string, broker: unknown) => ({
    id, email: `${id}@example.com`, name: id, mode: 'mock', permissions: ['info'], reason: 'Thử', consent,
    state: 'pending', createdAt: '2026-12-11T00:00:00.000Z', confirmedAt: '2026-12-11T01:00:00.000Z', broker,
  });
  writeFileSync(file, JSON.stringify({
    users: [user('u-toss', 'toss'), user('u-kiwoom', 'kiwoom'), user('u-odd', 'nope'), user('u-null', null)],
    applications: [application('a-toss', 'toss'), application('a-odd', 'nope'), application('a-num', 7)],
    links: [], invites: [], meta: { applyOpen: false },
  }));

  const s = new Store(file, () => NOW);
  assert.deepEqual(s.listUsers().map((u) => [u.id, u.broker]), [['u-toss', 'dnse'], ['u-kiwoom', 'dnse'], ['u-odd', 'dnse'], ['u-null', 'dnse']]);
  assert.deepEqual(s.listApplications().map((a) => [a.id, a.broker]), [['a-toss', 'dnse'], ['a-odd', 'dnse'], ['a-num', 'dnse']]);

  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.users.map((u: { broker: string }) => u.broker), ['dnse', 'dnse', 'dnse', 'dnse'], 'giá trị cũ được viết lại');
  assert.deepEqual(onDisk.applications.map((a: { broker: string }) => a.broker), ['dnse', 'dnse', 'dnse']);
});

test('a malformed entry in applications does not stop the store from loading', () => {
  const file = tempFile();
  writeFileSync(file, JSON.stringify({ users: [], applications: [null, 5], links: [], invites: [], meta: { applyOpen: false } }));
  assert.doesNotThrow(() => new Store(file, () => NOW));
});
