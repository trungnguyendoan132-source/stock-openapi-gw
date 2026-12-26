/**
 * HTML màn hình công khai: đăng ký dùng (/apply), đã gửi email (/apply/sent), nhận lại link (/recover),
 * thông tin cá nhân (/privacy), màn hình link email (/l/:token: xác nhận/hủy đơn, nhập key, đồng ý, ngừng dùng).
 * Script duy nhất trong các màn hình này là widget Turnstile của form /apply·/recover (script copy ở màn hình
 * combined key nằm ở pages.ts). Mọi giá trị user nhập đều qua esc().
 * Form màn hình link không có action (POST về cùng địa chỉ — không ghi lại token lên màn hình). Không điền lại key.
 * Chỉ màn hình chọn tài khoản đưa key vào ô ẩn (hidden) POST về cùng địa chỉ (server không giữ key giữa hai bước).
 * Relay mono-broker DNSE — không có màn hình chọn broker.
 */

import type { Broker, Brokers, KeyTexts, Notice } from './brokers/types.ts';
import { consentMatches } from './consent.ts';
import { AGE_TEXT, PRIVACY_CONSENT_TEXT, PRIVACY_ITEMS } from './notice.ts';
import { brokerMark, defaultMode, esc, INVITE_CSS, layout, MODE_LABELS, PERMISSION_LABELS, serverName, type BrokerMark } from './pages.ts';
import type { Mode, Permission, User } from './store.ts';

const PUBLIC_CSS = `${INVITE_CSS}
fieldset{border:0;padding:0;margin:0 0 18px}
legend{font-size:14px;font-weight:700;margin:0 0 6px;padding:0}
label.check{display:flex;gap:10px;align-items:flex-start;font-weight:400;font-size:15px;line-height:1.6;margin:0 0 8px}
label.check input{width:auto;flex:none;margin:5px 0 0}
input[type=email],input[type=text]{font-family:var(--sans)}
input.mono{font-family:var(--mono)}
.help{color:var(--muted);font-size:13px;line-height:1.5;margin:-12px 0 18px}
.cf-turnstile{margin:0 0 12px}
`;

const TURNSTILE_SCRIPT = '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>';

function turnstileWidget(siteKey: string): string {
  return `<div class="cf-turnstile" data-sitekey="${esc(siteKey)}" data-language="vi"></div>`;
}

function errorBlock(error?: string): string {
  return error ? `<p class="error" role="alert">${esc(error)}</p>` : '';
}

/** extraHtml chỉ là HTML cố định trong code (cấm giá trị user) */
function checkbox(name: string, text: string, checked: boolean, extraHtml = ''): string {
  return `<label class="check"><input type="checkbox" name="${esc(name)}" value="on"${checked ? ' checked' : ''} required> <span>${esc(text)}${extraHtml}</span></label>`;
}

export interface ApplyValues {
  email: string;
  name: string;
  mode: Mode;
  permissions: Permission[];
  reason: string;
  /** id mục thông báo đã tick */
  notices: string[];
  privacy: boolean;
  age: boolean;
}

/** Thứ của broker ghi trên đơn: tên (tên server), chế độ/quyền chọn được, thông báo */
export type ApplyBroker = Pick<Broker<any>, 'id' | 'name' | 'shortName' | 'modes' | 'notice' | 'permissions'>;

/** Đơn trống: chế độ là chế độ đầu của broker đó, quyền là thông tin mã/số dư mà broker có */
function emptyApply(broker: ApplyBroker): ApplyValues {
  return {
    email: '', name: '', mode: defaultMode(broker), permissions: broker.permissions.filter((p) => p === 'info' || p === 'balance'),
    reason: '', notices: [], privacy: false, age: false,
  };
}

/**
 * broker: broker đăng ký (chế độ/quyền/thông báo là của broker đó). brokers: broker của server này.
 * Tiêu đề là tên server (serverName). Relay mono-broker — một đơn duy nhất cho DNSE.
 */
export function applyFormPage(siteKey: string, broker: ApplyBroker, _offered: readonly ApplyBroker[], brokers: Brokers, values?: ApplyValues, error?: string): string {
  const v = values ?? emptyApply(broker);
  const name = `Đăng ký dùng ${brokerMark(broker, brokers).server}`;
  const modes = broker.modes
    .map((m) => `<label class="check"><input type="radio" name="mode" value="${m}"${v.mode === m ? ' checked' : ''}> <span>${MODE_LABELS[m]}</span></label>`)
    .join('\n');
  const perms = broker.permissions
    .map((p) => `<label class="check"><input type="checkbox" name="perm" value="${p}"${v.permissions.includes(p) ? ' checked' : ''}> <span>${PERMISSION_LABELS[p]}</span></label>`)
    .join('\n');
  return layout(
    name,
    `<main>
<h1>${esc(name)}</h1>
<p class="lead">Địa chỉ email là tài khoản của bạn. Đăng ký xong sẽ có email xác nhận. Xác nhận đăng ký qua link trong email thì operator xem xét và báo kết quả qua email.</p>
${errorBlock(error)}
<form method="post" action="/apply">
<input type="hidden" name="broker" value="${esc(broker.id)}">
<label for="email">Địa chỉ email</label>
<input type="email" name="email" id="email" value="${esc(v.email)}" maxlength="254" autocomplete="email" required>
<label for="name">Họ tên (nên dùng tên thật)</label>
<input type="text" name="name" id="name" value="${esc(v.name)}" maxlength="30" required>
<p class="help">Operator dùng để xác minh đơn và nhận ra bạn trong nhật ký lệnh. Nên dùng tên thật.</p>
<fieldset><legend>Chế độ mong muốn</legend>
${modes}
</fieldset>
<fieldset><legend>Tính năng muốn dùng</legend>
${perms}
</fieldset>
<label for="reason">Lý do đăng ký</label>
<input type="text" name="reason" id="reason" value="${esc(v.reason)}" maxlength="200" required>
${consentFields(broker.notice, v)}
${turnstileWidget(siteKey)}
<button>Đăng ký</button>
</form>
<p class="note">Đã đăng ký rồi hoặc mất combined key thì nhận lại email ở <a href="/recover">nhận lại link</a>.</p>
</main>
${TURNSTILE_SCRIPT}`,
    PUBLIC_CSS,
  );
}

export type RecoverPurpose = 'reissue' | 'stop';

/** brokers: broker của server này (tên server trong tiêu đề, serverName) */
export function recoverFormPage(siteKey: string, brokers: Brokers, values: { email: string; purpose: RecoverPurpose } = { email: '', purpose: 'reissue' }, error?: string): string {
  const radio = (value: RecoverPurpose, label: string) =>
    `<label class="check"><input type="radio" name="purpose" value="${value}"${values.purpose === value ? ' checked' : ''}> <span>${label}</span></label>`;
  return layout(
    `${serverName(brokers)} nhận lại link`,
    `<main>
<h1>Nhận lại link</h1>
<p class="lead">Nhập địa chỉ email đã dùng khi đăng ký. Link phù hợp trạng thái của địa chỉ đó sẽ gửi qua email.</p>
${errorBlock(error)}
<form method="post" action="/recover">
<label for="email">Địa chỉ email</label>
<input type="email" name="email" id="email" value="${esc(values.email)}" maxlength="254" autocomplete="email" required>
<fieldset><legend>Bạn muốn làm gì</legend>
${radio('reissue', 'Nhận lại combined key')}
${radio('stop', 'Yêu cầu ngừng dùng/xóa')}
</fieldset>
${turnstileWidget(siteKey)}
<button>Nhận email</button>
</form>
<p class="note">Chưa đăng ký thì <a href="/apply">đăng ký dùng</a> trước. <a href="/privacy">Thông tin cá nhân</a></p>
</main>
${TURNSTILE_SCRIPT}`,
    PUBLIC_CSS,
  );
}

/** /apply·/recover xong luôn ra màn hình này (giống nhau dù địa chỉ có đăng ký hay không) */
export function sentPage(): string {
  return layout(
    'Đã gửi email',
    `<main>
<h1>Đã gửi email</h1>
<p class="lead">Mở link trong email.</p>
<p class="note">Không thấy email thì kiểm tra hòm thư rác. Cùng một địa chỉ chỉ gửi một lần mỗi 10 phút, tối đa ba lần một ngày.</p>
<p class="note">Không được đưa link trong email cho người khác hay AI agent — hãy tự mở.</p>
</main>`,
    PUBLIC_CSS,
  );
}

// ── Màn hình link email ────────────────────────────────

/** id mục thông báo đã tick, đồng ý cá nhân, xác nhận tuổi */
export interface ConsentValues {
  notices: string[];
  privacy: boolean;
  age: boolean;
}

const NO_CONSENT: ConsentValues = { notices: [], privacy: false, age: false };

/** Mục thông báo trách nhiệm của broker đó, đồng ý cá nhân (xem chi tiết tab mới), xác nhận tuổi */
function consentFields(notice: Notice, v: ConsentValues): string {
  return `<fieldset><legend>Thông báo trách nhiệm (xác nhận từng mục)</legend>
${notice.items.map((n) => checkbox(`notice_${n.id}`, n.text, v.notices.includes(n.id))).join('\n')}
</fieldset>
<fieldset><legend>Thông tin cá nhân và tuổi</legend>
${checkbox('privacy', PRIVACY_CONSENT_TEXT, v.privacy, ' <a href="/privacy" target="_blank" rel="noopener">Xem chi tiết</a>')}
${checkbox('age', AGE_TEXT, v.age)}
</fieldset>`;
}

export type KeyLinkKind = 'invite' | 'reissue';

const KEY_HEADINGS: Record<KeyLinkKind, string> = {
  invite: 'hãy tạo combined key để đưa vào AI agent',
  reissue: 'hãy tạo combined key mới',
};

const KEY_CAUTIONS: Record<KeyLinkKind, string> = {
  invite: '',
  reissue: 'Tạo combined key mới thì combined key đang dùng không dùng được nữa.',
};

/** Thông báo đồng ý lúc đăng ký vẫn áp dụng (thay checkbox) */
const CONSENT_ON_FILE = '<p class="note">Thông báo trách nhiệm và thông tin cá nhân đã đồng ý lúc đăng ký vẫn áp dụng. <a href="/privacy" target="_blank" rel="noopener">Xem thông tin cá nhân</a></p>';

/** Thứ của broker dùng trên màn hình nhập key: tên ngắn (tên server), thông báo, ô key, mảnh màn hình */
export type KeyPageBroker = Pick<Broker<any>, 'id' | 'shortName' | 'notice'> & { keyEntry: Pick<Broker<any>['keyEntry'], 'fields' | 'texts'> };

/** Link mời/cấp lại: nhận key của broker (ô là broker.keyEntry.fields). Chỉ hỏi đồng ý thông báo/cá nhân/tuổi với user chưa có đồng ý phiên bản hiện tại của broker đó */
export function keyEntryPage(kind: KeyLinkKind, user: Pick<User, 'name' | 'mode' | 'consent'>, broker: KeyPageBroker, serverIp: string, mark: BrokerMark, values: ConsentValues = NO_CONSENT, error?: string): string {
  const caution = KEY_CAUTIONS[kind];
  const texts = broker.keyEntry.texts;
  const fields = broker.keyEntry.fields
    .map((f) => `<label for="${esc(f.name)}">${esc(f.label)}</label>
<input type="text" name="${esc(f.name)}" id="${esc(f.name)}" class="mono" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="200" required>`)
    .join('\n');
  return layout(
    `${mark.server} tạo combined key`,
    `<main>
${mark.tag}<h1>${esc(user.name)}, ${KEY_HEADINGS[kind]}</h1>
<p class="lead">${texts.lead(user.mode)}</p>
${caution ? `<p class="caution">${esc(caution)}</p>` : ''}
${errorBlock(error)}
<form method="post">
${fields}
${texts.fieldNote()}
${consentMatches(user.consent, broker) ? CONSENT_ON_FILE : consentFields(broker.notice, values)}
${texts.storage()}
<button>Tạo combined key</button>
</form>
<p class="note">Không được đưa link này cho AI agent — hãy tự mở. Có thể mở lại link cho tới khi tạo xong combined key.</p>

${texts.steps('key', user.mode, serverIp)}
</main>`,
    PUBLIC_CSS,
  );
}

/**
 * Sau khi xác minh key mà có nhiều tài khoản: chọn tài khoản dùng. Giá trị nhập ở màn hình đầu (ô key, tick đồng ý)
 * gửi lại qua ô ẩn. Server không giữ gì giữa hai bước, hiện màn hình này cũng không dùng link (POST cuối kiểm lại key).
 * hidden là tên → giá trị (giá trị esc ở đây). Màn hình này gửi với header no-store như màn hình key
 */
export function accountPickPage(
  kind: KeyLinkKind,
  user: Pick<User, 'name'>,
  hidden: readonly (readonly [string, string])[],
  accounts: readonly { id: string; label: string }[],
  mark: BrokerMark,
  error?: string,
): string {
  const caution = KEY_CAUTIONS[kind];
  return layout(
    'Chọn tài khoản dùng',
    `<main>
${mark.tag}<h1>${esc(user.name)}, hãy chọn tài khoản dùng</h1>
<p class="lead">Có nhiều tài khoản dùng được với key này. Chọn một tài khoản để xem số dư và đặt lệnh sẽ ra combined key. Tài khoản đã chọn gắn ở cuối combined key.</p>
${caution ? `<p class="caution">${esc(caution)}</p>` : ''}
${errorBlock(error)}
<form method="post">
${hidden.map(([name, value]) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`).join('\n')}
<fieldset><legend>Tài khoản</legend>
${accounts.map((a) => `<label class="check"><input type="radio" name="account" value="${esc(a.id)}" required> <span>${esc(a.label)}</span></label>`).join('\n')}
</fieldset>
<button>Tạo combined key</button>
</form>
<p class="note">Đóng màn hình này thì không gì thay đổi. Mở lại link trong email để làm từ đầu.</p>
</main>`,
    PUBLIC_CSS,
  );
}

/** Link đồng ý: chỉ nhận đồng ý toàn bộ thông báo của broker đó và cá nhân/tuổi (không nhập key, combined key giữ nguyên). Tên server trong tiêu đề cũng của broker đó */
export function consentPage(user: Pick<User, 'name'>, broker: Pick<Broker<any>, 'notice'>, mark: BrokerMark, values: ConsentValues = NO_CONSENT, error?: string): string {
  return layout(
    `${mark.server} xác nhận thông báo`,
    `<main>
${mark.tag}<h1>${esc(user.name)}, hãy xác nhận thông báo</h1>
<p class="lead">Hãy xác nhận và đồng ý từng mục thông báo trách nhiệm và thông tin cá nhân. Combined key đang dùng không đổi, dùng tiếp được.</p>
${errorBlock(error)}
<form method="post">
${consentFields(broker.notice, values)}
<button>Tôi đồng ý</button>
</form>
</main>`,
    PUBLIC_CSS,
  );
}

/** Màn hình dùng link bằng một nút (xác nhận/hủy đơn, ngừng dùng). Phải bấm nút (POST) mới thay đổi */
export function linkActionPage(title: string, lead: string, button: string): string {
  return layout(title, `<main>\n<h1>${esc(title)}</h1>\n<p class="lead">${esc(lead)}</p>\n<form method="post">\n<button>${esc(button)}</button>\n</form>\n</main>`, PUBLIC_CSS);
}

/** Sau khi dùng link xác nhận đơn: thông báo tiếp nhận, cách hủy (/recover), nhận key broker trong lúc chờ (texts của broker đăng ký) */
export function confirmedPage(texts: KeyTexts, mode: Mode, serverIp: string, mark: BrokerMark): string {
  return layout(
    'Đã tiếp nhận đăng ký',
    `<main>
${mark.tag}<h1>Đã tiếp nhận đăng ký</h1>
<p class="lead">Đã tiếp nhận đăng ký. Operator xác nhận xong sẽ báo qua email. Muốn hủy thì nhập cùng địa chỉ email ở <a href="/recover">nhận lại link</a> — link hủy sẽ được gửi.</p>
${texts.steps('confirmed', mode, serverIp)}
</main>`,
    PUBLIC_CSS,
  );
}

export function publicMessagePage(title: string, message: string): string {
  return layout(title, `<main>\n<h1>${esc(title)}</h1>\n<p>${esc(message)}</p>\n</main>`, PUBLIC_CSS);
}

/** brokers: broker của server này (tên server trong tiêu đề và câu đầu, serverName) */
export function privacyPage(contact: string | null, brokers: Brokers): string {
  const name = serverName(brokers);
  return layout(
    `${name} thông tin cá nhân`,
    `<main>
<h1>Thông tin cá nhân</h1>
<p class="lead">Thông tin cá nhân mà ${name} dùng cho đăng ký và vận hành.</p>
${PRIVACY_ITEMS.map((item) => `<h2>${esc(item.title)}</h2>\n<p>${esc(item.text)}</p>`).join('\n')}
<h2>Liên hệ</h2>
<p>${contact ? esc(contact) : 'Chưa xác định. Không nhận đăng ký cho tới khi có liên hệ.'}</p>
</main>`,
    PUBLIC_CSS,
  );
}
