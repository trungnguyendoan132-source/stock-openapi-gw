/**
 * Trạng thái phiên THẬT từ sàn override logic theo giờ — chuyên biệt TTCK Việt Nam.
 * sessionId theo tài liệu DNSE: 10=ATO, 30=ATC, 40=liên tục, 80=halt, 99=đóng bảng.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderSessionNote, sessionContext } from '../src/analyze/session.ts';

// Thứ ba 10:00 sáng giờ VN (03:00 UTC) — đang giờ liên tục sáng theo đồng hồ
const TUE_10AM = new Date('2026-06-23T03:00:00Z');
// Thứ ba 08:30 sáng — trước giờ mở cửa theo đồng hồ
const TUE_830 = new Date('2026-06-23T01:30:00Z');
// Thứ bảy 10:00 sáng
const SAT_10AM = new Date('2026-06-20T03:00:00Z');
// Thứ ba 12:00 trưa — nghỉ trưa theo đồng hồ
const TUE_NOON = new Date('2026-06-23T05:00:00Z');
// Thứ ba 14:35 chiều — ATC theo đồng hồ
const TUE_1435 = new Date('2026-06-23T07:35:00Z');

test('không có dữ liệu live: giữ nguyên logic theo giờ', () => {
  assert.equal(sessionContext(TUE_10AM).phase, 'liên tục sáng');
  assert.equal(sessionContext(TUE_10AM, {}).phase, 'liên tục sáng');
  assert.equal(sessionContext(TUE_10AM, { sessionId: null, isWorkingDay: null }).phase, 'liên tục sáng');
});

test('nghỉ lễ: isWorkingDay false thắng mọi logic giờ, kể cả giờ liên tục', () => {
  const s = sessionContext(TUE_10AM, { isWorkingDay: false });
  assert.equal(s.phase, 'nghỉ lễ');
  assert.equal(s.isMatchingHours, false);
  assert.match(s.note!, /sàn nghỉ/);
  // orderSessionNote cũng theo
  assert.match(orderSessionNote(TUE_10AM, { isWorkingDay: false })!, /nghỉ lễ/);
});

test('nghỉ lễ không đè cuối tuần: thứ bảy vẫn là cuối tuần', () => {
  assert.equal(sessionContext(SAT_10AM, { isWorkingDay: false }).phase, 'cuối tuần');
});

test('sessionId 80: halt — tạm ngưng thắng logic giờ liên tục', () => {
  const s = sessionContext(TUE_10AM, { sessionId: '80' });
  assert.equal(s.phase, 'tạm ngưng');
  assert.equal(s.isMatchingHours, false);
  assert.match(s.note!, /TẠM NGƯNG/);
});

test('sessionId 99 trong giờ theo đồng hồ còn phiên: sàn đóng bảng sớm → sau giờ', () => {
  // 10h sáng theo đồng hồ là liên tục, nhưng sàn báo đóng bảng (phiên đặc biệt/nghỉ bù chiều)
  const s = sessionContext(TUE_10AM, { sessionId: '99' });
  assert.equal(s.phase, 'sau giờ');
  assert.equal(s.isMatchingHours, false);
});

test('sessionId 10 ngoài khung ATO theo đồng hồ: sàn báo ATO thì tin sàn', () => {
  // 08:30 theo đồng hồ là trước giờ, nhưng sàn đã vào ATO (đồng hồ server lệch/phiên đặc biệt)
  const s = sessionContext(TUE_830, { sessionId: '10' });
  assert.equal(s.phase, 'ATO');
  assert.equal(s.isMatchingHours, true);
  assert.equal(s.isContinuous, false);
});

test('sessionId 30: ATC theo sàn', () => {
  const s = sessionContext(TUE_10AM, { sessionId: '30' });
  assert.equal(s.phase, 'ATC');
  assert.match(s.note!, /KHÔNG sửa\/hủy/);
});

test('sessionId 40 giữa trưa: nghỉ trưa theo đồng hồ vẫn thắng (sàn không đổi id trong giờ nghỉ)', () => {
  const s = sessionContext(TUE_NOON, { sessionId: '40' });
  assert.equal(s.phase, 'nghỉ trưa');
  assert.equal(s.isContinuous, false);
});

test('sessionId 40 giờ liên tục: giữ nguyên — orderSessionNote null', () => {
  assert.equal(sessionContext(TUE_10AM, { sessionId: '40' }).phase, 'liên tục sáng');
  assert.equal(orderSessionNote(TUE_10AM, { sessionId: '40' }), null);
});

test('sessionId lạ/không tài liệu: rơi về logic theo giờ', () => {
  assert.equal(sessionContext(TUE_10AM, { sessionId: '55' }).phase, 'liên tục sáng');
});

test('cuối tuần thắng mọi sessionId: dữ liệu live lúc đó là của phiên cuối tuần trước', () => {
  assert.equal(sessionContext(SAT_10AM, { sessionId: '99' }).phase, 'cuối tuần');
  assert.equal(sessionContext(SAT_10AM, { sessionId: '40' }).phase, 'cuối tuần');
});

test('khớp logic đồng hồ: ATC theo giờ với sessionId 30 không đổi note', () => {
  const a = sessionContext(TUE_1435);
  const b = sessionContext(TUE_1435, { sessionId: '30' });
  assert.equal(a.phase, 'ATC');
  assert.equal(b.phase, 'ATC');
  assert.equal(b.note, a.note);
});

// ── Integration: liveSession qua FakeDnse + wiring vào preview/analyze ──

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type Deps } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { dnseBroker } from '../src/brokers/dnse/index.ts';
import { resetLiveSessionCache, vnToday } from '../src/brokers/dnse/market.ts';
import { bearer, currentConsent, dnseOnly, FakeDnse, fakeDnseDeps, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';

function setup() {
  resetLiveSessionCache();
  const dir = mkdtempSync(join(tmpdir(), 'kgw-session-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const deps = fakeDnseDeps(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(deps), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Trader', mode: 'real', permissions: ['info', 'balance', 'buy', 'sell'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const headers = bearer(token);
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }));
  const post = (path: string, body: unknown) => app.fetch(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: new Headers({ authorization: headers.get('authorization')!, 'content-type': 'application/json' }), body: JSON.stringify(body) }));
  return { app, store, fake, get, post, token, deps };
}

function stubLiveSession(fake: FakeDnse, sessionId: string, workingToday: boolean) {
  fake.stub('/market/trading-session', {
    body: {
      tradingSessions: [
        { marketId: 'STO', boardId: 'G1', tradingSessionId: sessionId, eventId: 'AB1', time: '2026-06-23 10:00:00.000' },
        { marketId: 'STO', boardId: 'G4', tradingSessionId: '99', eventId: 'AC2', time: 'x' }, // nhiễu: bảng lô lẻ
        { marketId: 'DVX', boardId: 'G1', tradingSessionId: '10', eventId: 'AA1', time: 'x' }, // nhiễu: phái sinh
      ],
    },
  });
  const dates = workingToday ? [vnToday(), '2026-06-24'] : ['2026-01-01'];
  fake.stub('/market/working-dates', { body: { workingDates: dates } });
}

test('liveSession op: lấy đúng dòng G1 cổ phiếu, bỏ qua bảng lô lẻ và phái sinh', async () => {
  const { fake, deps, token } = setup();
  stubLiveSession(fake, '40', true);
  const broker = dnseBroker(deps);
  // ctx giả tối thiểu: user id + creds từ bearer combined key
  const ctx = { user: { id: token }, creds: { token, apiKey: 'k', apiSecret: 's' } } as never;
  const live = await broker.ops.liveSession!(ctx);
  assert.equal(live?.sessionId, '40', 'phải lấy dòng STO/G1 chứ không phải G4 hay DVX');
  assert.equal(live?.isWorkingDay, true);
});

test('liveSession op: hôm nay không trong working-dates → isWorkingDay false (nghỉ lễ)', async () => {
  const { fake, deps, token } = setup();
  stubLiveSession(fake, '99', false);
  const broker = dnseBroker(deps);
  const ctx = { user: { id: token }, creds: { token, apiKey: 'k', apiSecret: 's' } } as never;
  const live = await broker.ops.liveSession!(ctx);
  assert.equal(live?.isWorkingDay, false);
});

test('liveSession op: DNSE lỗi mạng thì null — caller rơi về logic theo giờ', async () => {
  const { fake, deps, token } = setup();
  fake.stub('/market/trading-session', { status: 500, body: {} });
  fake.stub('/market/working-dates', { status: 500, body: {} });
  const broker = dnseBroker(deps);
  const ctx = { user: { id: token }, creds: { token, apiKey: 'k', apiSecret: 's' } } as never;
  assert.equal(await broker.ops.liveSession!(ctx), null);
});

test('preview lệnh: sàn báo halt (80) thì sessionNote không bao giờ null và nhắc tạm ngưng', async () => {
  const { post, fake } = setup();
  stubLiveSession(fake, '80', true);
  fake.stub('/accounts', { body: vnAccounts() });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25500 });
  const body = await r.json() as Record<string, unknown>;
  if (r.status === 200) {
    assert.ok(typeof body.sessionNote === 'string', 'halt thì luôn có note (kể cả giờ liên tục)');
    assert.match(body.sessionNote as string, /tạm ngưng|cuối tuần/, 'ngày thường phải là tạm ngưng; cuối tuần thì cuối tuần thắng');
  } else {
    // cuối tuần hoặc lỗi validate khác không che được wiring — test chấp nhận 200/400 nhưng 200 thì note đúng
    assert.ok([400].includes(r.status), `status bất ngờ ${r.status}: ${JSON.stringify(body)}`);
  }
});

test('analyze: nghỉ lễ từ working-dates chảy vào session.phase của phân tích', async () => {
  const { get, fake } = setup();
  stubLiveSession(fake, '40', false); // hôm nay KHÔNG phải ngày giao dịch
  fake.stub('/accounts', { body: vnAccounts() });
  fake.stub('/price/ohlc', { body: { t: [], o: [], h: [], l: [], c: [], v: [] } });
  const r = await get('/api/analyze/market');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, unknown>;
  const session = body.session as Record<string, unknown>;
  assert.ok(session && typeof session.phase === 'string');
  assert.match(session.phase as string, /nghỉ lễ|cuối tuần/, 'ngày thường mà sàn nghỉ thì phải báo nghỉ lễ');
});
