/**
 * Onboarding DNSE: thông báo trách nhiệm, quyền, nhập key (ô, đọc, chọn tiểu khoản, văn bản màn hình/email), cấu trúc combined key.
 * Combined key: <access token>.<b64url(api_key)>.<b64url(api_secret)>[.<accountNo>]
 * Văn bản màn hình chỉ ghi sự thật về DNSE (nơi lấy key, OTP 8 giờ, không có mô phỏng, server lưu gì).
 */

import { esc } from '../../pages.ts';
import { PERMISSIONS } from '../../store.ts';
import type { BrokerMessages, KeyEntry, KeyTexts } from '../types.ts';
import type { DnseClient } from './client.ts';
import { DnseError } from './errors.ts';
import type { DnseCreds } from './index.ts';
import { DNSE_NOTICE } from './notice.ts';

/** Khi combined key không đúng hình thức DNSE (400) */
export const DNSE_KEY_FORMAT_MESSAGE =
  'Giá trị Authorization phải là "Bearer <access token>.<api_key>.<api_secret>" trong một giá trị duy nhất '
  + '(api_key và api_secret đã mã hóa base64url; nếu đã chọn tiểu khoản thì cuối có ".<tiểu khoản>"). '
  + 'Dùng nguyên văn combined key mà màn hình nhập key tạo ra.';

const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** api key/secret của DNSE là ASCII không khoảng trắng */
const PRINTABLE = /^[\x21-\x7e]+$/;
/** Tiểu khoản DNSE: chuỗi số (thường 10 chữ số) */
export const ACCOUNT_NO = /^[0-9]{6,12}$/;

/** Giải mã một phần base64url; chỉ nhận khi round-trip khớp và nguyên văn là ASCII không khoảng trắng */
export function decodeKeyPart(part: string | undefined): string | null {
  if (part === undefined || !BASE64URL.test(part)) return null;
  const text = Buffer.from(part, 'base64url').toString('utf8');
  if (!PRINTABLE.test(text) || Buffer.from(text, 'utf8').toString('base64url') !== part) return null;
  return text;
}

const encodeKeyPart = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');

const DNSE_MESSAGES: BrokerMessages = {
  keyFormat: DNSE_KEY_FORMAT_MESSAGE,
  keyTaken: 'API key DNSE này đã được đăng ký cho một user khác. Nếu đúng là key của bạn, liên hệ người vận hành.',
  notPinnedKey:
    'Không xác thực được bằng API key DNSE đã đăng ký cho tài khoản này. Kiểm tra xem có nhầm lẫn giữa ô api_key và api_secret không. Nếu đã đổi key, yêu cầu người vận hành "gỡ ghim key" (unpin).',
  keyRefused:
    'DNSE không chấp nhận key này. Kiểm tra: api_key/api_secret có nhập đúng ô không, copy đủ không thiếu ký tự không, key còn hiệu lực trong trang quản lý LightSpeed API của DNSE không.',
  down: 'DNSE hiện không trả lời. Thử lại sau ít phút.',
  pinMismatch: 'Khác với api_key DNSE đã ghim cho access token này. Nếu đổi key, yêu cầu người vận hành gỡ ghim key.',
};

/** Quyền của user DNSE: toàn bộ quyền của relay */
const DNSE_PERMISSIONS = PERMISSIONS;

/** Ô nhập key (tên form, nhãn màn hình) */
const FIELDS = [
  { name: 'apiKey', label: 'DNSE API Key (api_key)', key: 'api_key', empty: 'Nhập api_key của DNSE.' },
  { name: 'apiSecret', label: 'DNSE API Secret (api_secret)', key: 'api_secret', empty: 'Nhập api_secret của DNSE.' },
] as const;

/** Đọc và chuẩn hóa hai giá trị thành phần base64url của combined key */
function readDnseKeys(form: Record<string, unknown>): { parts: string[] } | { error: string } {
  const values = FIELDS.map((f) => String(form[f.name] ?? '').trim());
  for (const [i, f] of FIELDS.entries()) if (!values[i]) return { error: f.empty };
  const parts = values.map(encodeKeyPart);
  for (const [i, f] of FIELDS.entries()) {
    if (decodeKeyPart(parts[i]) !== values[i]) {
      return { error: `${f.key} chỉ gồm chữ cái/số/ký tự không khoảng trắng. Copy nguyên văn từ trang DNSE nhé.` };
    }
  }
  return { parts };
}

/** Các bước lấy key DNSE. last là câu bước cuối */
function dnseSteps(serverIp: string, last: string): string {
  return `<ol class="steps">
<li><strong>${esc('Đăng nhập Entrade X by DNSE, vào mục LightSpeed API (Cài đặt > API) để tạo API Key và API Secret.')}</strong></li>
<li><strong>${esc('Nếu DNSE yêu cầu khai báo IP, thêm IP của server này:')}</strong>
<p><code class="ip">${esc(serverIp)}</code></p></li>
<li><strong>Chọn phương thức xác thực lớp hai: Email OTP hoặc Smart OTP.</strong>
<p>Mỗi lần đặt lệnh cần trading token — lấy được bằng mã OTP, hiệu lực 8 giờ. Agent sẽ hỏi bạn mã OTP khi cần.</p></li>
<li><strong>Không dùng chung key này cho phần mềm khác cùng lúc nếu DNSE giới hạn phiên.</strong></li>
<li><strong>${esc(last)}</strong></li>
</ol>`;
}

const DNSE_TEXTS: KeyTexts = {
  lead: () =>
    `${esc('Nhập api_key và api_secret lấy từ LightSpeed API của DNSE. Combined key (gồm access token nối với hai giá trị này) hiện đúng một lần.')} Nếu tài khoản có nhiều tiểu khoản, sau khi kiểm tra key bạn sẽ chọn tiểu khoản giao dịch. Dán combined key vào ô nhập bảo mật của AI agent (Muse, Grok Bot…) là xong. <b>DNSE không có tài khoản mô phỏng cho API này — mọi lệnh đều là LỆNH THẬT.</b>`,
  fieldNote: () => '<p class="note">api_key ở ô trên, api_secret ở ô dưới. Nhầm hai ô thì DNSE từ chối.</p>',
  storage: () =>
    '<p class="caution"><b>Server lưu: vân tay SHA-256 của api_key, duy nhất một giá trị.</b> Cùng một api_key luôn ra cùng một vân tay, nhờ đó server chặn hai user đăng ký chung một key và phát hiện key bị thay. api_secret không nằm trong vân tay, và chỉ có vân tay thì không gọi được DNSE. api_key/api_secret nguyên văn chỉ dùng để kiểm tra với DNSE và tạo combined key, không lưu lại. Trading token (sau OTP) chỉ nằm trong bộ nhớ server tối đa 8 giờ.</p>',
  steps: (page, _mode, serverIp) => page === 'key'
    ? `<h2>Chưa có API key DNSE?</h2>
${dnseSteps(serverIp, 'Quay lại màn hình này và nhập hai giá trị.')}`
    : `<h2>Trong lúc chờ duyệt</h2>
<p>Khi được duyệt, email mời sẽ có link để nhập api_key và api_secret lấy combined key. Trước đó hãy lấy sẵn key DNSE.</p>
${dnseSteps(serverIp, 'Mở link trong email mời và nhập hai giá trị.')}`,
  keyLayout: (account) =>
    `<p class="anatomy"><span class="t">access token</span>.<span class="a">api_key</span>.<span class="s">api_secret</span>${account ? '.<span class="t">tiểu khoản đã chọn</span>' : ''} (api_key và api_secret đã mã hóa base64url)</p>`,
  ipStep: (serverIp) => `<li><strong>${esc('Nếu DNSE có mục giới hạn IP, kiểm tra IP server này đã được thêm:')}</strong>
<p><code class="ip">${esc(serverIp)}</code></p></li>`,
  rules: () => `<li>api_key thành công đầu tiên sẽ được ghim vào combined key này. Muốn đổi key thì xin người vận hành "gỡ ghim key" và cấp link mời mới.</li>
<li>Trading token hiệu lực 8 giờ — hết hạn agent sẽ hỏi lại mã OTP mới.</li>
<li>DNSE không có mô phỏng: mọi lệnh agent đặt đều là lệnh thật.</li>`,
  mailKeyLine: (kind) => kind === 'invite'
    ? 'Ở link dưới, nhập api_key và api_secret của DNSE để nhận combined key dùng cho AI agent.'
    : 'Ở link dưới, nhập lại key DNSE để nhận combined key mới — combined key đang dùng sẽ vô hiệu.',
};

/** Khi không chọn được tiểu khoản nào cho combined key */
const NO_USABLE_ACCOUNT = 'Không tìm thấy tiểu khoản giao dịch nào dùng được với key này — liên hệ người vận hành.';

/**
 * DNSE từ chối hẳn key? Chỉ khi trả lời 4xx (trừ 429) có mã lỗi — là dấu hiệu key sai/thu hồi.
 * 5xx, timeout, không trả lời thì không kết luận key hỏng.
 */
function isDnseKeyProblem(err: unknown): boolean {
  return err instanceof DnseError && err.answered && err.refused && err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 429;
}

/** Giá trị onboarding của broker DNSE */
export function dnseOnboarding(client: DnseClient) {
  const keyEntry: KeyEntry<DnseCreds> = {
    fields: FIELDS.map(({ name, label }) => ({ name, label })),
    read: readDnseKeys,
    accounts: async (user, creds) => {
      const list = await client.accounts(user.id, creds);
      const dealing = list.filter((a) => a.dealAccount && ACCOUNT_NO.test(a.accountNo));
      if (list.length > 0 && dealing.length === 0) return { error: NO_USABLE_ACCOUNT };
      return dealing.map((a) => ({ id: a.accountNo, label: `Tiểu khoản ${a.accountNo}` }));
    },
    withAccount: (parts, accountId) => [...parts, accountId],
    texts: DNSE_TEXTS,
  };
  return { notice: DNSE_NOTICE, permissions: DNSE_PERMISSIONS, keyEntry, messages: DNSE_MESSAGES, isKeyProblem: isDnseKeyProblem };
}
