/**
 * Skill phân tích đa lớp "Thợ săn tiền" (Agent Skills SKILL.md):
 * - File skills/stock-money-hunter/SKILL.md đúng chuẩn frontmatter + name ↔ thư mục.
 * - Nội dung dạy phân tích đa lớp hội tụ L0–L5 (mục tiêu tiền, rủi ro thấp, biên lợi nhuận/R:R cao),
 *   Money Score + veto, mẫu trình bày, runbook, mẫu lệnh.
 * - Relay phục vụ công khai ở GET /skill; guide trỏ agent tới đó trước khi phân tích.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { guideText } from '../src/guide.ts';
import { skillText } from '../src/skill.ts';
import { dnseOnly, fakeDnseDeps, FakeDnse } from './helpers.ts';

const FILE = new URL('../skills/stock-money-hunter/SKILL.md', import.meta.url);
const raw = readFileSync(FILE, 'utf8');

function appSetup() {
  const dir = mkdtempSync(join(tmpdir(), 'kb-skill-'));
  const store = new Store(join(dir, 'users.json'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(new FakeDnse())), orderLog: new OrderLog(join(dir, 'orders.jsonl')),
    admin: { verify: async () => null }, site: { publicOrigin: 'https://gw.test', serverIp: '127.0.0.1' },
  });
  return { app };
}

test('SKILL.md đúng chuẩn Agent Skills: frontmatter, name ↔ thư mục, description đủ trigger', () => {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, 'có frontmatter ---...--- ở đầu file');
  const fm = m![1];
  const name = fm.match(/^name:\s*(\S+)$/m)?.[1];
  assert.equal(name, 'stock-money-hunter', 'name phải khớp tên thư mục skills/stock-money-hunter');
  assert.match(name!, /^[a-z0-9-]+$/, 'name chỉ chữ thường/số/gạch ngang');
  const desc = fm.match(/^description:\s*(.+)$/m)?.[1] ?? '';
  assert.ok(desc.length > 80 && desc.length < 1024, `description ${desc.length} ký tự — phải đủ trigger, dưới 1024`);
  for (const w of ['cổ phiếu', 'phân tích', 'rủi ro thấp', 'biên lợi nhuận']) {
    assert.ok(desc.toLowerCase().includes(w), `description có từ khóa "${w}"`);
  }
  assert.ok(raw.includes('stock_openapi_gw.py'), 'skill dùng client chuẩn của relay');
});

test('SKILL.md dạy phân tích đa lớp hội tụ L0–L5 + Money Score + veto + mẫu trình bày', () => {
  for (const layer of ['L0', 'L1', 'L2', 'L3', 'L4', 'L5']) {
    assert.ok(raw.includes(layer), `có lớp ${layer}`);
  }
  for (const must of [
    'hội tụ', 'Money Score', 'veto', 'NO TRADE', 'rewardRiskRatio', 'alreadyMet',
    'liquidityTy', 'priceVsPocPct', 'relativeToIndex', 'weeklyTrend', 'volumePaceRatio',
    'riskFlags', 'winRate', 'actualRisk', 'stop-limit', 'orders-stop', 'preview',
  ]) {
    assert.ok(raw.includes(must), `skill nhắc "${must}"`);
  }
  // châm ngôn mục tiêu tiền/rủi ro thấp/biên lợi nhuận cao
  assert.match(raw, /Mục tiêu số 1 là TIỀN/);
  assert.match(raw, /rủi ro thấp/i);
  assert.match(raw, /biên lợi nhuận/i);
  // luật an toàn kế thừa từ guide
  assert.match(raw, /xem trước[\s\S]{0,80}confirm/i);
  assert.match(raw, /không phải khuyến nghị|không phải xác suất tương lai/);
});

test('relay phục vụ skill công khai ở GET /skill, cùng nội dung file', async () => {
  assert.equal(skillText(), raw, 'skillText đọc đúng file trong repo');
  const { app } = appSetup();
  const r = await app.request('/skill');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/plain.*utf-8/i);
  assert.equal(await r.text(), raw);
});

test('guide trỏ agent đọc skill ở /skill trước khi phân tích/săn lệnh', () => {
  const text = guideText('https://gw.test');
  assert.ok(text.includes('https://gw.test/skill'), 'guide trỏ tới GET /skill');
  assert.match(text, /Money Hunter/);
  assert.match(text, /L0–L5|L0-L5/);
  assert.match(text, /NO TRADE/);
});
