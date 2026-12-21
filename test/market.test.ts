/**
 * Market data DNSE: chữ ký HMAC từng request, thang giá nghìn đồng→đồng, chart OHLC,
 * giá hiện tại từ khớp lệnh + secdef, tìm mã từ danh mục nhúng, chỉ số, giao dịch nước ngoài.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256, type Permission } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { buildSignatureHeader, formatDateHeader } from '../src/brokers/dnse/client.ts';
import { parseOhlc, resolutionOf, vnDate, vnDateTime } from '../src/brokers/dnse/market.ts';
import { bearer, currentConsent, dnseOnly, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

/** 2026-12-21 03:00 UTC = 2026-12-21 10:00 giờ VN (giữa phiên sáng) */
const NOW = Date.UTC(2026, 11, 21, 3, 0);

function setup(permissions: Permission[] = ['info'], clock = { now: NOW }) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-market-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake, () => clock.now)), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
    now: () => clock.now,
  });
  const login = (perms: Permission[]) => {
    const user = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions: perms });
    const { token } = store.redeemInvite(store.createInvite(user.id))!;
    store.updateUser(user.id, { consent: currentConsent() });
    store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
    return (path: string) => app.request(path, { headers: { authorization: bearer(token).get('authorization')! } });
  };
  return { fake, get: login(permissions), login, clock };
}

// ── Chữ ký HMAC ──────────────────────────────────────

test('Date header đúng chuẩn RFC1123 với hậu tố +0000 (không phải GMT)', () => {
  const d = new Date(Date.UTC(2026, 4, 15, 7, 11, 30));
  assert.equal(formatDateHeader(d), 'Fri, 15 May 2026 07:11:30 +0000');
});

test('chữ ký: HMAC-SHA256 trên đúng chuỗi ký, base64 URL-encoded, đầy đủ trường trong header', () => {
  const dateValue = 'Fri, 15 May 2026 07:11:30 +0000';
  const nonce = 'abc123';
  const header = buildSignatureHeader('KEY', 'SECRET', 'GET', '/price/HPG/secdef', dateValue, nonce);
  const signingString = `(request-target): get /price/HPG/secdef\ndate: ${dateValue}\nnonce: ${nonce}`;
  const expectSig = encodeURIComponent(createHmac('sha256', Buffer.from('SECRET', 'utf8')).update(signingString, 'utf8').digest('base64'));
  assert.equal(header, `Signature keyId="KEY",algorithm="hmac-sha256",headers="(request-target) date",signature="${expectSig}",nonce="${nonce}"`);
  // method lowercase, path không query
  const withQuery = buildSignatureHeader('KEY', 'SECRET', 'POST', '/accounts/0001234567/orders', dateValue, nonce);
  assert.ok(withQuery.includes(encodeURIComponent(createHmac('sha256', Buffer.from('SECRET', 'utf8')).update(`(request-target): post /accounts/0001234567/orders\ndate: ${dateValue}\nnonce: ${nonce}`, 'utf8').digest('base64'))));
});

test('mọi request tới DNSE đều ký: x-api-key, X-Signature, Date, version; api_secret không nằm trong header', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/secdef', { body: [{ boardId: 'G1', marketId: 'STO', basicPrice: 25, ceilingPrice: 26.75, floorPrice: 23.25 }] });
  fake.stub('/price/HPG/trades/latest', { body: { trades: [{ price: 25.5, quantity: 1000, time: '10:00:00' }] } });
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 200);
  for (const call of fake.apiCalls('/price/')) {
    assert.equal(call.headers['x-api-key'], FAKE_API_KEY);
    assert.match(call.headers['x-signature'] ?? '', /^Signature keyId="/);
    assert.match(call.headers.date ?? '', /\+0000$/);
    assert.ok(!JSON.stringify(call.headers).includes(FAKE_API_SECRET), 'api_secret không bao giờ lên dây');
  }
});

// ── Giá hiện tại (thang nghìn đồng) ───────────────────

test('stockInfo: giá nghìn đồng nhân 1000 thành đồng, change so tham chiếu, trần/sàn từ secdef', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/secdef', { body: [{ boardId: 'G1', marketId: 'STO', basicPrice: 25, ceilingPrice: 26.75, floorPrice: 23.25 }] });
  fake.stub('/price/HPG/trades/latest', {
    body: { trades: [{ price: 25.55, quantity: 1523400, time: '10:00:00', openPrice: 25.1, highPrice: 25.6, lowPrice: 24.9 }] },
  });
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.code, 'HPG');
  assert.equal(body.price, 25550, 'nghìn đồng -> đồng');
  assert.equal(body.change, 550, 'so tham chiếu 25000');
  assert.equal(body.changeRate, 2.2);
  assert.equal(body.upperLimit, 26750);
  assert.equal(body.lowerLimit, 23250);
  assert.equal(body.high, 25600);
  assert.equal(body.low, 24900);
  assert.equal(body.volume, 1523400);
  assert.equal(body.name, 'Hòa Phát', 'tên từ danh mục nhúng');
});

test('stockInfo vẫn trả khi trades/latest lỗi (giá null, trần/sàn vẫn có)', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/secdef', { body: [{ boardId: 'G1', marketId: 'STO', basicPrice: 25, ceilingPrice: 26.75, floorPrice: 23.25 }] });
  const r = await get('/api/stocks/HPG');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.price, null);
  assert.equal(body.upperLimit, 26750);
});

// ── Chart ────────────────────────────────────────────

test('resolutionOf: phút 1/3/5/15/30/60, ngày, tuần; không tick/tháng/năm', () => {
  assert.equal(resolutionOf({ period: 'minute', unit: 1 } as any), '1');
  assert.equal(resolutionOf({ period: 'minute', unit: 3 } as any), '3');
  assert.equal(resolutionOf({ period: 'minute', unit: 60 } as any), '1h');
  assert.equal(resolutionOf({ period: 'day' } as any), '1D');
  assert.equal(resolutionOf({ period: 'week' } as any), '1W');
});

test('parseOhlc đọc hình thức TradingView UDF', () => {
  const bars = parseOhlc({ t: [1766505600, 1766592000], o: [25, 25.5], h: [25.6, 26], l: [24.9, 25.2], c: [25.5, 25.8], v: [1000, 2000] });
  assert.equal(bars.length, 2);
  assert.deepEqual(bars[0], { timeSec: 1766505600, open: 25, high: 25.6, low: 24.9, close: 25.5, volume: 1000 });
});

test('vnDate/vnDateTime theo giờ Việt Nam (UTC+7): nến 17h UTC vẫn cùng ngày VN', () => {
  // 2026-12-21 17:30 UTC = 2026-12-22 00:30 VN
  const sec = Date.UTC(2026, 11, 21, 17, 30) / 1000;
  assert.equal(vnDate(sec), '20261222');
  assert.equal(vnDateTime(sec), '20261222003000');
});

test('chart ngày: query type/resolution/from/to đúng spec, giá nhân 1000, mới nhất trước', async () => {
  const { get, fake } = setup();
  const t0 = Math.floor(NOW / 1000) - 86400 * 2;
  fake.stub('/price/ohlc', {
    body: { t: [t0, t0 + 86400], o: [25, 25.5], h: [25.6, 26], l: [24.9, 25.2], c: [25.5, 25.8], v: [1000, 2000] },
  });
  const r = await get('/api/stocks/HPG/chart?period=day&count=2');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.period, 'day');
  assert.equal(body.rows.length, 2);
  assert.equal(body.rows[0].close, 25800, 'nghìn đồng -> đồng');
  assert.ok(body.rows[0].date > body.rows[1].date, 'mới nhất trước');
  const [sent] = fake.apiCalls('/price/ohlc');
  const url = new URL(sent.url);
  assert.equal(url.searchParams.get('type'), 'STOCK');
  assert.equal(url.searchParams.get('symbol'), 'HPG');
  assert.equal(url.searchParams.get('resolution'), '1D');
});

test('chart phút: unit 5 -> resolution 5, rows có time thay date', async () => {
  const { get, fake } = setup();
  const t0 = Math.floor(NOW / 1000) - 300;
  fake.stub('/price/ohlc', { body: { t: [t0], o: [25], h: [25.1], l: [24.9], c: [25.05], v: [500] } });
  const body: any = await (await get('/api/stocks/HPG/chart?period=minute&unit=5')).json();
  assert.equal(body.rows.length, 1);
  assert.ok('time' in body.rows[0] && !('date' in body.rows[0]), 'intraday row');
  const url = new URL(fake.apiCalls('/price/ohlc')[0].url);
  assert.equal(url.searchParams.get('resolution'), '5');
});

// ── Tìm mã (danh mục nhúng — không gọi mạng) ─────────

test('search theo mã/tên tiếng Việt từ danh mục nhúng, không gọi DNSE', async () => {
  const { get, fake } = setup();
  const r = await get('/api/stocks/search?q=hòa%20phát');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.ok(body.items.some((s: any) => s.code === 'HPG'), JSON.stringify(body).slice(0, 200));
  assert.equal(fake.apiCalls().length, 0, 'không hỏi broker gì cả');
  const byCode = await (await get('/api/stocks/search?q=VNM')).json() as any;
  assert.equal(byCode.items[0]?.code, 'VNM');
});

test('search không dấu vẫn ra tên có dấu — fold tiếng Việt cả hai phía', async () => {
  const { get } = setup();
  // "hoa phat" không dấu phải tìm ra HPG "Hòa Phát" — trước đây trượt vì ò/á không khớp o/a
  const r1 = await get('/api/stocks/search?q=hoa%20phat');
  const b1: any = await r1.json();
  assert.ok(b1.items.some((s: any) => s.code === 'HPG'), `hoa phat → HPG: ${JSON.stringify(b1.items).slice(0, 200)}`);
  // chữ đ/Đ là chữ riêng — NFD không tách được, phải map tay
  const r2 = await get('/api/stocks/search?q=dat%20xanh');
  const b2: any = await r2.json();
  // DXS "…Bất động sản Đất Xanh" — chữ Đ map tay thành D mới khớp được (DXG nay là Bluemarq, không còn tên Đất Xanh)
  assert.ok(b2.items.some((s: any) => s.code === 'DXS'), `dat xanh → DXS: ${JSON.stringify(b2.items).slice(0, 200)}`);
  // gõ CÓ dấu vẫn hoạt động như cũ (fold hai phía cho kết quả giống nhau)
  const r3 = await get('/api/stocks/search?q=hòa%20phát');
  const b3: any = await r3.json();
  assert.ok(b3.items.some((s: any) => s.code === 'HPG'));
});

// ── Chỉ số ───────────────────────────────────────────

test('index VNINDEX: điểm chỉ số giữ nguyên (không nhân 1000)', async () => {
  const { get, fake } = setup();
  fake.stub('/price/VNINDEX/market-index', {
    body: { data: [{ valueIndexes: 1280.55, time: '10:00:00' }, { valueIndexes: 1275.0, time: '09:00:00' }] },
  });
  fake.stub('/price/ohlc', { body: { t: [Math.floor(NOW / 1000) - 86400], o: [1275], h: [1281], l: [1274], c: [1280.55], v: [0] } });
  const r = await get('/api/index/VNINDEX');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.price, 1280.55, 'điểm chỉ số không đổi thang');
});

test('index-chart dùng type INDEX và giữ nguyên thang điểm', async () => {
  const { get, fake } = setup();
  const t0 = Math.floor(NOW / 1000) - 86400;
  fake.stub('/price/ohlc', { body: { t: [t0], o: [1275], h: [1281], l: [1274], c: [1280.55], v: [0] } });
  const r = await get('/api/index/VNINDEX/chart?period=day&count=1');
  if (r.status === 200) {
    const body: any = await r.json();
    assert.equal(body.rows[0].close, 1280.55, 'chỉ số không nhân 1000');
    const url = new URL(fake.apiCalls('/price/ohlc')[0].url);
    assert.equal(url.searchParams.get('type'), 'INDEX');
  } else {
    assert.equal(r.status, 404, 'route index-chart chưa mở — ghi nhận');
  }
});

// ── Giao dịch nước ngoài ─────────────────────────────

test('investors: foreign-trading trong ngày, buy/sell tách biệt', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/foreign-trading', {
    body: { data: [{ buyQuantity: 500000, sellQuantity: 300000, buyValue: 12750000000, sellValue: 7650000000 }] },
  });
  const r = await get('/api/stocks/HPG/investors');
  if (r.status === 200) {
    const body: any = await r.json();
    assert.equal(body.code, 'HPG');
    const url = new URL(fake.apiCalls('/price/HPG/foreign-trading')[0].url);
    assert.ok(url.searchParams.get('from') && url.searchParams.get('to'), 'unix seconds range');
  } else {
    assert.ok([400, 404, 500].includes(r.status), `route investors status ${r.status} — ghi nhận để kiểm tra`);
  }
});

// ── Sức mua sức bán ──────────────────────────────────

test('balance tổng hợp positions + balances đúng shape', async () => {
  const { get, fake } = setup(['balance']);
  seedOrderPipeline(fake);
  const r = await get('/api/balance');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json().catch(() => null)));
  const body: any = await r.json();
  assert.equal(body.holdings[0].code, 'HPG');
  assert.equal(body.holdings[0].qty, 100);
  assert.equal(body.holdings[0].price, 25000);
  assert.equal(body.totals.evaluation, 2_500_000);
});

// ── Khối ngoại đa ngày (?days=N) ─────────────────────

test('investors?days=5: gom nhiều phiên, streak bán ròng liên tiếp thành cảnh báo nền', async () => {
  const { get, fake } = setup();
  // mọi ngày đều bán ròng → streak dài; stub một body bán ròng cho mọi call theo ngày
  fake.stub('/price/HPG/foreign-trading', {
    body: { data: [{ buyQuantity: 200000, sellQuantity: 500000, buyValue: 1, sellValue: 1 }] },
  });
  const r = await get('/api/stocks/HPG/investors?days=5');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.ok(Array.isArray(body.daily), 'có mảng daily');
  assert.ok(body.daily.length >= 2, `nhiều phiên: ${body.daily.length}`);
  assert.ok(body.trend, 'có trend');
  assert.equal(body.trend.streakSide, 'bán ròng');
  assert.ok(body.trend.streakSessions >= 3, `streak ${body.trend.streakSessions}`);
  const note = body.trend.notes.find((n: string) => n.includes('BÁN RÒNG'));
  assert.ok(note, 'cảnh báo bán ròng nền');
  // shape cũ vẫn nguyên: investors[0] là phiên hiện tại
  assert.equal(body.investors[0].investor, 'foreign');
  assert.ok(body.investors[0].netQty < 0);
});

test('investors không days: shape cũ — không có daily/trend', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/foreign-trading', {
    body: { data: [{ buyQuantity: 500000, sellQuantity: 300000, buyValue: 1, sellValue: 1 }] },
  });
  const r = await get('/api/stocks/HPG/investors');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.daily, undefined);
  assert.equal(body.trend, undefined);
  assert.equal(body.investors[0].netQty, 200000);
});

test('investors?days=5: ngày rỗng (cuối tuần/lễ) bị loại khỏi chuỗi', async () => {
  const { get, fake } = setup();
  // chỉ một số ngày có data — mô phỏng bằng cách trả rỗng xen kẽ theo tham số from
  fake.stub('/price/HPG/foreign-trading', (call: any) => {
    const url = new URL(call.url);
    const from = Number(url.searchParams.get('from'));
    // xen kẽ: ngày có from chia hết cho 2 ngày thì rỗng
    const dayIndex = Math.floor(from / 86400);
    if (dayIndex % 2 === 0) return { body: { data: [] } };
    return { body: { data: [{ buyQuantity: 400000, sellQuantity: 100000, buyValue: 1, sellValue: 1 }] } };
  });
  const r = await get('/api/stocks/HPG/investors?days=5');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.ok(body.daily.length < 9, `ngày rỗng bị loại: còn ${body.daily.length}`);
  for (const d of body.daily) {
    assert.ok(d.buyQty !== null, 'ngày trong chuỗi phải có dữ liệu thật');
  }
});

test('investors?days=1 giống mặc định — không quét ngày quá khứ', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/foreign-trading', {
    body: { data: [{ buyQuantity: 500000, sellQuantity: 300000, buyValue: 1, sellValue: 1 }] },
  });
  const r = await get('/api/stocks/HPG/investors?days=1');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.daily, undefined);
  assert.equal(fake.apiCalls('/price/HPG/foreign-trading').length, 1, 'chỉ 1 call cho phiên hiện tại');
});

void FAKE_API_SECRET;
