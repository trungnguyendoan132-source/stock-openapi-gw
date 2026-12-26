/**
 * Hợp đồng tài liệu: README.md và docs/deploy.md phải đúng với sản phẩm hiện tại —
 * tiếng Việt, mono-broker DNSE, không di sản Hàn, tham chiếu file thật trong repo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const readme = readFileSync('README.md', 'utf8');
const deploy = readFileSync('docs/deploy.md', 'utf8');
const KOREAN = /[가-힯]/;

test('tài liệu không còn ký tự Hàn nào', () => {
  assert.ok(!KOREAN.test(readme), 'README còn tiếng Hàn');
  assert.ok(!KOREAN.test(deploy), 'deploy.md còn tiếng Hàn');
});

test('tài liệu không nhắc khái niệm broker Hàn đã xóa', () => {
  for (const dead of ['kiwoom', 'toss', 'Kiwoom', 'Toss', 'KIWOOM', 'TOSS', '모의', 'mock']) {
    assert.ok(!readme.includes(dead), `README còn nhắc "${dead}"`);
    assert.ok(!deploy.includes(dead), `deploy.md còn nhắc "${dead}"`);
  }
});

test('README nói đúng bản chất: TTCK Việt Nam, DNSE, không chế độ giả lập', () => {
  for (const s of ['DNSE', 'Việt Nam', 'lô', 'OTP', 'analyze', 'mô phỏng']) {
    assert.ok(readme.includes(s), `README thiếu "${s}"`);
  }
});

test('README cảnh báo lệnh thật và điểm số không phải khuyến nghị', () => {
  assert.ok(readme.includes('lệnh thật'), 'README cảnh báo lệnh thật');
  assert.ok(readme.includes('khuyến nghị'), 'README disclaimer analyze');
});

test('README hướng dẫn đúng luồng onboarding combined key', () => {
  for (const s of ['STOCK_OPENAPI_GW_CREDENTIAL', 'stock_openapi_gw.py', 'base64url']) {
    assert.ok(readme.includes(s), `README thiếu "${s}"`);
  }
});

test('mọi file README tham chiếu đều tồn tại trong repo', () => {
  for (const f of ['docs/deploy.md', 'scripts/smoke.mjs', 'pm2.config.example.cjs']) {
    assert.ok(existsSync(f), `${f} tồn tại`);
    assert.ok(readme.includes(f) || deploy.includes(f), `tài liệu nhắc ${f}`);
  }
});

test('deploy.md đủ các biến môi trường bắt buộc từ config thật', () => {
  for (const v of ['PUBLIC_ORIGIN', 'SERVER_IP', 'ADMIN_EMAILS', 'OPERATOR_CONTACT', 'TURNSTILE_SITE_KEY', 'EMAIL_API_TOKEN', 'DNSE_API_VERSION']) {
    assert.ok(deploy.includes(v), `deploy.md thiếu biến ${v}`);
  }
});

test('deploy.md có quy trình backup trước khi thay đổi và kiểm tra sau deploy', () => {
  assert.ok(deploy.includes('data.bak'), 'deploy.md có lệnh backup');
  assert.ok(deploy.includes('smoke.mjs'), 'deploy.md kiểm tra bằng smoke');
  assert.ok(deploy.includes('orders.jsonl'), 'deploy.md nhắc nhật ký lệnh');
});

test('package.json đã đổi tên sản phẩm VN', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(pkg.name, 'stock-openapi-gw');
  assert.ok(!KOREAN.test(pkg.description), 'description còn tiếng Hàn');
});

test('chuẩn văn phong tồn tại, được README tham chiếu', () => {
  assert.ok(existsSync('docs/style-guide.md'), 'docs/style-guide.md tồn tại');
  assert.ok(readme.includes('docs/style-guide.md'), 'README dẫn tới chuẩn văn phong');
  assert.match(readFileSync('docs/style-guide.md', 'utf8'), /thuật ngữ|văn phong/i);
});

test('văn phong công khai chuẩn: README/deploy không còn khẩu ngữ thân mật hay tiếng lóng', () => {
  for (const [name, text] of [['README', readme], ['deploy', deploy]] as const) {
    for (const bad of ['Đừng ', 'đừng ', 'cha nội', 'lởm', 'bịa', 'kèo ']) {
      assert.ok(!text.includes(bad), `${name} không dùng "${bad}"`);
    }
  }
});
