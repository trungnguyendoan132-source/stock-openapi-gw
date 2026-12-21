import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256, Store } from '../src/store.ts';
import { authenticate, AuthError, KEY_FORMAT_MESSAGE, KEY_SHAPE_MESSAGE } from '../src/auth.ts';
import { b64url, combinedKey, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, dnseOnly } from './helpers.ts';

// Bí mật nhận một giá trị duy nhất: Authorization: Bearer <access token>.<b64url api_key>.<b64url api_secret>[.<tiểu khoản>]
function setup(permissions: Array<'info' | 'balance' | 'buy' | 'sell'> = ['info']) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-auth-'));
  const store = new Store(join(dir, 'users.json'));
  const brokers = dnseOnly(fakeDnseDeps(new FakeDnse()));
  const user = store.createUser({ name: 'a', mode: 'real', permissions });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  const cred = (apiKey = FAKE_API_KEY, apiSecret = FAKE_API_SECRET) =>
    new Headers({ authorization: `Bearer ${combinedKey(token, apiKey, apiSecret)}` });
  return { store, brokers, user, token, cred };
}

function status(fn: () => unknown): number {
  try {
    fn();
  } catch (e) {
    if (e instanceof AuthError) return e.status;
    throw e;
  }
  return 200;
}

test('combined bearer token.b64(apiKey).b64(apiSecret) xác thực đúng user với key đó', () => {
  const { store, brokers, user, cred } = setup();
  const r = authenticate(store, brokers, cred());
  assert.equal(r.user.id, user.id);
  assert.deepEqual(r.creds, { apiKey: FAKE_API_KEY, apiSecret: FAKE_API_SECRET, accountNo: null });
});

test('combined key có tiểu khoản (4 phần) xác thực được và đọc ra tiểu khoản', () => {
  const { store, brokers, user, token } = setup();
  const h = new Headers({ authorization: `Bearer ${combinedKey(token, FAKE_API_KEY, FAKE_API_SECRET, '0001234567')}` });
  const r = authenticate(store, brokers, h);
  assert.equal(r.user.id, user.id);
  assert.equal((r.creds as { accountNo?: string }).accountNo, '0001234567');
});

test('combined key không đúng số phần là 400', () => {
  const { store, brokers, token } = setup();
  const two = `${token}.${b64url(FAKE_API_KEY)}`;
  const five = `${token}.${b64url(FAKE_API_KEY)}.${b64url(FAKE_API_SECRET)}.0001234567.EXTRA`;
  for (const v of [token, two, five, `${token}..${b64url(FAKE_API_SECRET)}`]) {
    assert.equal(status(() => authenticate(store, brokers, new Headers({ authorization: `Bearer ${v}` }))), 400, v.replace(token, '<token>'));
  }
});

test('thiếu hoặc sai access token là 401', () => {
  const { store, brokers } = setup();
  assert.equal(status(() => authenticate(store, brokers, new Headers())), 401);
  const wrong = combinedKey('kgw_wrongwrongwrongwrongwrongwr', FAKE_API_KEY, FAKE_API_SECRET);
  assert.equal(status(() => authenticate(store, brokers, new Headers({ authorization: `Bearer ${wrong}` }))), 401);
  assert.equal(status(() => authenticate(store, brokers, new Headers({ authorization: 'Basic abc' }))), 401);
});

test('user bị đình chỉ là 403', () => {
  const { store, brokers, user, cred } = setup();
  store.updateUser(user.id, { status: 'suspended' });
  assert.equal(status(() => authenticate(store, brokers, cred())), 403);
});

test('chỉ xác thực không ghim key (DNSE chưa chấp nhận key)', () => {
  const { store, brokers, user, cred } = setup();
  authenticate(store, brokers, cred());
  assert.equal(store.getUser(user.id)!.keyPin, null);
});

test('token đã ghim từ chối api_key DNSE khác', () => {
  const { store, brokers, user, cred } = setup();
  const pin = sha256(`dnse-api-key:${FAKE_API_KEY}`);
  store.updateUser(user.id, { keyPin: pin });
  assert.ok(!pin.includes(FAKE_API_KEY), 'pin là vân tay, không phải key');
  assert.equal(status(() => authenticate(store, brokers, cred())), 200);
  assert.equal(status(() => authenticate(store, brokers, cred('OTHER-KEY-0123456789abcdef01234'))), 403);
});

test('gỡ ghim cho phép user buộc key DNSE mới', () => {
  const { store, brokers, user, cred } = setup();
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  store.updateUser(user.id, { keyPin: null });
  assert.equal(status(() => authenticate(store, brokers, cred('NEWKEY-0123456789abcdef0123456'))), 200);
});

test('key không decode được base64url với token đúng trả 400 kèm thông báo hình thức key', () => {
  const { store, brokers, token } = setup();
  const h = new Headers({ authorization: `Bearer ${token}.not_valid_base64url!!!.x` });
  assert.throws(() => authenticate(store, brokers, h), (e) => e instanceof AuthError && e.status === 400 && e.message === KEY_FORMAT_MESSAGE);
});

test('key có phần trống trả 400 trước cả tra cứu user', () => {
  const { store, brokers } = setup();
  const h = new Headers({ authorization: `Bearer kgw_wrong..${b64url(FAKE_API_SECRET)}` });
  assert.equal(status(() => authenticate(store, brokers, h)), 400);
});

test('key sai hình thức trước khi biết user trả 400 với câu trung lập', () => {
  const { store, brokers, token } = setup();
  for (const v of [token, `${token}.`, 'kgw_wrong..x', `.${b64url(FAKE_API_KEY)}.${b64url(FAKE_API_SECRET)}`]) {
    assert.throws(
      () => authenticate(store, brokers, new Headers({ authorization: `Bearer ${v}` })),
      (e) => e instanceof AuthError && e.status === 400 && e.message === KEY_SHAPE_MESSAGE,
      v.replace(token, '<token>'),
    );
  }
});
