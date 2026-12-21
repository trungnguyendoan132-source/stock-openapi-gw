/** Sức mạnh tương đối so với VNINDEX — căn ngày, chênh biên độ, chuyển pha tương đối */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relativeStrength } from '../src/analyze/relative.ts';

/** Chuỗi nến ngày compact: dates tăng dần từ baseDate, closes theo mảng */
function series(dates: string[], closes: number[]) {
  return dates.map((date, i) => ({ date, close: closes[i] }));
}

// 80 ngày giao dịch liên tiếp (bỏ qua cuối tuần cho đơn giản — module chỉ quan tâm khớp ngày)
const DAYS = Array.from({ length: 80 }, (_, i) => `20260${Math.floor(i / 28) + 3}${String((i % 28) + 1).padStart(2, '0')}`);

test('mã đi ngang, thị trường tăng mạnh → yếu hơn thị trường', () => {
  const stock = series(DAYS, Array(80).fill(100));
  const index = series(DAYS, Array.from({ length: 80 }, (_, i) => 1000 + i * 5)); // +35% trong 80 ngày
  const rs = relativeStrength(stock, index);
  assert.equal(rs.verdict, 'yếu hơn thị trường');
  assert.ok(rs.diff20! < -2, `diff20 ${rs.diff20}`);
  assert.equal(rs.alignedDays, 80);
});

test('mã tăng mạnh hơn hẳn thị trường → mạnh hơn + note vượt trội', () => {
  const stock = series(DAYS, Array.from({ length: 80 }, (_, i) => 100 + i * 3)); // +240% số nhân
  const index = series(DAYS, Array.from({ length: 80 }, (_, i) => 1000 + i)); // tăng chậm
  const rs = relativeStrength(stock, index);
  assert.equal(rs.verdict, 'mạnh hơn thị trường');
  assert.ok(rs.notes.some((n) => n.includes('vượt trội')));
});

test('cả hai cùng đi ngang → ngang thị trường', () => {
  const stock = series(DAYS, Array(80).fill(100));
  const index = series(DAYS, Array(80).fill(1000));
  const rs = relativeStrength(stock, index);
  assert.equal(rs.verdict, 'ngang thị trường');
  assert.equal(rs.diff20, 0);
});

test('căn ngày: ngày chỉ một bên có bị loại — mã halt một phiên vẫn so được', () => {
  // stock thiếu 10 ngày đầu (halt), index đủ 80
  const stock = series(DAYS.slice(10), Array(70).fill(100));
  const index = series(DAYS, Array.from({ length: 80 }, (_, i) => 1000 + i * 2));
  const rs = relativeStrength(stock, index);
  assert.equal(rs.alignedDays, 70, 'chỉ còn 70 ngày chung');
  assert.ok(rs.diff20! < 0, 'mã ngang, index tăng → yếu hơn');
});

test('sức mạnh phai: 20 phiên mạnh nhưng 5 phiên gần yếu → cảnh báo chuyển pha', () => {
  // 75 ngày đầu tăng mạnh hơn hẳn index, 5 ngày cuối quay đầu giảm trong khi index vẫn tăng đều
  const stockCloses = Array.from({ length: 80 }, (_, i) => i < 75 ? 100 + i * 4 : 100 + 75 * 4 - (i - 74) * 3);
  const indexCloses = Array.from({ length: 80 }, (_, i) => 1000 + i);
  const rs = relativeStrength(series(DAYS, stockCloses), series(DAYS, indexCloses));
  assert.ok(rs.diff20! > 2, 'kỳ 20 phiên vẫn mạnh hơn');
  assert.ok(rs.diff5! < -2, `5 phiên gần yếu hơn: diff5 ${rs.diff5}`);
  assert.ok(rs.notes.some((n) => n.includes('PHAI')));
});

test('sức mạnh cải thiện: 20 phiên yếu nhưng 5 phiên gần vượt lên', () => {
  // giảm sâu suốt 73 ngày (yếu hơn hẳn thị trường) rồi bật mạnh 5 ngày cuối
  const stockCloses = Array.from({ length: 80 }, (_, i) => i < 74 ? 300 - i * 3 : 300 - 73 * 3 + (i - 73) * 5);
  const indexCloses = Array.from({ length: 80 }, (_, i) => 1000 + i);
  const rs = relativeStrength(series(DAYS, stockCloses), series(DAYS, indexCloses));
  assert.ok(rs.diff20! <= -2, `kỳ 20 phiên vẫn yếu: diff20 ${rs.diff20}`);
  assert.ok(rs.diff5! >= 2, `diff5 ${rs.diff5}`);
  assert.ok(rs.notes.some((n) => n.includes('CẢI THIỆN')));
});

test('chuỗi ngắn: diff60 null khi không đủ ngày, verdict theo được kỳ nào thì kỳ đó', () => {
  const short = DAYS.slice(0, 25);
  const stock = series(short, Array(25).fill(100));
  const index = series(short, Array(25).fill(1000));
  const rs = relativeStrength(stock, index);
  assert.equal(rs.diff60, null, '25 ngày không đủ cho kỳ 60');
  assert.equal(rs.diff20, 0);
  assert.ok(rs.notes.some((n) => n.includes('độ tin cậy thấp')));
});

test('không ngày nào chung → mọi diff null, verdict không đủ dữ liệu', () => {
  const stock = series(['20260101', '20260102'], [100, 101]);
  const index = series(['20260301', '20260302'], [1000, 1001]);
  const rs = relativeStrength(stock, index);
  assert.equal(rs.diff20, null);
  assert.equal(rs.alignedDays, 0);
  assert.equal(rs.verdict, 'không đủ dữ liệu');
});

test('định dạng ngày hỗn hợp (gạch/không gạch) vẫn khớp nhau', () => {
  const stock = [{ date: '2026-03-01', close: 100 }, { date: '2026-03-02', close: 102 }];
  const index = [{ date: '20260301', close: 1000 }, { date: '20260302', close: 1000 }];
  const rs = relativeStrength(stock, index);
  assert.equal(rs.alignedDays, 2);
});

test('stockRet20/indexRet20 trả biên độ tuyệt đối để trình bày ngữ cảnh', () => {
  const stock = series(DAYS, Array.from({ length: 80 }, (_, i) => 100 + i)); // +79%
  const index = series(DAYS, Array(80).fill(1000));
  const rs = relativeStrength(stock, index);
  assert.ok(rs.stockRet20! > 0);
  assert.equal(rs.indexRet20, 0);
});
