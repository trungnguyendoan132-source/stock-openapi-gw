/**
 * Phần HTML màn hình admin liên quan đăng ký công khai: nhận đăng ký/tình trạng gửi email, danh sách đơn,
 * màn hình kết quả tác vụ operator, link mời hiển thị một lần. Giá trị user/người đăng ký nhập đều qua esc().
 * Relay chuyên biệt TTCK Việt Nam một broker (DNSE): không có hàng chọn công ty chứng khoán.
 */

import type { Broker, Brokers } from './brokers/types.ts';
import type { DeliverOutcome } from './link-mail.ts';
import type { MailKind, MailStats } from './mailer.ts';
import { brokerLabel, consentLabel, COPY_SCRIPT, esc, hcm, layout, MODE_LABELS, modeSelect, PERMISSION_LABELS, permissionBoxes } from './pages.ts';
import type { Application, Permission, User } from './store.ts';

/** Kết quả email operator. nomailer: không có cấu hình gửi email nên không gửi */
export type AdminMailOutcome = DeliverOutcome | 'nomailer';

export const MAIL_OUTCOME_LABELS: Record<AdminMailOutcome, string> = {
  sent: 'đã gửi',
  budget: 'quá hạn mức hôm nay',
  throttled: 'gửi quá thường xuyên tới cùng địa chỉ',
  reserve: 'không gửi để giữ phần dự trữ của operator',
  failed: 'gửi thất bại',
  unsaved: 'đã gửi nhưng thông tin user đổi trong lúc đó nên không lưu link (link trong email vô dụng)',
  nomailer: 'không có cấu hình gửi email',
};

function outcomeHtml(o: AdminMailOutcome): string {
  return o === 'sent' ? esc(MAIL_OUTCOME_LABELS[o]) : `<b class="warn">${esc(MAIL_OUTCOME_LABELS[o])}</b>`;
}

function who(x: { name: string; email: string | null }): string {
  return `${esc(x.name)} (${x.email ? esc(x.email) : 'chưa có email'})`;
}

function permissionList(perms: readonly Permission[]): string {
  return perms.map((p) => PERMISSION_LABELS[p]).join(', ') || 'không có tính năng';
}

// ── Phần trên màn hình admin: nhận đăng ký, gửi email, danh sách đơn ────────

export interface SignupView {
  /** Công tắc operator (meta.applyOpen) */
  switchOn: boolean;
  /** Tên điều kiện còn thiếu khiến không mở đăng ký. Rỗng thì đang nhận */
  blockers: string[];
  /** Tình trạng gửi email. null thì không có cấu hình gửi email */
  mail: MailStats | null;
}

const MAIL_KIND_LABELS: Record<MailKind, string> = { confirm: 'xác nhận đăng ký', recover: 'cấp lại/yêu cầu ngừng', admin: 'operator gửi' };

export function signupSection(v: SignupView): string {
  const open = v.blockers.length === 0;
  return `<h2>Nhận đăng ký</h2>
<div class="scroll"><table class="list signup"><tr><th>Công ty CK</th><th>Đăng ký</th><th>Công tắc</th><th>Đổi</th></tr>
<tr><td>DNSE</td><td><b>${open ? 'đang nhận' : 'không nhận'}</b>${open ? '' : ` <span class="warn">thiếu: ${v.blockers.map(esc).join(', ')}</span>`}</td><td>${v.switchOn ? 'bật' : 'tắt'}</td><td><form class="inline" method="post" action="/admin/apply/open"><input type="hidden" name="open" value="${v.switchOn ? 'off' : 'on'}"><button>${v.switchOn ? 'Tắt nhận đăng ký' : 'Bật nhận đăng ký'}</button></form></td></tr>
</table></div>
<p class="muted">Tắt nhận đăng ký thì form đăng ký công khai đóng. Đơn đã vào vẫn duyệt bình thường.</p>
<h2>Gửi email</h2>
${v.mail ? mailCard(v.mail) : '<p class="muted">không có cấu hình gửi email</p>'}`;
}

/** Số đã gửi hôm nay theo loại và lượt còn lại. Xác nhận đăng ký/cấp lại còn dính hạn mức tháng và chặn 429, operator gửi chỉ nhìn hạn mức ngày */
function mailCard(m: MailStats): string {
  const monthLeft = Math.max(0, m.budget.monthly - m.monthTotal);
  const left = (kind: MailKind) => {
    const today = Math.max(0, m.budget[kind] - m.sent[kind]);
    if (kind === 'admin') return today;
    return m.blockedUntil ? 0 : Math.min(today, monthLeft);
  };
  const rows = (['confirm', 'recover', 'admin'] as const)
    .map((k) => `  <div class="row">${MAIL_KIND_LABELS[k]}: hôm nay ${m.sent[k]} / ${m.budget[k]} email, còn ${left(k)} email</div>`)
    .join('\n');
  const blocked = m.blockedUntil
    ? `  <div class="row warn">Cloudflare từ chối gửi (429) nên đã dừng email xác nhận đăng ký/cấp lại tới ${esc(hcm(m.blockedUntil))}. Email operator vẫn đi.</div>\n`
    : '';
  return `<div class="card">
  <div class="row muted">theo giờ Việt Nam ngày ${esc(m.day)}</div>
${rows}
  <div class="row">tháng này (${esc(m.month)}): ${m.monthTotal} / ${m.budget.monthly} email, còn ${monthLeft} email <span class="muted">quá hạn mức tháng thì chỉ email operator đi.</span></div>
${blocked}</div>`;
}

/** Form duyệt: chỉ chế độ/quyền của broker đăng ký (điền sẵn giá trị đã đăng ký). Broker không có trên server thì báo không duyệt được */
function approveForm(a: Application, broker: Broker<any> | undefined): string {
  if (!broker) return '<div class="warn">Đơn của công ty chứng khoán chưa kết nối vào server nên không duyệt được. Từ chối, hoặc kết nối broker đó rồi duyệt.</div>';
  const mode = broker.modes.includes(a.mode) ? a.mode : broker.modes[0];
  return `<form method="post" action="/admin/applications/${esc(a.id)}/approve">${modeSelect(mode, undefined, broker.modes)} ${permissionBoxes(a.permissions, undefined, broker.permissions)} <button>Duyệt</button></form>`;
}

/** Dòng đầu bảng đơn (cùng thứ tự ô của applicationRow) */
const APPLICATION_HEADS = ['Người đăng ký', 'Trạng thái', 'Công ty CK', 'Mong muốn', 'Đồng ý·thời điểm', 'Lý do', 'Xử lý'];

/**
 * Một dòng bảng đơn. Chờ xác nhận: ô xử lý có duyệt (chọn chế độ/quyền, điền sẵn giá trị đăng ký) hoặc từ chối.
 * Chưa xác nhận email: chỉ xem (chưa chứng minh sở hữu địa chỉ — tự xóa sau 24 giờ)
 */
function applicationRow(a: Application, brokers: Brokers): string {
  const id = esc(a.id);
  const waiting = a.state === 'pending';
  const act = waiting
    ? `${approveForm(a, brokers[a.broker])}
    <form class="inline" method="post" action="/admin/applications/${id}/reject"><button>Từ chối</button></form> <span class="muted">Từ chối thì xóa nội dung đăng ký và gửi email từ chối.</span>`
    : '';
  return `<tr class="app" id="app-${id}">
  <td class="who"><b>${esc(a.name)}</b><br>${esc(a.email)}</td>
  <td>${waiting ? 'chờ xử lý' : 'chưa xác nhận email <span class="muted">(không xác nhận trong 24 giờ thì bị xóa)</span>'}</td>
  <td class="nw">${brokerLabel(brokers, a.broker)}</td>
  <td class="nw">muốn ${MODE_LABELS[a.mode]}<br>${permissionList(a.permissions)}</td>
  <td class="muted">${consentLabel(a.consent, a.broker, brokers)}<br>đăng ký ${esc(hcm(a.createdAt))}${a.confirmedAt ? `<br>xác nhận email ${esc(hcm(a.confirmedAt))}` : ''}</td>
  <td class="reason">${esc(a.reason)}</td>
  <td>${act}</td>
</tr>`;
}

/** Đơn chờ xử lý trước, rồi đơn chưa xác nhận email. brokers: broker của server (chế độ/quyền/thông báo của broker đăng ký) */
export function applicationsSection(applications: Application[], cap: number, brokers: Brokers): string {
  const pending = applications.filter((a) => a.state === 'pending');
  const unconfirmed = applications.filter((a) => a.state === 'unconfirmed');
  const rows = [...pending, ...unconfirmed].map((a) => applicationRow(a, brokers)).join('\n');
  const table = rows
    ? `<div class="scroll"><table class="list apps"><tr>${APPLICATION_HEADS.map((h) => `<th>${h}</th>`).join('')}</tr>
${rows}
</table></div>`
    : '<p class="muted">Không có đơn nào.</p>';
  const rejectAll = pending.length > 0
    ? `<div class="card"><form method="post" action="/admin/applications/reject-all"><div class="row"><b>Từ chối toàn bộ chờ</b>
  <label class="muted"><input type="checkbox" name="confirm" required> Từ chối và xóa toàn bộ ${pending.length} đơn chờ xử lý</label> <button>Từ chối toàn bộ chờ</button></div></form></div>`
    : '';
  return `<h2>Đơn (chờ xử lý ${pending.length} / hạn mức ${cap})</h2>
${table}
${rejectAll}`;
}

// ── Màn hình kết quả ─────────────────────────────────────────

function resultPage(title: string, body: string): string {
  return layout(title, `<h1>${esc(title)}</h1>\n${body}\n<p><a href="/admin">về màn hình admin</a></p>`);
}

export function refusedPage(message: string): string {
  return resultPage('Không xử lý', `<p>${esc(message)}</p>`);
}

/** Kết quả duyệt. Email mời không đi được thì nút tạo link mời hiển thị trên màn hình */
export function approvedPage(user: User, outcome: AdminMailOutcome): string {
  const offer = outcome === 'sent'
    ? ''
    : `<p class="warn">${outcome === 'unsaved' ? '' : 'Email mời không gửi được. '}Dùng nút bên dưới tạo link mời rồi tự chuyển cho user.</p>
<form method="post" action="/admin/users/${esc(user.id)}/invite"><button>Tạo link mời</button></form>`;
  return resultPage('Duyệt đơn', `<p>Đã duyệt ${who(user)}. Trạng thái hiện tại: approved (trước nhập key).</p>
<p>Email mời: ${outcomeHtml(outcome)}</p>
${offer}`);
}

export function rejectedPage(a: Application, outcome: AdminMailOutcome): string {
  return resultPage('Từ chối đơn', `<p>Đã từ chối đơn của ${who(a)} và xóa nội dung đăng ký.</p>\n<p>Email từ chối: ${outcomeHtml(outcome)}</p>`);
}

/** Từ chối toàn bộ chờ: số đã xóa, số email từ chối gửi/không gửi được và lý do */
export function rejectedAllPage(outcomes: AdminMailOutcome[]): string {
  if (outcomes.length === 0) return resultPage('Từ chối toàn bộ chờ', '<p>Không có đơn chờ nào để từ chối.</p>');
  const counts = new Map<AdminMailOutcome, number>();
  for (const o of outcomes) counts.set(o, (counts.get(o) ?? 0) + 1);
  const sent = counts.get('sent') ?? 0;
  const why = [...counts].filter(([o]) => o !== 'sent').map(([o, n]) => `${esc(MAIL_OUTCOME_LABELS[o])} ${n}`).join(', ');
  return resultPage('Từ chối toàn bộ chờ', `<p>Đã từ chối ${outcomes.length} đơn chờ xử lý và xóa nội dung đăng ký.</p>
<p>Email từ chối: gửi được ${sent}, không gửi được ${outcomes.length - sent}${why ? ` <b class="warn">(${why})</b>` : ''}</p>`);
}

/** Kết quả email gửi cho user (đồng ý/cấp lại) */
export function mailResultPage(title: string, user: User, outcome: AdminMailOutcome): string {
  return resultPage(title, `<p>${who(user)}: ${outcomeHtml(outcome)}</p>`);
}

const LINK_PAGES = {
  invite: {
    title: 'Link mời',
    what: (brokerName: string) => `Nhập key ${brokerName} ở link thì combined key hiện một lần, lúc đó combined key (access token) cũ vô hiệu.`,
  },
} as const;

/** Link hiển thị đúng một lần trên màn hình (mời). validity kiểu "7 ngày". broker: broker của user đó (nơi nhập key) */
export function linkCreatedPage(user: User, kind: keyof typeof LINK_PAGES, link: string, validity: string, broker: Pick<Broker<any>, 'name'>): string {
  const p = LINK_PAGES[kind];
  return layout(
    p.title,
    `<h1>${p.title} của ${esc(user.name)}</h1>
<p class="token" role="button" tabindex="0" aria-describedby="copy-status" data-copied="Hãy chuyển trực tiếp cho user.">${esc(link)}</p>
<p class="copied" id="copy-status" role="status"></p>
<p>Bấm vào link để copy. Gửi link này cho ${esc(user.name)}. Dùng một lần trong ${esc(validity)}. ${esc(p.what(broker.name))}</p>
<p>Nhắc user tự mở link, không đưa cho AI agent.</p>
<p class="muted">Rời màn hình này không xem lại link được. Mất thì tạo mới — tạo mới thì link trước vô hiệu.</p>
<p><a href="/admin">về màn hình admin</a></p>
<script>${COPY_SCRIPT}</script>`,
  );
}
