/**
 * HTML admin/mời (server render). Script chỉ có một script copy ở màn hình combined key, CSP chỉ cho phép hash của nó.
 * Relay chuyên biệt TTCK Việt Nam: múi giờ hiển thị UTC+7 (giờ Việt Nam), một broker DNSE.
 */

import { createHash } from 'node:crypto';
import { ORDER_OUTCOMES, ORDER_SIDES, type NameOf, type OrderEntry, type OrderFilter } from './audit.ts';
import { CONNECTOR_NAME, CREDENTIAL_ENV } from './guide.ts';
import { ORDER_TYPE_INFO } from './input.ts';
import type { Broker, Brokers } from './brokers/types.ts';
import { BROKER_IDS, BROKER_SHORT_NAMES, PERMISSIONS, type BrokerId, type Consent, type Mode, type Permission, type User, type UserStatus } from './store.ts';

export const PERMISSION_LABELS: Record<Permission, string> = {
  info: 'thông tin mã',
  balance: 'danh mục',
  buy: 'mua',
  sell: 'bán',
};

export const MODE_LABELS = { mock: 'mô phỏng', real: 'thật' } as const;

/** Toàn bộ chế độ (khi không biết broker: card user của broker không có trên server) */
const ALL_MODES: readonly Mode[] = ['mock', 'real'];

/** Chế độ đầu trong form của broker: có mô phỏng thì mô phỏng, không thì chế độ đầu của broker */
export function defaultMode(broker: Pick<Broker<any>, 'modes'>): Mode {
  return broker.modes.includes('mock') ? 'mock' : broker.modes[0];
}

/** Tên gọi broker trong màn hình admin (HTML): có trên server thì tên đó, không thì tên ngắn + "không có trên server" */
export function brokerLabel(brokers: Brokers, id: BrokerId): string {
  const b = brokers[id];
  return b ? esc(b.name) : `<b class="warn">${esc(BROKER_SHORT_NAMES[id])} (không có trên server)</b>`;
}

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** ISO → chuỗi giờ Việt Nam (UTC+7) "yyyy-mm-dd hh:mm" */
export function hcm(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(Date.parse(iso) + 7 * 3600_000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

const ADMIN_CSS = `body{font-family:system-ui,sans-serif;max-width:1200px;margin:24px auto;padding:0 16px;color:#222}
h1{font-size:22px}h2{font-size:18px;margin-top:32px}
h3{font-size:16px;margin:24px 0 8px;padding:8px 12px;background:#eef2f8;border-left:4px solid #1c58c9;border-radius:0 6px 6px 0}
h3 .muted{font-weight:400;margin-left:8px}
.nav{font-size:14px;margin:8px 0 16px}
details{margin:6px 0}summary{cursor:pointer;font-size:14px;color:#1c58c9}
.scroll{overflow-x:auto}
.card{border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:12px 0}
.muted{color:#777;font-size:13px}.warn{color:#b00020}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0}
form.inline{display:inline}
input[type=text],input[type=email]{padding:4px 6px}
button{padding:4px 10px;cursor:pointer}
table{border-collapse:collapse;width:100%;font-size:13px}
td,th{border-bottom:1px solid #eee;padding:4px 6px;text-align:left}
.orders td,.orders th{white-space:nowrap}.orders td.wrap,.orders td.no,.orders td.kind,.orders td.msg,.orders td.stock{white-space:normal}
.list td{vertical-align:top;padding:8px 6px}.list th{white-space:nowrap;background:#f6f7f9}.list tr:hover td{background:#fafbfc}
.list td.perm label,.apps label,.list button{white-space:nowrap}.list .muted{font-size:12px}.list details{margin:6px 0 0}.list form{margin:2px 0}
.list input[type=text]{width:8em}.list input[type=email]{width:11em}
.list td.nw{white-space:nowrap}.signup{width:auto}.signup td,.signup th{padding-right:32px}
.users td.perm{min-width:15em;max-width:17em}.users td.mail,.apps td.who{overflow-wrap:anywhere;min-width:10em;max-width:14em}.apps td.reason{overflow-wrap:anywhere;min-width:10em}
.users td.access{min-width:9em}.users td.manage{min-width:14em}.users td.manage details[open]{min-width:20em}.users td.manage details>div{margin:6px 0}
td.no,td.kind{max-width:19ch;overflow-wrap:anywhere}td.no{min-width:19ch;font-family:ui-monospace,monospace}td.kind{min-width:8em}td.msg{min-width:12em}td.stock{min-width:6em;max-width:11em}
select{padding:3px 4px}.filter{margin:8px 0 12px;font-size:14px}
code,.token{font-family:ui-monospace,monospace;background:#f4f4f4;padding:2px 4px;border-radius:4px;word-break:break-all}
.token{display:block;padding:12px;font-size:15px;margin:8px 0}
.token[role=button]{cursor:pointer}.token[role=button]:focus-visible{outline:3px solid #1c58c9;outline-offset:2px}
.copied{min-height:1.5em;margin:0 0 8px;font-weight:700;color:#1c58c9}
`;

/**
 * Màn hình mời (người xem). Theo quy ước bảng giá: xanh dương là việc cần làm (nút/link), đỏ là bí mật/cẩn thận.
 * Combined key là một chuỗi không ngắt để copy không dính khoảng trắng.
 */
export const INVITE_CSS = `
:root{--ink:#23262d;--muted:#5e6673;--rule:#e1e5eb;--surface:#f3f5f8;--act:#1c58c9;--secret:#d0242f;
--sans:"Segoe UI","Noto Sans",system-ui,sans-serif;
--mono:"Cascadia Code","Consolas","SFMono-Regular",ui-monospace,monospace}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--ink);font:16px/1.75 var(--sans);word-break:keep-all;overflow-wrap:anywhere}
main{max-width:40rem;margin:0 auto;padding:56px 20px 80px}
h1{font-size:26px;line-height:1.35;font-weight:800;letter-spacing:-.02em;margin:0 0 12px}
h2{font-size:19px;line-height:1.4;font-weight:700;margin:56px 0 16px}
p{margin:0 0 12px}
a{color:var(--act);text-underline-offset:3px}
a:focus-visible,button:focus-visible,input:focus-visible,.key:focus-visible{outline:3px solid var(--act);outline-offset:2px}
code{font-family:var(--mono);font-size:.92em;background:var(--surface);border-radius:4px;padding:1px 5px;word-break:break-all}
.lead{font-size:17px;margin-bottom:28px}
.note{color:var(--muted);font-size:14px;line-height:1.6}
form{border:1px solid var(--rule);border-radius:12px;padding:20px;margin:0 0 16px}
label{display:block;font-size:14px;font-weight:700;margin:0 0 6px}
input{display:block;width:100%;font:15px/1.4 var(--mono);color:var(--ink);padding:11px 12px;border:1px solid #c6ccd5;border-radius:8px;margin:0 0 18px;background:#fff}
button{display:block;width:100%;font:700 16px/1 var(--sans);color:#fff;background:var(--act);border:0;border-radius:8px;padding:15px 20px;cursor:pointer;margin:4px 0 12px}
button:hover{background:#174aab}
.error{border-left:3px solid var(--secret);background:#fdf1f2;color:#8e1520;padding:10px 14px;border-radius:0 8px 8px 0;margin:0 0 16px}
.key{font:500 17px/1.65 var(--mono);background:var(--surface);border:1px solid var(--rule);border-left:4px solid var(--secret);border-radius:12px;padding:18px 20px;margin:0 0 10px;word-break:break-all;-webkit-user-select:all;user-select:all;cursor:pointer}
.copied{min-height:1.6em;margin:0 0 10px;font-weight:700;color:var(--act)}
.anatomy{font-size:13px;color:var(--muted);margin:0 0 24px}
.anatomy span{display:inline-block;padding:1px 8px;border-radius:999px;font-weight:700}
.anatomy .t{background:#e6e9ee;color:var(--ink)}
.anatomy .a{background:#e5edfb;color:var(--act)}
.anatomy .s{background:#fbe7e9;color:var(--secret)}
.caution{border-left:3px solid var(--secret);padding:2px 0 2px 14px;margin:0 0 8px}
.broker-tag{display:inline-block;font-size:14px;line-height:1.5;font-weight:700;color:var(--act);background:#e5edfb;border:1.5px solid var(--act);border-radius:999px;padding:3px 14px;margin:0 0 14px}
.ip{font:700 18px/1.4 var(--mono);background:none;padding:0;color:var(--ink)}
ol.steps{list-style:none;counter-reset:step;padding:0;margin:0}
ol.steps>li{counter-increment:step;position:relative;padding:0 0 28px 46px}
ol.steps>li::before{content:counter(step);position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;border:1.5px solid var(--ink);background:#fff;font:700 14px/27px var(--mono);text-align:center}
ol.steps>li::after{content:"";position:absolute;left:15px;top:36px;bottom:6px;width:1.5px;background:var(--rule)}
ol.steps>li:last-child{padding-bottom:0}
ol.steps>li:last-child::after{display:none}
ol.steps strong{display:block;font-size:16px;line-height:1.6;margin:2px 0 4px}
ol.steps p{margin:0 0 8px}
figure{margin:12px 0 4px;max-width:240px}
figure img{display:block;width:100%;height:auto;border-radius:18px;border:1px solid var(--rule)}
figcaption{font-size:13px;color:var(--muted);line-height:1.5;margin-top:8px}
dl.fields{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:10px 0 12px;padding:14px 16px;background:var(--surface);border-radius:10px;font-size:15px}
dl.fields dt{color:var(--muted)}
dl.fields dd{margin:0}
blockquote{margin:8px 0 0;padding:10px 14px;background:var(--surface);border-radius:10px}
ul.rules{padding-left:20px;margin:0}
ul.rules li{margin:0 0 8px}
@media (max-width:480px){main{padding-top:32px}h1{font-size:23px}.key{font-size:15px;padding:14px 16px}}
`;

export function layout(title: string, body: string, css = ADMIN_CSS): string {
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
${css}</style></head><body>${body}</body></html>`;
}

export function messagePage(title: string, message: string): string {
  return layout(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p>`);
}

/** offered: quyền broker dùng (quyền ngoài danh sách không vẽ ô) */
export function permissionBoxes(selected: readonly Permission[], formId?: string, offered: readonly Permission[] = PERMISSIONS): string {
  const formAttr = formId ? ` form="${esc(formId)}"` : '';
  return offered.map(
    (p) => `<label><input type="checkbox" name="perm" value="${p}"${formAttr}${selected.includes(p) ? ' checked' : ''}> ${PERMISSION_LABELS[p]}</label>`,
  ).join(' ');
}

/** offered: chế độ broker cung cấp (chế độ ngoài danh sách không chọn được) */
export function modeSelect(mode: User['mode'], formId?: string, offered: readonly Mode[] = ALL_MODES): string {
  const formAttr = formId ? ` form="${esc(formId)}"` : '';
  return `<select name="mode"${formAttr}>${offered
    .map((m) => `<option value="${m}"${m === mode ? ' selected' : ''}>${MODE_LABELS[m]}</option>`)
    .join('')}</select>`;
}

const STATUS_LABELS: Record<UserStatus, string> = {
  approved: 'đã duyệt (trước nhập key)',
  active: 'đang dùng',
  suspended: '<b class="warn">đình chỉ</b>',
};

/**
 * Hiển thị đồng ý trong màn hình admin: đồng ý với gì (mục checkbox), phiên bản nào, khi nào. owner: broker của user/đơn.
 * Chỉ tính đồng ý với thông báo của broker đó. So phiên bản với bản hiện tại của thông báo broker đó
 */
export function consentLabel(consent: Consent | null, owner: BrokerId, brokers: Brokers): string {
  if (!consent || (consent.broker ?? 'dnse') !== owner) return 'chưa đồng ý thông báo (nhận qua checkbox trong link mời hoặc email đồng ý)';
  const notice = brokers[owner]?.notice;
  if (!notice) return `đồng ý thông báo bản ${esc(consent.version)}, ${esc(hcm(consent.at))} (broker không có trên server nên không kiểm được phiên bản)`;
  const stale = consent.version === notice.version ? '' : ' · bản cũ nên cần đồng ý lại';
  const items = `checkbox: thông báo trách nhiệm ${notice.items.length} mục, thu thập/sử dụng thông tin cá nhân, từ 18 tuổi`;
  return `đồng ý thông báo(${items}) bản ${esc(consent.version)}, ${esc(hcm(consent.at))}${stale}`;
}

/**
 * Hiển thị ngắn trong ô đồng ý: chưa có, phiên bản nào, bản cũ thì cần đồng ý lại (câu đầy đủ là consentLabel trong "xem thêm")
 */
function consentShort(consent: Consent | null, owner: BrokerId, brokers: Brokers): string {
  if (!consent || (consent.broker ?? 'dnse') !== owner) return '<b class="warn">chưa có</b>';
  const notice = brokers[owner]?.notice;
  if (!notice) return `bản ${esc(consent.version)} <span class="muted">(không kiểm được phiên bản)</span>`;
  return `bản ${esc(consent.version)}${consent.version === notice.version ? '' : ' <b class="warn">cần đồng ý lại</b>'}`;
}

/** Dòng đầu bảng user (cùng thứ tự ô của userRow) */
const USER_HEADS = ['Tên', 'Email', 'Chế độ', 'Trạng thái', 'Quyền', 'Đồng ý', 'Truy cập', 'Quản lý'];

/**
 * Một dòng bảng user. Nút theo trạng thái: link mời cho approved/active, tiếp tục cho user bị đình chỉ, email cho user có email.
 * Nhập email cho user chưa có email. Nút hay dùng (link mời, đình chỉ/tiếp tục) đặt ngay ô quản lý, phần còn lại gập trong "xem thêm"
 * (câu đồng ý, email đồng ý/cấp lại, gỡ ghim key và cách xử lý tranh key, xóa).
 * Form mở/đóng trong một ô: tên/chế độ/quyền nối bằng thuộc tính form vào form rỗng (edit-…) ở ô tên.
 * Chế độ/quyền chỉ của broker user đó (broker không có trên server thì hiện hết nhưng lưu bị từ chối)
 */
function userRow(u: User, brokers: Brokers, orderCount: number): string {
  const broker = brokers[u.broker];
  const id = esc(u.id);
  const orders = `<a href="${esc(userOrdersPath(u.id))}">${orderCount} lệnh</a>`;
  const editForm = `edit-${id}`;
  const action = (path: string, label: string, extra = '') =>
    `<form class="inline" method="post" action="/admin/users/${id}/${path}">${extra}<button>${label}</button></form>`;
  const mail = u.email
    ? esc(u.email)
    : `<form method="post" action="/admin/users/${id}/email"><input type="email" name="email" placeholder="địa chỉ email" required maxlength="254"> <button>Nhập email</button></form>`;
  const more = [
    `<div class="muted">${consentLabel(u.consent, u.broker, brokers)}</div>`,
    u.email ? action('consent-mail', 'email đồng ý') : '',
    u.email && u.status === 'active' ? action('reissue-mail', 'email cấp lại') : '',
    u.keyPin ? `<div>${action('unpin', 'gỡ ghim key')} <span class="muted">Tranh key thì xóa user giữ nhầm, hoặc đình chỉ rồi gỡ ghim. Chỉ gỡ ghim thì user đó ghim lại key ở request kế tiếp.</span></div>` : '',
    `<div>${action('delete', 'xóa', '<label class="muted"><input type="checkbox" name="confirm" required> xác nhận xóa</label> ')}</div>`,
  ].filter(Boolean).join('\n    ');
  return `<tr id="user-${id}">
  <td><form id="${editForm}" method="post" action="/admin/users/${id}"></form><input type="text" name="name" value="${esc(u.name)}" form="${editForm}" required maxlength="40"></td>
  <td class="mail">${mail}</td>
  <td>${modeSelect(u.mode, editForm, broker?.modes)}</td>
  <td class="nw">${STATUS_LABELS[u.status]}</td>
  <td class="perm">${permissionBoxes(u.permissions, editForm, broker?.permissions)} <button form="${editForm}">lưu quyền</button></td>
  <td class="nw">${consentShort(u.consent, u.broker, brokers)}</td>
  <td class="muted access">access token ${u.tokenHash ? 'đã cấp' : 'chưa có'} · key ${esc(broker?.shortName ?? BROKER_SHORT_NAMES[u.broker])} ${u.keyPin ? 'đã ghim' : 'chưa ghim'}<br>dùng gần nhất ${esc(hcm(u.lastUsedAt))}<br>${orders}</td>
  <td class="manage">${u.status === 'approved' || u.status === 'active' ? `${action('invite', 'tạo link mời')} ` : ''}${u.status === 'suspended' ? action('resume', 'tiếp tục') : action('suspend', 'đình chỉ')}
    <details><summary>xem thêm</summary>
    ${more}
    </details></td>
</tr>`;
}

/** Bảng user của khu vực broker đó */
function usersTable(users: User[], brokers: Brokers, orderCounts: ReadonlyMap<string, number>): string {
  return `<div class="scroll"><table class="list users"><tr>${USER_HEADS.map((h) => `<th>${h}</th>`).join('')}</tr>
${users.map((u) => userRow(u, brokers, orderCounts.get(u.id) ?? 0)).join('\n')}
</table></div>`;
}

/** Thêm user: mỗi broker trên server một form (chế độ/quyền của broker đó, ô broker ẩn) */
function createForm(b: Broker<any>): string {
  return `<div class="card"><form method="post" action="/admin/users">
  <input type="hidden" name="broker" value="${esc(b.id)}">
  <div class="row"><b>Thêm user (${esc(b.name)})</b> <input type="text" name="name" placeholder="tên" required maxlength="40"> ${modeSelect(defaultMode(b), undefined, b.modes)}</div>
  <div class="row">${permissionBoxes(b.permissions.filter((p) => p === 'info' || p === 'balance'), undefined, b.permissions)} <button>Thêm</button></div>
</form></div>`;
}

const SIDE_LABELS: Record<OrderEntry['side'], string> = {
  buy: 'mua', sell: 'bán', cancel: 'hủy', modify: 'sửa',
};

/** Ô loại: mua/bán là loại lệnh (và giá), hủy/sửa là mã lệnh gốc (sửa thì giá mới) */
function orderKind(o: OrderEntry): string {
  if (o.side === 'cancel') return `lệnh gốc ${esc(o.originalOrderNo ?? '')}`;
  if (o.side === 'modify') return `lệnh gốc ${esc(o.originalOrderNo ?? '')} → ${esc(o.price)}`;
  // Tên loại lệnh theo public API
  const t = o.type && Object.hasOwn(ORDER_TYPE_INFO, o.type) ? ORDER_TYPE_INFO[o.type] : undefined;
  if (!t) return esc(o.type);
  return t.priced ? `${t.name} ${esc(o.price)}` : t.name;
}

/** Ô broker: tên ngắn broker của dòng đó */
function orderBroker(o: OrderEntry, brokers: Brokers): string {
  const id = o.broker ?? 'dnse';
  return esc(brokers[id]?.shortName ?? BROKER_SHORT_NAMES[id]);
}

/** Địa chỉ màn hình nhật ký lệnh của một user */
function userOrdersPath(userId: string): string {
  return `/admin/users/${encodeURIComponent(userId)}/orders`;
}

const OUTCOME_LABELS = { accepted: 'tiếp nhận', rejected: 'từ chối', unknown: '<b class="warn">cần kiểm tra</b>' } as const;
/** Tên dùng trong danh sách chọn điều kiện (không tag) */
const OUTCOME_NAMES: Record<OrderEntry['outcome'], string> = { accepted: 'tiếp nhận', rejected: 'từ chối', unknown: 'cần kiểm tra' };

/** who: có chèn ô user/email không. Màn hình một user thì bỏ */
/** Ô mã: mã chứng khoán, bên dưới tên mã */
function stockCell(o: OrderEntry, nameOf: NameOf): string {
  const name = o.name ?? nameOf(o.code);
  return `<td class="stock">${esc(o.code)}${name ? `<br><span class="muted">${esc(name)}</span>` : ''}</td>`;
}

function orderTable(orders: OrderEntry[], brokers: Brokers, who = true, empty = 'Chưa có lệnh nào.', nameOf: NameOf = () => undefined): string {
  if (orders.length === 0) return `<p class="muted">${empty}</p>`;
  const outcome = OUTCOME_LABELS;
  const amend = (o: OrderEntry) => o.side === 'cancel' || o.side === 'modify';
  const user = (o: OrderEntry) => (who ? `<td><a href="${esc(userOrdersPath(o.userId))}">${esc(o.userName)}</a></td><td>${esc(o.email ?? '-')}</td>` : '');
  const rows = orders
    .map(
      (o) => `<tr><td class="wrap">${esc(hcm(o.at))}</td><td>${orderBroker(o, brokers)}</td>${user(o)}<td>${MODE_LABELS[o.mode]}</td>
<td>${SIDE_LABELS[o.side] ?? esc(o.side)}</td>${stockCell(o, nameOf)}<td>${amend(o) && o.qty === 0 ? 'toàn bộ còn lại' : esc(o.qty)}</td>
<td class="kind">${orderKind(o)}</td><td>${outcome[o.outcome]}</td>
<td class="no">${esc(o.orderNo ?? '')}</td><td class="msg">${esc(o.message)}</td></tr>`,
    )
    .join('');
  return `<div class="scroll"><table class="orders"><tr><th>thời điểm (GMT+7)</th><th>CTCK</th>${who ? '<th>user</th><th>email</th>' : ''}<th>chế độ</th><th>phía</th><th>mã</th><th>khối lượng</th><th>loại</th><th>kết quả</th><th>mã lệnh</th><th>thông điệp</th></tr>${rows}</table></div>`;
}

/** Điều kiện lọc nhật ký lệnh màn hình admin và kết quả. total: tổng khớp điều kiện. users: user chọn được */
export interface OrderLogView {
  filter: OrderFilter;
  total: number;
  users: readonly { id: string; name: string }[];
  /** Tên dùng khi dòng log không có tên mã */
  nameOf?: NameOf;
}

/** Form lọc nhật ký lệnh — không script, GET mở lại màn hình admin (điều kiện trong địa chỉ) */
function orderFilterForm(view: OrderLogView): string {
  const f = view.filter;
  const select = (name: string, label: string, chosen: string | undefined, options: readonly (readonly [string, string])[]) =>
    `<label>${label} <select name="${name}"><option value="">tất cả</option>${options
      .map(([v, text]) => `<option value="${esc(v)}"${v === chosen ? ' selected' : ''}>${esc(text)}</option>`)
      .join('')}</select></label>`;
  return `<form method="get" action="/admin#orders" class="row filter">
${select('user', 'user', f.userId, view.users.map((u) => [u.id, u.name] as const))}
${select('side', 'phía', f.side, ORDER_SIDES.map((s) => [s, SIDE_LABELS[s]] as const))}
${select('outcome', 'kết quả', f.outcome, ORDER_OUTCOMES.map((o) => [o, OUTCOME_NAMES[o]] as const))}
<label>mã <input type="text" name="code" value="${esc(f.code ?? f.stockName ?? '')}" size="12" maxlength="40" placeholder="HPG hoặc tên"></label>
<button>Xem</button>
</form>`;
}

/**
 * Khu vực user của màn hình admin: mỗi broker một khu.
 * Broker không có trên server chỉ hiện khi có user, không có form thêm
 */
function brokerSections(users: User[], brokers: Brokers, orderCounts: ReadonlyMap<string, number>): { nav: string[]; html: string } {
  const nav: string[] = [];
  const sections: string[] = [];
  for (const id of BROKER_IDS) {
    const b = brokers[id];
    const mine = users.filter((u) => u.broker === id);
    if (!b && mine.length === 0) continue;
    const count = `${mine.length} user`;
    const suspended = mine.filter((u) => u.status === 'suspended').length;
    nav.push(`<a href="#broker-${id}">${esc(b?.name ?? BROKER_SHORT_NAMES[id])} ${count}</a>`);
    sections.push(`<section id="broker-${id}">
<h3>${brokerLabel(brokers, id)}<span class="muted">${count}${suspended ? ` (đình chỉ ${suspended})` : ''}</span></h3>
${mine.length > 0 ? usersTable(mine, brokers, orderCounts) : '<p class="muted">Chưa có user nào.</p>'}
${b ? createForm(b) : ''}
</section>`);
  }
  return { nav, html: sections.join('\n') };
}

/**
 * Tên gọi server ở màn hình không biết broker (admin, nhận lại link, thông tin cá nhân).
 * Server chuyên biệt TTCK Việt Nam một broker: một tên cố định.
 */
export function serverName(brokers: Brokers): string {
  return 'Trung gian chứng khoán VN';
}

/** Bảng tên của màn hình biết broker của user (đơn, nhập key, xác nhận thông báo, tiếp nhận đơn, combined key) */
export interface BrokerMark {
  /** Tên server dùng trong tiêu đề */
  server: string;
  /** Hiển thị báo đây là màn hình của broker nào (HTML). Server một broker thì '' */
  tag: string;
}

/** Server một broker: một tên cố định, không cần tag phân biệt */
export function brokerMark(broker: Pick<Broker<any>, 'name' | 'shortName'>, brokers: Brokers): BrokerMark {
  return { server: 'Trung gian chứng khoán VN', tag: '' };
}

/**
 * top: phần nhận đăng ký/tình trạng email/danh sách đơn đặt trên danh sách user (HTML đã escape của admin-pages.ts).
 * brokers: broker của server. orderCounts: số lệnh theo user id.
 */
export function adminPage(
  adminEmail: string, users: User[], orders: OrderEntry[], top = '', brokers: Brokers = {}, orderCounts: ReadonlyMap<string, number> = new Map(),
  view: OrderLogView = { filter: {}, total: orders.length, users: [] },
): string {
  const name = serverName(brokers);
  const filtered = Object.keys(view.filter).length > 0;
  const clear = '<a href="/admin#orders">xóa điều kiện</a>';
  const found = !filtered
    ? ''
    : orders.length === 0
      ? `<p>Không có lệnh khớp điều kiện. ${clear}</p>`
      : `<p>${view.total} lệnh khớp điều kiện${view.total > orders.length ? ` — ${orders.length} gần nhất` : ''} · ${clear}</p>`;
  const { nav, html } = brokerSections(users, brokers, orderCounts);
  return layout(
    `${name} admin`,
    `<h1>${name} admin</h1><p class="muted">đăng nhập bằng ${esc(adminEmail)}</p>
<p class="nav">tới nhanh: ${[...nav, '<a href="#orders">nhật ký lệnh</a>'].join(' · ')}</p>
${top}
<h2>User (tổng ${users.length})</h2>
${html || '<p class="muted">Chưa có user đăng ký.</p>'}
<h2 id="orders">Nhật ký lệnh (mọi user, 100 gần nhất)</h2>
<p class="muted">Chọn điều kiện rồi bấm "Xem" để lọc. Bấm tên user để xem riêng nhật ký lệnh của user đó.</p>
${orderFilterForm(view)}
${found}
${filtered && orders.length === 0 ? '' : orderTable(orders, brokers, true, undefined, view.nameOf)}`,
  );
}

/**
 * Nhật ký lệnh của một user. user: user hiện có (user đã xóa thì null, tên lấy của ghi nhận gần nhất).
 * orders: hiển thị mới nhất trước. total: tổng số của user đó
 */
export function userOrdersPage(user: User | null, orders: OrderEntry[], total: number, brokers: Brokers, nameOf?: NameOf): string {
  const name = user?.name ?? orders[0]?.userName ?? '';
  const who = user
    ? `email ${user.email ? esc(user.email) : 'không có'} · ${brokerLabel(brokers, user.broker)} · ${MODE_LABELS[user.mode]} · ${STATUS_LABELS[user.status]}`
    : '<b class="warn">User đã bị xóa.</b> Chỉ còn ghi nhận.';
  const n = (o: OrderEntry['outcome']) => orders.filter((x) => x.outcome === o).length;
  const shown = total > orders.length ? `${orders.length} gần nhất trong tổng ${total}` : `tổng ${total}`;
  return layout(
    `nhật ký lệnh: ${name}`,
    `<h1>Nhật ký lệnh: ${esc(name)}</h1>
<p class="nav"><a href="/admin">về màn hình admin</a></p>
<p>${who}</p>
<p>${shown} · tiếp nhận ${n('accepted')} · từ chối ${n('rejected')} · ${n('unknown') ? `<b class="warn">cần kiểm tra ${n('unknown')}</b>` : 'cần kiểm tra 0'}</p>
${orderTable(orders, brokers, false, undefined, nameOf)}`,
  );
}

/**
 * Màn hình combined key và màn hình link mời của admin: bấm vào giá trị (Enter/Space) thì copy vào clipboard và báo "Đã copy".
 * Nơi copy là một phần tử có data-copied, giá trị thuộc tính đó là hướng dẫn nối sau "Đã copy."
 * Giá trị không đặt trong script mà đọc từ chữ trên màn hình. CSP chỉ cho phép sha256 của script này (COPY_SCRIPT_SRC)
 */
export const COPY_SCRIPT = "(function(){var k=document.querySelector('[data-copied]'),s=document.getElementById('copy-status');"
  + "function fail(){s.textContent='Không copy tự động được. Chọn giá trị rồi copy thủ công.'}"
  + "function copy(){if(!navigator.clipboard){fail();return}navigator.clipboard.writeText(k.textContent).then(function(){s.textContent='Đã copy. '+k.getAttribute('data-copied')},fail)}"
  + "k.addEventListener('click',copy);k.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();copy()}})})();";

/** Giá trị đưa vào CSP script-src: hash của script trên */
export const COPY_SCRIPT_SRC = `'sha256-${createHash('sha256').update(COPY_SCRIPT).digest('base64')}'`;

/** Phần của broker dùng trong màn hình combined key: tên ngắn và mảnh màn hình */
export type RevealBroker = Pick<Broker<any>, 'shortName'> & { keyEntry: Pick<Broker<any>['keyEntry'], 'texts'> };

/** account: combined key có đuôi tài khoản đã chọn không */
export function inviteRevealPage(user: User, broker: RevealBroker, combinedKey: string, origin: string, serverIp: string, mark: BrokerMark, account = false): string {
  const texts = broker.keyEntry.texts;
  return layout(
    `${mark.server} combined key`,
    `<main>
${mark.tag}<h1>Combined key của ${esc(user.name)}</h1>
<p class="lead">Giá trị để nhập vào kho bí mật của AI agent (Muse, Grok Bot v.v.). Bấm một lần vào giá trị để copy. Không thấy "Đã copy" thì chọn giá trị rồi copy thủ công.</p>
<div class="key" id="combined-key" role="button" tabindex="0" aria-describedby="copy-status" data-copied="Dán vào màn hình nhập bảo mật của AI agent.">${esc(combinedKey)}</div>
<p class="copied" id="copy-status" role="status"></p>
${texts.keyLayout(account)}
<p class="caution">Đóng màn hình này là không xem lại được. Để tab mở tới khi nhập xong vào agent.</p>
<p class="caution">Giá trị này chứa key ${esc(broker.shortName)}. Không dán vào chat hay ghi chú.</p>

<h2>Nhập vào AI agent</h2>
<ol class="steps">
<li><strong>Dán nguyên văn combined key vào màn hình nhập combined key đang mở của agent.</strong>
<p>Là màn hình nhập kho bí mật chứ không phải khung chat (Muse: màn hình nhập secure credential; Grok Bot: thẻ secret bảo mật). Không thấy màn hình nhập thì nói với agent như sau — agent sẽ mở màn hình nhập:</p>
<blockquote>"Đọc hướng dẫn sử dụng ở ${esc(origin)} rồi giúp tôi kết nối ${esc(broker.shortName)} qua connector ${CONNECTOR_NAME}."</blockquote>
<dl class="fields"><dt>tên mục</dt><dd><code>${CONNECTOR_NAME}</code> (trong Muse có thể hiện kiểu "Stock Openapi Gw". Grok Bot là <code>${CREDENTIAL_ENV}</code>)</dd>
<dt>địa chỉ</dt><dd><code>${esc(origin)}/api</code></dd>
<dt>giá trị</dt><dd>combined key phía trên</dd></dl>
<p class="note">Có giá trị cũ nhập riêng trước đây thì xóa bớt, chỉ giữ một cái.</p></li>
${texts.ipStep(serverIp)}
<li><strong>Agent kiểm tra kết nối.</strong>
<p>Agent hiển thị tên và số tài khoản là xong. Kiểm tra đúng tài khoản định dùng chưa.</p></li>
</ol>

<h2>Trong quá trình dùng</h2>
<ul class="rules">
<li>Agent đề nghị dán giá trị vào chat thì không được đồng ý — hãy nói "hãy nhận qua kho bí mật".</li>
<li>Không nhập vào agent không có màn hình nhập bảo mật. Agent dùng được liệt kê ở mục "AI agent dùng được" trong <a href="/" target="_blank" rel="noopener">hướng dẫn sử dụng</a>.</li>
<li>Để agent phải xin xác nhận mỗi lệnh. Không được đổi thành "luôn cho phép".</li>
<li>Đặt lệnh trên DNSE cần trading token lấy bằng OTP (hiệu lực 8 giờ) — khi agent hỏi mã OTP, mở email hoặc app EntradeX để lấy mã rồi nhập cho agent.</li>
${texts.rules()}
</ul>
</main>
<script>${COPY_SCRIPT}</script>`,
    INVITE_CSS,
  );
}
