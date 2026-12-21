/**
 * Tra cứu danh mục niêm yết nhúng sẵn. Tìm kiếm mã cổ phiếu Việt Nam không cần gọi thêm API ngoài:
 * nhanh, không tốn rate limit DNSE và không phụ thuộc key của user.
 */

import { LISTING_ROWS } from './listing-data.ts';

export interface ListedRow {
  code: string;
  name: string;
  exchange: string;
}

const ROWS: ListedRow[] = LISTING_ROWS.map(([code, name, exchange]) => ({ code, name, exchange }));
const BY_CODE = new Map<string, ListedRow>(ROWS.map((r) => [r.code, r]));

/** Tra một mã chính xác (đã uppercase). Không có thì undefined */
export function searchListing(code: string): ListedRow | undefined {
  return BY_CODE.get(code);
}

/** Toàn bộ danh mục (mảng dùng chung chỉ-đọc theo quy ước — không ai ghi vào) */
export function allListings(): readonly ListedRow[] {
  return ROWS;
}
