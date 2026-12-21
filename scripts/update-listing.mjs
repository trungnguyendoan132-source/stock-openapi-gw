#!/usr/bin/env node
/**
 * Cập nhật danh mục mã niêm yết nhúng (src/brokers/dnse/listing-data.ts) từ VNDirect finfo public API.
 * Chạy: node scripts/update-listing.mjs
 *
 * API phân trang: GET /v4/stocks?q=type:STOCK~status:LISTED&size=200&page=N — lặp tới hết.
 * Mỗi mã: [mã, tên ngắn, sàn]. File sinh lại hoàn toàn — diff trong git cho thấy mã mới/đã hủy niêm yết.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'brokers', 'dnse', 'listing-data.ts');
const BASE = 'https://finfo-api.vndirect.com.vn/v4/stocks';
const SIZE = 200;

async function fetchPage(page) {
  const url = `${BASE}?q=${encodeURIComponent('type:STOCK~status:LISTED')}&size=${SIZE}&page=${page}&sort=code`;
  const r = await fetch(url, { headers: { 'user-agent': 'stock-openapi-gw update-listing' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} tải trang ${page}`);
  const d = await r.json();
  return Array.isArray(d?.data) ? d.data : [];
}

const rows = [];
const seen = new Set();
for (let page = 1; ; page++) {
  const data = await fetchPage(page);
  for (const r of data) {
    const code = String(r.code ?? '').trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const floor = ['HOSE', 'HNX', 'UPCOM'].includes(r.floor) ? r.floor : String(r.floor ?? '');
    if (!floor) continue;
    const name = String(r.shortName || r.companyName || code).trim() || code;
    rows.push([code, name, floor]);
  }
  console.error(`trang ${page}: ${data.length} mã (tổng ${rows.length})`);
  if (data.length < SIZE) break;
}

rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
if (rows.length < 1000) throw new Error(`Chỉ tải được ${rows.length} mã — bất thường, không ghi file (kiểm tra API/đường truyền)`);

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const today = new Date().toISOString().slice(0, 10);
const body = rows.map(([c, n, f]) => `  ['${c}','${esc(n)}','${f}'],`).join('\n');
const ts = `/**
 * Danh mục mã niêm yết HOSE/HNX/UPCOM nhúng sẵn trong repo (snapshot ${today}, nguồn: VNDirect finfo public API).
 * Dùng cho tìm kiếm mã offline, không cần gọi API ngoài. Cập nhật lại bằng scripts/update-listing.mjs khi cần.
 * Mỗi dòng: [mã, tên ngắn, sàn]
 */
export const LISTING_ROWS: readonly (readonly [string, string, string])[] = [
${body}
];
`;
writeFileSync(OUT, ts, 'utf8');
console.log(`đã ghi ${rows.length} mã vào ${OUT}`);
