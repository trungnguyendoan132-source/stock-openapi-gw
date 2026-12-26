/**
 * Skill phân tích đa lớp cho AI agent (Agent Skills SKILL.md) — phục vụ công khai ở GET /skill.
 * Nguồn duy nhất: skills/stock-money-hunter/SKILL.md trong repo (cùng thư mục gốc với src/ và dist/).
 */
import { readFileSync } from 'node:fs';

let cached: string | null = null;

export function skillText(): string {
  if (cached === null) {
    cached = readFileSync(new URL('../skills/stock-money-hunter/SKILL.md', import.meta.url), 'utf8');
  }
  return cached;
}
