/**
 * /api/analyze/size?stopAtr=: stop tự động theo ATR14 — quy trình guide khuyên
 * (stop cách entry 1.5-2×ATR) thay vì agent tự đọc ATR rồi tính tay.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type Deps } from '../src/app.ts';
import { OrderLog } from '../src/audit.ts';
import { Store } from '../src/store.ts';
import { bearer, currentConsent, dnseOnly, FakeDnse, fakeDnseDeps, vnAccounts } from './helpers.ts';

const ORIGIN = 'https://gw.test';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kgw-size-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null },
    site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  } as Deps);
  const u = store.createUser({ name: 'Sizer', mode: 'real', permissions: ['info'] });
  store.updateUser(u.id, { consent: currentConsent() });
  const token = store.issueToken(u.id)!;
  const get = (path: string) => app.fetch(new Request(`${ORIGIN}${path}`, { headers: bearer(token) }));
  fake.stub('/accounts', { body: vnAccounts() });
  return { get, fake };
}

/** UDF nghìn đồng với biên lắc mỗi nến hi-low đúng range nghìn đồng — ATR14 kiểm soát được */
function udfRange(close: number, range: number, len: number) {
  const t0 = 1700000000 - len * 86400;
  return {
    s: 'ok',
    t: Array.from({ length: len }, (_, i) => t0 + i * 86400),
    o: Array.from({ length: len }, () => close),
    h: Array.from({ length: len }, () => close + range / 2),
    l: Array.from({ length: len }, () => close - range / 2),
    c: Array.from({ length: len }, () => close),
    v: Array.from({ length: len }, () => 1000),
  };
}

test('stopAtr=2: stop = entry − 2×ATR14 tròn xuống bước giá sàn, note nêu nguồn ATR', async () => {
  const { get, fake } = setup();
  // HPG giá quanh 25 nghìn, biên lắc hi-low 0.5 nghìn/nến → ATR14 ≈ 0.5 nghìn = 500đ
  fake.stub('/price/ohlc', { body: udfRange(25, 0.5, 20) });
  const r = await get('/api/analyze/size?entry=25500&risk=10000000&code=HPG&stopAtr=2');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as { stop: number; atr14: number; stopSource: string; notes: string[]; entry: number; shares: number };
  assert.equal(body.stopSource, 'atr');
  assert.equal(Math.round(body.atr14), 500, `ATR14 đồng: ${body.atr14}`);
  // stop thô = 25500 − 2×500 = 24500 — tròn bước giá 50đ (HOSE dải 10k-50k) vẫn 24500
  assert.equal(body.stop, 24500, `stop ${body.stop}`);
  assert.ok(body.notes[0].includes('ATR14'), `note đầu nêu nguồn ATR: ${body.notes[0]}`);
  // sizing dùng stop ATR: rủi ro 1000đ/cổ → 10tr/1000 = 10.000cp tròn lô
  assert.equal(body.shares, 10000);
});

test('stopAtr tròn XUỐNG theo bước giá sàn — stop không hợp lệ lệnh LO', async () => {
  const { get, fake } = setup();
  // biên lắc 0.515 nghìn → ATR ≈ 515đ; stop thô = 25500 − 2×515 = 24470 → tròn xuống bước 50đ = 24450
  fake.stub('/price/ohlc', { body: udfRange(25, 0.515, 20) });
  const r = await get('/api/analyze/size?entry=25500&risk=10000000&code=HPG&stopAtr=2');
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const body = await r.json() as { stop: number };
  assert.equal(body.stop % 50, 0, `stop ${body.stop} chẵn bước 50đ của HOSE`);
  assert.ok(body.stop <= 24470, 'tròn xuống (stop xa hơn = size an toàn hơn), không tròn lên');
});

test('stopAtr: thiếu code / trùng stop / hệ số vô lý đều 400 rõ ràng', async () => {
  const { get } = setup();
  const r1 = await get('/api/analyze/size?entry=25500&risk=10000000&stopAtr=2');
  assert.equal(r1.status, 400);
  assert.match((await r1.json() as { error: string }).error, /code/);
  const r2 = await get('/api/analyze/size?entry=25500&stop=24000&risk=10000000&code=HPG&stopAtr=2');
  assert.equal(r2.status, 400);
  assert.match((await r2.json() as { error: string }).error, /Không truyền đồng thời/);
  const r3 = await get('/api/analyze/size?entry=25500&risk=10000000&code=HPG&stopAtr=0');
  assert.equal(r3.status, 400);
});

test('stopAtr: chuỗi nến quá ngắn thì 422 khuyên nhập stop thủ công', async () => {
  const { get, fake } = setup();
  fake.stub('/price/ohlc', { body: udfRange(25, 0.5, 8) });
  const r = await get('/api/analyze/size?entry=25500&risk=10000000&code=HPG&stopAtr=2');
  assert.equal(r.status, 422);
  assert.match((await r.json() as { error: string }).error, /nhập stop thủ công/);
});

test('R:R dưới 1 bị cảnh báo không đáng vào, dưới 1.5 khuyên xem lại', async () => {
  const { positionSize } = await import('../src/analyze/sizing.ts');
  // entry 25000, stop 24000 (risk 1000đ/cp), target 25500 (lời 500đ/cp) → R:R 0.5
  const bad = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000, target: 25500 });
  assert.ok(bad.notes.some((n) => n.includes('R:R chỉ 0.50') && n.includes('không đáng vào')), JSON.stringify(bad.notes));
  // target 26000 → R:R 1.0 biên giới — cũng không đáng
  const borderline = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000, target: 26000 });
  assert.ok(borderline.notes.some((n) => n.includes('không đáng vào') || n.includes('tối thiểu')));
  // target 26200 → R:R 1.2 → cảnh báo thấp hơn 1.5
  const low = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000, target: 26200 });
  assert.ok(low.notes.some((n) => n.includes('1.5') && n.includes('tối thiểu')), JSON.stringify(low.notes));
  // target 28000 → R:R 3 → nhắc kiểm chứng target
  const high = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000, target: 28000 });
  assert.ok(high.notes.some((n) => n.includes('R:R 3.0') && n.includes('kiểm chứng')), JSON.stringify(high.notes));
  // R:R 2 vừa đẹp → không cảnh báo nào về R:R
  const good = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000, target: 27000 });
  assert.ok(!good.notes.some((n) => n.includes('R:R')), 'R:R 2.0 đạt chuẩn thì im lặng');
  // không target → không có ý kiến R:R
  const noTarget = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000 });
  assert.ok(!noTarget.notes.some((n) => n.includes('R:R')));
});
