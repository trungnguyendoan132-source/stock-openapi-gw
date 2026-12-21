/**
 * Test diễn giải sổ giá (cung-cầu tức thời):
 * tỷ lệ dư mua/bán, spread, tường lệnh, cảnh báo sổ mỏng.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDepth, type DepthInput } from '../src/analyze/depth.ts';

const book = (bidTotal: number, askTotal: number, bestBid = 27000, bestAsk = 27100): DepthInput => ({
  bids: [
    { price: bestBid, qty: 50000 },
    { price: bestBid - 100, qty: 30000 },
    { price: bestBid - 200, qty: 20000 },
  ],
  asks: [
    { price: bestAsk, qty: 40000 },
    { price: bestAsk + 100, qty: 25000 },
    { price: bestAsk + 200, qty: 15000 },
  ],
  totalBidQty: bidTotal,
  totalAskQty: askTotal,
});

test('dư mua áp đảo → verdict ưu thế mua, ratio > 1.5', () => {
  const d = analyzeDepth(book(3_000_000, 1_000_000));
  assert.ok(d);
  assert.equal(d.ratio, 3);
  assert.equal(d.verdict, 'dư mua chiếm ưu thế');
});

test('dư bán áp đảo → verdict ưu thế bán', () => {
  const d = analyzeDepth(book(500_000, 2_000_000));
  assert.ok(d);
  assert.equal(d.verdict, 'dư bán chiếm ưu thế');
});

test('tỷ lệ gần 1 → cân bằng hai phía', () => {
  const d = analyzeDepth(book(1_000_000, 1_100_000));
  assert.ok(d);
  assert.equal(d.verdict, 'cân bằng hai phía');
});

test('spread tính đúng: bestAsk - bestBid và % theo bestBid', () => {
  const d = analyzeDepth(book(1e6, 1e6, 27000, 27100));
  assert.ok(d);
  assert.equal(d.spread, 100);
  // 100 / 27000 ≈ 0.37%
  assert.equal(d.spreadPct, 0.37);
});

test('spread rộng > 1% → cảnh báo sổ mỏng trượt giá', () => {
  // bestBid 27000, bestAsk 27400 → spread 400đ ≈ 1.48%
  const d = analyzeDepth(book(1e6, 1e6, 27000, 27400));
  assert.ok(d);
  assert.equal(d.spreadPct, 1.48);
  assert.equal(d.warnings.length, 1);
  assert.match(d.warnings[0], /sổ mỏng/);
});

test('spread hẹp → không cảnh báo', () => {
  const d = analyzeDepth(book(1e6, 1e6, 27000, 27100));
  assert.ok(d);
  assert.equal(d.warnings.length, 0);
});

test('tường mua/bán: mức giá có lệnh chờ lớn nhất mỗi phía', () => {
  const d = analyzeDepth(book(1e6, 1e6));
  assert.ok(d);
  assert.deepEqual(d.bidWall, { price: 27000, qty: 50000 });
  assert.deepEqual(d.askWall, { price: 27100, qty: 40000 });
});

test('thiếu tổng dư broker → tự cộng 10 mức làm fallback', () => {
  const input = book(0, 0);
  input.totalBidQty = null;
  input.totalAskQty = null;
  const d = analyzeDepth(input);
  assert.ok(d);
  // bids: 50k+30k+20k = 100k; asks: 40k+25k+15k = 80k → ratio 1.25 → cân bằng
  assert.equal(d.totalBidQty, 100000);
  assert.equal(d.totalAskQty, 80000);
  assert.equal(d.ratio, 1.25);
});

test('dư bán = 0 → ratio null (không chia cho 0), verdict không đủ dữ liệu', () => {
  const d = analyzeDepth(book(1_000_000, 0));
  assert.ok(d);
  assert.equal(d.ratio, null);
  assert.equal(d.verdict, 'không đủ dữ liệu');
});

test('sổ hoàn toàn rỗng → null (broker lỗi/ngoài giờ không có gì)', () => {
  const d = analyzeDepth({ bids: [], asks: [], totalBidQty: null, totalAskQty: null });
  assert.equal(d, null);
});

test('một phía rỗng vẫn diễn giải được phía còn lại', () => {
  // Trần cứng: không ai bán — asks rỗng. bestAsk null → spread null
  const input: DepthInput = {
    bids: [{ price: 29000, qty: 800000 }],
    asks: [],
    totalBidQty: 800000,
    totalAskQty: 0,
  };
  const d = analyzeDepth(input);
  assert.ok(d);
  assert.equal(d.bestAsk, null);
  assert.equal(d.spread, null);
  assert.equal(d.bidWall?.price, 29000);
});
