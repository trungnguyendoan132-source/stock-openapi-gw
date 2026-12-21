import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DNSE_NOTICE } from '../src/brokers/dnse/notice.ts';
import { AGE_TEXT, PRIVACY_CONSENT_TEXT } from '../src/notice.ts';

// Đổi văn bản thông báo trách nhiệm = mọi user phải đồng ý lại. Không sửa các giá trị này khi chưa có chấp thuận của người vận hành.
const DNSE_NOTICE_ITEMS_SHA256 = 'c92ba885afdfedb9306d0527b87147568db144f35ec6fba8f01493c831aa7bfe';

test('văn bản và phiên bản thông báo DNSE không đổi', () => {
  assert.equal(DNSE_NOTICE.version, '2026-12-21', 'phiên bản thông báo đổi: mọi user phải đồng ý lại; cần người vận hành chấp thuận');
  const hash = createHash('sha256').update(JSON.stringify(DNSE_NOTICE.items)).digest('hex');
  assert.equal(
    hash, DNSE_NOTICE_ITEMS_SHA256,
    'văn bản thông báo đổi: đổi thông báo bắt mọi user đồng ý lại và cần người vận hành chấp thuận',
  );
});

test('thời điểm đổi thông báo và văn bản đồng ý tuổi/privacy không đổi', () => {
  // 2026-12-21T00:00:00+07:00. Gia hạn 14 ngày tính từ thời điểm này
  assert.equal(DNSE_NOTICE.changedAt, 1797786000000, 'thời điểm đổi thông báo dịch chuyển: nó bắt đầu gia hạn 14 ngày; cần người vận hành chấp thuận');
  assert.equal(AGE_TEXT, 'Tôi từ 18 tuổi trở lên.', 'văn bản đồng ý tuổi đổi: cần người vận hành chấp thuận');
  assert.equal(
    PRIVACY_CONSENT_TEXT, 'Tôi đồng ý thu thập/sử dụng thông tin cá nhân và chuyển ra nước ngoài (Cloudflare, Hoa Kỳ).',
    'văn bản đồng ý privacy đổi: cần người vận hành chấp thuận',
  );
});
