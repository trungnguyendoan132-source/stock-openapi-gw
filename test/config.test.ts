import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { serverBrokers } from '../src/server-brokers.ts';

const REQUIRED = { PUBLIC_ORIGIN: 'https://gw.example.com', SERVER_IP: '203.0.113.10' };

test('mặc định: chỉ localhost, địa chỉ DNSE chính thức', () => {
  const c = loadConfig(REQUIRED);
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 8787);
  assert.equal(c.dnse.rest, 'https://openapi.dnse.com.vn');
  assert.equal(c.dnse.version, '2026-07-23');
});

test('email admin tách và trim', () => {
  const c = loadConfig({ ...REQUIRED, ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', ACCESS_AUD: 'a', ADMIN_EMAILS: ' a@x.com , b@y.com ,' });
  assert.deepEqual(c.access, { teamDomain: 't.cloudflareaccess.com', aud: 'a', adminEmails: ['a@x.com', 'b@y.com'] });
});

test('thiếu public origin hoặc server IP thì không khởi động', () => {
  assert.throws(() => loadConfig({ SERVER_IP: '1.2.3.4' }), /PUBLIC_ORIGIN/);
  assert.throws(() => loadConfig({ PUBLIC_ORIGIN: 'https://x' }), /SERVER_IP/);
});

test('mail: chưa cấu hình trừ khi đủ cả ba EMAIL_*; ngân sách mặc định', () => {
  const c = loadConfig(REQUIRED);
  assert.equal(c.email, null);
  assert.equal(c.operatorContact, null);
  assert.deepEqual(c.mailBudget, { confirm: 50, recover: 20, admin: 30, monthly: 2700 });
  const part = { EMAIL_ACCOUNT_ID: 'acc', EMAIL_API_TOKEN: 'tok', EMAIL_FROM: 'no-reply@example.com' };
  for (const missing of Object.keys(part)) {
    const env: Record<string, string> = { ...part };
    delete env[missing];
    assert.equal(loadConfig({ ...REQUIRED, ...env }).email, null, missing);
  }
  assert.equal(loadConfig({ ...REQUIRED, ...part, EMAIL_FROM: '  ' }).email, null);
  assert.deepEqual(loadConfig({ ...REQUIRED, ...part }).email, { accountId: 'acc', apiToken: 'tok', from: 'no-reply@example.com' });
});

test('ngân sách mail và liên hệ operator từ biến môi trường', () => {
  const c = loadConfig({ ...REQUIRED, MAIL_DAILY_CONFIRM: '5', MAIL_DAILY_RECOVER: ' 6 ', MAIL_DAILY_ADMIN: '7', MAIL_MONTHLY: '100', OPERATOR_CONTACT: ' op@example.com ' });
  assert.deepEqual(c.mailBudget, { confirm: 5, recover: 6, admin: 7, monthly: 100 });
  assert.equal(c.operatorContact, 'op@example.com');
  assert.throws(() => loadConfig({ ...REQUIRED, MAIL_MONTHLY: 'many' }), /MAIL_MONTHLY/);
  assert.throws(() => loadConfig({ ...REQUIRED, MAIL_DAILY_ADMIN: '-1' }), /MAIL_DAILY_ADMIN/);
});

test('turnstile null trừ khi đủ hai khóa', () => {
  assert.equal(loadConfig(REQUIRED).turnstile, null);
  assert.equal(loadConfig({ ...REQUIRED, TURNSTILE_SITE_KEY: 's' }).turnstile, null);
  assert.equal(loadConfig({ ...REQUIRED, TURNSTILE_SECRET_KEY: 'k' }).turnstile, null);
  assert.equal(loadConfig({ ...REQUIRED, TURNSTILE_SITE_KEY: ' ', TURNSTILE_SECRET_KEY: 'k' }).turnstile, null);
  assert.deepEqual(loadConfig({ ...REQUIRED, TURNSTILE_SITE_KEY: ' site ', TURNSTILE_SECRET_KEY: 'k' }).turnstile, { siteKey: 'site', secretKey: 'k' });
});

test('không có cài đặt nào giữ key DNSE trên server', () => {
  const c = loadConfig({ ...REQUIRED, DNSE_API_KEY: 'x', DNSE_API_SECRET: 'y' });
  assert.ok(!JSON.stringify(c).includes('"x"'));
  assert.ok(!JSON.stringify(c).includes('"y"'));
});

test('địa chỉ DNSE không mã hóa thì không khởi động: api key/secret/chữ ký không được đi không mã hóa', () => {
  for (const v of ['http://openapi.dnse.com.vn', ' http://dnse.example.com/ ', 'openapi.dnse.com.vn', 'ftp://dnse.example.com']) {
    assert.throws(() => loadConfig({ ...REQUIRED, DNSE_REST: v }), /DNSE_REST/, v);
  }
  assert.equal(loadConfig({ ...REQUIRED, DNSE_REST: ' https://dnse.example.com/// ' }).dnse.rest, 'https://dnse.example.com');
  assert.equal(loadConfig({ ...REQUIRED, DNSE_REST: '  ' }).dnse.rest, 'https://openapi.dnse.com.vn');
});

test('DNSE_API_VERSION từ biến môi trường', () => {
  assert.equal(loadConfig({ ...REQUIRED, DNSE_API_VERSION: ' 2026-09-15 ' }).dnse.version, '2026-09-15');
});

// ── broker mà src/server.ts đăng ký (serverBrokers) ──

test('server đăng ký đúng một broker DNSE', () => {
  const brokers = serverBrokers(loadConfig(REQUIRED));
  assert.deepEqual(Object.keys(brokers), ['dnse']);
  assert.equal(brokers.dnse?.name, 'DNSE');
  assert.deepEqual(brokers.dnse?.modes, ['real']);
});
