/**
 * GET /api/session: trạng thái phiên hiện tại — tên phiên, thao tác được/không được.
 * Live từ sàn (trading-session + lịch nghỉ) kết hợp đồng hồ; lỗi mạng thì vẫn trả theo giờ.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { resetLiveSessionCache, vnToday } from '../src/brokers/dnse/market.ts';
import { bearer, currentConsent, dnseOnly, FAKE_API_KEY, FakeDnse, fakeDnseDeps } from './helpers.ts';

function setup(clock = { now: Date.UTC(2026, 11, 21, 3, 0) }) {
  resetLiveSessionCache();
  const dir = mkdtempSync(join(tmpdir(), 'gw-session-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake, () => clock.now)), orderLog,
    admin: { verify: async (jwt) => (jwt === 'good' ? 'boss@example.com' : null) },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
    now: () => clock.now,
  });
  const user = store.createUser({ name: 'Tester', mode: 'real', permissions: ['info'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  return { get, fake, clock };
}

function stubTradingSession(fake: FakeDnse, sessionId: string) {
  fake.stub('/market/trading-session', {
    body: { tradingSessions: [{ marketId: 'STO', boardId: 'G1', tradingSessionId: sessionId, time: 'x' }] },
  });
  // Hôm nay là ngày làm việc — nếu không liveSession báo nghỉ lễ và phase không theo sessionId
  fake.stub('/market/working-dates', { body: { workingDates: [vnToday()] } });
}

test('trả phiên theo trạng thái live của sàn: ATC thì canAmendOrders=false, acceptsMarketOrders=false', async () => {
  const { get, fake } = setup();
  stubTradingSession(fake, '30');
  const r = await get('/api/session');
  assert.equal(r.status, 200);
  const body: any = await r.json();
  assert.equal(body.phase, 'ATC');
  assert.equal(body.canAmendOrders, false);
  assert.equal(body.acceptsMarketOrders, false);
  assert.match(body.auctionNote, /ATC/);
  assert.match(body.source, /live/);
  assert.ok(body.vnTime && body.vnWeekday, 'có giờ VN + thứ');
});

test('phiên liên tục (40) thì thao tác mở: canAmendOrders=true, acceptsMarketOrders=true', async () => {
  const { get, fake } = setup();
  stubTradingSession(fake, '40');
  const r = await get('/api/session');
  const body: any = await r.json();
  assert.equal(r.status, 200);
  assert.notEqual(body.phase, 'ATO');
  assert.notEqual(body.phase, 'ATC');
  assert.equal(body.canAmendOrders, true);
  assert.equal(body.acceptsMarketOrders, true);
  assert.equal(body.auctionNote, null);
});

test('sàn không trả lời thì vẫn trả phiên theo đồng hồ, source nói rõ', async () => {
  const { get, fake } = setup();
  fake.stub('/market/trading-session', { status: 500, body: {} });
  fake.stub('/market/working-dates', { status: 500, body: {} });
  const r = await get('/api/session');
  assert.equal(r.status, 200, 'không 5xx khi broker lỗi');
  const body: any = await r.json();
  assert.equal(body.live, null);
  assert.match(body.source, /đồng hồ server/);
  assert.ok(typeof body.phase === 'string' && body.phase.length > 0);
});

test('đủ cấu trúc: các cờ boolean + note + giờ VN định dạng HH:MM', async () => {
  const { get, fake } = setup();
  stubTradingSession(fake, '40');
  const r = await get('/api/session');
  const body: any = await r.json();
  assert.ok(typeof body.isMatchingHours === 'boolean');
  assert.ok(typeof body.isContinuous === 'boolean');
  assert.match(body.vnTime, /^\d{2}:\d{2}$/);
  // Phiên khớp liên tục đúng giờ thì note = null (không có gì đặc biệt cần cảnh báo); ngoài khung đó note phải có nội dung
  assert.ok(body.note === null || (typeof body.note === 'string' && body.note.length > 10));
});
