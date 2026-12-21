/**
 * Nâng cấp chuyên sâu của lớp decision-support: mô hình nến Nhật, thống kê lịch sử tín hiệu
 * (backtest-lite), ngữ cảnh phiên VN, toán size vị thế, bước giá theo sàn, xu hướng tuần.
 * Hợp đồng then chốt: xác định tuyệt đối (cùng input cùng output), không bịa khi thiếu dữ liệu,
 * mọi con số đều có lời tiếng Việt đi kèm.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPatterns } from '../src/analyze/patterns.ts';
import { signalHistory } from '../src/analyze/backtest.ts';
import { sessionContext, orderSessionNote } from '../src/analyze/session.ts';
import { positionSize, SizeInputError } from '../src/analyze/sizing.ts';
import { resampleWeekly, analyzeStock, scanPortfolio } from '../src/analyze/index.ts';
import { tickStep, tickViolation, orderTypeViolation, isCoveredWarrant } from '../src/brokers/dnse/orders.ts';
import { scoreStock } from '../src/analyze/signals.ts';
import type { Bar } from '../src/analyze/indicators.ts';

// ── Mô hình nến ──────────────────────────────────────

const bar = (open: number, high: number, low: number, close: number, volume = 1000): Bar => ({ open, high, low, close, volume });

/** 14 nến nền trung tính để có chuẩn thân trung bình */
const base = (): Bar[] => Array.from({ length: 14 }, () => bar(100, 102, 98, 101));

test('doji: thân nhỏ hơn 10% biên', () => {
  const bars = [...base(), bar(100, 105, 95, 100.2)];
  const keys = detectPatterns(bars).map((p) => p.key);
  assert.ok(keys.includes('doji'), keys.join(','));
});

test('hammer: râu dưới dài gấp 2+ thân, râu trên gần không', () => {
  const bars = [...base(), bar(102, 103, 94, 101)];
  const ps = detectPatterns(bars);
  const h = ps.find((p) => p.key === 'hammer');
  assert.ok(h, ps.map((p) => p.key).join(','));
  assert.equal(h!.bias, 'bullish');
  assert.ok(h!.detail.includes('hấp thụ'), h!.detail);
});

test('shooting star: râu trên dài, thiên giảm', () => {
  const bars = [...base(), bar(100, 110, 99, 101)];
  const ps = detectPatterns(bars);
  const s = ps.find((p) => p.key === 'shooting-star');
  assert.ok(s, ps.map((p) => p.key).join(','));
  assert.equal(s!.bias, 'bearish');
});

test('bullish engulfing: nến tăng bọc trọn thân nến giảm trước', () => {
  const bars = [...base(), bar(103, 104, 98, 99), bar(98, 105, 97, 104)];
  const ps = detectPatterns(bars);
  assert.ok(ps.some((p) => p.key === 'bullish-engulfing'), ps.map((p) => p.key).join(','));
});

test('bearish engulfing: nến giảm bọc trọn thân nến tăng trước', () => {
  const bars = [...base(), bar(98, 104, 97, 103), bar(104, 105, 96, 98)];
  const ps = detectPatterns(bars);
  assert.ok(ps.some((p) => p.key === 'bearish-engulfing'), ps.map((p) => p.key).join(','));
});

test('morning star: giảm lớn → nhỏ lưỡng lự → tăng qua nửa thân đầu', () => {
  const bars = [...base(), bar(105, 106, 96, 97), bar(97, 98, 95, 97.3), bar(97.5, 106, 97, 104)];
  const ps = detectPatterns(bars);
  assert.ok(ps.some((p) => p.key === 'morning-star'), ps.map((p) => p.key).join(','));
});

test('không đủ 15 nến thì không nhận diện gì — không bịa', () => {
  assert.deepEqual(detectPatterns([bar(100, 105, 95, 100.2)]), []);
});

test('nến biên 0 (cấm trần cứng) thì không mô hình nào', () => {
  const bars = [...base(), bar(100, 100, 100, 100)];
  assert.deepEqual(detectPatterns(bars), []);
});

// ── Thống kê lịch sử tín hiệu ───────────────────────

/** Chuỗi sóng đủ dài để replay: sin + nhiễu xác định */
function waveSeries(n: number, basePrice = 25000): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 9) * 0.08 + Math.sin(i / 23) * 0.05;
    const price = basePrice * (1 + wave + i * 0.0002);
    out.push(bar(price * 0.995, price * 1.01, price * 0.99, price, 1_000_000 + (i % 7) * 100_000));
  }
  return out;
}

test('signalHistory: replay trên chuỗi dài, đếm occurrences và lợi suất khớp toán tay', () => {
  const bars = waveSeries(250);
  const current = scoreStock({ bars })!;
  const h = signalHistory(bars, current.signal.score, current.signal.label);
  assert.ok(h, 'chuỗi 250 nến phải đủ replay');
  assert.equal(h!.label, current.signal.label);
  assert.equal(h!.horizons.length, 3);
  assert.deepEqual(h!.horizons.map((x) => x.sessions), [5, 10, 20]);
  if (h!.occurrences > 0) {
    const h5 = h!.horizons[0];
    assert.ok(h5.winRate !== null && h5.winRate >= 0 && h5.winRate <= 100, `winRate ${h5.winRate}`);
    assert.ok(h5.worstReturn !== null && h5.bestReturn !== null && h5.worstReturn <= h5.bestReturn);
    assert.ok(h5.medianReturn !== null);
  }
  assert.ok(h!.notes.some((n) => n.includes('replay')), 'notes phải nói replay thiếu trần/sàn/ngoại');
  assert.ok(h!.disclaimer.includes('không phải xác suất tương lai'));
});

test('signalHistory: chuỗi ngắn thì null chứ không bịa mẫu', () => {
  assert.equal(signalHistory(waveSeries(30), 0, 'trung tính'), null);
  assert.equal(signalHistory(waveSeries(44), 0, 'trung tính'), null, 'dưới 20+20+5 nến thì thiếu đuôi đo');
});

test('signalHistory: trạng thái chưa từng có thì occurrences 0 và notes nói rõ', () => {
  // Chuỗi tăng tuyến tính ổn định: mọi điểm replay đều xu hướng tăng — 'tiêu cực' không thể xuất hiện
  const up = Array.from({ length: 250 }, (_, i) => bar(100 + i, 101 + i, 99.5 + i, 100.5 + i, 1_000_000));
  const h = signalHistory(up, 0, 'tiêu cực');
  assert.ok(h);
  assert.equal(h!.occurrences, 0, 'chuỗi chỉ tăng không thể có trạng thái tiêu cực trong replay');
  assert.ok(h!.notes[0].includes('chưa từng xuất hiện'), h!.notes[0]);
});

test('xác định tuyệt đối: cùng chuỗi chạy hai lần cho cùng kết quả', () => {
  const bars = waveSeries(200);
  const a = signalHistory(bars, 10, 'khả quan');
  const b = signalHistory(bars, 10, 'khả quan');
  assert.deepEqual(a, b);
});

// ── Ngữ cảnh phiên ──────────────────────────────────

/** Giờ VN cụ thể → Date UTC tương ứng (VN = UTC+7) */
const vnTime = (isoDate: string, hh: number, mm: number) => new Date(Date.UTC(2026, 0, 5, hh - 7, mm)); // mặc định thứ hai 05/01/2026
const MONDAY = '2026-01-05';

test('session: ATO 9:00-9:15, liên tục, nghỉ trưa, ATC, sau giờ, cuối tuần', () => {
  assert.equal(sessionContext(vnTime(MONDAY, 8, 30)).phase, 'trước giờ mở cửa');
  assert.equal(sessionContext(vnTime(MONDAY, 9, 5)).phase, 'ATO');
  assert.equal(sessionContext(vnTime(MONDAY, 9, 14)).phase, 'ATO');
  assert.equal(sessionContext(vnTime(MONDAY, 9, 15)).phase, 'liên tục sáng');
  assert.equal(sessionContext(vnTime(MONDAY, 11, 29)).phase, 'liên tục sáng');
  assert.equal(sessionContext(vnTime(MONDAY, 11, 30)).phase, 'nghỉ trưa');
  assert.equal(sessionContext(vnTime(MONDAY, 12, 59)).phase, 'nghỉ trưa');
  assert.equal(sessionContext(vnTime(MONDAY, 13, 0)).phase, 'liên tục chiều');
  assert.equal(sessionContext(vnTime(MONDAY, 14, 29)).phase, 'liên tục chiều');
  assert.equal(sessionContext(vnTime(MONDAY, 14, 30)).phase, 'ATC');
  assert.equal(sessionContext(vnTime(MONDAY, 14, 44)).phase, 'ATC');
  assert.equal(sessionContext(vnTime(MONDAY, 14, 45)).phase, 'sau giờ');
  assert.equal(sessionContext(vnTime(MONDAY, 20, 0)).phase, 'sau giờ');
});

test('session: cuối tuần không giao dịch, khung liên tục mới isContinuous', () => {
  const sat = new Date(Date.UTC(2026, 0, 3, 3, 0)); // thứ bảy 10:00 VN
  const s = sessionContext(sat);
  assert.equal(s.phase, 'cuối tuần');
  assert.equal(s.isMatchingHours, false);
  assert.ok(s.note!.includes('cuối tuần'));
  assert.equal(sessionContext(vnTime(MONDAY, 10, 0)).isContinuous, true);
  assert.equal(sessionContext(vnTime(MONDAY, 9, 5)).isContinuous, false, 'ATO khớp định kỳ không phải liên tục');
  assert.equal(sessionContext(vnTime(MONDAY, 9, 5)).isMatchingHours, true, 'ATO vẫn là giờ khớp');
});

test('session: giờ hiển thị đúng múi VN và thứ tiếng Việt', () => {
  const s = sessionContext(vnTime(MONDAY, 10, 30));
  assert.equal(s.vnTime, '10:30');
  assert.equal(s.vnWeekday, 'thứ hai');
});

test('orderSessionNote: null trong giờ liên tục, có cảnh báo ngoài giờ', () => {
  assert.equal(orderSessionNote(vnTime(MONDAY, 10, 0)), null);
  const note = orderSessionNote(vnTime(MONDAY, 12, 0));
  assert.ok(note!.includes('nghỉ trưa'), note!);
  const atc = orderSessionNote(vnTime(MONDAY, 14, 35));
  assert.ok(atc!.includes('ATC'), atc!);
  assert.ok(atc!.includes('KHÔNG sửa/hủy'), 'ATC phải nhắc cấm sửa hủy');
});

// ── Toán size vị thế ────────────────────────────────

test('positionSize: toán chuẩn — rủi ro 10tr, cắt lỗ 1500đ/cổ → tròn xuống lô 100', () => {
  const s = positionSize({ entry: 25500, stop: 24000, riskBudget: 10_000_000 });
  assert.equal(s.riskPerShare, 1500);
  assert.equal(s.rawShares, 6666);
  assert.equal(s.shares, 6600, 'tròn XUỐNG lô 100 — tròn lên là vượt ngân sách');
  assert.equal(s.capital, 6600 * 25500);
  assert.equal(s.actualRisk, 6600 * 1500);
  assert.ok(s.actualRisk <= 10_000_000);
  assert.ok(s.notes.some((n) => n.includes('tròn xuống lô')));
  assert.ok(s.disclaimer.includes('không phải khuyến nghị'));
});

test('positionSize: target cho reward/risk, input sai thì InputError', () => {
  const s = positionSize({ entry: 25000, stop: 24000, riskBudget: 5_000_000, target: 28000 });
  assert.equal(s.rewardRiskRatio, 3, 'lời 3000 / rủi ro 1000 = 3R');
  assert.throws(() => positionSize({ entry: 24000, stop: 25000, riskBudget: 1_000_000 }), SizeInputError, 'entry dưới stop là phi lý chiều mua');
  assert.throws(() => positionSize({ entry: 25000, stop: 25000, riskBudget: 1_000_000 }), SizeInputError);
  assert.throws(() => positionSize({ entry: 25000, stop: 24000, riskBudget: 0 }), SizeInputError);
  assert.throws(() => positionSize({ entry: 25000, stop: 24000, riskBudget: 1_000_000, target: 24000 }), SizeInputError, 'target phải trên entry');
});

test('positionSize: dưới một lô thì cảnh báo lô lẻ', () => {
  const s = positionSize({ entry: 25500, stop: 25000, riskBudget: 30_000 });
  assert.ok(s.rawShares < 100, 'chỉ đủ 60 cổ');
  assert.equal(s.shares, 0);
  assert.ok(s.notes.some((n) => n.includes('lô lẻ')), s.notes.join(' | '));
});

test('positionSize: stop sát dưới 1% thì nhắc nhiễu quét stop', () => {
  const s = positionSize({ entry: 25500, stop: 25350, riskBudget: 10_000_000 });
  assert.ok(s.riskPctOfEntry < 1, `${s.riskPctOfEntry}%`);
  assert.ok(s.notes.some((n) => n.includes('quá sát')), s.notes.join(' | '));
});

test('positionSize: stop rất xa thì nhắc kiểm tra luận điểm', () => {
  const s = positionSize({ entry: 25000, stop: 20000, riskBudget: 10_000_000 });
  assert.ok(s.notes.some((n) => n.includes('rất xa')), s.notes.join(' | '));
});

// ── Bước giá theo sàn ───────────────────────────────

test('tickStep: HOSE theo 3 vùng giá, HNX/UPCOM 100đ phẳng', () => {
  assert.equal(tickStep('HOSE', 9500), 10);
  assert.equal(tickStep('HOSE', 25000), 50);
  assert.equal(tickStep('HOSE', 60000), 100);
  assert.equal(tickStep('HOSE', 9999), 10, 'dưới 10.000 vẫn bước 10');
  assert.equal(tickStep('HOSE', 10000), 50);
  assert.equal(tickStep('HOSE', 49950), 50);
  assert.equal(tickStep('HOSE', 50000), 100);
  assert.equal(tickStep('HNX', 5000), 100);
  assert.equal(tickStep('UPCOM', 99000), 100);
});

test('tickViolation: HPG (HOSE) giá lẻ bước 50 thì lỗi kèm giá gợi ý', () => {
  // HPG trong danh mục nhúng là HOSE — giá 25.530 không chia hết 50 → vi phạm chắc chắn
  const v = tickViolation('HPG', 25530);
  assert.ok(v !== null, 'HPG 25.530 phải vi phạm bước 50đ');
  assert.ok(v!.includes('bước giá 50'), v!);
  assert.ok(v!.includes('25.500'), v!);
  assert.ok(v!.includes('Không gửi lệnh'), v!);
  assert.equal(tickViolation('HPG', 25500), null, '25.500 chia hết 50 — hợp lệ');
  assert.equal(tickViolation('HPG', 9110), null, 'dưới 10k: bước 10, 9110 chia hết 10');
  assert.notEqual(tickViolation('HPG', 9103), null, 'dưới 10k: 9103 lẻ bước 10');
  assert.equal(tickViolation('MÃKHÔNGCÓ', 12345), null, 'mã lạ không kiểm — DNSE kiểm cuối');
});

test('chứng quyền: nhận diện bằng hình thức mã, bước giá 10đ phẳng', () => {
  assert.ok(isCoveredWarrant('CHPG2501'));
  assert.ok(isCoveredWarrant('CVNM2512'));
  assert.ok(!isCoveredWarrant('HPG'), 'cổ phiếu thường không phải CW');
  assert.ok(!isCoveredWarrant('FUEVFVND'), 'ETF không phải CW');
  assert.ok(!isCoveredWarrant('C4G1222'), 'mã có số xen giữa không phải CW');
  // CW không có trong danh mục nhúng nhưng vẫn kiểm được bước giá 10đ phẳng
  const v = tickViolation('CHPG2501', 1555);
  assert.ok(v !== null, '1555 lẻ bước 10đ');
  assert.ok(v!.includes('chứng quyền'), v!);
  assert.equal(tickViolation('CHPG2501', 1550), null, '1550 chẵn 10đ — hợp lệ');
  // CW giá cao vẫn bước 10đ, không theo vùng 50/100 của cổ phiếu HOSE
  assert.equal(tickViolation('CHPG2501', 52150), null, 'CW giá cao vẫn 10đ: 52150 chẵn 10');
  assert.notEqual(tickViolation('CHPG2501', 52155), null, '52155 lẻ bước 10 dù giá > 50k');
});

test('orderTypeViolation: UPCOM chỉ nhận LO', () => {
  // A32 trong danh mục nhúng là UPCOM
  const v = orderTypeViolation('A32', 'market', 100);
  assert.ok(v !== null, 'A32 market phải bị chặn');
  assert.ok(v!.includes('UPCOM'), v!);
  assert.ok(v!.includes('LO'), v!);
  assert.equal(orderTypeViolation('A32', 'limit', 100), null, 'A32 limit thì qua');
  assert.equal(orderTypeViolation('A32', 'ato', 100) !== null, true, 'A32 ato cũng chặn');
});

test('orderTypeViolation: lô lẻ chỉ khớp LO, lô chẵn không hạn chế', () => {
  // HPG là HOSE
  const v = orderTypeViolation('HPG', 'market', 150);
  assert.ok(v !== null, 'HPG 150cp market phải bị chặn');
  assert.ok(v!.includes('lô lẻ') || v!.includes('lô 100'), v!);
  assert.equal(orderTypeViolation('HPG', 'limit', 150), null, 'lô lẻ với LO thì qua');
  assert.equal(orderTypeViolation('HPG', 'market', 100), null, 'lô chẵn market qua');
  assert.equal(orderTypeViolation('HPG', 'atc', 200), null, 'lô chẵn atc qua');
  assert.equal(orderTypeViolation('MÃKHÔNGCÓ', 'market', 100), null, 'mã lạ lô chẵn thì qua');
  assert.notEqual(orderTypeViolation('MÃKHÔNGCÓ', 'market', 50), null, 'mã lạ vẫn chặn lô lẻ market (quy tắc chung)');
});

// ── Resample tuần ───────────────────────────────────

test('resampleWeekly: gom theo tuần lịch thứ hai, OHLC đúng', () => {
  // Tuần 1: thứ hai 05/01 → thứ sáu 09/01; tuần 2: thứ hai 12/01
  const dated = [
    { date: '20260105', bar: bar(100, 105, 99, 102, 100) },
    { date: '20260106', bar: bar(102, 108, 101, 106, 200) },
    { date: '20260107', bar: bar(106, 107, 98, 99, 300) },
    { date: '20260112', bar: bar(99, 110, 99, 109, 400) },
  ];
  const w = resampleWeekly(dated);
  assert.equal(w.length, 2);
  assert.deepEqual(w[0], { open: 100, high: 108, low: 98, close: 99, volume: 600 }, 'tuần 1: open đầu tuần, close cuối tuần, high/low trộn, volume cộng');
  assert.deepEqual(w[1], { open: 99, high: 110, low: 99, close: 109, volume: 400 });
});

// ── Tích hợp analyzeStock ───────────────────────────

/** Chart giả dạng StockChartResult từ chuỗi bars + ngày tăng dần */
function chartOf(bars: Bar[], startDate = '20250102') {
  const rows = bars.map((b, i) => {
    const d = new Date(Date.UTC(Number(startDate.slice(0, 4)), Number(startDate.slice(4, 6)) - 1, Number(startDate.slice(6, 8)) + i));
    return {
      date: d.toISOString().slice(0, 10).replace(/-/g, ''),
      open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, amount: null,
    };
  }).reverse(); // rows mới nhất trước theo contract
  return { code: 'HPG', period: 'day' as const, unit: null, rows, truncated: false };
}

test('analyzeStock trả đủ các trường mới: patterns, weeklyTrend, history, session', () => {
  const bars = waveSeries(250);
  const a = analyzeStock('HPG', chartOf(bars), null);
  assert.ok(a);
  assert.ok(Array.isArray(a!.patterns), 'patterns là mảng (có thể rỗng)');
  assert.ok(['tăng', 'giảm', 'chuyển pha', 'không rõ'].includes(a!.weeklyTrend.state), a!.weeklyTrend.state);
  assert.ok(typeof a!.weeklyTrend.detail === 'string' && a!.weeklyTrend.detail.length > 0);
  assert.ok(a!.history !== null, 'chuỗi 250 nến phải có backtest-lite');
  assert.ok(a!.history!.horizons.length === 3);
  assert.ok(a!.session.phase, 'có ngữ cảnh phiên');
  assert.ok(typeof a!.session.isContinuous === 'boolean');
});

test('analyzeStock: khối ngoại được cộng vào điểm khi có dữ liệu', () => {
  const bars = waveSeries(100);
  const without = analyzeStock('HPG', chartOf(bars), null, null)!;
  const withBuy = analyzeStock('HPG', chartOf(bars), null, { netQty: 500_000 })!;
  const foreignComp = withBuy.components.find((cp) => cp.key === 'foreign');
  assert.ok(foreignComp, 'có component khối ngoại khi truyền netQty');
  assert.ok(foreignComp!.points > 0, 'mua ròng → điểm dương');
  assert.ok(!without.components.some((cp) => cp.key === 'foreign'), 'không truyền thì không component ngoại');
  assert.notEqual(withBuy.score, without.score, 'điểm tổng đổi khi có dòng ngoại');
});

// ── Cờ lô lẻ trong danh mục ─────────────────────────

test('scanPortfolio: vị thế lô lẻ bị cờ, lô chẵn thì không', () => {
  const mk = (qty: number) => ({
    holdings: [{
      code: 'HPG', name: 'Hòa Phát', qty, sellableQty: qty, profitRate: 5, evalAmount: qty * 25000,
      avgPrice: 24000, currentPrice: 25000, profit: qty * 1000,
    }],
    totals: {
      estimatedAssets: qty * 25000, profitRate: 5, totalBuy: qty * 24000, totalEval: qty * 25000,
      totalProfit: qty * 1000, cash: null, purchasingPower: null, note: null,
    },
  }) as never;
  const odd = scanPortfolio(mk(150), new Map());
  assert.ok(odd.positions[0].flags.some((f) => f.includes('lô lẻ')), odd.positions[0].flags.join(' | '));
  assert.ok(odd.positions[0].flags.find((f) => f.includes('lô lẻ'))!.includes('50cp'), 'phần lẻ là 50');
  const even = scanPortfolio(mk(200), new Map());
  assert.ok(!even.positions[0].flags.some((f) => f.includes('lô lẻ')), 'lô chẵn không cờ lô lẻ');
});

// ── Thanh khoản theo tỷ đồng ─────────────────────────

/** Bars với close+volume kiểm soát được: giá trị khớp/phiên = close × volume */
function liquidBars(count: number, close: number, volume: number): Bar[] {
  return Array.from({ length: count }, (_, i) => ({ open: close, high: close * 1.01, low: close * 0.99, close, volume }));
}

test('thanh khoản cực thấp (<1 tỷ/phiên): cờ cảnh báo khó thoát vị thế', () => {
  // close 25000đ × volume 20.000 cp = 0,5 tỷ/phiên
  const a = analyzeStock('ABC', chartOf(liquidBars(150, 25000, 20_000)), null)!;
  assert.equal(a.liquidity.avgDailyValue20Billion, 0.5);
  assert.ok(a.riskFlags.some((f) => f.includes('THANH KHOẢN CỰC THẤP')), JSON.stringify(a.riskFlags));
});

test('thanh khoản thấp (1-5 tỷ/phiên): cờ trượt giá, không phải cờ cực thấp', () => {
  // 25000đ × 100.000 cp = 2,5 tỷ/phiên
  const a = analyzeStock('ABC', chartOf(liquidBars(150, 25000, 100_000)), null)!;
  assert.equal(a.liquidity.avgDailyValue20Billion, 2.5);
  assert.ok(a.riskFlags.some((f) => f.includes('thanh khoản thấp')));
  assert.ok(!a.riskFlags.some((f) => f.includes('CỰC THẤP')));
});

test('thanh khoản tốt (>5 tỷ/phiên): không cờ nào', () => {
  // 25000đ × 1.000.000 cp = 25 tỷ/phiên — bluechip nhỏ
  const a = analyzeStock('ABC', chartOf(liquidBars(150, 25000, 1_000_000)), null)!;
  assert.equal(a.liquidity.avgDailyValue20Billion, 25);
  assert.ok(!a.riskFlags.some((f) => f.toLowerCase().includes('thanh khoản')));
});

test('volume zero/null toàn chuỗi: avgDailyValue null, không crash không cờ', () => {
  const bars = liquidBars(150, 25000, 0);
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  assert.equal(a.liquidity.avgDailyValue20Billion, null);
  assert.ok(!a.riskFlags.some((f) => f.toLowerCase().includes('thanh khoản')));
});

// ── Breakout/breakdown 20 phiên ──────────────────────

/** Chuỗi đi ngang quanh base rồi phiên cuối đóng ở closeEnd, volume cuối volEnd */
function breakoutBars(count: number, base: number, closeEnd: number, volEnd: number, baseVol = 1000): Bar[] {
  const bars: Bar[] = Array.from({ length: count - 1 }, (_, i) => ({
    open: base, high: base * 1.01, low: base * 0.99, close: base, volume: baseVol,
  }));
  bars.push({ open: base, high: Math.max(base, closeEnd) * 1.005, low: Math.min(base, closeEnd) * 0.995, close: closeEnd, volume: volEnd });
  return bars;
}

test('breakout vượt đỉnh 20 phiên kèm khối lượng: điểm dương mạnh +10', () => {
  // base 100, đỉnh 20 phiên trước = 101; phiên cuối đóng 103 với vol gấp 3 lần
  const bars = breakoutBars(60, 100, 103, 3000);
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const bo = a.components.find((c) => c.key === 'breakout')!;
  assert.equal(bo.points, 10, `điểm breakout ${bo.points}`);
  assert.match(bo.detail, /vượt đỉnh 20 phiên/);
  assert.match(bo.detail, /xác nhận/);
});

test('breakout cạn khối lượng: điểm giảm còn +4 và cảnh báo bull trap', () => {
  // volume cuối bằng nửa trung bình
  const bars = breakoutBars(60, 100, 103, 400);
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const bo = a.components.find((c) => c.key === 'breakout')!;
  assert.equal(bo.points, 4, `điểm ${bo.points}`);
  assert.match(bo.detail, /bull trap/);
});

test('không vượt đỉnh (chỉ sát): breakout 0 điểm — phân biệt với vị trí giá', () => {
  // đóng đúng bằng đỉnh cũ 101 — không phải vượt
  const bars = breakoutBars(60, 100, 100.5, 3000);
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const bo = a.components.find((c) => c.key === 'breakout')!;
  assert.equal(bo.points, 0);
  assert.match(bo.detail, /trong biên/);
});

test('breakdown xuyên đáy kèm khối lượng bán tháo: -10', () => {
  const bars = breakoutBars(60, 100, 97, 3000);
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const bo = a.components.find((c) => c.key === 'breakout')!;
  assert.equal(bo.points, -10);
  assert.match(bo.detail, /xuyên đáy 20 phiên/);
  assert.match(bo.detail, /xác nhận/);
});

test('breakdown không khối lượng: -6, dạng trôi nền', () => {
  const bars = breakoutBars(60, 100, 97, 900);
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const bo = a.components.find((c) => c.key === 'breakout')!;
  assert.equal(bo.points, -6);
  assert.match(bo.detail, /trôi nền/);
});

test('phiên cuối tự nó không được tính vào đỉnh 20 phiên (breakout thật là vượt đỉnh TRƯỚC đó)', () => {
  // chuỗi giảm dần: đỉnh xa xưa cao nhưng 20 phiên gần thấp — close cuối chỉ cần vượt đỉnh 20 phiên GẦN
  const bars: Bar[] = Array.from({ length: 60 }, (_, i) => {
    const base = i < 30 ? 200 : 100; // 30 phiên đầu ở 200, 30 phiên sau ở 100
    return { open: base, high: base * 1.01, low: base * 0.99, close: base, volume: 1000 };
  });
  // phiên cuối vượt 101 nhưng còn xa 200: vẫn là breakout của đỉnh 20 phiên gần
  bars[59] = { open: 100, high: 103, low: 99, close: 102, volume: 2000 };
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const bo = a.components.find((c) => c.key === 'breakout')!;
  assert.ok(bo.points >= 6, `đỉnh 20 phiên gần là 101 chứ không phải 202: ${bo.detail}`);
});

test('chuỗi 21-24 nến: breakout không chấm (thiếu nền 25 nến)', () => {
  const bars = breakoutBars(22, 100, 103, 3000);
  const a = analyzeStock('ABC', chartOf(bars), null);
  // analyzeStock cần >= 20 nến — 22 nến vẫn phân tích được nhưng breakout phải neutral
  if (a) {
    const bo = a.components.find((c) => c.key === 'breakout')!;
    assert.equal(bo.points, 0);
    assert.match(bo.detail, /ngắn/);
  }
});

// ── Phân kỳ RSI ──────────────────────────────────────

test('phân kỳ RSI âm: đỉnh sau cao hơn nhưng RSI thấp hơn → riskFlags cảnh báo đảo chiều', () => {
  // rally mạnh tới đỉnh ~99.4 (phiên 20), điều chỉnh, leo chậm lên 100.8 ở cuối
  const up1 = Array.from({ length: 20 }, (_, i) => 88 + i * 0.6);
  const down = Array.from({ length: 8 }, (_, i) => 99.4 - i * 0.5);
  const up2 = Array.from({ length: 17 }, (_, i) => 96 + i * 0.3);
  const closes = [...up1, ...down, ...up2];
  const bars = closes.map((close) => ({ open: close, high: close * 1.005, low: close * 0.995, close, volume: 1000 }));
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const flag = a.riskFlags.find((f) => f.includes('phân kỳ RSI âm'));
  assert.ok(flag, `phải có cờ phân kỳ âm, flags: ${a.riskFlags.join(' | ')}`);
  assert.match(flag, /đà tăng cạn lực/);
});

test('phân kỳ RSI dương: đáy sau thấp hơn nhưng RSI cao hơn → dataNotes (không phải cờ rủi ro)', () => {
  const dn1 = Array.from({ length: 20 }, (_, i) => 100 - i * 0.8);
  const bounce = Array.from({ length: 8 }, (_, i) => 84.8 + i * 0.5);
  const dn2 = Array.from({ length: 17 }, (_, i) => 88.3 - i * 0.25);
  const closes = [...dn1, ...bounce, ...dn2];
  const bars = closes.map((close) => ({ open: close, high: close * 1.005, low: close * 0.995, close, volume: 1000 }));
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  const note = a.dataNotes.find((n2) => n2.includes('phân kỳ RSI dương'));
  assert.ok(note, `phải có note phân kỳ dương, notes: ${a.dataNotes.join(' | ')}`);
  assert.match(note, /lực bán cạn kiệt/);
  assert.equal(a.riskFlags.filter((f) => f.includes('phân kỳ RSI dương')).length, 0, 'tín hiệu tích cực không nằm trong cờ rủi ro');
});

test('tăng đều một mạch không có phân kỳ — không nhiễu', () => {
  const closes = Array.from({ length: 60 }, (_, i) => 90 + i * 0.5);
  const bars = closes.map((close) => ({ open: close, high: close * 1.005, low: close * 0.995, close, volume: 1000 }));
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  assert.equal(a.riskFlags.filter((f) => f.includes('phân kỳ RSI')).length, 0);
  assert.equal(a.dataNotes.filter((n) => n.includes('phân kỳ RSI')).length, 0);
});

test('chuỗi ngắn dưới 45 nến: không đo phân kỳ — không crash', () => {
  const closes = Array.from({ length: 30 }, (_, i) => 90 + i * 0.3);
  const bars = closes.map((close) => ({ open: close, high: close * 1.005, low: close * 0.995, close, volume: 1000 }));
  const a = analyzeStock('ABC', chartOf(bars), null);
  assert.ok(a, 'vẫn phân tích được');
  assert.equal(a!.riskFlags.filter((f) => f.includes('phân kỳ RSI')).length, 0);
});

// ── levels: hỗ trợ/kháng cự/ATR cho sizing ───────────

test('levels: support/resistance/atr14 hiện diện trong phân tích — sizing có mốc tham chiếu', () => {
  // chuỗi dao động 90-110 đều đặn: hỗ trợ quanh đáy, kháng cự quanh đỉnh
  const closes = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 5) * 8);
  const bars = closes.map((close) => ({ open: close, high: close + 3, low: close - 3, close, volume: 1000 }));
  const a = analyzeStock('ABC', chartOf(bars), null)!;
  assert.ok(a.levels, 'có levels');
  assert.ok(a.levels.support !== null && a.levels.support > 0, 'support có giá trị');
  assert.ok(a.levels.resistance !== null && a.levels.resistance > 0, 'resistance có giá trị');
  assert.ok(a.levels.support! < a.levels.resistance!, 'support phải dưới resistance');
  assert.ok(a.levels.atr14 !== null && a.levels.atr14! > 0, 'ATR14 theo đồng');
  assert.ok(a.levels.atr14Pct !== null && a.levels.atr14Pct! > 0, 'ATR14 theo %');
  // ATR với biên high-low 6đ quanh close thì phải cỡ vài đồng
  assert.ok(a.levels.atr14! >= 3 && a.levels.atr14! <= 12, `ATR hợp lý cho biên lắc này: ${a.levels.atr14}`);
});

test('levels: ATR cao hơn khi mã lắc mạnh — so được biến động giữa các mã', () => {
  const calm = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 5) * 2);
  const wild = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 5) * 15);
  const mk = (cs: number[]) => cs.map((close) => ({ open: close, high: close + 1, low: close - 1, close, volume: 1000 }));
  const aCalm = analyzeStock('CALM', chartOf(mk(calm)), null)!;
  const aWild = analyzeStock('WILD', chartOf(mk(wild)), null)!;
  assert.ok(aWild.levels.atr14Pct! > aCalm.levels.atr14Pct!, `mã lắc mạnh ATR% phải cao hơn: ${aWild.levels.atr14Pct} vs ${aCalm.levels.atr14Pct}`);
});

// ── Phân kỳ khối lượng-giá đa phiên ──────────────────

/** Chuỗi 60 nến: base phẳng 40 nến rồi 20 nến cuối theo kịch bản giá/volume riêng */
function volPriceBars(pricePath: number[], volPath: number[], baseVol = 10000): Bar[] {
  const head: Bar[] = Array.from({ length: 40 }, () => ({ open: 100, high: 101, low: 99, close: 100, volume: baseVol }));
  const tail = pricePath.map((close, i) => ({ open: close * 0.998, high: close * 1.004, low: close * 0.994, close, volume: volPath[i] }));
  return [...head, ...tail];
}

test('giá tăng 10 phiên mà khối lượng suy giảm mạnh: cờ phân kỳ tham gia + trừ điểm volume', () => {
  // 20 nến cuối: giá leo 100 → 106 (10 phiên gần tăng ~4%), volume 10 phiên đầu đoạn 20000, 5 cuối chỉ 8000
  const pricePath = Array.from({ length: 20 }, (_, i) => 100 + i * 0.35);
  const volPath = [...Array.from({ length: 15 }, () => 20000), ...Array.from({ length: 5 }, () => 8000)];
  const a = analyzeStock('ABC', chartOf(volPriceBars(pricePath, volPath)), null)!;
  const flag = a.riskFlags.find((f) => f.includes('thiếu lực tham gia'));
  assert.ok(flag, `phải có cờ phân kỳ tham gia: ${a.riskFlags.join(' | ')}`);
  const vol = a.components.find((c) => c.key === 'volume')!;
  assert.ok(vol.points < 0, `volume phải bị trừ điểm: ${vol.points}`);
});

test('giá giảm mà khối lượng cạn: note lực bán yếu — không phải cờ rủi ro', () => {
  const pricePath = Array.from({ length: 20 }, (_, i) => 106 - i * 0.35);
  const volPath = [...Array.from({ length: 15 }, () => 20000), ...Array.from({ length: 5 }, () => 8000)];
  const a = analyzeStock('ABC', chartOf(volPriceBars(pricePath, volPath)), null)!;
  const note = a.dataNotes.find((n) => n.includes('lực bán yếu'));
  assert.ok(note, `phải có note: ${a.dataNotes.join(' | ')}`);
  assert.equal(a.riskFlags.filter((f) => f.includes('lực bán yếu')).length, 0);
});

test('giá tăng kèm khối lượng mở rộng: note đà tăng có dòng tiền thật', () => {
  const pricePath = Array.from({ length: 20 }, (_, i) => 100 + i * 0.35);
  // 5 phiên cuối volume gấp đôi 5 phiên trước
  const volPath = [...Array.from({ length: 10 }, () => 10000), ...Array.from({ length: 5 }, () => 10000), ...Array.from({ length: 5 }, () => 25000)];
  const a = analyzeStock('ABC', chartOf(volPriceBars(pricePath, volPath)), null)!;
  const note = a.dataNotes.find((n) => n.includes('dòng tiền thật'));
  assert.ok(note, `phải có note xác nhận: ${a.dataNotes.join(' | ')}`);
});

test('giá đi ngang: không phân kỳ khối lượng-giá nào bắn ra', () => {
  const pricePath = Array.from({ length: 20 }, () => 100);
  const volPath = [...Array.from({ length: 15 }, () => 20000), ...Array.from({ length: 5 }, () => 8000)];
  const a = analyzeStock('ABC', chartOf(volPriceBars(pricePath, volPath)), null)!;
  assert.equal(a.riskFlags.filter((f) => f.includes('thiếu lực tham gia')).length, 0);
  assert.equal(a.dataNotes.filter((n) => n.includes('lực bán yếu') || n.includes('dòng tiền thật')).length, 0);
});

// ── Portfolio scan: điểm theo tỷ trọng + so thị trường ──

function scanFixture() {
  const strongBars = Array.from({ length: 120 }, (_, i) => 100 + i * 0.4)
    .map((close) => ({ open: close, high: close * 1.01, low: close * 0.99, close, volume: 5000 }));
  const weakBars = Array.from({ length: 120 }, (_, i) => 150 - i * 0.4)
    .map((close) => ({ open: close, high: close * 1.01, low: close * 0.99, close, volume: 5000 }));
  return { strongBars, weakBars };
}

test('weightedScore: điểm danh mục theo tỷ trọng — tiền ở mã mạnh thì điểm dương', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  const { strongBars, weakBars } = scanFixture();
  const strongA = analyzeStock('STRONG', chartOf(strongBars), null)!;
  const weakA = analyzeStock('WEAK', chartOf(weakBars), null)!;
  // 90% tiền ở mã mạnh, 10% mã yếu
  const balance = {
    totals: { purchase: 100, evaluation: 100, profit: 0, profitRate: 0, estimatedAssets: 110 , debt: null, cash: null },
    holdings: [
      { code: 'STRONG', name: 'X', qty: 9, sellableQty: 9, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount: 90, profit: 0, profitRate: 0 },
      { code: 'WEAK', name: 'Y', qty: 1, sellableQty: 1, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount: 10, profit: 0, profitRate: 0 },
    ],
    warnings: [], truncated: false,
  };
  const scan = scanPortfolio(balance as never, new Map([['STRONG', strongA], ['WEAK', weakA]]));
  assert.ok(scan.weightedScore !== null, 'có điểm danh mục');
  // kỳ vọng gần điểm mã mạnh vì 90% tỷ trọng
  const expected = (strongA.score * 90 + weakA.score * 10) / 100;
  assert.ok(Math.abs(scan.weightedScore! - Math.round(expected)) <= 1, `weighted ${scan.weightedScore} vs kỳ vọng ${Math.round(expected)}`);
});

test('weightedScore null khi không mã nào chấm được', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  const balance = {
    totals: { purchase: 100, evaluation: 100, profit: 0, profitRate: 0, estimatedAssets: 110 , debt: null, cash: null },
    holdings: [{ code: 'ONLY', name: 'X', qty: 100, sellableQty: 100, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount: 100, profit: 0, profitRate: 0 }],
    warnings: [], truncated: false,
  };
  const scan = scanPortfolio(balance as never, new Map([['ONLY', null]]));
  assert.equal(scan.weightedScore, null);
});

test('marketComparison: đếm vị thế yếu hơn VNINDEX, cờ danh mục bị bỏ lại', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  // dựng analysis giả có relativeToIndex verdict — chỉ cần trường scan đọc
  const mkAnalysis = (verdict: string) => ({ relativeToIndex: { verdict }, riskFlags: [], score: 0, label: 'trung tính' }) as never;
  const balance = {
    totals: { purchase: 100, evaluation: 100, profit: 0, profitRate: 0, estimatedAssets: 110 , debt: null, cash: null },
    holdings: [
      { code: 'A', name: 'a', qty: 100, sellableQty: 100, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount: 40, profit: 0, profitRate: 0 },
      { code: 'B', name: 'b', qty: 100, sellableQty: 100, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount: 35, profit: 0, profitRate: 0 },
      { code: 'C', name: 'c', qty: 100, sellableQty: 100, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount: 25, profit: 0, profitRate: 0 },
    ],
    warnings: [], truncated: false,
  };
  const scan = scanPortfolio(balance as never, new Map([
    ['A', mkAnalysis('yếu hơn thị trường')],
    ['B', mkAnalysis('yếu hơn thị trường')],
    ['C', mkAnalysis('mạnh hơn thị trường')],
  ]));
  assert.equal(scan.marketComparison.weaker, 2);
  assert.equal(scan.marketComparison.stronger, 1);
  const flag = scan.portfolioFlags.find((f) => f.includes('bị bỏ lại'));
  assert.ok(flag, `2/3 yếu hơn thị trường phải thành cờ: ${scan.portfolioFlags.join(' | ')}`);
  assert.match(flag, /2\/3 vị thế/);
});

function marginFixture(debt: number | null, cash: number | null, evalAmount: number) {
  return {
    totals: { purchase: evalAmount, evaluation: evalAmount, profit: 0, profitRate: 0, estimatedAssets: (cash ?? 0) + evalAmount, debt, cash },
    holdings: [{ code: 'A', name: 'a', qty: 100, sellableQty: 100, awaitingQty: 0, avgPrice: 1, breakEvenPrice: 1, price: 1, evalAmount, profit: 0, profitRate: 0 }],
    warnings: [], truncated: false,
  };
}

test('marginHealth: không vay margin (debt 0/null) thì null — đa số tài khoản', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  assert.equal(scanPortfolio(marginFixture(null, 50_000_000, 100_000_000) as never, new Map()).marginHealth, null);
  assert.equal(scanPortfolio(marginFixture(0, 50_000_000, 100_000_000) as never, new Map()).marginHealth, null);
});

test('marginHealth: tỷ lệ an toàn thì riskLevel bình thường, không cờ cảnh báo', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  // tài sản 150tr (50 tiền + 100 cổ), nợ 30tr → equity ratio (150-30)/150 = 80%
  const scan = scanPortfolio(marginFixture(30_000_000, 50_000_000, 100_000_000) as never, new Map());
  assert.equal(scan.marginHealth!.estimatedEquityRatioPct, 80);
  assert.equal(scan.marginHealth!.riskLevel, 'bình thường');
  assert.ok(!scan.portfolioFlags.some((f) => f.includes('CALL MARGIN')), 'không cờ khi an toàn');
  assert.match(scan.marginHealth!.note, /ước tính THÔ/);
});

test('marginHealth: sát ngưỡng 40% thì cờ SÁT CALL MARGIN khẩn — force sell không theo ý user', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  // tài sản 100tr (10 + 90), nợ 58tr → ratio (100-58)/100 = 42% < 45%
  const scan = scanPortfolio(marginFixture(58_000_000, 10_000_000, 90_000_000) as never, new Map());
  assert.equal(scan.marginHealth!.estimatedEquityRatioPct, 42);
  assert.equal(scan.marginHealth!.riskLevel, 'SÁT CALL MARGIN');
  const flag = scan.portfolioFlags.find((f) => f.includes('SÁT ngưỡng call margin'));
  assert.ok(flag, `phải có cờ khẩn: ${scan.portfolioFlags.join(' | ')}`);
  assert.match(flag!, /force sell/);
});

test('marginHealth: vùng đệm 45-55% thì theo dõi — một phiên giảm mạnh là nguy hiểm', async () => {
  const { scanPortfolio } = await import('../src/analyze/index.ts');
  // tài sản 100tr, nợ 50tr → 50% — vùng theo dõi
  const scan = scanPortfolio(marginFixture(50_000_000, 20_000_000, 80_000_000) as never, new Map());
  assert.equal(scan.marginHealth!.estimatedEquityRatioPct, 50);
  assert.equal(scan.marginHealth!.riskLevel, 'theo dõi');
  assert.ok(scan.portfolioFlags.some((f) => f.includes('còn đệm trước call margin')), 'cờ theo dõi nhẹ');
});

// ── Beta + tương quan vs VNINDEX ─────────────────────

/** Chuỗi đóng cửa theo seed biên độ ngày biến thiên — deterministic không random */
function seriesFromMoves(start: number, moves: number[]): { date: string; close: number }[] {
  const out: { date: string; close: number }[] = [];
  let price = start;
  for (let i = 0; i <= moves.length; i++) {
    const day = i + 1;
    out.push({ date: `20250${Math.floor((day - 1) / 28) + 1}${String(((day - 1) % 28) + 1).padStart(2, '0')}`, close: price });
    if (i < moves.length) price = price * (1 + moves[i] / 100);
  }
  return out;
}

test('beta ~2 khi mã biên độ gấp đôi chỉ số cùng hướng mỗi ngày', async () => {
  const { relativeStrength } = await import('../src/analyze/relative.ts');
  // 40 phiên: chỉ số biên độ +1/-0.8/+1.2... còn mã gấp đôi
  const indexMoves = Array.from({ length: 39 }, (_, i) => [1, -0.8, 1.2, -0.5, 0.7][i % 5]);
  const stockMoves = indexMoves.map((m) => m * 2);
  const index = seriesFromMoves(1200, indexMoves);
  const stock = seriesFromMoves(100, stockMoves);
  const r = relativeStrength(stock, index);
  assert.ok(r.beta60 !== null, 'phải tính được beta');
  assert.ok(Math.abs(r.beta60! - 2) < 0.15, `beta phải xấp xỉ 2: ${r.beta60}`);
  assert.ok(r.correlation60! > 0.95, `cùng hướng mỗi ngày thì tương quan gần 1: ${r.correlation60}`);
  const note = r.notes.find((n) => n.includes('dao động mạnh hơn thị trường'));
  assert.ok(note, 'beta cao phải có giải thích');
});

test('beta âm khi mã đi ngược chỉ số', async () => {
  const { relativeStrength } = await import('../src/analyze/relative.ts');
  const indexMoves = Array.from({ length: 39 }, (_, i) => [1, -0.8, 1.2, -0.5, 0.7][i % 5]);
  const stockMoves = indexMoves.map((m) => -m * 0.8);
  const index = seriesFromMoves(1200, indexMoves);
  const stock = seriesFromMoves(100, stockMoves);
  const r = relativeStrength(stock, index);
  assert.ok(r.beta60 !== null && r.beta60 < 0, `beta âm: ${r.beta60}`);
  assert.ok(r.notes.some((n) => n.includes('NGƯỢC thị trường')), 'beta âm có cảnh báo riêng');
});

test('beta null khi chuỗi khớp ngày quá ngắn', async () => {
  const { relativeStrength } = await import('../src/analyze/relative.ts');
  const moves = Array.from({ length: 10 }, (_, i) => [1, -0.8][i % 2]);
  const r = relativeStrength(seriesFromMoves(100, moves), seriesFromMoves(1200, moves));
  assert.equal(r.beta60, null);
});

test('chuỗi tuyến tính (variance returns = 0): beta null không crash', async () => {
  const { relativeStrength } = await import('../src/analyze/relative.ts');
  // tăng đều tuyệt đối mỗi ngày → returns gần như hằng số → variance ~0
  const steady = Array.from({ length: 45 }, (_, i) => ({ date: `202501${String(i + 1).padStart(2, '0')}`, close: 100 + i * 2 }));
  const steadyIdx = steady.map((d) => ({ date: d.date, close: d.close * 12 }));
  const r = relativeStrength(steady, steadyIdx);
  // không crash; beta null hoặc có giá trị nhưng correlation NaN không bao giờ xuất hiện
  assert.ok(r.beta60 === null || Number.isFinite(r.beta60), 'không NaN');
  assert.ok(r.correlation60 === null || Number.isFinite(r.correlation60), 'không NaN');
});
