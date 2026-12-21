/** Ngữ cảnh intraday: gap, xu hướng trong phiên, pace khối lượng — thuần hàm trên chuỗi dựng sẵn */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intradayContext, sessionMinutesElapsed, SESSION_MINUTES, type MinuteRow } from '../src/analyze/intraday.ts';

test('sessionMinutesElapsed: đúng lịch VN — sáng 150 phút, chiều 105, nghỉ trưa không tính', () => {
  assert.equal(sessionMinutesElapsed(8 * 60), 0, 'trước 9h');
  assert.equal(sessionMinutesElapsed(9 * 60), 0, 'đúng 9h');
  assert.equal(sessionMinutesElapsed(10 * 60), 60, '10h = 60 phút khớp');
  assert.equal(sessionMinutesElapsed(11 * 60 + 30), 150, '11:30 hết phiên sáng');
  assert.equal(sessionMinutesElapsed(12 * 60), 150, 'giờ nghỉ trưa vẫn 150');
  assert.equal(sessionMinutesElapsed(13 * 60 + 30), 180, '13:30 = 150+30');
  assert.equal(sessionMinutesElapsed(14 * 60 + 45), 255, '14:45 hết ngày');
  assert.equal(sessionMinutesElapsed(15 * 60), 255, 'sau giờ chốt 255');
  assert.equal(SESSION_MINUTES, 255);
});

/** Nến phút 15' của một phiên: open/close kiểm soát được, volume đều nhau */
function minuteDay(date: string, open: number, closes: number[], volPerBar = 1000): MinuteRow[] {
  // Mỗi phần tử closes là close của nến 15' liên tiếp từ 09:00
  const rows: MinuteRow[] = [];
  let price = open;
  const times: string[] = [];
  // 10 nến sáng 09:00–11:15, 7 nến chiều 13:00–14:30 (nến 15 phút)
  for (let i = 0; i < 10; i++) times.push(`${date.replace(/-/g, '')}${String(9 + Math.floor(i * 15 / 60)).padStart(2, '0')}${String((i * 15) % 60).padStart(2, '0')}00`);
  for (let i = 0; i < 7; i++) times.push(`${date.replace(/-/g, '')}${String(13 + Math.floor(i * 15 / 60)).padStart(2, '0')}${String((i * 15) % 60).padStart(2, '0')}00`);
  for (let i = 0; i < Math.min(closes.length, times.length); i++) {
    const close = closes[i];
    rows.push({ time: times[i], open: price, high: Math.max(price, close) * 1.001, low: Math.min(price, close) * 0.999, close, volume: volPerBar });
    price = close;
  }
  return rows;
}

function dailyRows(entries: [string, number, number][]): { date: string; close: number; volume: number }[] {
  return entries.map(([date, close, volume]) => ({ date, close, volume }));
}

// 25 phiên nền mỗi phiên volume 100.000, close 25.000
const baseDaily = dailyRows(Array.from({ length: 25 }, (_, i) => [`2026-05-${String(i + 1).padStart(2, '0')}`, 25000, 100_000]));

test('gap up + đi tiếp trong phiên: đầy đủ trường, notes nhắc gap', () => {
  const mins = minuteDay('2026-06-23', 25500, [25600, 25700, 25800, 25900, 26000]);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.date, '20260623');
  assert.equal(ctx.isToday, true, '10h sáng VN đúng phiên hôm nay');
  assert.equal(ctx.gapOpenPct, 2, '(25500-25000)/25000 = 2%');
  assert.equal(ctx.lastPrice, 26000);
  assert.ok(ctx.changeFromOpenPct! > 0);
  assert.ok(ctx.notes.some((n) => n.includes('mở gap tăng')));
  assert.equal(ctx.minutesElapsed, 60, '5 nến 15 phút: 09:00..10:00, nến cuối lúc 10:00 → 60 phút khớp đã trôi');
});

test('gap up bị bán ngược: cờ cảnh báo chốt lời', () => {
  const mins = minuteDay('2026-06-23', 25500, [25400, 25300, 25200, 25100, 25000]);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.gapOpenPct, 2);
  assert.ok(ctx.changeFromOpenPct! < -1);
  assert.ok(ctx.notes.some((n) => n.includes('GAP UP BỊ BÁN NGƯỢC')));
});

test('gap down được hồi: note hồi phục', () => {
  const mins = minuteDay('2026-06-23', 24500, [24600, 24700, 24800, 24900, 25000]);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.gapOpenPct, -2);
  assert.ok(ctx.notes.some((n) => n.includes('gap down được hồi phục')));
});

test('pace khối lượng: gấp đôi nhịp thường ngày thì cảnh báo đột biến', () => {
  // 5 nến = 75 phút đầu? không — 5 nến 15' tới 10:00 = 60 phút khớp đã trôi.
  // Kỳ vọng tuyến tính: 100k × 60/255 ≈ 23.529. Đổ 100k vào 5 nến (20k/nến) → pace ≈ 4.25
  const mins = minuteDay('2026-06-23', 25000, [25000, 25000, 25000, 25000, 25000], 20_000);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.ok(ctx.volumePaceRatio! >= 1.8, `pace ${ctx.volumePaceRatio}`);
  assert.ok(ctx.notes.some((n) => n.includes('đột biến thanh khoản')));
});

test('pace cạn: volume ít hơn nhiều nhịp thường ngày', () => {
  // 5 nến × 500 = 2500 vol vs kỳ vọng ~23.5k → pace ~0.1
  const mins = minuteDay('2026-06-23', 25000, [25000, 25000, 25000, 25000, 25000], 500);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.ok(ctx.volumePaceRatio! <= 0.45);
  assert.ok(ctx.notes.some((n) => n.includes('khối lượng cạn')));
});

test('phiên quá non (<15 phút khớp): pace null vì nhiễu', () => {
  const mins = minuteDay('2026-06-23', 25000, [25000], 50_000);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T02:05:00Z'))!;
  assert.ok(ctx.minutesElapsed < 15);
  assert.equal(ctx.volumePaceRatio, null);
});

test('nến ngày hôm nay đang hình thành không được tính là close phiên trước', () => {
  // daily có nến hôm nay (đang hình thành, close 26000) — prevClose phải là 25000 của hôm qua
  const withToday = [...baseDaily, { date: '2026-06-23', close: 26000, volume: 50_000 }];
  const mins = minuteDay('2026-06-23', 25500, [25600]);
  const ctx = intradayContext(mins, withToday, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.gapOpenPct, 2, 'tham chiếu là 25000 chứ không phải nến đang hình thành');
});

test('dữ liệu phiên cũ (không phải hôm nay): isToday false', () => {
  const mins = minuteDay('2026-06-20', 25000, [25100]);
  const ctx = intradayContext(mins, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.isToday, false);
  assert.equal(ctx.date, '20260620');
});

test('chuỗi phút rỗng/rác → null, không crash', () => {
  assert.equal(intradayContext([], baseDaily), null);
  assert.equal(intradayContext([{ time: 'rác', open: 1, high: 1, low: 1, close: 1, volume: 1 }], baseDaily), null);
});

test('thiếu nền khối lượng (ít hơn 5 phiên có volume): pace null nhưng vẫn có gap', () => {
  const thin = baseDaily.slice(0, 3);
  const mins = minuteDay('2026-06-23', 25500, [25600, 25700, 25800, 25900, 26000]);
  const ctx = intradayContext(mins, thin, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.volumePaceRatio, null);
  assert.equal(ctx.gapOpenPct, 2);
});

test('rows không sắp xếp vẫn đúng: module tự sort theo time', () => {
  const mins = minuteDay('2026-06-23', 25500, [25600, 25700, 25800, 25900, 26000]);
  const shuffled = [...mins].reverse();
  const ctx = intradayContext(shuffled, baseDaily, new Date('2026-06-23T03:00:00Z'))!;
  assert.equal(ctx.lastPrice, 26000);
  assert.equal(ctx.gapOpenPct, 2);
});

test('VWAP: gia quyền khối lượng đúng, giá trên VWAP thì note bên mua thắng thế', () => {
  // Hai nến: nến 1 giá quanh 20 khối lượng nhỏ, nến 2 giá quanh 21 khối lượng lớn
  // VWAP phải nghiêng về 21 hơn là trung bình thường 20.5
  const rows = [
    { time: '20260115090000', open: 20, high: 20.1, low: 19.9, close: 20, volume: 100 },
    { time: '20260115091500', open: 20, high: 21.1, low: 20.9, close: 21, volume: 900 },
  ];
  const ctx = intradayContext(rows, [{ date: '20260114', close: 19.8, volume: 5000 }], new Date('2026-01-15T04:00:00Z'))!;
  const vwap = ctx.vwap as number;
  // typical1=(20.1+19.9+20)/3=20, typical2=(21.1+20.9+21)/3=21 → vwap=(20*100+21*900)/1000=20.9
  assert.ok(Math.abs(vwap - 20.9) < 0.01, `vwap ${vwap} ≈ 20.9`);
  const vs = ctx.vsVwapPct as number;
  assert.ok(Math.abs(vs - ((21 - 20.9) / 20.9) * 100) < 0.01, `vsVwapPct ${vs}`);
  assert.ok(vs >= 0.3, 'giá cuối trên VWAP đủ xa → note');
  const notes = ctx.notes as string[];
  assert.ok(notes.some((n) => n.includes('VWAP') && n.includes('bên mua')), `notes: ${JSON.stringify(notes)}`);
});

test('VWAP: giá dưới VWAP thì note bên bán ưu thế; phiên không khối lượng thì vwap null', () => {
  const down = [
    { time: '20260115090000', open: 21, high: 21.1, low: 20.9, close: 21, volume: 900 },
    { time: '20260115091500', open: 21, high: 20.1, low: 19.9, close: 20, volume: 100 },
  ];
  const ctx = intradayContext(down, [{ date: '20260114', close: 21, volume: 5000 }], new Date('2026-01-15T04:00:00Z'))!;
  const vs = ctx.vsVwapPct as number;
  assert.ok(vs <= -0.3, `vs ${vs} âm đủ xa`);
  assert.ok((ctx.notes as string[]).some((n) => n.includes('bên bán')), JSON.stringify(ctx.notes));
  // Không khối lượng → không chia được
  const zero = intradayContext(
    [{ time: '20260115090000', open: 20, high: 20, low: 20, close: 20, volume: 0 }],
    [{ date: '20260114', close: 20, volume: 5000 }], new Date('2026-01-15T04:00:00Z'),
  )!;
  assert.equal(zero.vwap, null);
  assert.equal(zero.vsVwapPct, null);
});

test('valueTradedTy: tổng giá trị khớp phiên theo tỷ đồng', () => {
  // Hai nến 15 phút: 20đ×100cp + 21đ×900cp — hmm, giá minute của cổ phiếu đã là ĐỒNG sau quy đổi;
  // fixture ở đây mô phỏng giá đồng trực tiếp: 20.000đ × 100 + 21.000đ × 900 = 2tr + 18.9tr = 20.9tr = 0.0209 tỷ
  const rows = [
    { time: '20260115090000', open: 20000, high: 20100, low: 19900, close: 20000, volume: 100 },
    { time: '20260115091500', open: 20000, high: 21100, low: 20900, close: 21000, volume: 900 },
  ];
  const ctx = intradayContext(rows, [{ date: '20260114', close: 19800, volume: 5000 }], new Date('2026-01-15T04:00:00Z'))!;
  // (20000×100 + 21000×900) / 1e9 = 20900000/1e9 = 0.0209 tỷ
  assert.ok(Math.abs((ctx.valueTradedTy ?? 0) - 0.02) < 0.01, `valueTradedTy ${ctx.valueTradedTy}`);
  // phiên không khớp gì → null
  const zero = intradayContext(
    [{ time: '20260115090000', open: 20000, high: 20000, low: 20000, close: 20000, volume: 0 }],
    [{ date: '20260114', close: 20000, volume: 5000 }], new Date('2026-01-15T04:00:00Z'),
  )!;
  assert.equal(zero.valueTradedTy, null);
});
