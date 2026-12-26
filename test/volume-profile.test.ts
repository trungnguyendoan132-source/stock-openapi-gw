/**
 * Volume profile: POC nghiêng về vùng có khối lượng lớn, nodes đúng tỷ trọng,
 * giá trên/dưới/quanh POC đổi vai trò hỗ trợ-kháng cự trong note.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { volumeProfile } from '../src/analyze/volume-profile.ts';

/** Chuỗi 60 nến: nửa đầu tích lũy quanh 20 với khối lượng LỚN, nửa sau chạy lên 30 khối lượng nhỏ */
function twoZoneBars(bigVol = 9000, smallVol = 500) {
  const bars = [];
  for (let i = 0; i < 30; i++) bars.push({ high: 20.5, low: 19.5, close: 20, volume: bigVol });
  for (let i = 0; i < 30; i++) bars.push({ high: 30.5, low: 29.5, close: 30, volume: smallVol });
  return bars;
}

test('POC nằm ở vùng khối lượng lớn (20) chứ không phải trung bình giá', () => {
  const vp = volumeProfile(twoZoneBars())!;
  assert.ok(vp !== null);
  // Khối lượng quanh 20 gấp 18 lần quanh 30 → POC phải ở nửa dưới dải giá (19.5-30.5)
  assert.ok(vp.poc < 25, `poc ${vp.poc} phải nghiêng vùng tích lũy 20`);
  // Giá hiện tại 30, xa trên POC → note nói POC là hỗ trợ
  assert.ok(vp.priceVsPocPct >= 3, `priceVsPocPct ${vp.priceVsPocPct}`);
  assert.ok(vp.note.includes('hỗ trợ'), vp.note);
  // Node lớn nhất chiếm phần lớn khối lượng
  // Nến phủ 1-2 bucket nên share loãng — nhưng vẫn áp đảo phân phối đều (6.25%/bucket)
  assert.ok(vp.nodes[0].sharePct > 40, `share ${vp.nodes[0].sharePct}%`);
});

test('giá dưới POC: vùng tích lũy thành kháng cự — cổ phiếu mắc kẹt vùng giá cao', () => {
  // Đảo: tích lũy khối lượng lớn ở vùng 30, giá rơi xuống 20
  const bars = [];
  for (let i = 0; i < 30; i++) bars.push({ high: 30.5, low: 29.5, close: 30, volume: 9000 });
  for (let i = 0; i < 30; i++) bars.push({ high: 20.5, low: 19.5, close: 20, volume: 500 });
  const vp = volumeProfile(bars)!;
  assert.ok(vp.poc > 25, `poc ${vp.poc} phải nghiêng vùng tích lũy 30`);
  assert.ok(vp.priceVsPocPct <= -3);
  assert.ok(vp.note.includes('kháng cự'), vp.note);
  assert.ok(vp.note.includes('mắc kẹt'), vp.note);
});

test('giá quanh POC: vùng giá trị hợp lý', () => {
  // Khối lượng đều nhau, giá cuối ngay vùng tích lũy
  const bars = [];
  for (let i = 0; i < 40; i++) bars.push({ high: 20.5, low: 19.5, close: 20, volume: 1000 });
  const vp = volumeProfile(bars)!;
  assert.ok(Math.abs(vp.priceVsPocPct) < 3, `priceVsPocPct ${vp.priceVsPocPct}`);
  assert.ok(vp.note.includes('giá trị hợp lý'), vp.note);
});

test('chuỗi ngắn/không khối lượng/dải dẹt: null', () => {
  assert.equal(volumeProfile([{ high: 20, low: 19, close: 19.5, volume: 1000 }]), null);
  assert.equal(volumeProfile(Array.from({ length: 30 }, () => ({ high: 20, low: 19, close: 19.5, volume: 0 }))), null);
  assert.equal(volumeProfile(Array.from({ length: 30 }, () => ({ high: 20, low: 20, close: 20, volume: 1000 }))), null);
});

test('nodes tối đa 3, xếp theo share giảm dần, low < high', () => {
  const vp = volumeProfile(twoZoneBars())!;
  assert.ok(vp.nodes.length <= 3);
  for (let i = 1; i < vp.nodes.length; i++) assert.ok(vp.nodes[i - 1].sharePct >= vp.nodes[i].sharePct);
  for (const n of vp.nodes) assert.ok(n.low < n.high);
});
