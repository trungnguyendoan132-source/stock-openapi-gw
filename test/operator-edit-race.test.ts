/**
 * Operator sửa user đúng lúc request đầu của user đó đang chờ chứng minh key với broker.
 * Request đọc lại user sau chứng minh nên lệnh không đi bằng quyền đã bị tước, và ghi nhận theo chế độ đã đổi.
 * Thêm: dropUser của client DNSE quên trading token và danh sách tiểu khoản trong bộ nhớ.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type UserPatch } from '../src/store.ts';
import { FEATURES, type FeatureTable } from '../src/brokers/features.ts';
import { dnseOnboarding } from '../src/brokers/dnse/onboarding.ts';
import { DnseClient } from '../src/brokers/dnse/client.ts';
import type { Broker } from '../src/brokers/types.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { currentConsent, FakeDnse } from './helpers.ts';

const REST = 'https://dnse.test';

/** Broker chen giữa chứng minh key (prove) và sửa user (edit) */
function setup(edit: UserPatch) {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-race-'));
  const store = new Store(join(dir, 'users.json'));
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const fake = new FakeDnse();
  const seen = { sends: 0, mode: null as string | null };
  const features = Object.fromEntries(Object.keys(FEATURES).map((f) => [f, true])) as FeatureTable;
  const client = new DnseClient({ rest: REST, version: '2026-07-23', fetch: fake.fetch, gapMs: 0 });
  const broker: Broker<{ key: string }> = {
    id: 'dnse',
    name: 'DNSE giả',
    shortName: 'DNSE',
    modes: ['real'],
    ...dnseOnboarding(client),
    keyEntry: undefined as never,
    parseCreds: ([key]) => ({ key: key! }),
    fingerprint: (creds) => `fp:${creds.key}`,
    prove: async (user) => {
      store.updateUser(user.id, edit);
    },
    dropUser: () => {},
    features,
    ops: {
      beginOrder: async (ctx) => {
        seen.mode = ctx.user.mode;
        return {
          send: async () => {
            seen.sends += 1;
            return { orderNo: 'X-1', message: 'tiếp nhận' };
          },
          fill: async () => ({ status: 'filled' }),
          close() {},
        };
      },
    },
  };
  const app = createApp({
    store, brokers: { dnse: broker }, orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'request đầu', mode: 'real', permissions: ['info', 'buy'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() }); // key chưa ghim nên request đầu chứng minh key
  const buy = () => app.request('/api/orders/buy', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}.KEY.SECRET`, 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'HPG', qty: 100, type: 'market', confirm: true }),
  });
  return { buy, seen, orderLog };
}

test('quyền operator tước trong lúc chứng minh key đầu chặn request đó', async () => {
  const t = setup({ permissions: ['info'] });
  const r = await t.buy();
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "Tài khoản này không có quyền 'buy'." });
  assert.equal(t.seen.sends, 0);
  assert.equal(t.orderLog.recent(5).length, 0);
});

test('chế độ operator đổi trong lúc chứng minh key đầu là chế độ lệnh dùng và ghi nhận', async () => {
  const t = setup({ mode: 'real' });
  const r = await t.buy();
  assert.equal(r.status, 200);
  assert.equal(t.seen.sends, 1);
  assert.equal(t.seen.mode, 'real');
  assert.deepEqual(t.orderLog.recent(5).map((e) => `${e.outcome}/${e.mode}`), ['accepted/real']);
});

test('dropUser của client DNSE quên trading token và tiểu khoản đã nhớ', async () => {
  const fake = new FakeDnse();
  const client = new DnseClient({ rest: REST, version: '2026-07-23', fetch: fake.fetch, gapMs: 0 });
  const creds = { apiKey: 'test-key-12345678', apiSecret: 'test-secret-12345678', accountNo: null };
  const u = 'u1';

  // nhớ trading token qua verifyOtp
  fake.stub('/registration/trading-token', { body: { 'trading-token': 'tt-token-12345678' } });
  await client.verifyOtp(u, creds, 'email_otp', '123456');
  assert.ok(client.tradingToken(u, creds), 'token trong bộ nhớ');

  // nhớ danh sách tiểu khoản qua accounts
  await client.accounts(u, creds);
  const accCalls = fake.apiCalls('/accounts').length;

  client.dropUser(u);
  assert.equal(client.tradingToken(u, creds), null, 'trading token bị quên');
  await client.accounts(u, creds);
  assert.ok(fake.apiCalls('/accounts').length > accCalls, 'tiểu khoản phải hỏi lại DNSE');
});

