import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES, FEATURE_OPS, type Feature } from '../src/brokers/features.ts';
import type { Broker } from '../src/brokers/types.ts';
import { loadConfig } from '../src/config.ts';
import { serverBrokers } from '../src/server-brokers.ts';
import { dnseOnly, FakeDnse, fakeDnseDeps } from './helpers.ts';

function dnse() {
  return dnseOnly(fakeDnseDeps(new FakeDnse())).dnse!;
}

test('mọi tính năng của broker đăng ký: hoặc tắt trong bảng hoặc có đủ hàm xử lý', () => {
  const { features, ops } = dnse();
  for (const f of Object.keys(FEATURES) as Feature[]) {
    if (features[f] === false) continue;
    for (const name of FEATURE_OPS[f]) assert.equal(typeof ops[name], 'function', `${f} -> ${name}`);
  }
  const named = new Set(Object.values(FEATURE_OPS).flat() as string[]);
  for (const key of Object.keys(ops)) assert.ok(key === 'accountNumbers' || named.has(key), `${key} thuộc về tính năng nào`);
});

test('bảng tính năng DNSE là đúng bảng này', () => {
  // Bảng viết tay: đổi tính năng DNSE làm được phải làm vỡ test này (không tạo từ hằng trong code)
  assert.deepEqual(dnse().features, {
    search: true, stock: true,
    chart: ['minute:1', 'minute:3', 'minute:5', 'minute:15', 'minute:30', 'minute:60', 'day', 'week'],
    orderbook: true, profile: true, index: true,
    'index-chart': ['minute:1', 'minute:3', 'minute:5', 'minute:15', 'minute:30', 'minute:60', 'day', 'week'],
    investors: true, analyze: true,
    balance: true, cash: true, history: true,
    orders: true, available: true, order: ['limit', 'market', 'ato', 'atc', 'stop', 'stop-limit'],
    amend: true, otp: true,
  });
});

// ── Hợp đồng bảng tính năng: mọi broker server đăng ký (src/server.ts serverBrokers) ──

/** Chỗ vi phạm hợp đồng: tính năng bật thiếu hàm xử lý, hoặc hàm xử lý sót lại của tính năng đã tắt (accountNumbers không phải tính năng — của /api/me) */
function contractViolations(broker: Broker<any>): string[] {
  const out: string[] = [];
  for (const f of Object.keys(FEATURES) as Feature[]) {
    if (broker.features[f] === false) continue;
    for (const name of FEATURE_OPS[f]) if (typeof broker.ops[name] !== 'function') out.push(`${f} is on but ${name} is missing`);
  }
  for (const key of Object.keys(broker.ops)) {
    if (key === 'accountNumbers') continue;
    const owners = (Object.keys(FEATURE_OPS) as Feature[]).filter((f) => (FEATURE_OPS[f] as readonly string[]).includes(key));
    if (owners.length === 0) out.push(`${key} belongs to no feature`);
    else if (owners.every((f) => broker.features[f] === false)) out.push(`${key} is present but ${owners.join(', ')} is off`);
  }
  return out;
}

const registered = () => {
  const brokers = serverBrokers(loadConfig({ PUBLIC_ORIGIN: 'https://gw.test', SERVER_IP: '192.0.2.10' }));
  return Object.values(brokers).filter((b): b is Broker<any> => b !== undefined);
};

test('hợp đồng: mọi broker server đăng ký, mỗi tính năng hoặc false trong bảng hoặc đủ hàm xử lý, không thừa hàm của tính năng tắt', () => {
  const list = registered();
  assert.deepEqual(list.map((b) => b.id), ['dnse']);
  for (const b of list) {
    assert.deepEqual(contractViolations(b), [], b.id);
    assert.equal(typeof b.ops.accountNumbers, 'function', `${b.id} trả tiểu khoản của /api/me`);
  }
});

test('kiểm tra hợp đồng bắt được tính năng bật thiếu hàm, và hàm sót lại của tính năng tắt', () => {
  const b = registered().find((x) => x.id === 'dnse')!;
  // stockChart thuộc cả chart lẫn analyze: chỉ vi phạm khi cả hai cùng tắt; tắt một mình chart thì hợp lệ (analyze vẫn dùng)
  assert.deepEqual(contractViolations({ ...b, features: { ...b.features, chart: false } }), []);
  assert.deepEqual(contractViolations({ ...b, features: { ...b.features, chart: false, analyze: false } }), ['stockChart is present but chart, analyze is off', 'liveSession is present but analyze is off']);
  assert.deepEqual(contractViolations({ ...b, ops: { ...b.ops, nothing: () => null } as any }), ['nothing belongs to no feature']);
});
