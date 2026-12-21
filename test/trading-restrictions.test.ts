/**
 * Diễn giải trạng thái giao dịch của mã trên sàn: securityStatus + 3 mã NRM.
 * Mua phải mã đình chỉ/hạn chế là rủi ro thanh khoản thật — cảnh báo phải hiện
 * ở stockInfo, trong riskFlags của analyze, và nổi bật trong preview lệnh.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { tradingRestrictions } from '../src/brokers/dnse/market.ts';
import { bearer, currentConsent, dnseOnly, FAKE_ACCOUNT, FAKE_API_KEY, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

// ── Thuần hàm ────────────────────────────────────────

test('trạng thái chuẩn (NO_HALT + NRM×3) thì không cảnh báo', () => {
  assert.deepEqual(tradingRestrictions({ status: 'NO_HALT', adminStatus: 'NRM', methodStatus: 'NRM', sanctionStatus: 'NRM' }, 'HPG'), []);
  assert.deepEqual(tradingRestrictions({ status: null, adminStatus: null, methodStatus: null, sanctionStatus: null }, 'HPG'), [], 'thiếu dữ liệu không bịa cảnh báo');
});

test('securityStatus khác NO_HALT — cảnh báo đình chỉ/tạm ngưng kèm mã nguyên văn', () => {
  const notes = tradingRestrictions({ status: 'HALT_TRADING', adminStatus: 'NRM', methodStatus: 'NRM', sanctionStatus: 'NRM' }, 'ABC');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /HALT_TRADING/);
  assert.match(notes[0], /đình chỉ|tạm ngưng/);
});

test('mã trạng thái khác NRM — cảnh báo hạn chế kèm tất cả mã lạ', () => {
  const notes = tradingRestrictions({ status: 'NO_HALT', adminStatus: 'NRM', methodStatus: 'NRM', sanctionStatus: 'ADV' }, 'XYZ');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /sanctionStatus=ADV/);
  assert.match(notes[0], /cảnh cáo|hạn chế/);
});

test('nhiều trạng thái lạ cùng lúc gom một cảnh báo', () => {
  const notes = tradingRestrictions({ status: 'NO_HALT', adminStatus: 'SUS', methodStatus: 'RES', sanctionStatus: 'NRM' }, 'XYZ');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /adminStatus=SUS/);
  assert.match(notes[0], /methodStatus=RES/);
});

// ── End-to-end ───────────────────────────────────────

function setup(permissions: Array<'info' | 'balance' | 'buy' | 'sell'> = ['info', 'balance', 'buy', 'sell']) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-restr-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  const user = store.createUser({ name: 'T', mode: 'real', permissions: permissions as never });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent() });
  store.updateUser(user.id, { keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  const headers = { authorization: bearer(token).get('authorization')! };
  const get = (path: string) => app.request(path, { headers });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { get, post, fake };
}

test('stockInfo trả tradingRestrictions rỗng khi bình thường, có cảnh báo khi mã bị hạn chế', async () => {
  const { get, fake } = setup();
  // fixture chuẩn: không cảnh báo
  const ok: any = await (await get('/api/stocks/HPG')).json();
  assert.deepEqual(ok.tradingRestrictions, []);
  // mã bị hạn chế: secdef trả trạng thái lạ
  fake.stub('/price/HPG/secdef', {
    body: [{ boardId: 'G1', marketId: 'STO', ceilingPrice: 26.7, floorPrice: 23.2, basicPrice: 25, securityStatus: 'NO_HALT', symbolAdminStatusCode: 'NRM', symbolTradingMethodStatusCode: 'NRM', symbolTradingSanctionStatusCode: 'WARN' }],
  });
  const bad: any = await (await get('/api/stocks/HPG')).json();
  assert.equal(bad.tradingRestrictions.length, 1);
  assert.match(bad.tradingRestrictions[0], /sanctionStatus=WARN/);
});

test('preview lệnh nổi bật tradingRestrictions khi mã bị hạn chế — money-safety không chìm trong limits', async () => {
  const { post, fake } = setup();
  fake.stub('/price/HPG/secdef', {
    body: [{ boardId: 'G1', marketId: 'STO', ceilingPrice: 26.7, floorPrice: 23.2, basicPrice: 25, securityStatus: 'HALT', symbolAdminStatusCode: 'NRM', symbolTradingMethodStatusCode: 'NRM', symbolTradingSanctionStatusCode: 'NRM' }],
  });
  const r = await post('/api/orders/buy', { code: 'HPG', qty: 100, type: 'limit', price: 25000 });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()).slice(0, 200));
  const body: any = await r.json();
  assert.ok(Array.isArray(body.tradingRestrictions), 'key nổi bật tồn tại');
  assert.match(body.tradingRestrictions[0], /HALT/);
});

test('finalTradeDate → cảnh báo sắp hủy niêm yết nghiêm trọng nhất', async () => {
  const { get, fake } = setup();
  fake.stub('/price/HPG/secdef', {
    body: [{ boardId: 'G1', marketId: 'STO', ceilingPrice: 26.7, floorPrice: 23.2, basicPrice: 25, securityStatus: 'NO_HALT', symbolAdminStatusCode: 'NRM', symbolTradingMethodStatusCode: 'NRM', symbolTradingSanctionStatusCode: 'NRM', finalTradeDate: '2026-10-15' }],
  });
  const body: any = await (await get('/api/stocks/HPG')).json();
  const hit = body.tradingRestrictions.find((n: string) => n.includes('HỦY NIÊM YẾT'));
  assert.ok(hit, 'phải có cảnh báo hủy niêm yết: ' + JSON.stringify(body.tradingRestrictions));
  assert.ok(hit.includes('2026-10-15'), 'kèm ngày cụ thể');
  assert.ok(hit.includes('khẩn cấp'), 'nhấn mạnh mức khẩn cấp cho người nắm giữ');
});

test('finalTradeDate null → không cảnh báo', async () => {
  const { get } = setup();
  const body: any = await (await get('/api/stocks/HPG')).json();
  assert.equal(body.tradingRestrictions.filter((n: string) => n.includes('HỦY NIÊM YẾT')).length, 0);
});
