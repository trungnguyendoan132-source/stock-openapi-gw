/**
 * Scan nhiều mã compact: parse codes, pool đồng thời, projection row, end-to-end route.
 * Kỳ vọng quan trọng: lỗi một mã không làm hỏng cả lô; rows xếp theo score giảm dần.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScanCodes, pooled, scanRowOf, SCAN_CAP } from '../src/analyze/scan.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type Deps } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { bearer, currentConsent, dnseOnly, FakeDnse, fakeDnseDeps, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-scan-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Scan', mode: 'real', permissions: ['info', 'balance'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const headers = bearer(token);
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  fake.stub('/accounts', { body: vnAccounts() });
  return { get, fake };
}

/** Chuỗi UDF nghìn đồng từ mảng close — giống fixture analyze.test.ts */
function udf(closes: number[], baseVolume = 1000) {
  const len = closes.length;
  const t0 = 1700000000 - len * 86400;
  return {
    s: 'ok',
    t: closes.map((_, i) => t0 + i * 86400),
    o: closes.map((c) => c - 0.1),
    h: closes.map((c) => c + 0.2),
    l: closes.map((c) => c - 0.2),
    c: closes,
    v: closes.map((_, i) => baseVolume + i * 10),
  };
}

test('parseScanCodes: phẩy/khoảng trắng, uppercase, khử trùng, giữ thứ tự', () => {
  assert.deepEqual(parseScanCodes('hpg,HSG nkg,, HPG'), ['HPG', 'HSG', 'NKG']);
  assert.deepEqual(parseScanCodes(''), []);
  assert.deepEqual(parseScanCodes(undefined), []);
  assert.deepEqual(parseScanCodes('  , , '), []);
});

test('pooled: giữ thứ tự input, không vượt trần đồng thời', async () => {
  let active = 0;
  let peak = 0;
  const out = await pooled([1, 2, 3, 4, 5, 6, 7, 8], 3, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return n * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70, 80]);
  assert.ok(peak <= 3, `đỉnh đồng thời ${peak} phải ≤ 3`);
  assert.ok(peak >= 2, 'thực sự chạy song song');
});

test('scanRowOf: projection compact giữ đúng con số quyết định, cờ tối đa 3', () => {
  const analysis = {
    code: 'HPG', name: 'Hòa Phát', price: 25500, changeRate: 300, score: 42, label: 'tích cực',
    indicators: { rsi14: 61.5, offSeriesHigh: -2.1, sma20: null, sma50: null, sma100: null, volatility20: null, drawdownInSeries: null, high52w: null, low52w: null },
    levels: { atr14Pct: 1.8, support: null, resistance: null, atr14: null },
    liquidity: { avgDailyValue20Billion: 450.2 },
    relativeToIndex: { diff20: 3.4 },
    benchmarkIndex: 'VNINDEX',
    riskFlags: ['cờ1', 'cờ2', 'cờ3', 'cờ4'],
  } as never;
  const row = scanRowOf(analysis, 'HOSE');
  assert.equal(row.code, 'HPG');
  assert.equal(row.score, 42);
  assert.equal(row.liquidityTy, 450.2);
  assert.equal(row.relDiff20, 3.4);
  assert.equal(row.flags.length, 3, 'cờ cắt còn 3');
  assert.equal(row.exchange, 'HOSE');
});

test('scan end-to-end: nhiều mã xếp theo score, lỗi một mã không hỏng cả lô', async () => {
  const { get, fake } = setup();
  // Chart cổ phiếu đi qua /price/ohlc?symbol= — HPG uptrend mạnh (score cao), VNM đi ngang, XXX lỗi mạng
  fake.stub('/price/ohlc', (call: { url: string }) => {
    const symbol = new URL(call.url).searchParams.get('symbol');
    if (symbol === 'HPG') return { body: udf(Array.from({ length: 150 }, (_, i) => 20 + i * 0.12)) };
    if (symbol === 'VNM') return { body: udf(Array.from({ length: 150 }, () => 60)) };
    if (symbol === 'XXX') return { status: 500, body: {} };
    // chỉ số (VNINDEX) — điểm lớn
    return { body: udf(Array.from({ length: 150 }, (_, i) => 1000 + i)) };
  });
  const r = await get('/api/analyze/scan?codes=HPG,VNM,XXX');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as { count: number; rows: Array<{ code: string; score: number }>; errors: Array<{ code: string }> };
  assert.equal(body.count, 2, 'XXX lỗi không nằm trong rows');
  assert.equal(body.rows[0].code, 'HPG', 'uptrend đứng đầu');
  assert.equal(body.errors.length, 1);
  assert.equal(body.errors[0].code, 'XXX');
  // score giảm dần
  for (let i = 1; i < body.rows.length; i++) assert.ok(body.rows[i - 1].score >= body.rows[i].score);
});

test('scan: thiếu codes hoặc quá cap là 400 rõ ràng', async () => {
  const { get } = setup();
  const r1 = await get('/api/analyze/scan');
  assert.equal(r1.status, 400);
  const tooMany = Array.from({ length: SCAN_CAP + 1 }, (_, i) => `M${i}`).join(',');
  const r2 = await get(`/api/analyze/scan?codes=${tooMany}`);
  assert.equal(r2.status, 400);
  const err = await r2.json() as { error: string };
  assert.ok(err.error.includes(`${SCAN_CAP}`), 'thông báo nêu trần');
});

test('scan end-to-end: mã HNX so với HNXINDEX chứ không phải VNINDEX', async () => {
  const { get, fake } = setup();
  // SHS niêm yết HNX trong listing nhúng
  fake.stub('/price/ohlc', (call: { url: string }) => {
    const symbol = new URL(call.url).searchParams.get('symbol');
    if (symbol === 'SHS') return { body: udf(Array.from({ length: 150 }, (_, i) => 10 + i * 0.05)) };
    return { body: udf(Array.from({ length: 150 }, (_, i) => 100 + i)) };
  });
  const r = await get('/api/analyze/scan?codes=SHS');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as { rows: Array<{ benchmarkIndex: string }> };
  assert.equal(body.rows[0].benchmarkIndex, 'HNXINDEX');
});
