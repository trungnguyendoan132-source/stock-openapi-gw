/**
 * Mã chứng khoán → tên mã. Relay không có key riêng nên không tự tra cứu thêm được —
 * học tên từ response đi ngang (giá, danh mục, tìm mã) của user. Tra tên ưu tiên:
 * bản đồ đã học → danh mục niêm yết nhúng sẵn (brokers/dnse/listing.ts — mọi mã VN đều có sẵn tên).
 * Dùng khi: ghi tên vào nhật ký lệnh, màn hình quản trị hiển thị.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { searchListing } from './brokers/dnse/listing.ts';

/** Mã TTCK Việt Nam: chữ hoa/số 3~10 ký tự, có ít nhất một chữ cái (HPG, VNM, FUEVFVND…). Mã lệnh thuần số bị loại */
const CODE = /^(?=.*[A-Z])[A-Z0-9]{3,10}$/;
const NAME_MAX = 80;
/** Độ sâu đào vào response (giá là 1, danh mục holdings là 3) */
const DEPTH = 5;

export class StockNames {
  private readonly file: string | undefined;
  private readonly names = new Map<string, string>();

  /** Không có file thì chỉ giữ trong bộ nhớ */
  constructor(file?: string) {
    this.file = file;
    if (!file || !existsSync(file)) return;
    try {
      const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return;
      for (const [code, name] of Object.entries(data)) this.take(code, name);
    } catch {
      // File không đọc được: bắt đầu rỗng rồi học lại
    }
  }

  /** Tên của mã: bản đồ học được trước, không có thì danh mục niêm yết nhúng */
  get(code: string): string | undefined {
    return this.names.get(code) ?? searchListing(code)?.name;
  }

  /** Học các cặp {code, name} trong response và trả nguyên giá trị nhận vào. Chỉ ghi file khi học được cái mới */
  learnFrom<T>(value: T): T {
    if (this.walk(value, DEPTH)) this.save();
    return value;
  }

  private walk(v: unknown, depth: number): boolean {
    if (v === null || typeof v !== 'object' || depth < 0) return false;
    let changed = false;
    if (Array.isArray(v)) {
      for (const x of v) changed = this.walk(x, depth - 1) || changed;
      return changed;
    }
    const o = v as Record<string, unknown>;
    changed = this.take(o.code, o.name);
    // DNSE hay dùng symbol/shortName thay code/name
    if (!changed) changed = this.take(o.symbol, o.name ?? o.shortName);
    for (const x of Object.values(o)) changed = this.walk(x, depth - 1) || changed;
    return changed;
  }

  /** Mã hợp lệ và tên dùng được thì nhận, có thay đổi thì true. Không ghi đè tên danh mục đã có sẵn bằng chính nó */
  private take(code: unknown, name: unknown): boolean {
    if (typeof code !== 'string' || typeof name !== 'string' || !CODE.test(code)) return false;
    const n = name.trim();
    if (!n || n.length > NAME_MAX || this.names.get(code) === n) return false;
    this.names.set(code, n);
    return true;
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.names)), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Tên mã chỉ để hiển thị. Không ghi được thì response tra cứu/lệnh vẫn ra bình thường (bộ nhớ vẫn còn)
    }
  }
}
