/**
 * Lớp decision-support: chỉ báo thuần hàm (giá trị đã biết), chấm điểm composite (chuỗi dựng sẵn),
 * và route /api/analyze qua FakeDnse. Hợp đồng quan trọng nhất: xác định — cùng nến thì cùng điểm,
 * mọi điểm đều kèm lý do đọc được, thiếu dữ liệu thì null/422 chứ không bịa số.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  advanceCount, annualizedVolatility, atr, bollinger, ema, macd, maxDrawdown, offHigh, roc, rsi, sma, supportResistance, volumeRatio, type Bar,
} from '../src/analyze/indicators.ts';
import { scoreStock } from '../src/analyze/signals.ts';
import { analyzeMarket, analyzeStock, scanPortfolio } from '../src/analyze/index.ts';
import { createApp, type Deps } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { bearer, type Call, combinedKey, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps, vnAccounts, vnSecdef } from './helpers.ts';

// ── Unit: chỉ báo thuần hàm ──────────────────────────

test('sma/ema: giá trị đúng chuỗi đã biết, null khi thiếu dữ liệu', () => {
  assert.equal(sma([1, 2, 3, 4, 5], 3), 4);
  assert.equal(sma([10, 20], 2), 15);
  assert.equal(sma([1, 2], 3), null);
  // EMA5 của [1..10]: seed SMA5(1..5)=3 tại vị trí 4, rồi chạy theo k=2/6
  const e = ema([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5);
  assert.ok(e !== null && Math.abs(e - 8) < 0.001, `ema ${e}`);
  assert.equal(ema([1, 2], 5), null);
});

test('rsi: toàn tăng = 100, toàn giảm = 0, cân bằng ~50, chuỗi ngắn null', () => {
  const up = Array.from({ length: 20 }, (_, i) => 100 + i);
  assert.equal(rsi(up), 100);
  const down = Array.from({ length: 20 }, (_, i) => 100 - i);
  assert.equal(rsi(down), 0);
  // dao động đều ±1: gain = loss nên RSI 50
  const zig = Array.from({ length: 20 }, (_, i) => 100 + (i % 2));
  const r = rsi(zig);
  assert.ok(r !== null && r > 45 && r < 55, `rsi ${r} — zigzag cân bằng quanh 50`);
  assert.equal(rsi([1, 2, 3]), null);
});

test('macd: null khi chuỗi ngắn, histogram dương trong uptrend mạnh', () => {
  assert.equal(macd(Array.from({ length: 30 }, (_, i) => i)), null, '30 < 26+9 thì thiếu');
  const up = Array.from({ length: 60 }, (_, i) => 100 + i * 2);
  const m = macd(up);
  assert.ok(m, 'đủ 60 điểm');
  assert.ok(m!.macd > 0, 'uptrend tuyến tính: đường macd dương (histogram hội tụ về 0 ở steady-state)');
  assert.ok(m!.prevHistogram !== null);
  // chuỗi TĂNG TỐC thì histogram dương rõ
  const accel = Array.from({ length: 60 }, (_, i) => 100 * Math.pow(1.02, i));
  const ma = macd(accel);
  assert.ok(ma!.histogram > 0, `tăng tốc: histogram ${ma!.histogram} dương`);
});

test('bollinger: chuỗi phẳng thì percentB 0.5 bandwidth 0; breakout thì percentB > 1', () => {
  const flat = Array.from({ length: 25 }, () => 100);
  const bf = bollinger(flat);
  assert.equal(bf!.percentB, 0.5);
  assert.equal(bf!.bandwidth, 0);
  const spike = [...Array.from({ length: 19 }, () => 100), 130];
  const bs = bollinger(spike);
  assert.ok(bs!.percentB > 1, `percentB ${bs!.percentB}`);
  assert.equal(bollinger([1, 2]), null);
});

test('atr/roc/volumeRatio/drawdown/offHigh/sr/advanceCount/volatility: đúng giá trị mẫu', () => {
  const bars: Bar[] = Array.from({ length: 20 }, (_, i) => ({ open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1000 }));
  assert.ok(atr(bars)! > 0);
  assert.equal(atr(bars.slice(0, 5)), null);
  assert.equal(roc([100, 110], 1), 10);
  assert.equal(roc([100, 90], 1), -10);
  assert.equal(volumeRatio([...Array.from({ length: 20 }, () => 1000), 3000], 20), 3);
  assert.equal(maxDrawdown([100, 120, 90, 110]), -25);
  assert.equal(offHigh([100, 120, 110]), -8.333333333333332);
  const sr = supportResistance(bars);
  assert.equal(sr!.support, 99);
  assert.equal(sr!.resistance, 121);
  assert.deepEqual(advanceCount(Array.from({ length: 11 }, (_, i) => 100 + i), 10), { up: 10, down: 0, flat: 0 });
  assert.equal(annualizedVolatility([100, 100, 100, 100, 100], 4), 0);
  assert.equal(annualizedVolatility([1, 2], 20), null);
});

// ── Unit: chấm điểm composite ──────────────────────────

/** Chuỗi nến ngày điều khiển được: n nến, giá chạy theo hàm */
function series(n: number, f: (i: number) => number, vol = 1000): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { open: c - 100, high: c + 200, low: c - 200, close: c, volume: vol };
  });
}

test('uptrend đều đặn: score dương, label tích cực/khả quan, trend component dương mạnh', () => {
  const bars = series(150, (i) => 20000 * Math.pow(1.005, i));
  const r = scoreStock({ bars });
  assert.ok(r, 'đủ nến');
  assert.ok(r!.signal.score > 20, `score ${r!.signal.score}`);
  assert.ok(['tích cực', 'khả quan'].includes(r!.signal.label), r!.signal.label);
  const trend = r!.signal.components.find((c) => c.key === 'trend')!;
  assert.ok(trend.points > 15, `trend ${trend.points}`);
  assert.match(trend.detail, /MA20 trên MA50/);
  // xác định: cùng input cùng output
  assert.equal(scoreStock({ bars })!.signal.score, r!.signal.score);
});

test('downtrend đều đặn: score âm, label thận trọng/tiêu cực', () => {
  const bars = series(150, (i) => 50000 - i * 150);
  const r = scoreStock({ bars })!;
  assert.ok(r.signal.score < -15, `score ${r.signal.score}`);
  assert.ok(['thận trọng', 'tiêu cực'].includes(r.signal.label));
});

test('chuỗi dưới 20 nến thì null — không bịa điểm khi thiếu dữ liệu', () => {
  assert.equal(scoreStock({ bars: series(19, () => 25000) }), null);
  const r = scoreStock({ bars: series(45, (i) => 25000 + i * 50) })!;
  assert.ok(r.signal.dataNotes.some((n) => n.includes('45 nến')), 'chuỗi ngắn phải cảnh báo');
});

test('giá sát trần/sàn là riskFlags, không phải điểm — chuyên biệt TTCK Việt Nam', () => {
  const bars = series(150, (i) => 20000 + i * 100);
  const last = bars[bars.length - 1].close;
  const nearCeiling = scoreStock({ bars, ceiling: last * 1.005, reference: last / 1.06 })!;
  assert.ok(nearCeiling.signal.riskFlags.some((f) => f.includes('TRẦN')), nearCeiling.signal.riskFlags.join('|'));
  const nearFloor = scoreStock({ bars, floor: last * 0.995, reference: last / 1.06 })!;
  assert.ok(nearFloor.signal.riskFlags.some((f) => f.includes('SÀN')));
});

test('khối ngoại mua ròng cộng điểm, bán ròng trừ điểm; thiếu thì không có component', () => {
  const bars = series(150, (i) => 25000 + i * 30);
  const buy = scoreStock({ bars, foreignNet: 100000, foreignNet5dAvg: 50000 })!;
  const foreign = buy.signal.components.find((c) => c.key === 'foreign');
  assert.ok(foreign && foreign.points > 0, 'mua ròng dương điểm');
  const sell = scoreStock({ bars, foreignNet: -100000, foreignNet5dAvg: -50000 })!;
  assert.ok(sell.signal.components.find((c) => c.key === 'foreign')!.points < 0);
  const none = scoreStock({ bars })!;
  assert.equal(none.signal.components.find((c) => c.key === 'foreign'), undefined);
});

test('RSI quá nóng là cờ rủi ro, volume bùng nổ kèm giảm trừ điểm mạnh', () => {
  // tăng mạnh liên tục: RSI 100 → cờ quá nóng
  const hot = scoreStock({ bars: series(150, (i) => 20000 * Math.pow(1.01, i)) })!;
  assert.ok(hot.signal.riskFlags.some((f) => f.includes('quá nóng')));
  // phiên cuối: volume gấp 3 lần + giảm (close < open)
  const bars = series(150, () => 25000, 1000);
  bars[bars.length - 1] = { open: 25000, high: 25200, low: 24000, close: 24200, volume: 3000 };
  const dump = scoreStock({ bars })!;
  const vol = dump.signal.components.find((c) => c.key === 'volume')!;
  assert.ok(vol.points <= -8, `volume ${vol.points} — bán mạnh`);
});

// ── Integration: route /api/analyze ─────────────────────

const ORIGIN = 'https://gw.test';

/** UDF response của /price/ohlc từ chuỗi close (nghìn đồng — giống DNSE thật) */
function udf(closes: number[], baseVolume = 1000) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    t: closes.map((_, i) => nowSec - (closes.length - i) * 86400),
    o: closes.map((c) => c - 0.1),
    h: closes.map((c) => c + 0.2),
    l: closes.map((c) => -0.2 + c),
    c: closes,
    v: closes.map(() => baseVolume),
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-analyze-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Analyst', mode: 'real', permissions: ['info', 'balance', 'buy', 'sell'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const headers = bearer(token);
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  return { app, store, fake, get, token };
}

/** Seed đủ cho analyze: accounts + secdef + OHLC uptrend nghìn đồng */
function seedAnalyze(fake: FakeDnse, closes: number[]) {
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub(`/price/HPG/secdef`, { body: vnSecdef(closes[closes.length - 1]) });
  fake.stub('/price/HPG/quotes/latest', { body: [] });
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    if (url.searchParams.get('symbol') === 'HPG') return { body: udf(closes) };
    return { body: udf(closes.map((c) => c * 50)) }; // VNINDEX giả — điểm lớn
  });
}

test('GET /api/analyze/stocks/HPG: 200 với score/components/indicators/limits đầy đủ', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.code, 'HPG');
  assert.ok(typeof body.score === 'number');
  assert.ok((body.score as number) > 0, 'uptrend nghìn đồng → điểm dương');
  assert.ok(Array.isArray(body.components) && (body.components as unknown[]).length >= 5);
  assert.ok(Array.isArray(body.riskFlags));
  const ind = body.indicators as Record<string, unknown>;
  assert.ok(typeof ind.sma20 === 'number' && (ind.sma20 as number) > 20000, 'giá đã nhân 1000 sang đồng');
  const limits = body.limits as Record<string, unknown>;
  assert.ok(typeof limits.ceiling === 'number' && (limits.ceiling as number) > 20000);
  assert.equal(body.barCount, 150);
  assert.match(body.disclaimer as string, /không phải khuyến nghị/);
});

test('analyze route: trường mới patterns/weeklyTrend/history/session có mặt; khối ngoại chảy vào điểm khi DNSE có dữ liệu', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  for (const key of ['patterns', 'weeklyTrend', 'history', 'session']) {
    assert.ok(key in body, `có trường ${key}`);
  }
  const session = body.session as Record<string, unknown>;
  assert.ok(typeof session.phase === 'string' && typeof session.isContinuous === 'boolean');
  const history = body.history as Record<string, unknown>;
  assert.ok(Array.isArray(history.horizons), 'backtest-lite có 3 chân kỳ');
  const weekly = body.weeklyTrend as Record<string, unknown>;
  assert.ok(typeof weekly.state === 'string' && typeof weekly.detail === 'string');
  // DNSE không trả khối ngoại (stub mặc định {}) thì không có component foreign
  assert.ok(!(body.components as Array<Record<string, unknown>>).some((cp) => cp.key === 'foreign'));

  // Có dữ liệu khối ngoại mua ròng thì component foreign xuất hiện với điểm dương
  const seeded = setup();
  seedAnalyze(seeded.fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  seeded.fake.stub('/price/HPG/foreign-trading', { body: [{ buyQuantity: 800000, sellQuantity: 300000, buyValue: 1, sellValue: 1 }] });
  const r2 = await seeded.get('/api/analyze/stocks/HPG');
  const body2 = await r2.json() as Record<string, unknown>;
  const foreign = (body2.components as Array<Record<string, unknown>>).find((cp) => cp.key === 'foreign');
  assert.ok(foreign, 'có dữ liệu khối ngoại thì component foreign xuất hiện');
  assert.ok((foreign!.points as number) > 0, 'mua ròng 500k → điểm dương');
});

test('thiếu nến: 422 và không gửi lệnh gì; thiếu quyền info: 403', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 10 }, (_, i) => 25 + i * 0.1));
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 422);
  assert.match((await r.json() as { error: string }).error, /Không đủ dữ liệu/);

  const noPerm = setup();
  seedAnalyze(noPerm.fake, Array.from({ length: 30 }, (_, i) => 25 + i * 0.1));
  const u2 = noPerm.store.createUser({ name: 'NoPerm', mode: 'real', permissions: [] });
  noPerm.store.updateUser(u2.id, { consent: currentConsent() });
  const t2 = noPerm.store.issueToken(u2.id)!;
  const r2 = await noPerm.app.fetch(new Request(`${ORIGIN}/api/analyze/stocks/HPG`, { headers: bearer(t2) }));
  assert.equal(r2.status, 403, 'không quyền info thì 403');
});

test('GET /api/analyze/market: regime uptrend cho VNINDEX tăng đều', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    assert.equal(url.searchParams.get('type'), 'INDEX');
    return { body: udf(Array.from({ length: 150 }, (_, i) => 1200 + i * 2)) };
  });
  fake.stub('/price/VNINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 1500 }] });
  const r = await get('/api/analyze/market');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.regime, 'uptrend');
  assert.match(body.regimeDetail as string, /xu hướng tăng/);
  assert.ok((body.indicators as Record<string, unknown>).sma20 !== null);
});

test('GET /api/analyze/portfolio: stop tham chiếu theo ATR + hỗ trợ cho từng vị thế', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/balances`, { body: { stock: { totalCash: 10_000_000, availableCash: 10_000_000 } } });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, {
    body: { positions: [{ symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000 }] },
  });
  fake.stub('/price/ohlc', { body: udf(Array.from({ length: 150 }, (_, i) => 20 + i * 0.1)) });
  const r = await get('/api/analyze/portfolio');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const pos = (body.positions as Array<Record<string, unknown>>)[0];
  assert.equal(typeof pos.suggestedStop, 'number', 'stop tham chiếu có mặt: ' + JSON.stringify(pos));
  // stop theo cấu trúc luôn dưới giá hiện tại (giá − 2×ATR) và khoảng cách vài %
  const stop = pos.suggestedStop as number;
  const dist = pos.stopDistancePct as number;
  assert.ok(dist > 0.5 && dist < 30, `khoảng cách stop hợp lý cho biên lắc thường: ${dist}%`);
  assert.ok(stop % 50 === 0 || stop % 10 === 0, `tròn theo bước giá sàn: ${stop}`);
  assert.equal(typeof pos.support, 'number');
});

test('GET /api/analyze/portfolio: cờ tập trung và score từng vị thế', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/balances`, { body: { stock: { totalCash: 10_000_000, availableCash: 10_000_000 } } });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, {
    body: {
      positions: [
        { symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000 },
        { symbol: 'VNM', accumulateQuantity: 100, tradeQuantity: 50, costPrice: 70000, marketPrice: 50000 },
      ],
    },
  });
  fake.stub('/price/ohlc', { body: udf(Array.from({ length: 150 }, (_, i) => 20 + i * 0.1)) });
  const r = await get('/api/analyze/portfolio');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const positions = body.positions as Array<Record<string, unknown>>;
  assert.equal(positions.length, 2);
  // HPG chiếm tỉ trọng lớn nhất → cờ tập trung; VNM lỗ 16% + T+2 chưa về
  const hpg = positions.find((x) => x.code === 'HPG')!;
  const vnm = positions.find((x) => x.code === 'VNM')!;
  assert.ok((hpg.weightPct as number) > 60, `HPG weight ${hpg.weightPct}`);
  assert.ok((hpg.flags as string[]).some((f) => f.includes('tập trung')));
  assert.ok((vnm.flags as string[]).some((f) => f.includes('T+2')), 'VNM 50cp chưa về');
  assert.ok((vnm.flags as string[]).some((f) => f.includes('lỗ')));
  assert.ok(typeof hpg.score === 'number');
});

// ── Unit: analyzeStock/analyzeMarket/scanPortfolio tổng hợp ──

test('analyzeStock: null khi chart rỗng, đúng hình thức khi đủ nến kể cả không có info', () => {
  const chart = {
    code: 'HPG', period: 'day' as const, unit: null, truncated: false,
    rows: series(60, (i) => 20000 + i * 100).map((b, i) => ({
      date: `20260${String(900 + i)}`, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: null,
    })).reverse(),
  };
  const a = analyzeStock('HPG', chart, null);
  assert.ok(a, 'đủ 60 nến');
  assert.equal(a!.limits.ceiling, null, 'không info thì không trần/sàn');
  assert.ok(a!.indicators.sma20 !== null);
  assert.equal(analyzeStock('HPG', { ...chart, rows: [] }, null), null);
});

test('analyzeMarket: phân kỳ độ rộng là cờ quan trọng', () => {
  const chart = {
    code: 'VNINDEX', name: 'VNINDEX', period: 'day' as const, unit: null, truncated: false,
    rows: series(60, (i) => 1200 + i).map((b, i) => ({
      date: `20260${String(900 + i)}`, open: b.open, high: b.high, low: b.low, close: b.close, volume: 0, amount: null,
    })).reverse(),
  };
  const info = {
    code: 'VNINDEX', name: 'VNINDEX', price: 1260, change: 8, changeRate: 0.64, open: 1255, high: 1262, low: 1253,
    volume: null, amount: null, rising: 100, unchanged: 20, falling: 300, upperLimit: null, lowerLimit: null,
  };
  const m = analyzeMarket(info, chart);
  assert.equal(m.regime, 'uptrend');
  assert.ok(m.riskFlags.some((f) => f.includes('PHÂN KỲ')), 'chỉ số tăng mà đa số mã giảm');
});

test('scanPortfolio: full margin và danh mục một mã là cờ cấp danh mục', () => {
  const balance = {
    totals: { purchase: 25_000_000, evaluation: 25_000_000, profit: 0, profitRate: 0, estimatedAssets: 26_000_000 , debt: null, cash: null },
    holdings: [{ code: 'HPG', name: 'Hòa Phát', qty: 1000, sellableQty: 1000, awaitingQty: 0, avgPrice: 25000, breakEvenPrice: 25150, price: 25000, evalAmount: 25_000_000, profit: 0, profitRate: 0 }],
    warnings: [],
    truncated: false,
  };
  const scan = scanPortfolio(balance, new Map());
  assert.ok(scan.portfolioFlags.some((f) => f.includes('một mã')));
  assert.ok(scan.portfolioFlags.some((f) => f.includes('tiền mặt')), 'tiền mặt ~4% tài sản');
  assert.deepEqual(scan.positionsWithoutData, ['HPG']);
});

test('scanPortfolio: cờ thủng hỗ trợ khi giá hiện tại dưới support 60 phiên', () => {
  const balance = {
    totals: { purchase: 25_000_000, evaluation: 25_000_000, profit: 0, profitRate: 0, estimatedAssets: 26_000_000, debt: null, cash: null },
    holdings: [{ code: 'HPG', name: 'Hòa Phát', qty: 1000, sellableQty: 1000, awaitingQty: 0, avgPrice: 25000, breakEvenPrice: 25150, price: 25000, evalAmount: 25_000_000, profit: 0, profitRate: 0 }],
    warnings: [],
    truncated: false,
  };
  const analysis = analyzeStock('HPG', {
    code: 'HPG', period: 'day' as const, unit: null, truncated: false,
    rows: series(80, (i) => (i < 70 ? 25000 : 25000 - (i - 69) * 800)).map((b, i) => ({
      date: `2026${String(1000 + i)}`, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: null,
    })).reverse(),
  }, null);
  assert.ok(analysis, 'đủ nến phân tích được');
  const scan = scanPortfolio(balance, new Map([['HPG', analysis]]));
  const pos = scan.positions[0];
  // chuỗi giảm mạnh 10 phiên cuối → giá hiện tại dưới hỗ trợ hình thành 70 phiên đầu
  assert.ok(pos.flags.some((f) => f.includes('thủng hỗ trợ')), 'cờ thủng hỗ trợ: ' + JSON.stringify(pos.flags));
  assert.ok(pos.suggestedStop !== null, 'stop tham chiếu vẫn có khi mã giảm');
});

test('scanPortfolio: không có analysis thì stop null chứ không vỡ', () => {
  const balance = {
    totals: { purchase: 25_000_000, evaluation: 25_000_000, profit: 0, profitRate: 0, estimatedAssets: 26_000_000, debt: null, cash: null },
    holdings: [{ code: 'HPG', name: 'Hòa Phát', qty: 1000, sellableQty: 1000, awaitingQty: 0, avgPrice: 25000, breakEvenPrice: 25150, price: 25000, evalAmount: 25_000_000, profit: 0, profitRate: 0 }],
    warnings: [],
    truncated: false,
  };
  const scan = scanPortfolio(balance, new Map());
  assert.equal(scan.positions[0].suggestedStop, null);
  assert.equal(scan.positions[0].stopDistancePct, null);
  assert.equal(scan.positions[0].support, null);
});

test('scanPortfolio: stress test cộng dồn tiền mất về stop 2×ATR, cờ khi vượt 8% tài sản', () => {
  const balance = {
    totals: { purchase: 100_000_000, evaluation: 100_000_000, profit: 0, profitRate: 0, estimatedAssets: 101_000_000, debt: null, cash: null },
    holdings: [
      { code: 'HPG', name: 'Hòa Phát', qty: 2000, sellableQty: 2000, awaitingQty: 0, avgPrice: 25000, breakEvenPrice: 25150, price: 25000, evalAmount: 50_000_000, profit: 0, profitRate: 0 },
      { code: 'VNM', name: 'Vinamilk', qty: 1000, sellableQty: 1000, awaitingQty: 0, avgPrice: 50000, breakEvenPrice: 50300, price: 50000, evalAmount: 50_000_000, profit: 0, profitRate: 0 },
    ],
    warnings: [],
    truncated: false,
  };
  // analysis giả: atr14 500đ cho cả hai → stop = giá − 1000đ
  const mk = (code: string, price: number) => ({
    code, name: null, price, changeRate: 0, score: 50, label: 'trung lập' as const,
    components: [], riskFlags: [], dataNotes: [],
    indicators: { sma20: null, sma50: null, sma100: null, rsi14: null, volatility20: null, drawdownInSeries: null, offSeriesHigh: null, high52w: null, low52w: null },
    limits: { ceiling: null, floor: null, reference: null, roomToCeilingPct: null, roomToFloorPct: null },
    levels: { support: null, resistance: null, atr14: 500, atr14Pct: 1 },
    patterns: [], weeklyTrend: null, history: null, session: null, intraday: null, depth: null, relativeToIndex: null, volumeProfile: null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const scan = scanPortfolio(balance, new Map([['HPG', mk('HPG', 25000)], ['VNM', mk('VNM', 50000)]]));
  assert.ok(scan.stressTest, 'stress test hiện diện');
  // HPG: 2000cp × 1000đ = 2tr; VNM: 1000cp × 1000đ = 1tr → tổng 3tr
  assert.equal(scan.stressTest!.lossVnd, 3_000_000, 'cộng dồn đúng: ' + JSON.stringify(scan.stressTest));
  assert.equal(scan.stressTest!.positionsPriced, 2);
  assert.equal(scan.stressTest!.positionsTotal, 2);
  // 3tr / 101tr ≈ 3% — dưới ngưỡng nên không có cờ stress
  assert.ok(!scan.portfolioFlags.some((f) => f.includes('stress test')), 'dưới 8% không cờ');
  const hpg = scan.positions.find((x) => x.code === 'HPG')!;
  assert.equal(hpg.riskAtStopVnd, 2_000_000);
});

test('scanPortfolio: stress test cờ khi nhiệt danh mục vượt 8% tài sản', () => {
  const balance = {
    totals: { purchase: 100_000_000, evaluation: 100_000_000, profit: 0, profitRate: 0, estimatedAssets: 101_000_000, debt: null, cash: null },
    holdings: [{ code: 'HPG', name: 'Hòa Phát', qty: 100000, sellableQty: 100000, awaitingQty: 0, avgPrice: 25000, breakEvenPrice: 25150, price: 25000, evalAmount: 100_000_000, profit: 0, profitRate: 0 }],
    warnings: [],
    truncated: false,
  };
  const mk = () => ({
    code: 'HPG', name: null, price: 25000, changeRate: 0, score: 50, label: 'trung lập' as const,
    components: [], riskFlags: [], dataNotes: [],
    indicators: { sma20: null, sma50: null, sma100: null, rsi14: null, volatility20: null, drawdownInSeries: null, offSeriesHigh: null, high52w: null, low52w: null },
    limits: { ceiling: null, floor: null, reference: null, roomToCeilingPct: null, roomToFloorPct: null },
    levels: { support: null, resistance: null, atr14: 500, atr14Pct: 2 },
    patterns: [], weeklyTrend: null, history: null, session: null, intraday: null, depth: null, relativeToIndex: null, volumeProfile: null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const scan = scanPortfolio(balance, new Map([['HPG', mk()]]));
  // 100000cp × 1000đ = 100tr loss trên 101tr tài sản ≈ 99% — vượt xa 8%
  assert.ok(scan.stressTest!.lossPctOfAssets! > 8);
  assert.ok(scan.portfolioFlags.some((f) => f.includes('stress test') && f.includes('nhiệt')), 'cờ nhiệt danh mục: ' + JSON.stringify(scan.portfolioFlags));
});

test('scanPortfolio: không đủ dữ liệu ATR thì stressTest null chứ không vỡ', () => {
  const balance = {
    totals: { purchase: 25_000_000, evaluation: 25_000_000, profit: 0, profitRate: 0, estimatedAssets: 26_000_000, debt: null, cash: null },
    holdings: [{ code: 'HPG', name: 'Hòa Phát', qty: 1000, sellableQty: 1000, awaitingQty: 0, avgPrice: 25000, breakEvenPrice: 25150, price: 25000, evalAmount: 25_000_000, profit: 0, profitRate: 0 }],
    warnings: [],
    truncated: false,
  };
  const scan = scanPortfolio(balance, new Map());
  assert.equal(scan.stressTest, null);
});

test('analyzeStock: auction trong phiên định kỳ — giá dự kiến, chênh tham chiếu, note rõ là dự kiến', () => {
  const chart = {
    code: 'HPG', period: 'day' as const, unit: null, truncated: false,
    rows: series(60, (i) => 24000 + i * 50).map((b, i) => ({
      date: `20260${String(900 + i)}`, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: null,
    })).reverse(),
  };
  const info = {
    code: 'HPG', name: 'Hòa Phát', price: 26550, change: 550, changeRate: 2.1, volume: null, open: null, high: null, low: null,
    upperLimit: 27800, lowerLimit: 24200, high250: null, low250: null, marketCap: null, per: null, pbr: null, eps: null, roe: null,
    sales: null, operatingProfit: null, netIncome: null, tradingRestrictions: [],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  // giá dự kiến 27000 vs tham chiếu 26000 (= price − change) → +3.85% cao hơn
  const a = analyzeStock('HPG', chart, info, null, { auction: { expectedPrice: 27000, expectedQty: 1_500_000, at: '09:10:00' } });
  assert.ok(a, 'phân tích được');
  assert.ok(a.auction, 'auction hiện diện');
  assert.equal(a.auction!.expectedPrice, 27000);
  assert.equal(a.auction!.expectedQty, 1_500_000);
  assert.ok(a.auction!.vsReferencePct! > 3, `cao hơn tham chiếu rõ rệt: ${a.auction!.vsReferencePct}`);
  assert.match(a.auction!.note, /dự kiến/);
  assert.match(a.auction!.note, /không phải giá khớp chắc chắn/, 'note phải chống hiểu nhầm là giá chốt');
  assert.match(a.auction!.note, /CAO HƠN tham chiếu/);
});

test('analyzeStock: auction null hoặc thiếu giá thì trường auction null', () => {
  const chart = {
    code: 'HPG', period: 'day' as const, unit: null, truncated: false,
    rows: series(60, (i) => 24000 + i * 50).map((b, i) => ({
      date: `20260${String(900 + i)}`, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: null,
    })).reverse(),
  };
  const noAuction = analyzeStock('HPG', chart, null, null, {});
  assert.equal(noAuction!.auction, null, 'không truyền thì null');
  const empty = analyzeStock('HPG', chart, null, null, { auction: { expectedPrice: null, expectedQty: null, at: null } });
  assert.equal(empty!.auction, null, 'không có giá dự kiến thì null');
  const thiu = analyzeStock('HPG', chart, null, null, { auction: null });
  assert.equal(thiu!.auction, null);
});

// chống unused warnings cho fixture nhập thêm
void combinedKey;
void vnSecdef;
void FAKE_API_KEY;

// ── Intraday context trong route analyze ─────────────

/** Nến phút 15' của sáng hôm nay giờ VN — timestamps thật quanh thời điểm chạy test */
function minuteUdfToday(): { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] } {
  // 09:00 giờ VN hôm nay = 02:00 UTC
  const now = Date.now();
  const vnNow = new Date(now + 7 * 3600_000);
  const vnMidnightUtc = Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), vnNow.getUTCDate()) - 7 * 3600_000;
  const open9h = vnMidnightUtc / 1000 + 2 * 3600; // unix seconds của 09:00 VN
  const closes = [25.5, 25.6, 25.7, 25.8, 25.9];
  return {
    t: closes.map((_, i) => open9h + i * 15 * 60),
    o: closes.map((c) => c - 0.05),
    h: closes.map((c) => c + 0.05),
    l: closes.map((c) => c - 0.1),
    c: closes,
    v: closes.map(() => 5000),
  };
}

test('analyze route: intraday context có mặt khi DNSE có nến phút — gap/pace/date đúng hình thức', async () => {
  const { get, fake } = setup();
  // nến ngày nền quanh 25 (nghìn đồng) — close cuối ~25
  seedAnalyze(fake, Array.from({ length: 150 }, () => 25));
  const minutes = minuteUdfToday();
  // stub ohlc theo resolution: 1D cho ngày, 15 cho phút
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const resolution = url.searchParams.get('resolution');
    if (url.searchParams.get('symbol') === 'HPG') {
      return { body: resolution === '1D' ? udf(Array.from({ length: 150 }, () => 25)) : minutes };
    }
    return { body: udf(Array.from({ length: 150 }, () => 1250)) };
  });
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.ok('intraday' in body, 'có trường intraday');
  const intraday = body.intraday as Record<string, unknown> | null;
  assert.ok(intraday !== null, 'có nến phút thì intraday không null');
  assert.match(intraday.date as string, /^\d{8}$/, 'ngày compact yyyyMMdd');
  assert.equal(typeof intraday.gapOpenPct, 'number', 'so với close nền 25k: open 25.45-25.5 chắc chắn khác 0');
  assert.equal(intraday.lastPrice, 25900, 'giá nghìn đồng đã nhân 1000');
  assert.equal(typeof intraday.volumePaceRatio === 'number' || intraday.volumePaceRatio === null, true);
  assert.ok(Array.isArray(intraday.notes));
});

test('analyze route: DNSE lỗi nến phút vẫn phân tích bình thường, intraday null', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, () => 25));
  const dayUdf = udf(Array.from({ length: 150 }, () => 25));
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const resolution = url.searchParams.get('resolution');
    if (url.searchParams.get('symbol') === 'HPG' && resolution === '1D') return { body: dayUdf };
    if (resolution !== '1D') return { status: 500, body: {} };
    return { body: udf(Array.from({ length: 150 }, () => 1250)) };
  });
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200, 'lỗi nến phút không được làm hỏng phân tích');
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.intraday, null);
  assert.equal(typeof body.score, 'number');
});

test('analyze route: relativeToIndex có mặt — HPG ngang trong khi VNINDEX tăng thì yếu hơn thị trường', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, () => 25)); // HPG đi ngang
  // seedAnalyze: symbol khác HPG → closes × 50 tăng dần? không — cùng chuỗi ngang × 50. Cần VNINDEX TĂNG:
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    if (url.searchParams.get('symbol') === 'HPG') return { body: udf(Array.from({ length: 150 }, () => 25)) };
    // VNINDEX tăng đều mỗi phiên (điểm)
    return { body: udf(Array.from({ length: 150 }, (_, i) => 20 + i * 0.5)) };
  });
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const rel = body.relativeToIndex as Record<string, unknown> | null;
  assert.ok(rel !== null, 'có chuỗi VNINDEX thì phải có relativeToIndex');
  assert.equal(rel.verdict, 'yếu hơn thị trường', 'mã ngang, index tăng → yếu hơn');
  assert.ok((rel.diff20 as number) < -2);
  assert.equal(typeof rel.alignedDays, 'number');
  assert.ok((rel.alignedDays as number) > 100, 'hai chuỗi 150 nến khớp phần lớn ngày');
});

test('analyze route: trường liquidity/relativeToIndex có mặt trong response', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, () => 25));
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.ok('liquidity' in body);
  assert.ok('avgDailyValue20Billion' in (body.liquidity as Record<string, unknown>));
  assert.ok('relativeToIndex' in body);
});

test('GET /api/analyze/market: intraday của chỉ số có mặt khi có nến phút — pace toàn thị trường', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const minutes = minuteUdfToday();
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const resolution = url.searchParams.get('resolution');
    if (resolution === '1D') return { body: udf(Array.from({ length: 150 }, (_, i) => 1200 + i * 2)) };
    return { body: minutes };
  });
  fake.stub('/price/VNINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 1500 }] });
  const r = await get('/api/analyze/market');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.ok('intraday' in body, 'market analysis có trường intraday');
  const intraday = body.intraday as Record<string, unknown> | null;
  assert.ok(intraday !== null, 'có nến phút thì không null');
  assert.match(intraday.date as string, /^\d{8}$/);
  assert.ok(Array.isArray(intraday.notes));
});

test('GET /api/analyze/market: lỗi nến phút chỉ số vẫn trả regime, intraday null', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    if (url.searchParams.get('resolution') === '1D') return { body: udf(Array.from({ length: 150 }, (_, i) => 1200 + i * 2)) };
    return { status: 500, body: {} };
  });
  fake.stub('/price/VNINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 1500 }] });
  const r = await get('/api/analyze/market');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.intraday, null);
  assert.equal(body.regime, 'uptrend', 'thiếu nến phút không ảnh hưởng phân tích chính');
});

test('sổ giá chảy vào trường depth của analyze — diễn giải cung-cầu end-to-end', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  fake.stub('/price/HPG/quotes/latest', {
    body: [{
      boardId: 'G1',
      bid: [[30, 500000], [29.9, 300000]],
      offer: [[30.1, 100000], [30.2, 80000]],
      totalBidQtty: 3000000,
      totalOfferQtty: 800000,
    }],
  });
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const depth = body.depth as Record<string, unknown> | null;
  assert.ok(depth !== null, 'có sổ giá thì depth hiện diện');
  // dư mua 3tr / dư bán 800k = 3.75 → ưu thế mua
  assert.equal(depth.ratio, 3.75);
  assert.equal(depth.verdict, 'dư mua chiếm ưu thế');
  // giá trong sổ đã nhân 1000 sang đồng
  assert.equal(depth.bestBid, 30000);
  assert.equal(depth.bestAsk, 30100);
  assert.equal(depth.spread, 100);
});

test('sổ giá rỗng (ngoài giờ/broker không có) → depth null, phân tích vẫn đủ', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  // seedAnalyze đã stub quotes/latest body [] — parser ném lỗi → best-effort null
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.depth, null);
  assert.ok(typeof body.score === 'number', 'thiếu sổ giá không ảnh hưởng chấm điểm');
});

test('analyze/market: bluechip structure — VN30 dẫn dắt khi chuỗi VN30 tăng nhanh hơn', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const vnindex = Array.from({ length: 150 }, (_, i) => 1200 + i * 1);   // +~12.5%/150 phiên, đều
  const vn30 = Array.from({ length: 150 }, (_, i) => 1500 + i * 3);       // slope tương đối gấp ~2.4 lần VNINDEX
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const sym = url.searchParams.get('symbol');
    if (url.searchParams.get('resolution') !== '1D') return { status: 500, body: {} };
    if (sym === 'VN30') return { body: udf(vn30) };
    return { body: udf(vnindex) };
  });
  fake.stub('/price/VNINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 1500 }] });
  const r = await get('/api/analyze/market');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const bc = body.bluechip as Record<string, unknown> | null;
  assert.ok(bc !== null, 'có nến VN30 thì bluechip hiện diện');
  // VN30 +14%/20phiên vs VNINDEX +10%/20phiên → dương rõ
  assert.ok((bc.diff20 as number) > 1.5, `diff20=${bc.diff20}`);
  assert.equal(bc.verdict, 'blue-chip dẫn dắt');
});

test('analyze/market: VN30 chậm hơn → dòng tiền lan small/midcap; không có nến VN30 → null', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const vnindex = Array.from({ length: 150 }, (_, i) => 1200 + i * 1.4);
  const vn30flat = Array.from({ length: 150 }, () => 1500);               // blue-chip đi ngang
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const sym = url.searchParams.get('symbol');
    if (url.searchParams.get('resolution') !== '1D') return { status: 500, body: {} };
    if (sym === 'VN30') return { body: udf(vn30flat) };
    return { body: udf(vnindex) };
  });
  fake.stub('/price/VNINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 1500 }] });
  const r = await get('/api/analyze/market');
  const bc = (await r.json() as Record<string, unknown>).bluechip as Record<string, unknown>;
  assert.equal(bc.verdict, 'dòng tiền lan small/midcap');

  // VN30 lỗi → bluechip null nhưng phân tích chính không ảnh hưởng
  const seeded = setup();
  seeded.fake.stub('/accounts', { body: vnAccounts() });
  seeded.fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    if (url.searchParams.get('symbol') === 'VN30') return { status: 500, body: {} };
    if (url.searchParams.get('resolution') !== '1D') return { status: 500, body: {} };
    return { body: udf(Array.from({ length: 150 }, (_, i) => 1200 + i * 2)) };
  });
  seeded.fake.stub('/price/VNINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 1500 }] });
  const r2 = await seeded.get('/api/analyze/market');
  const body2 = await r2.json() as Record<string, unknown>;
  assert.equal(body2.bluechip, null);
  assert.equal(body2.regime, 'uptrend', 'thiếu VN30 không ảnh hưởng regime');
});

test('benchmark theo sàn: mã HNX so với HNXINDEX, UPCOM với UPCOM — không phải VNINDEX', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const closes = Array.from({ length: 150 }, (_, i) => 20 + i * 0.1);
  const seenSymbols: string[] = [];
  fake.stub('/price/ADC/secdef', { body: vnSecdef(30) });
  fake.stub('/price/ADC/quotes/latest', { body: [] });
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const sym = url.searchParams.get('symbol') ?? '';
    if (url.searchParams.get('resolution') === '1D') seenSymbols.push(sym);
    if (sym === 'ADC') return { body: udf(closes) };
    return { body: udf(closes.map((c) => c * 50)) };
  });
  const r = await get('/api/analyze/stocks/ADC');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.benchmarkIndex, 'HNXINDEX', 'ADC là mã HNX → chuẩn HNXINDEX');
  assert.ok(seenSymbols.includes('HNXINDEX'), `đã fetch nến HNXINDEX (thấy: ${seenSymbols})`);
  assert.ok(!seenSymbols.includes('VNINDEX'), 'không fetch VNINDEX cho mã HNX');
});

test('benchmark mặc định VNINDEX cho mã HOSE', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  const r = await get('/api/analyze/stocks/HPG');
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.benchmarkIndex, 'VNINDEX', 'HPG là HOSE → chuẩn VNINDEX');
});

test('analyze/market?index=HNXINDEX: regime theo sàn HNX, bluechip so với HNX30', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const seen: string[] = [];
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    const sym = url.searchParams.get('symbol') ?? '';
    if (url.searchParams.get('resolution') === '1D') seen.push(sym);
    if (sym === 'HNX30') return { body: udf(Array.from({ length: 150 }, (_, i) => 500 + i * 2)) };
    return { body: udf(Array.from({ length: 150 }, (_, i) => 220 + i * 1)) };
  });
  fake.stub('/price/HNXINDEX/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 230 }] });
  const r = await get('/api/analyze/market?index=HNXINDEX');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as Record<string, unknown>;
  assert.ok(seen.includes('HNXINDEX'), `fetch nến HNXINDEX (thấy: ${seen})`);
  assert.ok(seen.includes('HNX30'), 'bluechip của sàn HNX là HNX30');
  assert.ok(!seen.includes('VN30'), 'không fetch VN30 cho sàn HNX');
  const bc = body.bluechip as Record<string, unknown> | null;
  assert.ok(bc !== null && typeof bc.note === 'string');
  assert.match(bc.note as string, /HNX30/, 'note dùng tên chỉ số động, không hardcode VN30');
});

test('analyze/market?index=UPCOM: không có chỉ số blue-chip → bluechip null', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub('/price/ohlc', (call: Call) => {
    const url = new URL(call.url);
    if (url.searchParams.get('resolution') !== '1D') return { status: 500, body: {} };
    return { body: udf(Array.from({ length: 150 }, (_, i) => 90 + i * 0.5)) };
  });
  fake.stub('/price/UPCOM/secdef', { body: [{ boardId: 'G1', marketId: 'INDEX', basicPrice: 110 }] });
  const r = await get('/api/analyze/market?index=UPCOM');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.equal(body.bluechip, null, 'UPCOM không có blue-chip index');
  assert.ok(typeof body.regime === 'string', 'regime vẫn phân tích bình thường');
});

test('analyze/market?index=linh tinh: 400 với thông báo chỉ số hỗ trợ', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  const r = await get('/api/analyze/market?index=BTC');
  assert.equal(r.status, 400);
  assert.match((await r.json() as { error: string }).error, /VNINDEX.*HNXINDEX.*UPCOM/);
});

test('chuỗi có phiên vượt biên sàn → dataNotes cảnh báo MÉO CHUỖI GIÁ end-to-end', async () => {
  const { get, fake } = setup();
  // uptrend đều +0.1/phiên, chèn một cú rơi 25% giữa chuỗi (mô phỏng chia thưởng cổ phiếu)
  const closes = Array.from({ length: 150 }, (_, i) => 20 + i * 0.1);
  closes[100] = closes[99] * 0.75;
  closes[101] = closes[100] * 1.02;
  seedAnalyze(fake, closes);
  const r = await get('/api/analyze/stocks/HPG');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const notes = body.dataNotes as string[];
  assert.ok(notes.some((n) => n.includes('MÉO CHUỖI GIÁ')), `phải cảnh báo méo chuỗi — notes: ${JSON.stringify(notes)}`);
});

test('chuỗi sạch trong biên sàn → không có cảnh báo méo', async () => {
  const { get, fake } = setup();
  seedAnalyze(fake, Array.from({ length: 150 }, (_, i) => 20 + i * 0.1));
  const r = await get('/api/analyze/stocks/HPG');
  const body = await r.json() as Record<string, unknown>;
  const notes = body.dataNotes as string[];
  assert.ok(!notes.some((n) => n.includes('MÉO CHUỖI GIÁ')), 'uptrend đều không được báo méo');
});

test('portfolio scan: quyền mua chưa đăng ký và dư nợ margin thật chảy vào cờ danh mục', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/balances`, { body: { stock: { totalCash: 10_000_000, availableCash: 10_000_000 } } });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, {
    body: { positions: [{ symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000 }] },
  });
  fake.stub('/price/ohlc', { body: udf(Array.from({ length: 150 }, (_, i) => 20 + i * 0.1)) });
  // rights: quyền mua HPG pending chưa đăng ký hết — rủi ro mất tiền thật
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, {
    body: {
      accountNo: '0001',
      data: {
        rightsOffering: [{
          id: 1, symbol: 'HPG', caStatus: 'pending', recordDate: '2026-01-10', processDate: '2026-01-20',
          holdingQuantity: 1000, ratio: '2/1', rightPrice: 15000, rightsQuantity: 500, registeredQuantity: 0,
        }],
      },
    },
  });
  // loans: dư nợ thật 30tr + khoản sắp đáo hạn
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loans`, {
    body: {
      loans: [{
        symbol: 'HPG', principal: 30_000_000, remainPrincipal: 30_000_000, remainInterest: 200_000,
        interestRate: 0.115, overdueInterestRate: 0.18, disbursementDate: '2025-12-01', dueDate: '2026-03-01',
      }],
    },
  });
  const r = await get('/api/analyze/portfolio');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const flags = ((await r.json()) as Record<string, unknown>).portfolioFlags as string[];
  assert.ok(flags.some((f) => f.includes('[quyền]')), `cờ quyền mua phải hiện: ${JSON.stringify(flags)}`);
  assert.ok(flags.some((f) => f.includes('dư nợ margin thật 30.000.000')), `dư nợ thật phải hiện: ${JSON.stringify(flags)}`);
  // ước tính margin cũ KHÔNG được trùng lặp khi đã có số thật
  assert.ok(!flags.some((f) => f.includes('ước tính')), 'không trùng cờ ước tính khi có số thật');
});

test('portfolio scan: rights/loans lỗi vẫn quét bình thường — best-effort', async () => {
  const { get, fake } = setup();
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/balances`, { body: { stock: { totalCash: 10_000_000, availableCash: 10_000_000 } } });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/positions`, {
    body: { positions: [{ symbol: 'HPG', accumulateQuantity: 1000, tradeQuantity: 1000, costPrice: 24000, marketPrice: 25000 }] },
  });
  fake.stub('/price/ohlc', { body: udf(Array.from({ length: 150 }, (_, i) => 20 + i * 0.1)) });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/corporate-action-history`, { status: 500, body: {} });
  fake.stub(`/accounts/${FAKE_ACCOUNT}/loans`, { status: 500, body: {} });
  const r = await get('/api/analyze/portfolio');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  assert.ok(Array.isArray(body.portfolioFlags), 'vẫn có cờ danh mục');
  assert.ok(Array.isArray(body.positions) && (body.positions as unknown[]).length === 1);
});
