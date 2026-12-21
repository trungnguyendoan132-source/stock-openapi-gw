/**
 * Hợp đồng cổng broker: bảng tính năng quyết định 501/400, op thiếu vẫn 501, /me liệt kê tính năng,
 * luồng lệnh chung qua broker dựng tay, các phần của khóa hợp nhất tới parser, chế độ giao dịch.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type Permission } from '../src/store.ts';
import { FEATURES, type FeatureTable } from '../src/brokers/features.ts';
import type { Ops } from '../src/brokers/ops.ts';
import { BrokerError, type Broker, type Brokers } from '../src/brokers/types.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { DnseClient } from '../src/brokers/dnse/client.ts';
import { dnseOnboarding } from '../src/brokers/dnse/onboarding.ts';
import { bearer, currentConsent, dnseOnly, FAKE_API_KEY, FakeDnse, fakeDnseDeps } from './helpers.ts';

const ONBOARDING = dnseOnboarding(new DnseClient({ rest: 'http://port.invalid', fetch: (() => { throw new Error('không gọi'); }) as typeof fetch }));

/** key đã ghim + đồng ý thông báo. brokers: thay bản đồ broker khi cần */
function setup(o: { permissions?: Permission[]; brokers?: (dnse: Brokers) => Brokers; emptyBrokers?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-port-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const dnse = dnseOnly(fakeDnseDeps(fake));
  const app = createApp({
    store, brokers: o.emptyBrokers ? {} : o.brokers ? o.brokers(dnse) : dnse, orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'a', mode: 'real', permissions: o.permissions ?? ['info'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { fake, get, post, orderLog };
}

test('user có broker server không gắn nhận 403 và không cuộc gọi nào tới broker', async () => {
  const { get, fake } = setup({ emptyBrokers: true });
  const r = await get('/api/me');
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: 'Công ty chứng khoán của tài khoản này không dùng được ở server này. Liên hệ quản trị viên.' });
  assert.equal(fake.calls.length, 0);
});

/** broker DNSE với bảng tính năng thu hẹp: chart chỉ minute:1+day, lệnh chỉ limit+market, tắt investors */
const reduced = (b: Brokers): Brokers => {
  const k = b.dnse!;
  return {
    dnse: {
      ...k,
      features: { ...k.features, investors: false, chart: ['minute:1', 'day'], order: ['market', 'limit'] },
      ops: { ...k.ops, stockInvestors: undefined },
    },
  };
};

test('tính năng broker không có trả 501 NOT_SUPPORTED mà không gọi broker', async () => {
  const { get, fake } = setup({ brokers: reduced });
  const r = await get('/api/stocks/HPG/investors');
  assert.equal(r.status, 501);
  const body: any = await r.json();
  assert.equal(body.code, 'NOT_SUPPORTED');
  assert.equal(body.broker, 'dnse');
  assert.equal(body.feature, 'investors');
  assert.equal(fake.apiCalls().length, 0);
});

test('chart ngoài bảng broker trả 400 kèm giá trị được phép, không gọi broker', async () => {
  const { get, fake } = setup({ brokers: reduced });
  for (const q of ['period=week', 'period=minute&unit=5']) {
    const r = await get(`/api/stocks/HPG/chart?${q}`);
    assert.equal(r.status, 400, q);
    const body: any = await r.json();
    assert.equal(body.code, 'NOT_SUPPORTED');
    assert.equal(body.feature, 'chart');
    assert.deepEqual(body.allowed, ['minute:1', 'day']);
  }
  assert.equal(fake.apiCalls().length, 0);
});

test('loại lệnh ngoài bảng broker bị từ chối trước cả preview', async () => {
  const { post, fake } = setup({ permissions: ['buy'], brokers: reduced });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'ato' });
  assert.equal(r.status, 400);
  const body: any = await r.json();
  assert.equal(body.feature, 'order');
  assert.deepEqual(body.allowed, ['market', 'limit']);
  assert.equal(fake.apiCalls().length, 0);
});

test('me liệt kê bảng tính năng của broker', async () => {
  const { get } = setup({ brokers: reduced });
  const r = await get('/api/me');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.deepEqual(Object.keys(body), ['name', 'mode', 'permissions', 'accounts', 'features']);
  assert.equal(body.features.investors, false);
  assert.deepEqual(body.features.chart, ['minute:1', 'day']);
  assert.deepEqual(body.features.order, ['market', 'limit']);
});

test('lỗi DNSE từ chối trả 422 kèm brokerCode', async () => {
  const { get, fake } = setup();
  fake.reply('/price/HPG/secdef', { status: 400, body: { status: 'error', code: 'OA-400', message: 'mã không tồn tại' } });
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 422);
  const body: any = await r.json();
  assert.deepEqual(Object.keys(body), ['error', 'brokerCode']);
  assert.equal(body.brokerCode, 'OA-400');
  assert.match(body.error, /mã không tồn tại/);
});

/** bảng·tính năng biến thể của broker DNSE */
const variant = (features: Partial<FeatureTable>, drop: (keyof Ops)[] = []) => (b: Brokers): Brokers => {
  const k = b.dnse!;
  const ops: Partial<Ops<any>> = { ...k.ops };
  for (const name of drop) delete ops[name];
  return { dnse: { ...k, features: { ...k.features, ...features }, ops } };
};

async function refusedValue(path: string, features: Partial<FeatureTable>, feature: string, allowed: string[]) {
  const { get, fake } = setup({ brokers: variant(features) });
  const r = await get(path);
  assert.equal(r.status, 400, path);
  const body: any = await r.json();
  assert.equal(body.code, 'NOT_SUPPORTED', path);
  assert.equal(body.feature, feature, path);
  assert.deepEqual(body.allowed, allowed, path);
  assert.equal(fake.apiCalls().length, 0, path);
}

test('chart chỉ số ngoài bảng broker trả 400 không gọi broker', async () => {
  await refusedValue('/api/index/VNINDEX/chart?period=minute&unit=5', { 'index-chart': ['day'] }, 'index-chart', ['day']);
});

test('tính năng bị tắt trong bảng trả 501 kể cả khi op tồn tại', async () => {
  const { get, fake } = setup({ brokers: variant({ investors: false }) });
  const r = await get('/api/stocks/HPG/investors');
  assert.equal(r.status, 501);
  assert.equal(((await r.json()) as any).feature, 'investors');
  assert.equal(fake.apiCalls().length, 0);
});

test('op thiếu trả 501 kể cả khi bảng bảo tính năng có', async () => {
  const { get, fake } = setup({ brokers: variant({}, ['stockInvestors']) });
  const r = await get('/api/stocks/HPG/investors');
  assert.equal(r.status, 501);
  assert.equal(((await r.json()) as any).feature, 'investors');
  assert.equal(fake.apiCalls().length, 0);
});

test('me trả accounts null chứ không 501 với broker không có op tra tài khoản', async () => {
  const { get, fake } = setup({ brokers: variant({}, ['accountNumbers']) });
  const r = await get('/api/me');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.accounts, null);
  assert.equal('accountsError' in body, false);
  assert.equal('broker' in body, false);
  assert.equal(fake.apiCalls().length, 0);
});

test('kiểm bảng chart chỉ số chạy ở route, trước op không bao giờ đọc query', async () => {
  let called = false;
  const base = variant({ 'index-chart': ['day'] });
  const { get } = setup({
    brokers: (b) => {
      const v = base(b);
      return { dnse: { ...v.dnse!, ops: { ...v.dnse!.ops, indexChart: async () => { called = true; return {} as any; } } } };
    },
  });
  const r = await get('/api/index/VNINDEX/chart?period=minute&unit=5');
  assert.equal(r.status, 400);
  assert.deepEqual(((await r.json()) as any).allowed, ['day']);
  assert.equal(called, false);
});

// ── Luồng lệnh chung (src/orders.ts) qua broker dựng tay ─────────────

/** lỗi broker trả lời từ chối */
class Refused extends BrokerError {
  readonly answered = true;
  readonly refused = true;
  body() {
    return { error: this.message };
  }
}

type Send = () => Promise<{ orderNo: string | null; message: string }>;

/** beginOrder trả session theo kịch bản (không gọi DNSE). sends: mỗi lần gửi lấy một cái từ đầu */
function scripted(...sends: Send[]) {
  const count = { begin: 0, send: 0, fill: 0, close: 0 };
  const off = Object.fromEntries(Object.keys(FEATURES).map((f) => [f, false])) as FeatureTable;
  const broker: Broker<{ appKey: string }> = {
    id: 'dnse', name: 'DNSE', shortName: 'DNSE', modes: ['real'],
    ...ONBOARDING,
    keyEntry: undefined as never,
    parseCreds: ([appKey]) => ({ appKey: appKey! }),
    fingerprint: (creds) => `script:${creds.appKey}`,
    prove: async () => {},
    dropUser: () => {},
    features: { ...off, order: true },
    ops: {
      beginOrder: async () => {
        count.begin += 1;
        return {
          send: () => {
            count.send += 1;
            return sends.shift()!();
          },
          fill: async () => {
            count.fill += 1;
            return { status: 'filled' };
          },
          close: () => {
            count.close += 1;
          },
        };
      },
    },
  };
  return { count, brokers: (): Brokers => ({ dnse: broker }) };
}

/** setup cho broker scripted: keyPin khớp fingerprint của nó */
function scriptedSetup(s: ReturnType<typeof scripted>, permissions: Permission[] = ['buy']) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-port-s-'));
  const store = new Store(join(dir, 'users.json'));
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: s.brokers(), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'a', mode: 'real', permissions });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: 'script:KEY-1' });
  const headers = { authorization: `Bearer ${token}.KEY-1.SECRET-1` };
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { post, orderLog };
}

const BUY = { code: 'HPG', qty: 100, type: 'market', confirm: true, waitSec: 0 };
const accepted: Send = async () => ({ orderNo: '0000001', message: 'tiếp nhận' });
const timeout: Send = async () => {
  throw new Error('timeout');
};

test('không confirm thì luồng chung trả preview và không bao giờ mở session broker', async () => {
  const s = scripted(accepted);
  const { post, orderLog } = scriptedSetup(s);
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.preview, true);
  assert.equal(body.typeName, 'thị giá (MP)');
  assert.equal(s.count.begin, 0);
  assert.equal(orderLog.recent(10).length, 0);
});

test('lệnh xác nhận giống hệt lần hai trong 10 giây bị chặn trước broker', async () => {
  const s = scripted(accepted, accepted);
  const { post, orderLog } = scriptedSetup(s);
  assert.equal((await post('/api/orders/buy', BUY)).status, 200);
  const again = await post('/api/orders/buy', BUY);
  assert.equal(again.status, 409);
  const body: any = await again.json();
  assert.equal(body.ok, false);
  assert.ok(body.error.includes('vừa gửi trong 10 giây nên đã chặn. Chưa gửi gì tới DNSE.'), body.error);
  assert.equal(s.count.begin, 1);
  assert.equal(s.count.send, 1);
  assert.equal(orderLog.recent(10).length, 1);
});

test('send ném lỗi không phải từ chối: nhật ký unknown, trả 500, không gửi lại', async () => {
  const s = scripted(timeout);
  const { post, orderLog } = scriptedSetup(s);
  const r = await post('/api/orders/buy', BUY);
  assert.equal(r.status, 500);
  const body: any = await r.json();
  assert.equal(body.outcome, 'unknown');
  assert.equal(body.error, 'Không nhận được trả lời của DNSE nên không rõ lệnh đã được tiếp nhận chưa. Kiểm tra danh mục hoặc sổ lệnh trước, rồi hỏi user có đặt lại không.');
  assert.equal(body.fill, undefined);
  assert.equal(s.count.send, 1);
  assert.equal(s.count.fill, 0);
  const [entry] = orderLog.recent(1);
  assert.equal(entry.outcome, 'unknown');
  assert.equal(entry.broker, 'dnse');
  assert.equal(entry.message, 'timeout');
});

test('send broker từ chối: nhật ký rejected, trả 422', async () => {
  const s = scripted(async () => {
    throw new Refused('không đủ sức mua');
  });
  const { post, orderLog } = scriptedSetup(s);
  const r = await post('/api/orders/buy', BUY);
  assert.equal(r.status, 422);
  const body: any = await r.json();
  assert.equal(body.outcome, 'rejected');
  assert.equal(body.error, 'không đủ sức mua');
  assert.equal(body.fill, undefined);
  assert.equal(s.count.send, 1);
  assert.equal(s.count.fill, 0);
  const [entry] = orderLog.recent(1);
  assert.equal(entry.outcome, 'rejected');
  assert.equal(entry.broker, 'dnse');
  assert.equal(entry.message, 'không đủ sức mua');
});

test('session đóng sau lệnh tiếp nhận và sau lệnh thất bại', async () => {
  const s = scripted(accepted, timeout);
  const { post } = scriptedSetup(s);
  const ok = await post('/api/orders/buy', BUY);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {
    ok: true, outcome: 'accepted', orderNo: '0000001', message: 'tiếp nhận',
    order: { side: 'buy', code: 'HPG', qty: 100, type: 'market', price: null, mode: 'real' }, fill: { status: 'filled' }, broker: 'dnse', brokerName: 'DNSE',
  });
  assert.equal(s.count.fill, 1);
  assert.equal(s.count.close, 1);
  assert.equal((await post('/api/orders/buy', { ...BUY, qty: 200 })).status, 500);
  assert.equal(s.count.begin, 2);
  assert.equal(s.count.fill, 1);
  assert.equal(s.count.close, 2);
});

// ── Phần khóa hợp nhất và chế độ giao dịch ──────────────────────────

/** broker DNSE dựng tay (chỉ real). parseCreds ghi lại phần nhận được */
function partsBroker() {
  const count = { parse: 0, prove: 0, op: 0 };
  const parsed: (readonly string[])[] = [];
  const off = Object.fromEntries(Object.keys(FEATURES).map((f) => [f, false])) as FeatureTable;
  const broker: Broker<{ parts: readonly string[] }> = {
    id: 'dnse', name: 'DNSE', shortName: 'DNSE', modes: ['real'],
    ...ONBOARDING,
    keyEntry: undefined as never,
    parseCreds: (parts) => {
      count.parse += 1;
      parsed.push(parts);
      return { parts };
    },
    fingerprint: (creds) => `parts:${creds.parts.join('|')}`,
    prove: async () => {
      count.prove += 1;
    },
    dropUser: () => {},
    features: { ...off, order: true },
    ops: {
      accountNumbers: async () => {
        count.op += 1;
        return [] as any;
      },
      beginOrder: async () => {
        count.op += 1;
        throw new Error('beginOrder không được gọi');
      },
    },
  };
  return { broker, count, parsed };
}

function partsSetup(mode: 'mock' | 'real', key = 'token.aaa.bbb') {
  const dir = mkdtempSync(join(tmpdir(), 'kb-port-parts-'));
  const store = new Store(join(dir, 'users.json'));
  const t = partsBroker();
  const app = createApp({
    store, brokers: { dnse: t.broker }, orderLog: new OrderLog(join(dir, 'orders.jsonl')),
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'a', mode, permissions: ['info', 'buy'] });
  store.updateUser(user.id, { consent: currentConsent() });
  const parts = key.split('.').slice(1);
  const bind = () => store.updateUser(user.id, { keyPin: t.broker.fingerprint(t.broker.parseCreds(parts)) });
  return { store, app, user, t, bind };
}

test('mọi phần key sau access token tới parser của broker', async () => {
  const { store, app, user, t, bind } = partsSetup('real');
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  bind();
  t.parsed.length = 0;
  const r = await app.request('/api/me', { headers: { authorization: `Bearer ${token}.aaa.bbb` } });
  assert.equal(r.status, 200);
  assert.deepEqual(t.parsed, [['aaa', 'bbb']]);
});

const NO_MOCK = 'DNSE không có chế độ mô phỏng. Liên hệ quản trị viên.';

test('user ở mode broker không có nhận 403 và không cuộc gọi nào tới broker', async () => {
  const { store, app, user, t } = partsSetup('mock');
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  const headers = { authorization: `Bearer ${token}.aaa.bbb`, 'content-type': 'application/json' };
  const me = await app.request('/api/me', { headers });
  assert.equal(me.status, 403);
  assert.deepEqual(await me.json(), { error: NO_MOCK });
  const buy = await app.request('/api/orders/buy', { method: 'POST', headers, body: JSON.stringify({ code: 'HPG', qty: 100, type: 'market', confirm: true }) });
  assert.equal(buy.status, 403);
  assert.deepEqual(await buy.json(), { error: NO_MOCK });
  assert.deepEqual(t.count, { parse: 0, prove: 0, op: 0 });
});

test('link key của user ở mode broker không có bị từ chối và link còn dùng được', async () => {
  const { store, app, user, t } = partsSetup('mock');
  const raw = store.createInvite(user.id);
  const r = await app.request(`/l/${raw}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://gw.test', 'cf-connecting-ip': '198.51.100.7' },
    body: new URLSearchParams({ apiKey: 'aaa', apiSecret: 'bbb' }),
  });
  assert.equal(r.status, 403);
  assert.ok((await r.text()).includes(NO_MOCK));
  assert.equal(t.count.prove, 0);
  assert.equal(t.count.parse, 0);
  assert.equal(store.peekLink(raw)?.kind, 'invite', 'link chưa bị dùng');
});
