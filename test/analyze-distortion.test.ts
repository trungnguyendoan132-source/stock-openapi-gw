/**
 * Quét méo chuỗi giá: phiên vượt biên độ sàn = chia tách/cổ tức/treo giò —
 * dữ kiện nhận biết được từ chính dữ liệu, không cần nguồn ngoài.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { distortionScan, priceBandPctOf } from '../src/analyze/index.ts';

const bars = (closes: number[]): { date: string; close: number }[] =>
  closes.map((c, i) => ({ date: `202601${String(i + 1).padStart(2, '0')}`, close: c })); // chronological — chuẩn pipeline

test('biên độ sàn theo sàn nhà: HOSE 7, HNX 10, UPCOM 15, mặc định 7', () => {
  assert.equal(priceBandPctOf('HOSE'), 7);
  assert.equal(priceBandPctOf('HNX'), 10);
  assert.equal(priceBandPctOf('UPCOM'), 15);
  assert.equal(priceBandPctOf(null), 7);
  assert.equal(priceBandPctOf(undefined), 7);
});

test('chuỗi sạch trong biên → null (không méo)', () => {
  // HOSE: dao động tối đa ±7% — chuỗi ±5% là bình thường
  const cs = [100, 103, 98, 104, 101, 106];
  assert.equal(distortionScan(bars(cs), 7), null);
});

test('rơi 23% một phiên trên HOSE (cổ tức cổ phiếu 30%) → phát hiện méo', () => {
  // ngày 3→4 rơi 23%: không thể xảy ra trong giao dịch thường HOSE (sàn -7%)
  const cs = [100, 102, 101, 78, 80, 81];
  const d = distortionScan(bars(cs), 7);
  assert.ok(d);
  assert.equal(d.events, 1);
  assert.equal(d.worstPct, -22.8);
});

test('cùng cú rơi đó trên UPCOM (±15%) vẫn là méo — vượt cả biên 15%', () => {
  const cs = [100, 102, 101, 78, 80, 81];
  const d = distortionScan(bars(cs), 15);
  assert.ok(d, 'UPCOM biên 15% — rơi 23% vẫn vượt biên');
});

test('UPCOM rơi 14% trong biên sàn → KHÔNG phải méo (giao dịch thường)', () => {
  const cs = [100, 101, 100, 86, 88, 89];
  assert.equal(distortionScan(bars(cs), 15), null);
  // nhưng nếu là HOSE thì 14% vượt biên 7% → méo
  assert.ok(distortionScan(bars(cs), 7));
});

test('nhiều sự kiện: đếm đủ, worstPct là cú lớn nhất, lastDate là phiên GẦN NHẤT', () => {
  // newest-first: index 0 là mới nhất. ngày tăng dần theo index giảm
  const cs = [100, 101, 100, 70, 71, 70, 90, 91]; // 100→70 (-30%) ngày 4, 70→90 (+28.6%) ngày 7
  const d = distortionScan(bars(cs), 7);
  assert.ok(d);
  assert.equal(d.events, 2);
  assert.equal(d.worstPct, -30);
  // phiên gần nhất là ngày 7 (cú +28.6%) — không phải ngày 4 dù đó là cú lớn hơn
  assert.equal(d.lastDate, '20260107');
});

test('bỏ qua cặp có giá 0/âm — không chia cho 0, không nhiễm', () => {
  const cs = [100, 0, 50, 51];
  const d = distortionScan(bars(cs), 7);
  assert.equal(d, null);
});

test('dung sai +0.5%: đúng 7.4% trên HOSE không tính méo (làm tròn giá có thể hụt biên)', () => {
  const cs = [100, 107.4, 107, 108];
  assert.equal(distortionScan(bars(cs), 7), null);
  // 7.6% thì vượt dung sai → méo
  const cs2 = [100, 107.6, 107, 108];
  assert.ok(distortionScan(bars(cs2), 7));
});
