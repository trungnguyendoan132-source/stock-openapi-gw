/**
 * Kho user/đơn đăng ký/link một lần (một file JSON)
 * - Access token và link token chỉ lưu hash (bản gốc trả về đúng một lần lúc tạo)
 * - Ghi đồng bộ + rename file tạm nên nguyên tử trong event loop
 * - Giả định một tiến trình: kiểm tra trùng và ghi dựa vào đó làm trong một block không `await`
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type Permission = 'info' | 'balance' | 'buy' | 'sell';
export const PERMISSIONS: readonly Permission[] = ['info', 'balance', 'buy', 'sell'];

/** mock = mô phỏng, real = thật. DNSE chỉ có real — giữ type cho tương thích store/admin */
export type Mode = 'mock' | 'real';

/** Mỗi user chỉ dùng một công ty chứng khoán. Relay chuyên biệt Việt Nam: chỉ có DNSE */
export type BrokerId = 'dnse';
export const BROKER_IDS: readonly BrokerId[] = ['dnse'];
/**
 * Tên ngắn của công ty chứng khoán (cùng giá trị Broker.shortName). Dùng trong tiêu đề email/tên người gửi
 * "{tên ngắn} relay server": gọi broker của user/người đăng ký kể cả nơi không có danh sách broker
 */
export const BROKER_SHORT_NAMES: Readonly<Record<BrokerId, string>> = { dnse: 'DNSE' };

function readBroker(v: unknown): BrokerId {
  return BROKER_IDS.find((id) => id === v) ?? 'dnse';
}

/** approved = đã duyệt (chưa cấp khóa) */
export type UserStatus = 'approved' | 'active' | 'suspended';

export interface Consent {
  version: string;
  at: string;
  /** Công ty chứng khoán của thông báo đã đồng ý. Ghi mỗi lần đồng ý mới */
  broker?: BrokerId;
}

export interface User {
  id: string;
  name: string;
  mode: Mode;
  broker: BrokerId;
  permissions: Permission[];
  status: UserStatus;
  /** sha256(access token). null cho tới khi mở link mời */
  tokenHash: string | null;
  /** Vân tay API key dùng đầu tiên. null thì ghim ở lần dùng kế */
  keyPin: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  /** Email ghi lúc đăng ký (chữ thường). User tạo từ màn hình admin thì null tới khi operator nhập */
  email: string | null;
  /** Phiên bản thông báo đã đồng ý và thời điểm (đăng ký, hoặc link mời/cấp lại/đồng ý). Không có thì không dùng được /api */
  consent: Consent | null;
}

/** Trường user đọc từ file lưu. Trường ngoài danh sách (bản cũ để lại) bị bỏ khi đọc */
const USER_FIELDS: readonly (keyof User)[] = [
  'id', 'name', 'mode', 'broker', 'permissions', 'status', 'tokenHash', 'keyPin', 'createdAt', 'lastUsedAt', 'email', 'consent',
];

export interface Application {
  id: string;
  email: string;
  name: string;
  mode: Mode;
  broker: BrokerId;
  permissions: Permission[];
  reason: string;
  consent: Consent;
  state: 'unconfirmed' | 'pending';
  createdAt: string;
  confirmedAt: string | null;
}

export type LinkKind = 'confirm' | 'cancel' | 'invite' | 'reissue' | 'consent' | 'stop';
/** Loại link đọc từ file lưu. Loại ngoài danh sách bị bỏ khi đọc */
const LINK_KINDS: readonly LinkKind[] = ['confirm', 'cancel', 'invite', 'reissue', 'consent', 'stop'];
export type LinkSubject = { applicationId: string } | { userId: string };

interface Link {
  hash: string;
  kind: LinkKind;
  subject: LinkSubject;
  expiresAt: number;
  usedAt: number | null;
}

export interface Meta {
  applyOpen: boolean;
}

interface Data {
  users: User[];
  applications: Application[];
  links: Link[];
  meta: Meta;
}

export type UserPatch = Partial<
  Pick<User, 'name' | 'mode' | 'permissions' | 'status' | 'keyPin' | 'lastUsedAt' | 'consent' | 'email'>
>;

export type ApplicationInput = Omit<Application, 'id' | 'state' | 'createdAt' | 'confirmedAt' | 'broker'> & { broker?: BrokerId };

const DAY_MS = 24 * 60 * 60 * 1000;
const UNCONFIRMED_TTL_MS = DAY_MS;
const PENDING_TTL_MS = 30 * DAY_MS;
const USED_LINK_KEEP_MS = 7 * DAY_MS;

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function newAccessToken(): string {
  return `kgw_${randomBytes(32).toString('base64url')}`;
}

function sameSubject(a: LinkSubject, b: LinkSubject): boolean {
  if ('applicationId' in a) return 'applicationId' in b && a.applicationId === b.applicationId;
  return 'userId' in b && a.userId === b.userId;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Chỉnh JSON đọc được về hình dạng hiện tại. Có sửa gì thì changed */
function migrate(parsed: Record<string, unknown>): { data: Data; changed: boolean } {
  let changed = false;

  const users = (parsed.users as Record<string, unknown>[]).map((raw) => {
    // Chỉ trường đã biết, trường thiếu thì null (user thiếu email/đồng ý thì /api trả 403 tới khi đồng ý)
    const u = Object.fromEntries(USER_FIELDS.map((key) => [key, raw[key] ?? null])) as unknown as User;
    u.broker = readBroker(raw.broker);
    // Trạng thái cũ chưa từng deploy (dừng do trùng key/tài khoản) đọc thành đình chỉ
    if (raw.status === 'conflict') u.status = 'suspended';
    const keys = Object.keys(raw);
    if (keys.length !== USER_FIELDS.length || USER_FIELDS.some((key) => !keys.includes(key)) || u.status !== raw.status || u.broker !== raw.broker) changed = true;
    return u;
  });

  const saved: Link[] = Array.isArray(parsed.links) ? (parsed.links as Link[]) : [];
  // Bỏ link loại không biết: token đó 404 như link không tồn tại
  const links = saved.filter((l) => LINK_KINDS.includes(l.kind));
  if (!Array.isArray(parsed.links) || links.length !== saved.length) changed = true;

  // Có thể còn lời mời tạo khi chạy build cũ nên kiểm tra mỗi lần, chỉ chuyển và lưu khi có
  if (!Array.isArray(parsed.invites)) {
    changed = true;
  } else if (parsed.invites.length > 0) {
    for (const inv of parsed.invites as { codeHash: string; userId: string; expiresAt: number; usedAt: number | null }[]) {
      links.push({ hash: inv.codeHash, kind: 'invite', subject: { userId: inv.userId }, expiresAt: inv.expiresAt, usedAt: inv.usedAt });
    }
    changed = true;
  }

  const applications = Array.isArray(parsed.applications) ? (parsed.applications as Application[]) : [];
  if (!Array.isArray(parsed.applications)) changed = true;
  for (const a of applications) {
    if (!isRecord(a)) continue;
    const broker = readBroker(a.broker);
    if (a.broker !== broker) changed = true;
    a.broker = broker;
  }

  const m = isRecord(parsed.meta) ? parsed.meta : {};
  const meta: Meta = {
    applyOpen: typeof m.applyOpen === 'boolean' ? m.applyOpen : false,
  };
  if (!isRecord(parsed.meta) || JSON.stringify(m) !== JSON.stringify(meta)) changed = true;

  return { data: { users, applications, links, meta }, changed };
}

export class Store {
  private readonly file: string;
  private readonly now: () => number;
  private data: Data;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
    if (!existsSync(file)) {
      this.data = { users: [], applications: [], links: [], meta: { applyOpen: false } };
      return;
    }
    // Ghi đè file không đọc được bằng kho rỗng sẽ làm mất hết user. Không ghi nội dung vào log.
    const unreadable = new Error(`Không đọc được file lưu: ${file}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw unreadable;
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.users)) throw unreadable;
    const { data, changed } = migrate(parsed);
    this.data = data;
    if (changed) this.save();
  }

  listUsers(): User[] {
    return this.data.users;
  }

  getUser(id: string): User | undefined {
    return this.data.users.find((u) => u.id === id);
  }

  findUserByEmail(email: string): User | undefined {
    const e = normalizeEmail(email);
    return this.data.users.find((u) => u.email === e);
  }

  createUser(input: { name: string; mode: Mode; permissions: Permission[]; broker?: BrokerId }): User {
    const user: User = {
      id: randomUUID(),
      name: input.name,
      mode: input.mode,
      broker: input.broker ?? 'dnse',
      permissions: [...input.permissions],
      status: 'active',
      tokenHash: null,
      keyPin: null,
      createdAt: new Date(this.now()).toISOString(),
      lastUsedAt: null,
      email: null,
      consent: null,
    };
    this.data.users.push(user);
    this.save();
    return user;
  }

  /**
   * Đổi email thì hủy mọi link của user đó (link gửi về địa chỉ cũ không dùng được nữa). Lưu một lần.
   * Broker không đổi ở đây (chỉ switchBroker)
   */
  updateUser(id: string, patch: UserPatch): User {
    const user = this.getUser(id);
    if (!user) throw new Error(`không có user: ${id}`);
    if ('broker' in patch) throw new Error('broker chỉ đổi qua switchBroker');
    if (patch.email !== undefined && patch.email !== user.email) this.dropLinksOf({ userId: id });
    Object.assign(user, patch);
    this.save();
    return user;
  }

  /**
   * Đổi broker của user (chỉ operator, đường duy nhất đổi broker). Lưu một lần.
   * Xóa access token, ghim key, đồng ý thông báo; hủy link nhập key/đồng ý chưa dùng.
   * User bị đình chỉ thì giữ nguyên, còn lại thành approved (trước khi nhập key mới).
   * Relay chuyên biệt VN chỉ có một broker nên đường này thực tế không dùng — giữ cho tương thích mã nguồn.
   */
  switchBroker(id: string, broker: BrokerId, mode: Mode, allowed: readonly Permission[]): User {
    const user = this.getUser(id);
    if (!user) throw new Error(`không có user: ${id}`);
    if (user.broker === broker) throw new Error('cùng broker');
    user.broker = broker;
    user.mode = mode;
    user.permissions = user.permissions.filter((p) => allowed.includes(p));
    user.tokenHash = null;
    user.keyPin = null;
    user.consent = null;
    if (user.status !== 'suspended') user.status = 'approved';
    this.data.links = this.data.links.filter(
      (l) => !(l.usedAt === null && (l.kind === 'invite' || l.kind === 'reissue' || l.kind === 'consent') && sameSubject(l.subject, { userId: id })),
    );
    this.save();
    return user;
  }

  deleteUser(id: string): void {
    this.data.users = this.data.users.filter((u) => u.id !== id);
    this.dropLinksOf({ userId: id });
    this.save();
  }

  /** Vân tay key này đã ghim cho user khác cùng broker chưa (bất kể trạng thái). Một key chỉ thuộc một user */
  keyHeldByOther(fingerprint: string, exceptUserId: string, broker: BrokerId): boolean {
    return this.data.users.some((u) => u.id !== exceptUserId && u.broker === broker && u.keyPin === fingerprint);
  }

  // ── Access token ────────────────────────────────────────

  findUserByToken(token: string): User | undefined {
    if (!token) return undefined;
    const hash = sha256(token);
    return this.data.users.find((u) => u.tokenHash === hash);
  }

  /** Cấp access token mới (token cũ vô hiệu ngay). approved → active. Không hồi sinh user bị đình chỉ */
  issueToken(userId: string): string {
    const user = this.getUser(userId);
    if (!user) throw new Error(`không có user: ${userId}`);
    if (user.status === 'suspended') throw new Error(`user đang ở trạng thái ${user.status}`);
    const token = this.setToken(user);
    this.save();
    return token;
  }

  private setToken(user: User): string {
    const token = newAccessToken();
    user.tokenHash = sha256(token);
    if (user.status === 'approved') user.status = 'active';
    return token;
  }

  // ── Link một lần ──────────────────────────────────────

  /**
   * Tạo bản gốc để đưa vào email. Trước commit() không lưu gì nên dù gửi bị chặn hay
   * Thất bại cũng không mất link đã có trong hộp thư. Đối tượng phải tồn tại lúc commit.
   */
  prepareLink(kind: LinkKind, subject: LinkSubject, ttlMs: number): { raw: string; commit(): void } {
    const raw = randomBytes(32).toString('base64url');
    const hash = sha256(raw);
    return {
      raw,
      commit: () => {
        if (!this.subjectExists(subject)) throw new Error('không có đối tượng của link');
        this.data.links = this.data.links.filter(
          (l) => !(l.usedAt === null && l.kind === kind && sameSubject(l.subject, subject)),
        );
        this.data.links.push({ hash, kind, subject: { ...subject }, expiresAt: this.now() + ttlMs, usedAt: null });
        this.save();
      },
    };
  }

  /** Link hiển thị ngay trên màn hình operator: prepare + commit */
  createLink(kind: LinkKind, subject: LinkSubject, ttlMs: number): string {
    const prepared = this.prepareLink(kind, subject, ttlMs);
    prepared.commit();
    return prepared.raw;
  }

  /** Chỉ kiểm tra còn hiệu lực không, không tiêu thụ (phòng GET preview của messenger) */
  peekLink(raw: string): { kind: LinkKind; user?: User; application?: Application } | null {
    const link = this.validLink(raw);
    if (!link) return null;
    if ('userId' in link.subject) {
      const user = this.getUser(link.subject.userId);
      return user ? { kind: link.kind, user } : null;
    }
    const { applicationId } = link.subject;
    const application = this.data.applications.find((a) => a.id === applicationId);
    return application ? { kind: link.kind, application } : null;
  }

  /** Có bản ghi link đã lưu không kể cả đã dùng/hết hạn (chỉ đọc) */
  hasLink(raw: string): boolean {
    if (!raw) return false;
    const hash = sha256(raw);
    return this.data.links.some((l) => l.hash === hash);
  }

  /** Dùng link đúng một lần. Đã dùng/hết hạn/sai loại thì false (không tiêu thụ) */
  useLink(raw: string, kind: LinkKind): boolean {
    const link = this.validLink(raw, kind);
    if (!link || !this.subjectExists(link.subject)) return false;
    link.usedAt = this.now();
    this.save();
    return true;
  }

  /**
   * Dùng link nhập key (mời/cấp lại) trong một block đồng bộ, lưu một lần: dùng link, access token mới, ghi đồng ý.
   * Trả về token gốc mới. Link không hợp lệ hay user bị đình chỉ thì null (không đổi gì).
   * Lưu thất bại thì rollback cả bộ nhớ rồi ném: token mới chưa kịp hiển thị không nằm chỉ trong bộ nhớ làm đứt combined key hiện tại.
   */
  redeemLink(raw: string, kind: 'invite' | 'reissue', consent: Consent): string | null {
    const link = this.validLink(raw, kind);
    const user = link && 'userId' in link.subject ? this.getUser(link.subject.userId) : undefined;
    if (!link || !user || user.status === 'suspended') return null;

    const before = { usedAt: link.usedAt, user: { ...user } };
    link.usedAt = this.now();
    const token = this.setToken(user);
    user.consent = { ...consent };
    try {
      this.save();
    } catch (err) {
      link.usedAt = before.usedAt;
      Object.assign(user, before.user);
      throw err;
    }
    return token;
  }

  private validLink(raw: string, kind?: LinkKind): Link | undefined {
    if (!raw) return undefined;
    const hash = sha256(raw);
    return this.data.links.find(
      (l) => l.hash === hash && l.usedAt === null && l.expiresAt > this.now() && (kind === undefined || l.kind === kind),
    );
  }

  private subjectExists(subject: LinkSubject): boolean {
    return 'userId' in subject
      ? this.getUser(subject.userId) !== undefined
      : this.data.applications.some((a) => a.id === subject.applicationId);
  }

  private dropLinksOf(subject: LinkSubject): void {
    this.data.links = this.data.links.filter((l) => !sameSubject(l.subject, subject));
  }

  // ── Mời (wrapper tương thích /invite/:code cũ) ─────────────────

  /** Trả về mã mời gốc (lưu chỉ hash) */
  createInvite(userId: string, ttlMs: number = DAY_MS): string {
    return this.createLink('invite', { userId }, ttlMs);
  }

  peekInvite(code: string): { user: User } | null {
    const found = this.peekLink(code);
    return found?.kind === 'invite' && found.user ? { user: found.user } : null;
  }

  /** Tiêu thụ lời mời và cấp access token mới. Token cũ vô hiệu ngay. Lời mời của user bị đình chỉ bị từ chối */
  redeemInvite(code: string): { user: User; token: string } | null {
    const link = this.validLink(code, 'invite');
    const user = link && 'userId' in link.subject ? this.getUser(link.subject.userId) : undefined;
    if (!link || !user || user.status === 'suspended') return null;

    link.usedAt = this.now();
    const token = this.setToken(user);
    this.save();
    return { user, token };
  }

  // ── Đơn đăng ký ─────────────────────────────────────────────

  listApplications(): Application[] {
    return this.data.applications;
  }

  findApplicationByEmail(email: string): Application | undefined {
    const e = normalizeEmail(email);
    return this.data.applications.find((a) => a.email === e);
  }

  /**
   * Tạo đơn đăng ký chưa xác nhận email. Đơn chưa xác nhận cùng email thì thay thế.
   * Cho id thì tạo với id đó (cho caller đã chuẩn bị link đưa vào email trước).
   * Email đã có đơn đang chờ hoặc user đang dùng thì throw.
   */
  upsertApplication(input: ApplicationInput, id?: string): Application {
    const email = normalizeEmail(input.email);
    if (this.data.users.some((u) => u.email === email)) throw new Error('email đã có tài khoản');
    const existing = this.data.applications.find((a) => a.email === email);
    if (existing && existing.state !== 'unconfirmed') throw new Error('email đã có đơn đang chờ');

    const appId = id ?? randomUUID();
    if (this.data.applications.some((a) => a.id === appId && a !== existing)) throw new Error('id đơn đã được dùng');

    if (existing) {
      this.data.applications = this.data.applications.filter((a) => a !== existing);
      if (existing.id !== appId) this.dropLinksOf({ applicationId: existing.id });
    }
    const application: Application = {
      id: appId,
      email,
      name: input.name,
      mode: input.mode,
      broker: input.broker ?? 'dnse',
      permissions: [...input.permissions],
      reason: input.reason,
      consent: { ...input.consent },
      state: 'unconfirmed',
      createdAt: new Date(this.now()).toISOString(),
      confirmedAt: null,
    };
    this.data.applications.push(application);
    this.save();
    return application;
  }

  confirmApplication(id: string): void {
    const application = this.data.applications.find((a) => a.id === id);
    if (!application) throw new Error(`không có đơn: ${id}`);
    if (application.state === 'unconfirmed') {
      application.state = 'pending';
      application.confirmedAt = new Date(this.now()).toISOString();
      this.save();
    }
  }

  /** Duyệt: tạo user (approved) và xóa đơn. Chuyển nguyên đồng ý */
  approveApplication(id: string, mode: Mode, permissions: Permission[]): User {
    const application = this.data.applications.find((a) => a.id === id);
    if (!application) throw new Error(`không có đơn: ${id}`);
    // Duyệt đơn chưa xác nhận email là bỏ qua chứng minh sở hữu email
    if (application.state !== 'pending') throw new Error('đơn chưa xác nhận');
    if (this.data.users.some((u) => u.email === application.email)) throw new Error('email đã có tài khoản');

    const user: User = {
      id: randomUUID(),
      name: application.name,
      mode,
      broker: application.broker,
      permissions: [...permissions],
      status: 'approved',
      tokenHash: null,
      keyPin: null,
      createdAt: new Date(this.now()).toISOString(),
      lastUsedAt: null,
      email: application.email,
      consent: { ...application.consent },
    };
    this.data.users.push(user);
    this.removeApplication(id);
    this.save();
    return user;
  }

  deleteApplication(id: string): void {
    this.removeApplication(id);
    this.save();
  }

  private removeApplication(id: string): void {
    this.data.applications = this.data.applications.filter((a) => a.id !== id);
    this.dropLinksOf({ applicationId: id });
  }

  // ── Cài đặt và dọn dẹp ──────────────────────────────────────

  meta(): Meta {
    return { ...this.data.meta };
  }

  setMeta(patch: Partial<Meta>): void {
    Object.assign(this.data.meta, patch);
    this.save();
  }

  /**
   * Đơn chưa xác nhận quá 24 giờ, đơn chờ đã xác nhận quá 30 ngày thì xóa. Link đã dùng/hết hạn xóa sau 7 ngày.
   * Trả về các đơn bị tự động từ chối (đang chờ) để caller gửi email được.
   */
  purgeExpired(): Application[] {
    const now = this.now();
    const rejected: Application[] = [];
    const gone: string[] = [];
    for (const a of this.data.applications) {
      if (a.state === 'unconfirmed' && Date.parse(a.createdAt) + UNCONFIRMED_TTL_MS < now) {
        gone.push(a.id);
      } else if (a.state === 'pending' && Date.parse(a.confirmedAt ?? a.createdAt) + PENDING_TTL_MS < now) {
        gone.push(a.id);
        rejected.push(a);
      }
    }
    for (const id of gone) this.removeApplication(id);
    if (gone.length > 0 || this.pruneLinks()) this.save();
    return rejected;
  }

  /** Bỏ link đã dùng/hết hạn quá 7 ngày. Có thay đổi thì true */
  private pruneLinks(): boolean {
    const cutoff = this.now() - USED_LINK_KEEP_MS;
    const kept = this.data.links.filter((l) => (l.usedAt ?? l.expiresAt) > cutoff);
    const changed = kept.length !== this.data.links.length;
    this.data.links = kept;
    return changed;
  }

  private save(): void {
    this.pruneLinks();
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    // `invites: []` giữ lại để khi rollback về build cũ (deploy lỗi) save() của build đó không chết
    writeFileSync(tmp, JSON.stringify({ ...this.data, invites: [] }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
