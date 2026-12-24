#!/usr/bin/env node
/**
 * Script kiểm tra relay sau khi deploy — chạy trên VM. Key/token chỉ qua biến môi trường, không in ra màn hình.
 *
 *   (
 *   read -rsp 'GW_TOKEN: ' GW_TOKEN; echo; export GW_TOKEN
 *   read -rsp 'DNSE_API_KEY: ' DNSE_API_KEY; echo; export DNSE_API_KEY
 *   read -rsp 'DNSE_API_SECRET: ' DNSE_API_SECRET; echo; export DNSE_API_SECRET
 *   node scripts/smoke.mjs                 # chỉ đọc: me, giá, analyze — KHÔNG đặt lệnh
 *   )
 *
 * Chạy cả cụm ngoặc: key không nằm lại trong shell (pm2 có thể ghi process list vào file).
 * Combined key của user dùng thử: Bearer <access token>.<base64url api key>.<base64url api secret>[.<tiểu khoản>]
 * — script tự base64url hóa api key/secret từ biến môi trường.
 */

const BASE = (process.env.GW_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
const CODE = process.env.CODE ?? 'HPG';

const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const headers = {
  authorization: `Bearer ${process.env.GW_TOKEN ?? ''}.${b64url(process.env.DNSE_API_KEY ?? '')}.${b64url(process.env.DNSE_API_SECRET ?? '')}`,
  'content-type': 'application/json',
};

let failed = false;

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  const mark = res.ok ? 'OK  ' : 'FAIL';
  if (!res.ok) failed = true;
  // Chỉ in trạng thái và các trường vô hại — không bao giờ in key/token/bí mật
  console.log(`${mark} ${method} ${path} → ${res.status}`);
  return { status: res.status, json };
}

const checks = [
  ['GET', '/api/me'],
  ['GET', `/api/stocks/${CODE}`],
  ['GET', `/api/analyze/stocks/${CODE}`],
  ['GET', '/api/analyze/market'],
  ['GET', '/api/balance'],
  ['GET', '/api/loans'],
  ['GET', '/api/rights'],
  ['GET', '/api/orders/stop'],
  ['GET', '/api/otp'],
];

for (const [method, path] of checks) {
  const r = await call(method, path);
  if (path === '/api/me' && r.status === 200) {
    console.log(`     user: ${r.json.name}, accounts: ${(r.json.accounts ?? []).length}, features.analyze: ${r.json.features?.analyze}`);
  }
  if (path.includes('/analyze/stocks') && r.status === 200) {
    const intra = r.json.intraday ? `intraday ${r.json.intraday.date}` : 'không intraday';
    const rel = r.json.relativeToIndex ? r.json.relativeToIndex.verdict : 'không RS';
    const liq = r.json.liquidity?.avgDailyValue20Billion;
    console.log(`     score: ${r.json.score} (${r.json.label}), bars: ${r.json.barCount}, riskFlags: ${r.json.riskFlags.length}, ${intra}, RS: ${rel}, thanh khoản: ${liq ?? '?'} tỷ/phiên, phiên: ${r.json.session?.phase}`);
  }
  if (path === '/api/balance' && r.status === 200) {
    console.log(`     holdings: ${(r.json.holdings ?? []).length} mã, evaluation: ${r.json.totals?.evaluation ?? '?'}`);
  }
  if (path === '/api/loans' && r.status === 200) {
    console.log(`     khoản vay: ${(r.json.loans ?? []).length}, warnings: ${(r.json.warnings ?? []).length}, dư nợ: ${r.json.totalRemainPrincipal ?? 0}`);
  }
  if (path === '/api/analyze/market' && r.status === 200) {
    console.log(`     regime: ${r.json.regime} — ${r.json.regimeDetail}`);
  }
  if (path === '/api/orders/stop' && r.status === 200) {
    const orders = r.json.orders ?? [];
    console.log(`     lệnh STOP: ${orders.length} (chờ kích hoạt: ${orders.filter((o) => o.statusWord === 'open').length})`);
  }
  if (path === '/api/otp' && r.status === 200) {
    console.log(`     trading token: ${r.json.valid ? 'còn hạn tới ' + r.json.expiresAt : 'chưa có (giao dịch cần otp-verify)'}`);
  }
}

console.log(failed ? '\nCÓ BƯỚC FAIL — xem docs/deploy.md mục kiểm tra sau deploy.' : '\nTất cả bước đọc đều OK. Không lệnh nào được gửi.');
process.exit(failed ? 1 : 0);
