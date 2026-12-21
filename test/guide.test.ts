/**
 * Hợp đồng guide agent-facing: đủ lệnh/endpoint của TTCK Việt Nam, quy tắc an toàn lệnh thật,
 * OTP trading token, bí mật không lộ, không còn di sản Hàn (mock, reservation, điều kiện…).
 * Test nội dung README/docs vận hành nằm ở docs.test.ts (viết cùng bộ tài liệu).
 */
import { test } from 'node:test';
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
  assert.match(text, /Đừng bảo user dán combined key/);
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

test('luật số lượng và kiểu lệnh: hỏi trước khi xem trước, không đoán', () => {
  assert.match(rules, /không nói số lượng thì bắt buộc hỏi/);
  assert.match(rules, /không nói kiểu lệnh[\s\S]{0,100}bắt buộc hỏi/);
  assert.match(rules, /Đừng đoán số lượng/);
  assert.match(rules, /đừng mặc định thị giá/i);
});
