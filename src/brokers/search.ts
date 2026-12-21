/**
 * Quy tắc khớp tìm kiếm mã chứng khoán. Danh mục do tầng broker cung cấp (DNSE: danh mục nhúng), đây chỉ lọc/xếp.
 */

const SEARCH_LIMIT = 20;

/**
 * Khớp một phần tên (không phân biệt hoa thường) hoặc trùng mã. Kết quả trùng mã/tên chính xác xếp trước
 * (còn lại giữ thứ tự danh mục), tối đa 20. Nhiều hơn thì truncated. Không thay đổi items đầu vào.
 */
export function matchStocks<T extends { code: string; name: string }>(items: readonly T[], q: string): { query: string; items: T[]; truncated: boolean } {
  const lower = q.toLowerCase();
  const exact = (s: T) => s.code === q.toUpperCase() || s.name.toLowerCase() === lower;
  const hits = items.filter((s) => exact(s) || s.name.toLowerCase().includes(lower));
  hits.sort((a, b) => Number(exact(b)) - Number(exact(a)));
  return { query: q, items: hits.slice(0, SEARCH_LIMIT), truncated: hits.length > SEARCH_LIMIT };
}
