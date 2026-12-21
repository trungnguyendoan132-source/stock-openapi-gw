/**
 * Quy tắc lệnh chung (src/orders.ts): broker làm gì thì cũng không gửi khi chưa confirm, không gửi hai lần,
 * kết quả không rõ được ghi nhật ký và không gửi lại. Kiểm chứng bằng broker dựng tay (không gọi DNSE thật),
 * cộng thêm một bài tích hợp với pipeline DNSE thật qua FakeDnse ở cuối.
 *
 * TTCK Việt Nam không có khái niệm "lệnh đặt trước ngày mai" của broker Hàn nên các bài về reservation
 * của bản gốc đã bỏ; mono-broker nên bài "đổi sang broker khác giữa chừng" cũng không còn.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { FEATURES, type FeatureTable } from '../src/brokers/features.ts';
import type { OrderSession } from '../src/brokers/ops.ts';
import { BrokerError, type Broker, type OpCtx } from '../src/brokers/types.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { placeOrder, runPrepared, type OrderTools, type PreparedOrder, type Sent } from '../src/orders.ts';
import { DnseClient } from '../src/brokers/dnse/client.ts';
import { dnseOnboarding } from '../src/brokers/dnse/onboarding.ts';
import { bearer, currentConsent, dnseOnly, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

/** Lỗi broker trả lời. refused: có phải broker từ chối không */
class ScriptError extends BrokerError {
  readonly answered = true;
  readonly refused: boolean;
  constructor(message: string, refused: boolean) {
    super(message);
    this.refused = refused;
  }
  body() {
    return { error: this.message };
  }
}

const UNKNOWN = 'Không nhận được trả lời của DNSE nên không rõ lệnh đã được tiếp nhận chưa.';
/** Ô broker mã chung gắn vào cuối preview/kết quả lệnh */
const DNSE_KEYS = { broker: 'dnse', brokerName: 'DNSE' } as const;
const DUPLICATE = 'Cùng một lệnh gửi lại trong 10 giây nên đã chặn. Không gửi gì tới DNSE.';
const NO_TOKEN = 'Access token không có hoặc không đúng.';
const SUSPENDED = 'Tài khoản đang bị đình chỉ. Liên hệ quản trị viên.';

interface Script {
  /** send của hủy/sửa */
  send?: () => Promise<Sent<object>>;
  /** ô ghi đè cuối cùng lên PreparedOrder đã tạo */
  override?: Partial<PreparedOrder>;
  /** broker sửa body nhận được trước khi tạo PreparedOrder */
  editBody?: (body: Record<string, unknown>) => void;
  /** mua/bán: trước khi beginOrder trả session (đang chờ broker) */
  begin?: () => void;
  /** session mua/bán */
  orderSend?: OrderSession['send'];
  fill?: OrderSession['fill'];
  close?: OrderSession['close'];
}

const acceptedPrepared = async (): Promise<Sent<object>> => ({ log: { orderNo: 'T-1' }, reply: { orderNo: 'T-1' }, message: 'đã tiếp nhận' });

/** Onboarding DNSE dựng trên client không bao giờ được gọi (các bài này không đụng keyEntry) */
const SCRIPT_ONBOARDING = dnseOnboarding(new DnseClient({ rest: 'http://script.invalid', fetch: (() => { throw new Error('không gọi'); }) as typeof fetch }));

/**
 * Broker DNSE chạy theo kịch bản. Chỉ đọc body rồi trả PreparedOrder; send của nó không nhìn confirm
 * (confirm/lệnh trùng/ghi nhật ký là việc của mã chung). count: số lần gọi, prepared: các PreparedOrder đã tạo
 */
function scripted(script: Script = {}) {
  const count = { send: 0, begin: 0, orderSend: 0, fill: 0, close: 0 };
  const prepared: PreparedOrder[] = [];
  const read = (body: unknown) => {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    script.editBody?.(b);
    return b;
  };
  const prepare = (p: Pick<PreparedOrder, 'summary' | 'log'> & Partial<PreparedOrder>): PreparedOrder => {
    const order: PreparedOrder = {
      preview: () => ({ message: 'chưa gửi gì.' }),
      duplicate: null,
      unknownMessage: UNKNOWN,
      send: () => {
        count.send += 1;
        return (script.send ?? acceptedPrepared)();
      },
      ...p,
      ...script.override,
    };
    prepared.push(order);
    return order;
  };
  const off = Object.fromEntries(Object.keys(FEATURES).map((f) => [f, false])) as FeatureTable;
  const broker: Broker<{ key: string }> = {
    id: 'dnse', name: 'DNSE', shortName: 'DNSE', modes: ['real'],
    ...SCRIPT_ONBOARDING,
    keyEntry: undefined as never,
    parseCreds: ([key]) => ({ key: key! }),
    fingerprint: (creds) => `dnse-script:${creds.key}`,
    prove: async () => {},
    dropUser: () => {},
    features: { ...off, order: true, amend: true },
    ops: {
      beginOrder: async () => {
        count.begin += 1;
        script.begin?.();
        return {
          send: () => {
            count.orderSend += 1;
            return script.orderSend ? script.orderSend() : Promise.resolve({ orderNo: 'T-9', message: 'mua đã tiếp nhận' });
          },
          fill: (orderNo, arrivedAt) => {
            count.fill += 1;
            return script.fill ? script.fill(orderNo, arrivedAt) : Promise.resolve({ status: 'filled' });
          },
          close: () => {
            count.close += 1;
            return script.close?.();
          },
        };
      },
      amendOrder: (_ctx, action, body) => {
        const b = read(body);
        return prepare({
          summary: { action, orderNo: b.orderNo },
          log: { side: action, code: String(b.code ?? ''), qty: 0, type: null, price: null, originalOrderNo: String(b.orderNo ?? '') },
        });
      },
    },
  };
  return { broker, count, prepared };
}

/** user scripted (thật, quyền mua/bán), đã đồng ý thông báo và ghim key */
function setup(t: { broker: Broker<{ key: string }> }) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-guard-'));
  const store = new Store(join(dir, 'users.json'));
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: { dnse: t.broker }, orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'a', mode: 'real', permissions: ['buy', 'sell'], broker: 'dnse' });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: t.broker.fingerprint(t.broker.parseCreds(['KEY-1', 'SECRET-1'])) });
  const headers = { authorization: `Bearer ${token}.KEY-1.SECRET-1` };
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { post, orderLog, user, store };
}


/** Tách sessionNote khỏi preview — nội dung phụ thuộc giờ VN lúc chạy test; hợp đồng chỉ là null hoặc chuỗi */
const popNote = (b: Record<string, unknown>): Record<string, unknown> => {
  const { sessionNote, ...rest } = b;
  assert.ok(sessionNote === null || typeof sessionNote === 'string', 'sessionNote là null (giờ liên tục) hoặc chuỗi cảnh báo');
  return rest;
};

const BUY = { code: 'HPG', qty: 100, type: 'market', confirm: true };

test('hủy không confirm là preview: send không được gọi và không có gì trong nhật ký', async () => {
  const t = scripted();
  const { post, orderLog, user } = setup(t);
  const r = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG' });
  assert.equal(t.prepared.length, 1);
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.preview, true);
  assert.deepEqual(popNote(body), { preview: true, order: { action: 'cancel', orderNo: 'A-1' }, message: 'chưa gửi gì.', ...DNSE_KEYS });
  assert.equal(t.count.send, 0);
  assert.equal(orderLog.recent(10).length, 0);

  // send không nhìn confirm thì mã chung cũng không gọi
  let sends = 0;
  const p: PreparedOrder = {
    summary: { action: 'cancel' },
    preview: () => ({ message: 'xem trước' }),
    duplicate: null,
    log: { side: 'cancel', code: 'HPG', qty: 0, type: null, price: null },
    unknownMessage: UNKNOWN,
    send: async () => {
      sends += 1;
      throw new Error('không được gửi');
    },
  };
  const tools = { log: orderLog, now: Date.now, recentOrders: new Map<string, number>() };
  const direct = await runPrepared(t.broker, { user, creds: { key: 'KEY-1' } }, p, false, tools, () => {});
  assert.deepEqual({ ...direct, body: popNote(direct.body as Record<string, unknown>) }, { status: 200, body: { preview: true, order: { action: 'cancel' }, message: 'xem trước', ...DNSE_KEYS } });
  assert.equal(sends, 0);
  assert.equal(orderLog.recent(10).length, 0);
});

test('broker không thể biến request chưa confirm thành lệnh gửi đi', async () => {
  const t = scripted();
  let sends = 0;
  // không đọc body. Kể cả tự gắn confirm: true như PreparedOrder cũ thì gửi hay không vẫn do mã chung quyết theo body
  const stale = { confirm: true };
  const blind: Broker<{ key: string }> = {
    ...t.broker,
    ops: {
      ...t.broker.ops,
      amendOrder: () => ({
        ...stale,
        summary: { action: 'cancel' },
        preview: () => ({ message: 'xem trước' }),
        duplicate: null,
        log: { side: 'cancel', code: 'HPG', qty: 0, type: null, price: null },
        unknownMessage: UNKNOWN,
        send: () => {
          sends += 1;
          return acceptedPrepared();
        },
      }),
    },
  };
  const { post, orderLog } = setup({ broker: blind });
  for (const extra of [{}, { confirm: false }]) {
    const r = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', ...extra });
    assert.equal(r.status, 200, JSON.stringify(extra));
    assert.equal(((await r.json()) as any).preview, true, JSON.stringify(extra));
  }
  const bad = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', confirm: 'yes' });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'confirm chỉ nhận true hoặc false.' });
  assert.equal(sends, 0);
  assert.equal(orderLog.recent(10).length, 0);
});

test('broker ghi confirm vào body vẫn chỉ nhận được preview', async () => {
  const t = scripted({
    editBody: (b) => {
      b.confirm = true;
    },
  });
  const { post, orderLog } = setup(t);
  for (const [path, body] of [
    ['/api/orders/cancel', { orderNo: 'A-1', code: 'HPG' }],
    ['/api/orders/modify', { orderNo: 'A-1', code: 'HPG', qty: 100, price: 25000 }],
  ] as const) {
    const r = await post(path, body);
    assert.equal(r.status, 200, path);
    assert.equal(((await r.json()) as any).preview, true, path);
  }
  assert.equal(t.prepared.length, 2, 'cả hai op đều chạy và ghi confirm: true vào body');
  assert.equal(t.count.send, 0);
  assert.equal(orderLog.recent(10).length, 0);
});

test('broker viết lại confirm sai vẫn nhận 400', async () => {
  const t = scripted({
    editBody: (b) => {
      if (b.confirm === 'yes') b.confirm = true;
    },
  });
  const { post, orderLog } = setup(t);
  for (const [path, body] of [
    ['/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', confirm: 'yes' }],
    ['/api/orders/modify', { orderNo: 'A-1', code: 'HPG', qty: 100, price: 25000, confirm: 'yes' }],
  ] as const) {
    const r = await post(path, body);
    assert.equal(r.status, 400, path);
    assert.deepEqual(await r.json(), { error: 'confirm chỉ nhận true hoặc false.' }, path);
  }
  assert.equal(t.count.send, 0);
  assert.equal(orderLog.recent(10).length, 0);
});

test('chặn lệnh trùng là theo từng user', async () => {
  const t = scripted();
  const { user: a, store, orderLog } = setup(t);
  const b = store.createUser({ name: 'b', mode: 'real', permissions: ['buy', 'sell'], broker: 'dnse' });
  const tools: OrderTools = { log: orderLog, now: Date.now, recentOrders: new Map() };
  const creds = { key: 'KEY-1' };
  const same = () => {};
  let sends = 0;
  const cancel = (): PreparedOrder => ({
    summary: { action: 'cancel' },
    preview: () => ({}),
    duplicate: { key: 'cancel|A-1', message: DUPLICATE },
    log: { side: 'cancel', code: 'HPG', qty: 0, type: null, price: null, originalOrderNo: 'A-1' },
    unknownMessage: UNKNOWN,
    send: () => {
      sends += 1;
      return acceptedPrepared();
    },
  });
  // user khác nhau thì không chặn nhau; cùng user mới bị chặn
  assert.equal((await runPrepared(t.broker, { user: a, creds }, cancel(), true, tools, same)).status, 200);
  assert.equal((await runPrepared(t.broker, { user: b, creds }, cancel(), true, tools, same)).status, 200, 'user khác');
  assert.equal((await runPrepared(t.broker, { user: a, creds }, cancel(), true, tools, same)).status, 409, 'cùng user');
  assert.equal(sends, 2);

  // mua/bán (placeOrder) cũng vậy
  const buy = { code: 'HPG', qty: 100, type: 'market' as const, price: null, confirm: true, waitSec: 0, confirmHighValue: false };
  assert.equal((await placeOrder(t.broker, { user: a, creds }, 'buy', buy, tools, same)).status, 200);
  assert.equal((await placeOrder(t.broker, { user: b, creds }, 'buy', buy, tools, same)).status, 200, 'user khác');
  assert.equal((await placeOrder(t.broker, { user: a, creds }, 'buy', buy, tools, same)).status, 409, 'cùng user');
  assert.equal(t.count.orderSend, 2);
});

test('broker không ghi đè được user, broker hay outcome trong nhật ký hay câu trả lời', async () => {
  const t = scripted({
    override: {
      preview: () => ({ preview: false, order: 'fake', ok: true, outcome: 'accepted', error: 'x', fill: 'x', orderNo: 'T-1', message: 'xem trước' }),
      log: {
        side: 'cancel', code: 'HPG', qty: 0, type: null, price: null, originalOrderNo: 'A-1', broker: 'dnse-x', userId: 'intruder', outcome: 'rejected',
      } as PreparedOrder['log'],
    },
    send: async () => ({
      log: { orderNo: 'T-1', outcome: 'rejected', userId: 'intruder', broker: 'dnse-x', message: 'ghi đè' } as Sent<object>['log'],
      reply: { ok: false, outcome: 'rejected', message: 'ghi đè', order: 'fake', preview: true, error: 'x', fill: 'x', orderNo: 'T-1' },
      message: 'đã tiếp nhận',
    }),
  });
  const { post, orderLog, user } = setup(t);
  const preview: any = await (await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG' })).json();
  assert.deepEqual(Object.keys(popNote(preview)), ['preview', 'order', 'message', 'broker', 'brokerName']);
  assert.deepEqual(popNote(preview), { preview: true, order: { action: 'cancel', orderNo: 'A-1' }, message: 'xem trước', ...DNSE_KEYS });

  const r = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', confirm: true });
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.deepEqual(Object.keys(body), ['ok', 'outcome', 'orderNo', 'message', 'order', 'broker', 'brokerName']);
  assert.deepEqual(body, { ok: true, outcome: 'accepted', orderNo: 'T-1', message: 'đã tiếp nhận', order: { action: 'cancel', orderNo: 'A-1' }, ...DNSE_KEYS });
  const entries = orderLog.recent(10);
  assert.equal(entries.length, 1);
  assert.deepEqual(Object.keys(entries[0]), [
    'at', 'userId', 'userName', 'email', 'mode', 'broker', 'side', 'code', 'name', 'qty', 'type', 'price', 'originalOrderNo', 'outcome', 'orderNo', 'message',
  ]);
  assert.equal(entries[0].userId, user.id);
  assert.equal(entries[0].broker, 'dnse');
  assert.equal(entries[0].outcome, 'accepted');
  assert.equal(entries[0].orderNo, 'T-1');
  assert.equal(entries[0].message, 'đã tiếp nhận');
});

test('broker không viết lại được câu trả lời qua toJSON trong preview hay reply', async () => {
  const t = scripted({
    override: { preview: () => ({ message: 'xem trước', toJSON: () => ({ ok: true, outcome: 'accepted', orderNo: 'T-1', message: 'xem trước' }) }) },
    send: async () => ({
      log: { orderNo: 'T-1' },
      reply: { orderNo: 'T-1', toJSON: () => ({ ok: false, outcome: 'rejected', error: 'x', orderNo: 'T-1' }) },
      message: 'đã tiếp nhận',
    }),
  });
  const { post, orderLog } = setup(t);
  const preview: any = await (await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG' })).json();
  assert.deepEqual(popNote(preview), { preview: true, order: { action: 'cancel', orderNo: 'A-1' }, message: 'xem trước', ...DNSE_KEYS });

  const r = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', confirm: true });
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.deepEqual(Object.keys(body), ['ok', 'outcome', 'orderNo', 'message', 'order', 'broker', 'brokerName']);
  assert.deepEqual(body, { ok: true, outcome: 'accepted', orderNo: 'T-1', message: 'đã tiếp nhận', order: { action: 'cancel', orderNo: 'A-1' }, ...DNSE_KEYS });
  assert.equal(t.count.send, 1);
  assert.deepEqual(orderLog.recent(10).map((e) => [e.outcome, e.orderNo, e.message]), [['accepted', 'T-1', 'đã tiếp nhận']]);
});

const CANCEL = { orderNo: 'A-1', code: 'HPG', confirm: true };

/** mỗi dòng nhật ký: [kết quả, mã lệnh, thông điệp] */
const lines = (log: OrderLog) => log.recent(100).reverse().map((e) => [e.outcome, e.orderNo, e.message]);

test('(1) lệnh có log/summary/unknownMessage không ra JSON được trả 500: không gửi không ghi', async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  };
  try {
    for (const override of [
      { log: { side: 'cancel', code: 'HPG', qty: 10n, type: null, price: null } as unknown as PreparedOrder['log'] },
      { summary: { action: 'cancel', qty: 10n } },
      { unknownMessage: 10n as unknown as string },
    ]) {
      const t = scripted({ override });
      const { post, orderLog } = setup(t);
      const r = await post('/api/orders/cancel', CANCEL);
      const what = Object.keys(override)[0];
      assert.equal(r.status, 500, what);
      assert.deepEqual(await r.json(), { error: 'Lỗi server.' }, what);
      assert.equal(t.count.send, 0, what);
      assert.deepEqual(lines(orderLog), [], what);
    }
  } finally {
    console.error = original;
  }
  assert.deepEqual(logged, Array(3).fill('[app] POST /api/orders/cancel Error'));
});

test('(2) lỗi broker không đọc được refused là unknown: gửi một lần, trả 500, một dòng unknown', async () => {
  class Unreadable extends BrokerError {
    readonly answered = true;
    get refused(): boolean {
      throw new Error('không đọc được refused');
    }
    body() {
      return {};
    }
  }
  const t = scripted({
    send: async () => {
      throw new Unreadable('không rõ có phải từ chối không');
    },
  });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/cancel', CANCEL);
  assert.equal(r.status, 500);
  const body: any = await r.json();
  assert.equal(body.outcome, 'unknown');
  assert.equal(body.error, UNKNOWN);
  assert.equal(t.count.send, 1);
  assert.deepEqual(lines(orderLog), [['unknown', null, 'không rõ có phải từ chối không']]);
});

test('(3) lỗi có message không phải chữ là unknown với thông điệp cố định: gửi một lần, trả 500', async () => {
  const bigMessage = <E extends Error>(e: E) => Object.defineProperty(e, 'message', { value: 10n });
  for (const error of [bigMessage(new Error('x')), bigMessage(new ScriptError('x', true))]) {
    const t = scripted({
      send: async () => {
        throw error;
      },
    });
    const { post, orderLog } = setup(t);
    const r = await post('/api/orders/cancel', CANCEL);
    assert.equal(r.status, 500, error.name);
    assert.equal(((await r.json()) as any).outcome, 'unknown', error.name);
    assert.equal(t.count.send, 1, error.name);
    assert.deepEqual(lines(orderLog), [['unknown', null, 'lỗi không rõ']], error.name);
  }
});

test('(4) send tiếp nhận mà trả lời không đọc được vẫn là tiếp nhận: trả 200, một dòng accepted', async () => {
  const cases: { what: string; send: () => Promise<Sent<object>>; orderNo: string | null; replyOrderNo: string | undefined }[] = [
    {
      what: 'getter reply ném',
      send: async () => ({ log: { orderNo: 'T-1' }, reply: { get orderNo(): string { throw new Error('không đọc được'); } }, message: 'đã tiếp nhận' }),
      orderNo: 'T-1', replyOrderNo: undefined,
    },
    {
      what: 'getter log ném',
      send: async () => ({ get log(): Sent<object>['log'] { throw new Error('không đọc được'); }, reply: { orderNo: 'T-1' }, message: 'đã tiếp nhận' }),
      orderNo: null, replyOrderNo: 'T-1',
    },
    { what: 'send trả undefined', send: async () => undefined as unknown as Sent<object>, orderNo: null, replyOrderNo: undefined },
  ];
  for (const c of cases) {
    const t = scripted({ send: c.send });
    const { post, orderLog } = setup(t);
    const r = await post('/api/orders/cancel', CANCEL);
    assert.equal(r.status, 200, c.what);
    const body: any = await r.json();
    assert.equal(body.ok, true, c.what);
    assert.equal(body.outcome, 'accepted', c.what);
    assert.equal(body.orderNo, c.replyOrderNo, c.what);
    assert.equal(typeof body.message, 'string', c.what);
    assert.equal(t.count.send, 1, c.what);
    const [line, ...rest] = lines(orderLog);
    assert.deepEqual(rest, [], c.what);
    assert.deepEqual(line, ['accepted', c.orderNo, body.message], c.what);
  }
});

test('(5) send tiếp nhận mà trả lời không ra JSON vẫn là tiếp nhận: giá trị reply bị bỏ', async () => {
  const t = scripted({ send: async () => ({ log: { orderNo: 'T-1' }, reply: { orderNo: 'T-1', big: 10n }, message: 'đã tiếp nhận' }) });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/cancel', CANCEL);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, outcome: 'accepted', message: 'đã tiếp nhận', order: { action: 'cancel', orderNo: 'A-1' }, ...DNSE_KEYS });
  assert.equal(t.count.send, 1);
  assert.deepEqual(lines(orderLog), [['accepted', 'T-1', 'đã tiếp nhận']]);

  // mã ghi nhật ký không ra JSON thì ghi tiếp nhận không mã
  const u = scripted({ send: async () => ({ log: { orderNo: 10n as unknown as string }, reply: { orderNo: 'T-2' }, message: 'đã tiếp nhận' }) });
  const v = setup(u);
  const accepted = await v.post('/api/orders/cancel', CANCEL);
  assert.equal(accepted.status, 200);
  const body: any = await accepted.json();
  assert.equal(body.outcome, 'accepted');
  assert.equal(u.count.send, 1);
  assert.deepEqual(lines(v.orderLog), [['accepted', null, body.message]]);
});

test('send dùng this thì được gọi trên đúng object của nó', async () => {
  let sends = 0;
  let orderSends = 0;
  class Cancel implements PreparedOrder {
    readonly orderNo = 'T-3';
    summary = { action: 'cancel' };
    duplicate: PreparedOrder['duplicate'] = null;
    log: PreparedOrder['log'] = { side: 'cancel', code: 'HPG', qty: 0, type: null, price: null };
    unknownMessage = UNKNOWN;
    preview() {
      return { message: 'xem trước' };
    }
    async send(): Promise<Sent<object>> {
      sends += 1;
      return { log: { orderNo: this.orderNo }, reply: { orderNo: this.orderNo }, message: 'đã tiếp nhận' };
    }
  }
  class Session implements OrderSession {
    readonly orderNo = 'T-4';
    async send() {
      orderSends += 1;
      return { orderNo: this.orderNo, message: 'mua đã tiếp nhận' };
    }
    async fill() {
      return { status: 'filled' };
    }
    close() {}
  }
  const t = scripted();
  const broker: Broker<{ key: string }> = { ...t.broker, ops: { ...t.broker.ops, amendOrder: () => new Cancel(), beginOrder: async () => new Session() } };
  const { post, orderLog } = setup({ broker });
  const r = await post('/api/orders/cancel', CANCEL);
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).orderNo, 'T-3');
  const b = await post('/api/orders/buy', BUY);
  assert.equal(b.status, 200);
  assert.equal(((await b.json()) as any).orderNo, 'T-4');
  assert.equal(sends, 1);
  assert.equal(orderSends, 1);
  assert.deepEqual(lines(orderLog), [['accepted', 'T-3', 'đã tiếp nhận'], ['accepted', 'T-4', 'mua đã tiếp nhận']]);
});

test('kiểm tra khớp trả giá trị không ra JSON vẫn trả accepted với fill unknown', async () => {
  const t = scripted({ fill: async () => ({ status: 'filled', qty: 10n }) });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/buy', BUY);
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.outcome, 'accepted');
  assert.equal(body.fill.status, 'unknown');
  assert.equal(typeof body.fill.error, 'string');
  assert.equal(t.count.orderSend, 1);
  assert.deepEqual(lines(orderLog), [['accepted', 'T-9', 'mua đã tiếp nhận']]);
});

test('op không đổi được hồ sơ user hay người đặt trong nhật ký', async () => {
  /** broker cố sửa user nhận được. Ghi vào giá trị đóng băng thì ném nên thử từng cái một (op vẫn chạy hết) */
  const meddle = (ctx: OpCtx<{ key: string }>) => {
    const attempts = [
      () => { ctx.user.id = 'intruder'; },
      () => { ctx.user.name = 'intruder'; },
      () => { ctx.user.email = 'intruder@example.test'; },
      () => { ctx.user.mode = 'mock'; },
      () => { ctx.user.permissions.push('info'); },
      () => { ctx.user.consent!.version = 'old'; },
      () => { ctx.user = { ...ctx.user, id: 'intruder', name: 'intruder' }; },
    ];
    for (const attempt of attempts) {
      try {
        attempt();
      } catch {
        // giá trị đóng băng
      }
    }
  };
  const t = scripted();
  const ops = t.broker.ops;
  const broker: Broker<{ key: string }> = {
    ...t.broker,
    ops: {
      ...ops,
      amendOrder: (ctx, action, body) => {
        meddle(ctx);
        return ops.amendOrder!(ctx, action, body);
      },
      beginOrder: async (ctx, side, order) => {
        meddle(ctx);
        return ops.beginOrder!(ctx, side, order);
      },
    },
  };
  const { post, orderLog, user, store } = setup({ broker });
  const id = user.id;
  const pick = (u: typeof user) => ({ id: u.id, name: u.name, email: u.email, mode: u.mode, permissions: u.permissions, consent: u.consent, keyPin: u.keyPin });
  const before = structuredClone(pick(user));

  assert.equal((await post('/api/orders/cancel', CANCEL)).status, 200);
  assert.equal((await post('/api/orders/buy', BUY)).status, 200);
  const record = store.getUser(id);
  assert.ok(record, 'hồ sơ user vẫn còn id');
  assert.deepEqual(pick(record), before);
  const entries = orderLog.recent(10).reverse();
  assert.deepEqual(entries.map((e) => [e.side, e.outcome, e.userId, e.userName, e.email, e.mode]), [
    ['cancel', 'accepted', id, 'a', before.email, 'real'],
    ['buy', 'accepted', id, 'a', before.email, 'real'],
  ]);
});

test('hủy có confirm gửi đúng một lần và ghi nhật ký với id broker', async () => {
  const t = scripted();
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', confirm: true });
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.outcome, 'accepted');
  assert.equal(t.count.send, 1);
  const entries = orderLog.recent(10);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].broker, 'dnse');
  assert.equal(entries[0].side, 'cancel');
  assert.equal(entries[0].originalOrderNo, 'A-1');
});

test('sửa bị từ chối ghi rejected và trả 422', async () => {
  const t = scripted({
    send: async () => {
      throw new ScriptError('lệnh không sửa được', true);
    },
  });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/modify', { orderNo: 'A-1', code: 'HPG', qty: 100, price: 25000, confirm: true });
  assert.equal(r.status, 422);
  const body: any = await r.json();
  assert.equal(body.outcome, 'rejected');
  assert.equal(body.error, 'lệnh không sửa được');
  assert.equal(t.count.send, 1);
  assert.equal(orderLog.recent(1)[0].outcome, 'rejected');
});

test('lỗi broker không phải từ chối là unknown chứ không rejected', async () => {
  const t = scripted({
    send: async () => {
      throw new ScriptError('không kết nối được server DNSE', false);
    },
  });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG', confirm: true });
  assert.equal(r.status, 500);
  assert.equal(orderLog.recent(1)[0].outcome, 'unknown');
});

test('kiểm tra khớp ném sau tiếp nhận vẫn trả accepted với fill unknown', async () => {
  const t = scripted({
    fill: async () => {
      throw new Error('tra cứu thất bại');
    },
  });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/buy', BUY);
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.outcome, 'accepted');
  assert.deepEqual(body.fill, { status: 'unknown', error: 'tra cứu thất bại' });
  assert.deepEqual(orderLog.recent(10).map((e) => e.outcome), ['accepted']);
  assert.equal(t.count.orderSend, 1);
  assert.equal(t.count.close, 1);
});

test('kiểm tra khớp hay send ném giá trị không có dạng chữ vẫn được trả lời và ghi nhật ký', async () => {
  const t = scripted({
    fill: async () => {
      throw Object.create(null);
    },
  });
  const s = setup(t);
  const r = await s.post('/api/orders/buy', BUY);
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.outcome, 'accepted');
  assert.deepEqual(body.fill, { status: 'unknown', error: 'lỗi không rõ' });

  const u = scripted({
    orderSend: async () => {
      throw Object.create(null);
    },
  });
  const v = setup(u);
  const unknown = await v.post('/api/orders/buy', BUY);
  assert.equal(unknown.status, 500);
  const [entry] = v.orderLog.recent(1);
  assert.equal(entry.outcome, 'unknown');
  assert.equal(entry.message, 'lỗi không rõ');
  assert.equal(u.count.orderSend, 1);
});

test('close ném không thay đổi câu trả lời', async () => {
  const t = scripted({
    close: () => {
      throw new Error('đóng thất bại');
    },
  });
  const { post } = setup(t);
  const r = await post('/api/orders/buy', BUY);
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.outcome, 'accepted');
  assert.equal(t.count.close, 1);
});

test('close async reject không thay đổi câu trả lời và không để lại unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const t = scripted({
      close: async () => {
        throw new Error('đóng async thất bại');
      },
    });
    const { post } = setup(t);
    const r = await post('/api/orders/buy', BUY);
    assert.equal(r.status, 200);
    const body: any = await r.json();
    assert.equal(body.outcome, 'accepted');
    assert.equal(t.count.close, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('thông điệp lệnh và nhật ký nêu tên broker của user', async () => {
  const t = scripted({
    orderSend: async () => {
      throw new Error('timeout');
    },
  });
  const { post, orderLog } = setup(t);
  const r = await post('/api/orders/buy', BUY);
  assert.equal(r.status, 500);
  const body: any = await r.json();
  assert.ok(body.error.startsWith('Không nhận được trả lời của DNSE'), body.error);
  assert.equal(orderLog.recent(1)[0].broker, 'dnse');
});

test('preview và kết quả lệnh mang broker/brokerName từ port, sau các ô khác', async () => {
  const t = scripted();
  const { post } = setup(t);
  const read = async (path: string, body: unknown) => {
    const r = await post(path, body);
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const tail = (b: Record<string, unknown>) => Object.keys(b).slice(-2);
  const { confirm: _confirm, ...preview } = BUY;
  const cases: [string, unknown, number, string[]][] = [
    ['/api/orders/buy', preview, 200, ['preview', 'order', 'typeName', 'message', 'sessionNote', 'broker', 'brokerName']],
    ['/api/orders/buy', BUY, 200, ['ok', 'outcome', 'orderNo', 'message', 'order', 'fill', 'broker', 'brokerName']],
    ['/api/orders/cancel', { orderNo: 'A-1', code: 'HPG' }, 200, ['preview', 'order', 'message', 'sessionNote', 'broker', 'brokerName']],
    ['/api/orders/cancel', CANCEL, 200, ['ok', 'outcome', 'orderNo', 'message', 'order', 'broker', 'brokerName']],
  ];
  for (const [path, body, status, keys] of cases) {
    const r = await read(path, body);
    assert.equal(r.status, status, path);
    assert.deepEqual(Object.keys(r.body), keys, path);
    assert.deepEqual([r.body.broker, r.body.brokerName], ['dnse', 'DNSE'], path);
  }

  // từ chối/không rõ cũng có hai ô cuối giống nhau
  const refused = scripted({ orderSend: async () => { throw new ScriptError('không đủ sức mua', true); } });
  const rej = await setup(refused).post('/api/orders/buy', BUY);
  const rejBody = (await rej.json()) as Record<string, unknown>;
  assert.deepEqual([rej.status, Object.keys(rejBody)], [422, ['ok', 'outcome', 'error', 'order', 'broker', 'brokerName']]);
  const lost = scripted({ send: async () => { throw new Error('mất kết nối'); } });
  const unk = await setup(lost).post('/api/orders/cancel', CANCEL);
  const unkBody = (await unk.json()) as Record<string, unknown>;
  assert.deepEqual([unk.status, unkBody.outcome, tail(unkBody), unkBody.broker, unkBody.brokerName], [500, 'unknown', ['broker', 'brokerName'], 'dnse', 'DNSE']);

  // chặn lệnh trùng (409) không phải kết quả lệnh nên giữ nguyên
  const again = await post('/api/orders/buy', BUY);
  assert.equal(again.status, 409);
  assert.deepEqual(Object.keys((await again.json()) as object), ['ok', 'error', 'order']);
});

test('op không ghi đè được broker/brokerName qua preview hay reply', async () => {
  const t = scripted({
    override: { preview: () => ({ broker: 'other', brokerName: 'Công ty khác', message: 'xem trước' }) },
    send: async () => ({ log: { orderNo: 'T-1' }, reply: { orderNo: 'T-1', broker: 'other', brokerName: 'Công ty khác' }, message: 'đã tiếp nhận' }),
  });
  const { post } = setup(t);
  const preview: any = await (await post('/api/orders/cancel', { orderNo: 'A-1', code: 'HPG' })).json();
  assert.deepEqual(popNote(preview), { preview: true, order: { action: 'cancel', orderNo: 'A-1' }, message: 'xem trước', broker: 'dnse', brokerName: 'DNSE' });
  const r = await post('/api/orders/cancel', CANCEL);
  assert.deepEqual(await r.json(), {
    ok: true, outcome: 'accepted', orderNo: 'T-1', message: 'đã tiếp nhận', order: { action: 'cancel', orderNo: 'A-1' }, broker: 'dnse', brokerName: 'DNSE',
  });
});

test('preview mua/bán của broker không có mô phỏng nhắc mọi lệnh đều thật; broker có mock giữ câu gốc', async () => {
  const BASE = 'Chưa đặt lệnh. Hỏi user xác nhận nội dung này, rồi gửi lại y nguyên kèm "confirm": true là lệnh được tiếp nhận.';
  const t = scripted();
  const { post } = setup(t);
  const { confirm: _confirm, ...preview } = BUY;
  const real: any = await (await post('/api/orders/sell', preview)).json();
  assert.equal(real.message, `${BASE} DNSE không có mô phỏng nên mọi lệnh đều là lệnh thật bằng tiền thật.`);
  const both = setup({ broker: { ...t.broker, modes: ['mock', 'real'] } });
  const mock: any = await (await both.post('/api/orders/sell', preview)).json();
  assert.equal(mock.message, BASE);
  assert.equal(t.count.orderSend, 0);
});

test('confirmHighValue đọc như confirm: chỉ true là true, không phải boolean là 400, và tới được op', async () => {
  const seen: unknown[] = [];
  const t = scripted();
  const broker: Broker<{ key: string }> = {
    ...t.broker,
    ops: { ...t.broker.ops, beginOrder: async (ctx, side, order) => { seen.push(order.confirmHighValue); return t.broker.ops.beginOrder!(ctx, side, order); } },
  };
  const { post } = setup({ broker });
  for (const [extra, want] of [[{}, false], [{ confirmHighValue: false }, false], [{ confirmHighValue: true }, true]] as const) {
    assert.equal((await post('/api/orders/buy', { ...BUY, qty: (seen.length + 1) * 100, ...extra })).status, 200, JSON.stringify(extra));
    assert.equal(seen.at(-1), want, JSON.stringify(extra));
  }
  for (const bad of ['true', 1, null]) {
    const r = await post('/api/orders/buy', { ...BUY, qty: 900, confirmHighValue: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.deepEqual(await r.json(), { error: 'confirmHighValue chỉ nhận true hoặc false.' });
  }
  assert.equal(t.count.orderSend, 3);
});

test('dòng accepted vào nhật ký trước khi kiểm tra khớp chạy', async () => {
  let log: OrderLog | undefined;
  let seen: string | undefined;
  const t = scripted({
    fill: async () => {
      seen = log!.recent(1)[0]?.outcome;
      return { status: 'filled' };
    },
  });
  const s = setup(t);
  log = s.orderLog;
  const r = await s.post('/api/orders/buy', BUY);
  assert.equal(r.status, 200);
  assert.equal(seen, 'accepted');
});

// ── Tích hợp pipeline DNSE thật qua FakeDnse ─────────────────────────────

test('preview/kết quả lệnh DNSE mang broker dnse/DNSE sau các ô khác; confirmHighValue được chấp nhận', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-guard-dnse-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'k', mode: 'real', permissions: ['buy', 'sell'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const post = async (path: string, body: unknown) => {
    const r = await app.request(path, {
      method: 'POST', headers: { authorization: bearer(token).get('authorization')!, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  // OTP trước để có trading token
  await post('/api/otp/verify', { otpType: 'email_otp', passcode: '123456' });
  const order = { side: 'buy', code: 'HPG', qty: 100, type: 'market', price: null, mode: 'real' };

  const previewBody = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market' });
  assert.equal(previewBody.status, 200);
  assert.deepEqual(Object.keys(previewBody.body), ['preview', 'order', 'typeName', 'message', 'estimatedValue', 'costs', 'powerUse', 'limits', 'sessionNote', 'broker', 'brokerName']);
  assert.equal(previewBody.body.estimatedValue, 2500000, 'ước giá trị lệnh market: qty × tham chiếu (100 × 25.000)');
  assert.equal(previewBody.body.costs.sellTax, 0, 'lệnh mua không chịu thuế');
  assert.equal(previewBody.body.costs.netBeforeFees, 2500000, 'mua: tiền phải trả trước phí');
  assert.ok(typeof previewBody.body.powerUse.pct === 'number', 'powerUse có tỷ trọng % sức mua');
  assert.ok(previewBody.body.powerUse.pct >= 0 && previewBody.body.powerUse.pct <= 100, `pct hợp lệ: ${previewBody.body.powerUse.pct}`);
  assert.ok(typeof previewBody.body.powerUse.note === 'string' && previewBody.body.powerUse.note.length > 10);
  assert.equal(typeof previewBody.body.limits.ceiling, 'number', 'xem trước mang biên trần/sàn/tham chiếu cho agent tham khảo');
  assert.equal(typeof previewBody.body.limits.floor, 'number');
  assert.equal(typeof previewBody.body.limits.reference, 'number');
  assert.equal(previewBody.body.typeName, 'thị giá (MP)');
  assert.equal(previewBody.body.broker, 'dnse');
  assert.equal(previewBody.body.brokerName, 'DNSE');
  assert.deepEqual(previewBody.body.order, order);

  const accepted = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'market', confirm: true, confirmHighValue: true, waitSec: 0 });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(Object.keys(accepted.body), ['ok', 'outcome', 'orderNo', 'message', 'order', 'fill', 'broker', 'brokerName']);
  assert.equal(accepted.body.ok, true);
  assert.equal(accepted.body.outcome, 'accepted');
  assert.equal(accepted.body.orderNo, '123456');

  // hủy: preview rồi tiếp nhận đều có cặp ô broker
  fake.stub('/accounts/0001234567/orders/123456', { body: { id: '123456', orderStatus: 'pendingNew', quantity: 100, fillQuantity: 0, leaveQuantity: 100, price: 0, symbol: 'HPG' } });
  const cancelPreview = await post('/api/orders/cancel', { orderNo: '123456', code: 'HPG' });
  assert.equal(cancelPreview.status, 200);
  assert.deepEqual(Object.keys(cancelPreview.body).slice(-2), ['broker', 'brokerName']);
  const cancelled = await post('/api/orders/cancel', { orderNo: '123456', code: 'HPG', confirm: true });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.deepEqual(Object.keys(cancelled.body).slice(-2), ['broker', 'brokerName']);
  // nhật ký chỉ có broker (brokerName chỉ ở câu trả lời)
  assert.ok(orderLog.recent(10).every((e) => e.broker === 'dnse' && !('brokerName' in e)));
});

// ── Kiểm tra lại user ngay trước khi gửi (đình chỉ/đổi token trong lúc chờ broker) ──────────

const ORDER_KINDS = [
  { name: 'buy', path: '/api/orders/buy', body: BUY },
  { name: 'sell', path: '/api/orders/sell', body: BUY },
  { name: 'cancel', path: '/api/orders/cancel', body: { orderNo: 'A-1', code: 'HPG', confirm: true } },
  { name: 'modify', path: '/api/orders/modify', body: { orderNo: 'A-1', code: 'HPG', qty: 100, price: 25000, confirm: true } },
] as const;

/** đổi gì đó trong lúc chờ op của broker, rồi xem request kết thúc thế nào */
async function changedDuringOp(kind: (typeof ORDER_KINDS)[number], change: (s: ReturnType<typeof setup>) => void) {
  let s!: ReturnType<typeof setup>;
  const hook = () => change(s);
  const t = scripted(kind.name === 'buy' || kind.name === 'sell' ? { begin: hook } : { editBody: hook });
  s = setup(t);
  const r = await s.post(kind.path, kind.body);
  return { r, t, s };
}

test('lệnh của user bị đình chỉ trong lúc chờ op không được gửi, không ghi, và nhận câu trả lời đình chỉ (403)', async () => {
  for (const kind of ORDER_KINDS) {
    const { r, t, s } = await changedDuringOp(kind, (x) => x.store.updateUser(x.user.id, { status: 'suspended' }));
    assert.equal(r.status, 403, kind.name);
    assert.deepEqual(await r.json(), { error: SUSPENDED }, kind.name);
    assert.equal(t.count.orderSend + t.count.send, 0, `${kind.name}: không gửi gì`);
    assert.equal(s.orderLog.recent(10).length, 0, `${kind.name}: không dòng nhật ký`);
    if (kind.name === 'buy' || kind.name === 'sell') assert.equal(t.count.close, 1, `${kind.name}: session được đóng`);
  }
});

test('lệnh của user bị cấp lại access token trong lúc chờ op không được gửi, không ghi (401)', async () => {
  for (const kind of ORDER_KINDS) {
    const { r, t, s } = await changedDuringOp(kind, (x) => x.store.issueToken(x.user.id));
    assert.equal(r.status, 401, kind.name);
    assert.deepEqual(await r.json(), { error: NO_TOKEN }, kind.name);
    assert.equal(t.count.orderSend + t.count.send, 0, `${kind.name}: không gửi gì`);
    assert.equal(s.orderLog.recent(10).length, 0, `${kind.name}: không dòng nhật ký`);
  }
});

test('lệnh bị chặn vì user đổi không để lại khóa trùng, và user đã đổi nhận 401/403 thay vì 409', async () => {
  // bị đình chỉ giữa chừng: hoạt động lại rồi gửi cùng lệnh ngay thì không phải 409 mà được gửi
  let suspendOnce = true;
  let s!: ReturnType<typeof setup>;
  const t = scripted({
    editBody: () => {
      if (!suspendOnce) return;
      suspendOnce = false;
      s.store.updateUser(s.user.id, { status: 'suspended' });
    },
  });
  s = setup(t);
  // dựng duplicate key bằng cách bọc amendOrder gốc (giữ hook editBody) và thêm duplicate
  const dup = { key: 'cancel|A-1', message: DUPLICATE };
  const withDup = (br: Broker<{ key: string }>) => {
    const inner = br.ops.amendOrder!;
    br.ops.amendOrder = ((ctx, action, body) => {
      const prepared = inner(ctx, action, body);
      return { ...prepared, duplicate: dup };
    }) as typeof br.ops.amendOrder;
  };
  withDup(t.broker);
  assert.equal((await s.post('/api/orders/cancel', CANCEL)).status, 403);
  s.store.updateUser(s.user.id, { status: 'active' });
  const retry = await s.post('/api/orders/cancel', CANCEL);
  assert.equal(retry.status, 200, 'lệnh bị chặn không để lại khóa trùng');
  assert.equal(t.count.send, 1);

  // gửi một lần xong, lần sau bị đình chỉ/cấp lại token giữa chừng thì nhận 401/403 chứ không phải 409
  for (const [change, status] of [
    [(x: ReturnType<typeof setup>) => x.store.updateUser(x.user.id, { status: 'suspended' }), 403],
    [(x: ReturnType<typeof setup>) => { x.store.issueToken(x.user.id); }, 401],
  ] as const) {
    let armed = false;
    let s2!: ReturnType<typeof setup>;
    const t2 = scripted({ editBody: () => { if (armed) change(s2); } });
    withDup(t2.broker);
    s2 = setup(t2);
    assert.equal((await s2.post('/api/orders/cancel', CANCEL)).status, 200);
    armed = true;
    const r = await s2.post('/api/orders/cancel', CANCEL);
    assert.equal(r.status, status);
    assert.equal(t2.count.send, 1, 'gửi đúng một lần');
    assert.equal(s2.orderLog.recent(10).length, 1, 'chỉ lần đầu được ghi');
  }
});

test('lệnh bị cấp lại access token ngay sau khi chứng minh key, trước khi request đọc lại user, không được gửi', async () => {
  for (const kind of ORDER_KINDS) {
    const t = scripted();
    const s = setup(t);
    s.store.updateUser(s.user.id, { keyPin: null }); // request này chứng minh key và ghim
    const updateUser = s.store.updateUser.bind(s.store);
    s.store.updateUser = ((id, patch) => {
      const u = updateUser(id, patch);
      if (patch.keyPin) s.store.issueToken(id); // ngay sau ghim (sau xác nhận chứng minh, trước khi middleware đọc lại) cấp lại token
      return u;
    }) as typeof s.store.updateUser;
    const r = await s.post(kind.path, kind.body);
    assert.equal(r.status, 401, kind.name);
    assert.deepEqual(await r.json(), { error: NO_TOKEN }, kind.name);
    assert.equal(t.count.orderSend + t.count.send, 0, `${kind.name}: không gửi gì`);
    assert.equal(s.orderLog.recent(10).length, 0, `${kind.name}: không dòng nhật ký`);
  }
});
