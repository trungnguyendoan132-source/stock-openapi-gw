/**
 * Hợp đồng guide agent-facing: đủ lệnh/endpoint của TTCK Việt Nam, quy tắc an toàn lệnh thật,
 * OTP trading token, bí mật không lộ, không còn di sản Hàn (mock, reservation, điều kiện…).
 * Test nội dung README/docs vận hành nằm ở docs.test.ts (viết cùng bộ tài liệu).
 */
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { FEATURE_COMMANDS, guideText } from '../src/guide.ts';
import { FEATURES, type Feature } from '../src/brokers/features.ts';

const text = guideText('https://gw.test');
const rules = text.split('## AI phải tuân thủ')[1]?.split('\n## ')[0] ?? '';

test('mọi tính năng trong bảng features đều xuất hiện trong guide với lệnh tương ứng', () => {
  for (const f of Object.keys(FEATURES) as Feature[]) {
    assert.ok(text.includes(f), `guide nhắc tính năng ${f}`);
    for (const cmd of FEATURE_COMMANDS[f]) {
      assert.ok(text.includes(cmd.split(' ')[0]), `guide có lệnh ${cmd}`);
    }
  }
});

test('guide có đủ section luật AI, chuẩn bị, sử dụng, tham chiếu', () => {
  for (const section of ['## AI phải tuân thủ', '## 1. Chuẩn bị ban đầu', 'stock_openapi_gw.py', '/api/me']) {
    assert.ok(text.includes(section), section);
  }
});

test('bộ lệnh TTCK VN đầy đủ trong guide', () => {
  for (const cmd of ['buy', 'sell', 'cancel', 'modify', 'orders', 'fills', 'order-status', 'available',
    'balance', 'cash', 'history', 'stock', 'chart', 'orderbook', 'search', 'profile', 'investors', 'index',
    'otp-status', 'otp-email', 'otp-verify', 'otp-smart']) {
    assert.ok(text.includes(cmd), `lệnh ${cmd}`);
  }
});

test('quy tắc TTCK Việt Nam: lô 100, giá đồng nguyên, ATO/ATC, lệnh thật không mô phỏng', () => {
  assert.match(text, /Lô chẵn TTCK Việt Nam là 100/);
  assert.match(text, /đồng nguyên/);
  assert.match(text, /ATO/);
  assert.match(text, /ATC/);
  assert.match(text, /LỆNH THẬT/);
  assert.doesNotMatch(text, /chế độ mô phỏng cho user|mock trading/i);
});

test('OTP: trading token 8 giờ, agent hỏi mã OTP của user, không tự ý xin OTP', () => {
  assert.match(text, /trading token/i);
  assert.match(text, /8 giờ/);
  assert.match(text, /otp-verify/);
});

test('an toàn lệnh: xem trước → duyệt → --confirm; không gửi lại khi không rõ; chống trùng', () => {
  assert.match(text, /--confirm/);
  assert.match(text, /TUYỆT ĐỐI không gửi lại/);
  assert.match(text, /xem trước/);
});

test('bí mật: combined key một giá trị, không dán vào chat, không in ra, xử lý khi lộ', () => {
  assert.match(text, /combined key/);
  assert.match(text, /Không được bảo người dùng dán combined key/);
  assert.match(text, /STOCK_OPENAPI_GW_CREDENTIAL/);
  assert.match(text, /lịch sử hội thoại/, 'lộ key vào chat thì nằm trong lịch sử');
});

test('không còn di sản broker Hàn trong guide', () => {
  for (const dead of ['kiwoom', 'toss', '예약', '조건검색', '모의투자', 'reservation', 'condition-search', '영웅문']) {
    assert.ok(!text.toLowerCase().includes(dead.toLowerCase()), `không còn ${dead}`);
  }
  // không ký tự Hàn nào
  assert.doesNotMatch(text, /[가-힯]/);
});

test('fill.status đủ các trạng thái kể cả replaced của cancel-replace', () => {
  for (const s of ['filled', 'partial', 'open', 'notFound', 'rejected', 'canceled', 'replaced', 'unknown']) {
    assert.ok(text.includes(`"${s}"`), s);
  }
  assert.match(text, /cancel-replace|HỦY-THAY/i, 'giải thích cơ chế sửa lệnh của DNSE');
});

test('guide nhắc trường error cho lệnh bị từ chối — lý do reject chảy tới agent', () => {
  assert.match(text, /trường error là mã lỗi sàn\/DNSE/);
  assert.match(text, /"error" khi bị từ chối/);
  assert.doesNotMatch(text, /fill\.reason|reason có lý do/);
  const client = readFileSync(new URL('../src/client-script.ts', import.meta.url), 'utf8');
  assert.match(client, /fill\.error có mã lỗi/);
  assert.doesNotMatch(client, /fill\.reason/);
});

test('guide + client mô tả lệnh STOP có điều kiện (stopPrice/conditionOperator/durationDateTime)', () => {
  for (const k of ['stopPrice', 'conditionOperator', 'durationDateTime', 'stop-limit', 'alreadyMet', 'category=stop']) {
    assert.ok(text.includes(k), `guide nhắc ${k}`);
  }
  const client = readFileSync(new URL('../src/client-script.ts', import.meta.url), 'utf8');
  for (const opt of ['--stop-price', '--condition', '--gtd']) {
    assert.ok(client.includes(opt), `client có tùy chọn ${opt}`);
  }
});

test('luật số lượng và kiểu lệnh: hỏi trước khi xem trước, không đoán', () => {
  assert.match(rules, /không nói số lượng thì bắt buộc hỏi/);
  assert.match(rules, /không nêu loại lệnh[\s\S]{0,100}bắt buộc hỏi/);
  assert.match(rules, /Không được đoán số lượng/);
  assert.match(rules, /không được mặc định thị giá/i);
});

// ── Guide khớp thực tế: schema analyze không trôi ────

test('schema analyze/stocks trong guide khớp key thật của analyzeStock — chống trôi tài liệu', async () => {
  const { analyzeStock } = await import('../src/analyze/index.ts');
  // fixture nến tối thiểu hợp lệ
  const rows = Array.from({ length: 150 }, (_, i) => ({
    date: `2025${String(Math.floor(i / 28) + 1).padStart(2, '0')}${String((i % 28) + 1).padStart(2, '0')}`,
    open: 100 + i * 0.1, high: 101 + i * 0.1, low: 99 + i * 0.1, close: 100 + i * 0.1, volume: 1000, amount: null,
  })).reverse();
  const a = analyzeStock('HPG', { code: 'HPG', period: 'day', unit: null, rows, truncated: false }, null);
  assert.ok(a, 'fixture phải phân tích được');
  const actual = new Set(Object.keys(a!));
  // bóc danh sách key trong guide: dòng analyze/stocks, phần trong {…}
  const line = text.split('\n').find((l) => l.includes('/api/analyze/stocks/{mã}'));
  assert.ok(line, 'guide có dòng analyze/stocks');
  const docMatch = line!.match(/\{"([^}]+)\}/);
  assert.ok(docMatch, 'dòng có schema dạng {…}');
  const documented = new Set(
    docMatch![1].split(',').map((k) => k.trim().replace(/"/g, '')).filter((k) => /^[a-zA-Z]+$/.test(k)),
  );
  // mọi key guide hứa phải có thật
  for (const k of documented) {
    assert.ok(actual.has(k), `guide hứa "${k}" nhưng analyzeStock không trả — trôi tài liệu`);
  }
  // mọi key quan trọng của output phải được guide nhắc (cho phép vài key nội bộ phụ)
  const undocumented = [...actual].filter((k) => !documented.has(k));
  assert.deepEqual(undocumented, [], `analyzeStock trả ${undocumented.join(', ')} nhưng guide không nhắc — cập nhật guide`);
});

test('schema analyze/market trong guide khớp key thật của analyzeMarket', async () => {
  const { analyzeMarket } = await import('../src/analyze/index.ts');
  const rows = Array.from({ length: 150 }, (_, i) => ({
    date: `2025${String(Math.floor(i / 28) + 1).padStart(2, '0')}${String((i % 28) + 1).padStart(2, '0')}`,
    open: 1200 + i, high: 1205 + i, low: 1195 + i, close: 1200 + i, volume: 100000, amount: null,
  })).reverse();
  const m = analyzeMarket(null, { code: 'VNINDEX', name: 'VN-Index', period: 'day', unit: null, rows, truncated: false });
  const actual = new Set(Object.keys(m));
  const line = text.split('\n').find((l) => l.includes('/api/analyze/market'));
  assert.ok(line);
  const docMatch = line!.match(/\{"([^}]+)\}/);
  assert.ok(docMatch);
  const documented = new Set(
    docMatch![1].split(',').map((k) => k.trim().replace(/"/g, '')).filter((k) => /^[a-zA-Z]+$/.test(k)),
  );
  for (const k of documented) {
    assert.ok(actual.has(k), `guide hứa "${k}" nhưng analyzeMarket không trả`);
  }
  const undocumented = [...actual].filter((k) => !documented.has(k));
  assert.deepEqual(undocumented, [], `analyzeMarket trả ${undocumented.join(', ')} nhưng guide không nhắc`);
});

// ── Drift tests tổng quát cho mọi endpoint có schema trong guide ────

/** Bóc top-level keys của schema {"a", "b", "c": {...}} trong một dòng guide — đếm ngoặc để bỏ qua nội dung lồng */
function topLevelKeysOf(schemaLine: string): string[] | null {
  const start = schemaLine.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let end = -1;
  for (let i = start; i < schemaLine.length; i++) {
    if (schemaLine[i] === '{') depth++;
    if (schemaLine[i] === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end < 0) return null;
  const inner = schemaLine.slice(start + 1, end);
  // tách top-level theo dấu phẩy ở depth 0
  const parts: string[] = [];
  let cur = '';
  let d = 0;
  for (const ch of inner) {
    if (ch === '{' || ch === '[') d++;
    if (ch === '}' || ch === ']') d--;
    if (ch === ',' && d === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts
    .map((part) => (part.match(/"([a-zA-Z]+)"/) ?? [])[1] ?? null)
    .filter((k): k is string => k !== null);
}

/** So top-level keys guide hứa với keys thật của object — cả hai chiều đều phải khớp */
function assertSchemaMatches(routeFragment: string, actualKeys: string[], label: string) {
  const line = text.split(String.fromCharCode(10)).find((l) => l.includes(routeFragment));
  assert.ok(line, `guide có dòng ${routeFragment}`);
  const documented = new Set(topLevelKeysOf(line!) ?? []);
  assert.ok(documented.size > 0, `dòng ${routeFragment} có schema {…} bóc được`);
  const actual = new Set(actualKeys);
  for (const k of documented) {
    assert.ok(actual.has(k), `guide hứa "${k}" nhưng ${label} không trả — trôi tài liệu`);
  }
  const undocumented = [...actual].filter((k) => !documented.has(k));
  assert.deepEqual(undocumented, [], `${label} trả ${undocumented.join(', ')} nhưng guide không nhắc — cập nhật guide`);
}

test('schema /api/loans trong guide khớp LoansResult thật', async () => {
  // keys từ interface LoansResult (results.ts) — đọc trực tiếp nguồn để không phụ thuộc runtime broker
  const src = readFileSync(new URL('../src/brokers/results.ts', import.meta.url), 'utf8');
  const seg = src.split('export interface LoansResult {')[1].split('}')[0];
  const keys = [...seg.matchAll(/^\s{2}([a-zA-Z]+)[?:]/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 4, `bóc được keys: ${keys}`);
  assertSchemaMatches('/api/loans', keys, 'LoansResult');
});

test('schema /api/rights trong guide khớp CorporateActionsResult thật', async () => {
  const src = readFileSync(new URL('../src/brokers/results.ts', import.meta.url), 'utf8');
  const seg = src.split('export interface CorporateActionsResult {')[1].split('}')[0];
  const keys = [...seg.matchAll(/^\s{2}([a-zA-Z]+)[?:]/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 3, `bóc được keys: ${keys}`);
  assertSchemaMatches('/api/rights', keys, 'CorporateActionsResult');
});

/** keys top-level của một interface flat trong nguồn TS — cắt tới ngoặc đóng đầu tiên ở cột 0 */
function interfaceKeys(src: string, name: string): string[] {
  const body = src.split(`export interface ${name} {`)[1];
  assert.ok(body, `có interface ${name}`);
  const seg = body.split('\n}')[0];
  return [...seg.matchAll(/^\s{2}([a-zA-Z]+)[?:]/gm)].map((m) => m[1]);
}

test('schema /api/analyze/portfolio trong guide khớp PortfolioScan thật', async () => {
  const src = readFileSync(new URL('../src/analyze/index.ts', import.meta.url), 'utf8');
  const keys = interfaceKeys(src, 'PortfolioScan');
  assert.ok(keys.length >= 5, `bóc được keys: ${keys}`);
  assertSchemaMatches('/api/analyze/portfolio', keys, 'PortfolioScan');
});

test('schema /api/analyze/size trong guide khớp PositionSize thật', async () => {
  const src = readFileSync(new URL('../src/analyze/sizing.ts', import.meta.url), 'utf8');
  const keys = interfaceKeys(src, 'PositionSize');
  assert.ok(keys.length >= 8, `bóc được keys: ${keys}`);
  assertSchemaMatches('/api/analyze/size', keys, 'PositionSize');
});

test('schema /api/orders/stop trong guide khớp StopOrderListResult thật', async () => {
  const src = readFileSync(new URL('../src/brokers/results.ts', import.meta.url), 'utf8');
  const keys = interfaceKeys(src, 'StopOrderListResult');
  assert.ok(keys.length >= 2, `bóc được keys: ${keys}`);
  assertSchemaMatches('/api/orders/stop', keys, 'StopOrderListResult');
});

test('mọi lệnh client dispatch được đều xuất hiện trong guide — chống trôi bảng lệnh', () => {
  const src = readFileSync(new URL('../src/client-script.ts', import.meta.url), 'utf8');
  // lệnh dispatch dạng cmd == "x" và cmd in ("buy","sell")
  const cmds = new Set<string>();
  for (const m of src.matchAll(/cmd == "([a-z][a-z0-9-]+)"/g)) cmds.add(m[1]);
  for (const m of src.matchAll(/cmd in \(([^)]+)\)/g)) {
    for (const q of m[1].matchAll(/"([a-z][a-z0-9-]+)"/g)) cmds.add(q[1]);
  }
  assert.ok(cmds.size >= 15, `bóc được ${cmds.size} lệnh — parser không rỗng`);
  const missing = [...cmds].filter((c) => !text.includes(`stock_openapi_gw.py ${c}`)).sort();
  assert.deepEqual(missing, [], `client có nhưng guide không nhắc: ${missing.join(', ')} — agent sẽ không biết lệnh tồn tại`);
});
