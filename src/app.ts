/**
 * Định tuyến HTTP
 *  /api/*    AI agent (Muse, Grok Bot…) gọi (Bearer <access token>.<api_key>.<api_secret> một giá trị)
 *  /stock_openapi_gw.py  client python agent tải về dùng nguyên văn
 *  /admin/*  trang quản trị người vận hành (bắt buộc đăng nhập Cloudflare Access, không có thì đóng)
 *  /apply, /apply/sent, /recover, /privacy  đăng ký công khai (apply.ts)
 *  /l/*, /invite/*  link dùng một lần từ mail/người vận hành (links.ts)
 */

import { Hono, type Context } from 'hono';
import { routePath } from 'hono/route';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { publicRoutes } from './apply.ts';
import {
  authenticate, AuthError, BROKER_UNAVAILABLE_MESSAGE, modeUnavailableMessage, NO_TOKEN_MESSAGE, requireAnyPermission, requirePermission, requireUnchanged,
} from './auth.ts';
import { parseOrderFilter, type OrderLog } from './audit.ts';
import { ensureBound, type BindDeps } from './binding.ts';
import { analyzeMarket, analyzeStock, benchmarkIndexOf, barsOf, scanPortfolio } from './analyze/index.ts';
import { sessionContext } from './analyze/session.ts';
import { interpretOpenOrder, amendabilityOf } from './analyze/openorders.ts';
import { atr } from './analyze/indicators.ts';
import { parseScanCodes, pooled, scanRowOf, SCAN_CAP, SCAN_CONCURRENCY, type ScanRow } from './analyze/scan.ts';
import { positionSize, SizeInputError } from './analyze/sizing.ts';
import { tickStep } from './brokers/dnse/orders.ts';
import { searchListing } from './brokers/dnse/listing.ts';
import { statusWord } from './brokers/dnse/account.ts';
import { parseIndexCode } from './brokers/dnse/market.ts';
import type { Feature } from './brokers/features.ts';
import type { Ops } from './brokers/ops.ts';
import { BrokerError, UnsupportedError, UnsupportedValueError, type Broker, type Brokers, type OpCtx } from './brokers/types.ts';
import { clientScript } from './client-script.ts';
import { addNotice, requireConsent } from './consent.ts';
import { guideText } from './guide.ts';
import { skillText } from './skill.ts';
import { linkTtlMs, validity } from './link-mail.ts';
import {
  CHART_UNITS, dateParam, INDEX_CHART_PERIODS, InputError, vnCompactDate, parseAvailable, parseChartQuery, parseCode, parseConfirm, parseOrder, parseSearchQuery,
  STOCK_CHART_PERIODS, type ChartQuery,
} from './input.ts';
import type { Mailer } from './mailer.ts';
import { linkRoutes } from './links.ts';
import { placeOrder, runPrepared, type OrderTools } from './orders.ts';
import { StockNames } from './stock-names.ts';
import { linkCreatedPage } from './admin-pages.ts';
import {
  adminRoutes, adminTop, brokerMissingMessage, formBroker, modeNotOfferedMessage, NO_BROKER_CHOICE, type AdminDeps,
} from './admin-routes.ts';
import { adminPage, COPY_SCRIPT_SRC, messagePage, userOrdersPage } from './pages.ts';
import { hasMailDomain, type HasMailDomain, type VerifyTurnstile } from './public-guard.ts';
import { PERMISSIONS, type BrokerId, type Mode, type Permission, type Store, type User } from './store.ts';

export interface AdminOptions {
  /** Kiểm Access JWT rồi trả email quản trị. Thất bại/chưa cấu hình thì null */
  verify: (jwt: string | undefined) => Promise<string | null>;
}

export interface SiteOptions {
  /** Địa chỉ bên ngoài (ví dụ: https://dnse-gw.example.com). Kiểm Origin của POST quản trị và dùng trong hướng dẫn */
  publicOrigin: string;
  /** IP server user khai báo với DNSE nếu được hỏi */
  serverIp: string;
}

export interface Deps {
  store: Store;
  /** Công ty chứng khoán gắn vào server này. Chọn theo broker của từng user */
  brokers: Brokers;
  /** Nhật ký lệnh (ghi khi đặt lệnh, hiển thị lệnh gần đây ở trang quản trị) */
  orderLog: OrderLog;
  /** Tên mã học được từ câu trả lời tra cứu (dùng trong nhật ký lệnh và trang quản trị). Không có thì chỉ giữ trong bộ nhớ */
  stockNames?: StockNames;
  admin: AdminOptions;
  site: SiteOptions;
  /** Thời điểm hiện tại (ms). Test thay vào (mặc định Date.now) */
  now?: () => number;
  /** Gửi mail (Cloudflare Email Sending + ngân sách). Không có thì đăng ký công khai/nhận lại link đóng */
  mailer?: Mailer;
  /** Kiểm Turnstile của đơn đăng ký công khai */
  verifyTurnstile?: VerifyTurnstile;
  /** Kiểm domain mail (MX). Mặc định tra DNS */
  hasMailDomain?: HasMailDomain;
  turnstileSiteKey?: string;
  /** Liên hệ người vận hành (OPERATOR_CONTACT). Không có thì không mở đăng ký */
  operatorContact?: string | null;
}

/** keyRefused: lý do công ty chứng khoán từ chối key dùng lần đầu ở GET /me (binding chuyển qua). creds: key parseCreds của công ty đó trả về */
type Env = {
  Variables: {
    user: User; broker: Broker<any>; creds: unknown; adminEmail: string; keyRefused: BrokerError | undefined; arrivedAt: number;
    /** /api: hash của access token request này xác thực (so với của user hiện tại ngay trước khi gửi lệnh) */
    authTokenHash: string | null;
  };
};

/** Header chung của trang quản trị/mời */
const PAGE_HEADERS: Record<string, string> = {
  // no-transform: Cloudflare email obfuscation không được sửa HTML (CSP chặn script giải mã khiến địa chỉ bị che khuất)
  'cache-control': 'no-store, no-transform',
  // same-origin: không gửi địa chỉ (link mời…) sang site khác. no-referrer khiến browser gửi Origin "null"
  // cho POST và chính form quản trị cũng bị kiểm Origin dưới chặn.
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
/** Chỉ đơn /apply·/recover: cho phép script và iframe của widget Turnstile */
const TURNSTILE_PAGE_HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  'content-security-policy': `${PAGE_HEADERS['content-security-policy']}; script-src ${TURNSTILE_ORIGIN}; frame-src ${TURNSTILE_ORIGIN}`,
};

/** Chỉ trang combined key: cho phép một script copy theo hash */
const COPY_PAGE_HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  'content-security-policy': `${PAGE_HEADERS['content-security-policy']}; script-src ${COPY_SCRIPT_SRC}`,
};

function page(c: Context, html: string, status: ContentfulStatusCode = 200, opts: { turnstile?: boolean; copyScript?: boolean } = {}) {
  return c.html(html, status, opts.turnstile ? TURNSTILE_PAGE_HEADERS : opts.copyScript ? COPY_PAGE_HEADERS : PAGE_HEADERS);
}

function formValues(v: unknown): string[] {
  return (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(String);
}

function parseUserForm(form: Record<string, unknown>): { name: string; mode: Mode; permissions: Permission[] } {
  const name = String(form.name ?? '').trim().slice(0, 40);
  if (!name) throw new InputError('Nhập tên.');
  const mode: Mode = form.mode === 'mock' ? 'mock' : 'real';
  const picked = new Set(formValues(form.perm));
  return { name, mode, permissions: PERMISSIONS.filter((p) => picked.has(p)) };
}

/** Form user khớp với công ty chứng khoán: mode công ty không có thì 400, quyền công ty không dùng thì bỏ */
function fitBroker<T extends { mode: Mode; permissions: Permission[] }>(broker: Broker<any>, f: T): T {
  if (!broker.modes.includes(f.mode)) throw new InputError(modeNotOfferedMessage(broker, f.mode));
  return { ...f, permissions: f.permissions.filter((p) => broker.permissions.includes(p)) };
}

/**
 * confirm nguyên văn trong body hủy/sửa. Body không phải object thì không có confirm.
 * Lấy ra trước khi gọi công ty chứng khoán: công ty có sửa body thì quyết định gửi cũng không đổi.
 * Kiểm tra (parseConfirm, không thì 400) sau khi công ty đọc body nên thứ tự lỗi body do công ty quyết định
 */
function rawConfirm(body: unknown): unknown {
  return body && typeof body === 'object' ? (body as Record<string, unknown>).confirm : undefined;
}

/** User một request đọc: bản sao đóng băng của bản ghi đã lưu (đóng băng cả danh sách quyền và bản ghi đồng ý bên trong) */
function frozenUser(u: User): User {
  return Object.freeze({
    ...u,
    permissions: Object.freeze([...u.permissions]) as Permission[],
    consent: u.consent && Object.freeze({ ...u.consent }),
  });
}

const LAST_USED_WRITE_MS = 60_000;

/** Số lệnh hiển thị trong trang nhật ký lệnh của một user */
const USER_ORDERS_SHOWN = 500;

export function createApp(deps: Deps) {
  const { store, brokers, orderLog } = deps;
  const now = deps.now ?? Date.now;
  const publicOrigin = deps.site.publicOrigin;
  const binding: BindDeps = { store, brokers };
  /** Xóa bộ nhớ công ty chứng khoán của user (token…). Gọi khi đình chỉ/gỡ ghim key/xóa */
  const dropUser = (u: User) => brokers[u.broker]?.dropUser(u.id);
  /** Nhật ký lệnh, đồng hồ, bảng chống lệnh trùng: một bộ cho một app. src/orders.ts xử lý mọi request lệnh bằng bộ này (không đưa cho công ty chứng khoán) */
  const stockNames = deps.stockNames ?? new StockNames();
  const nameOf = (code: string) => stockNames.get(code);
  const orderTools: OrderTools = { log: orderLog, now, recentOrders: new Map(), nameOf };
  const app = new Hono<Env>();

  app.get('/health', (c) => c.json({ ok: true }));

  // Trang gốc cũng là hướng dẫn: agent chỉ cần biết domain là đọc được ở đây
  app.get('/', (c) => c.text(guideText(deps.site.publicOrigin)));
  app.get('/guide', (c) => c.text(guideText(deps.site.publicOrigin)));
  // Client python dựng sẵn để agent khỏi tự viết mã gọi
  app.get('/stock_openapi_gw.py', (c) => c.text(clientScript(deps.site.publicOrigin)));
  // Skill phân tích đa lớp "Money Hunter" (Agent Skills SKILL.md) cho agent đọc trước khi phân tích/săn lệnh
  app.get('/skill', (c) => c.text(skillText()));

  // ── /admin (đăng nhập Cloudflare Access + chỉ POST cùng nguồn) ──
  const adminGate = async (c: Context<Env>, next: () => Promise<void>) => {
    const email = await deps.admin.verify(c.req.header('cf-access-jwt-assertion'));
    if (!email) return page(c, messagePage('Từ chối truy cập', 'Không xác nhận được đăng nhập quản trị.'), 403);
    if (c.req.method === 'POST' && c.req.header('origin') !== new URL(deps.site.publicOrigin).origin) {
      return page(c, messagePage('Từ chối truy cập', 'Không nhận request từ site khác.'), 403);
    }
    c.set('adminEmail', email);
    await next();
  };
  app.use('/admin', adminGate);
  app.use('/admin/*', adminGate);

  const back = (c: Context) => c.redirect('/admin', 303);
  const userOr404 = (id: string) => {
    const u = store.getUser(id);
    if (!u) throw new InputError('Không có user này.');
    return u;
  };
  /** Công ty chứng khoán đó của server này. Không có thì 400 (không đổi gì và cũng không tạo link) */
  const brokerHere = (id: BrokerId): Broker<any> => {
    const b = brokers[id];
    if (!b) throw new InputError(brokerMissingMessage(id));
    return b;
  };

  const adminDeps: AdminDeps = {
    store, brokers, publicOrigin, mailer: deps.mailer, verifyTurnstile: deps.verifyTurnstile, operatorContact: deps.operatorContact,
  };

  // Nhật ký lệnh: 100 lệnh gần nhất khớp điều kiện trên địa chỉ (broker, user, side, outcome, code)
  app.get('/admin', (c) => {
    const filter = parseOrderFilter(c.req.query());
    const { orders, total } = orderLog.search(filter, 100, nameOf);
    return page(c, adminPage(c.get('adminEmail'), store.listUsers(), orders, adminTop(adminDeps), brokers, orderLog.countsByUser(), { filter, total, users: orderLog.users(), nameOf }));
  });

  // Nhật ký lệnh của một user (USER_ORDERS_SHOWN gần nhất). User đã xóa vẫn xem được nếu còn nhật ký
  app.get('/admin/users/:id/orders', (c) => {
    const id = c.req.param('id');
    const user = store.getUser(id) ?? null;
    const { orders, total } = orderLog.forUser(id, USER_ORDERS_SHOWN);
    if (!user && total === 0) return page(c, messagePage('Không có user', 'Không có user này và cũng không có nhật ký lệnh.'), 404);
    return page(c, userOrdersPage(user, orders, total, brokers, nameOf));
  });

  // Thêm user: công ty chứng khoán của form (thiếu thì DNSE). Công ty đó phải có trên server, mode/quyền khớp theo nó
  app.post('/admin/users', async (c) => {
    const form = await c.req.parseBody({ all: true });
    const id = formBroker(form.broker);
    if (id === null) throw new InputError(NO_BROKER_CHOICE);
    store.createUser({ ...fitBroker(brokerHere(id), parseUserForm(form)), broker: id });
    return back(c);
  });

  // Sửa: không đổi công ty chứng khoán. Mode/quyền khớp theo công ty của user sau khi đọc body
  app.post('/admin/users/:id', async (c) => {
    userOr404(c.req.param('id'));
    const form = await c.req.parseBody({ all: true });
    const u = userOr404(c.req.param('id'));
    store.updateUser(u.id, fitBroker(brokerHere(u.broker), parseUserForm(form)));
    return back(c);
  });

  // Link mời hiển thị một lần trên màn hình. Cùng thời hạn 7 ngày, cùng địa chỉ /l/ với link mời trong mail.
  // Màn hình link dùng công ty chứng khoán của user đó: công ty không có trên server thì không tạo
  app.post('/admin/users/:id/invite', (c) => {
    const u = userOr404(c.req.param('id'));
    const broker = brokerHere(u.broker);
    const ttl = linkTtlMs('invite');
    const raw = store.createLink('invite', { userId: u.id }, ttl);
    return page(c, linkCreatedPage(u, 'invite', `${publicOrigin}/l/${raw}`, validity(ttl), broker), 200, { copyScript: true });
  });

  app.post('/admin/users/:id/suspend', (c) => {
    const u = userOr404(c.req.param('id'));
    store.updateUser(u.id, { status: 'suspended' });
    dropUser(u);
    return back(c);
  });

  // Chỉ khôi phục user bị đình chỉ: có access token thì đang dùng, không thì approved (nhập key qua link mời)
  app.post('/admin/users/:id/resume', (c) => {
    const u = userOr404(c.req.param('id'));
    if (u.status !== 'suspended') throw new InputError('Chỉ khôi phục được user đang bị đình chỉ.');
    store.updateUser(u.id, { status: u.tokenHash ? 'active' : 'approved' });
    return back(c);
  });

  app.post('/admin/users/:id/unpin', (c) => {
    const u = userOr404(c.req.param('id'));
    // Xóa vân tay key. Request tiếp theo của user đó sẽ ghim lại key nó gửi lúc đó
    store.updateUser(u.id, { keyPin: null });
    dropUser(u);
    return back(c);
  });

  app.post('/admin/users/:id/delete', (c) => {
    const u = userOr404(c.req.param('id'));
    store.deleteUser(u.id);
    dropUser(u);
    return back(c);
  });

  // Nhận đăng ký, duyệt/từ chối đăng ký, mail người vận hành (sau adminGate trên)
  app.route('/', adminRoutes(adminDeps, page));

  // ── Đăng ký công khai (bất kỳ ai, chỉ POST cùng nguồn) ─────────────────
  app.route('/', publicRoutes({
    store, brokers, publicOrigin, now,
    mailer: deps.mailer,
    verifyTurnstile: deps.verifyTurnstile,
    hasMailDomain: deps.hasMailDomain ?? hasMailDomain,
    turnstileSiteKey: deps.turnstileSiteKey,
    operatorContact: deps.operatorContact,
  }, page));

  // ── Link dùng một lần /l/:token, mời kiểu cũ /invite/:token (GET chỉ xem, POST dùng một lần) ──
  app.route('/', linkRoutes({ store, brokers, publicOrigin, serverIp: deps.site.serverIp, now, operatorContact: deps.operatorContact }, page));

  // ── /api ─────────────────────────────────────────────
  const api = new Hono<Env>();

  // Ngoài cùng: sau khi có câu trả lời (kể cả lỗi) thêm notice cho user đồng ý thông báo cũ.
  // Relay công khai chuyên biệt DNSE nên không cần giấu tên broker trong câu trả lời.
  const notice = addNotice();
  api.use('*', notice);

  api.use('*', async (c, next) => {
    c.set('arrivedAt', Date.now()); // chờ khớp của lệnh tính từ lúc request đến, trước cả binding
    const { user: record, broker, creds } = authenticate(store, brokers, c.req.raw.headers);
    // User request này đọc là một bản sao đóng băng của bản ghi đã lưu (prove/op của công ty cũng nhận bản này).
    // Không ai được sửa bản ghi đã lưu hay user mà kiểm tra quyền/mode đọc
    const user = frozenUser(record);
    c.set('user', user); // đặt sớm để kể cả khi binding chặn vẫn gắn được notice
    c.set('authTokenHash', user.tokenHash);
    c.set('broker', broker); // notice so với thông báo của công ty này (đặt sớm cùng user)
    const last = user.lastUsedAt ? Date.parse(user.lastUsedAt) : 0;
    if (Date.now() - last > LAST_USED_WRITE_MS) store.updateUser(user.id, { lastUsedAt: new Date().toISOString() });
    // Ghim key trước khi xử lý. Bị chặn thì không xử lý (lệnh không đi bằng key của người khác)
    /**
     * Trong lúc chờ nếu user bị xóa/đình chỉ, gỡ ghim key, hoặc đổi access token/công ty chứng khoán thì xóa
     * những gì request này để lại trong bộ nhớ công ty chứng khoán (token…). dropUser lúc đó không xóa được
     * token request này nhận sau đó
     */
    const forgetIfChanged = () => {
      const current = store.getUser(user.id);
      const same = current && current.status === 'active' && current.broker === broker.id && current.tokenHash === user.tokenHash && current.keyPin === broker.fingerprint(creds);
      if (!same) broker.dropUser(user.id);
    };
    try {
      await ensureBound(binding, user, broker, creds);
    } catch (err) {
      forgetIfChanged();
      // Chỉ GET /me: key dùng lần đầu bị công ty từ chối thì me báo lý do (kiểm tra lần dùng đầu). Không ghim gì cả.
      // Công ty không trả lời (kết nối/hết giờ, không answered) và 403 key của user khác thì ném nguyên văn
      const refusedOnMe = c.req.method === 'GET' && c.req.path === '/api/me' && err instanceof BrokerError && err.answered;
      if (!refusedOnMe) throw err;
      c.set('keyRefused', err);
    }
    // Trong lúc chờ ghim (chứng minh key của công ty) người vận hành có thể đổi quyền/mode — đọc lại và đóng băng sau chờ cuối
    const fresh = frozenUser(store.getUser(user.id) ?? record);
    c.set('user', fresh);
    // Nếu trong lúc đó đổi công ty hoặc mode thì chặn bằng đúng câu trả lời của kiểm tra đầu (authenticate):
    // không dùng công ty/key này để thao tác công ty khác hay mode không có.
    // Đổi công ty làm access token cũng chết thì 401 như request mới
    if (brokers[fresh.broker] !== broker) {
      forgetIfChanged();
      throw fresh.tokenHash !== user.tokenHash ? new AuthError(401, NO_TOKEN_MESSAGE) : new AuthError(403, BROKER_UNAVAILABLE_MESSAGE);
    }
    if (!broker.modes.includes(fresh.mode)) throw new AuthError(403, modeUnavailableMessage(broker, fresh.mode));
    // Đồng ý thông báo sau binding, trước handler (đình chỉ/key user khác trả lời trước câu trả lời đồng ý). So với thông báo của công ty user này
    requireConsent(c, fresh, broker, now());
    c.set('creds', creds);
    try {
      await next();
    } finally {
      forgetIfChanged();
    }
  });

  /** Thứ truyền cho tính năng công ty chứng khoán. user là bản sao đóng băng của request (middleware trên) */
  const ctx = (c: { get: (k: 'user' | 'creds') => unknown }): OpCtx => ({
    user: c.get('user') as User,
    creds: c.get('creds'),
  });

  /**
   * Kiểm tra mã lệnh chung (src/orders.ts) gọi ngay trước khi gửi: user request này vẫn cùng công ty,
   * cùng access token và đang dùng (đình chỉ/đổi công ty/cấp lại key trong lúc chờ tính năng công ty).
   * Không thì ném đúng câu trả lời request mới sẽ nhận.
   * Access token so với token request này đã xác thực (bản sao middleware đọc lại sau có thể mang token vừa cấp lại)
   */
  const unchangedUser = (c: { get: (k: 'user' | 'authTokenHash') => unknown }) => {
    const user = c.get('user') as User;
    const tokenHash = c.get('authTokenHash') as string | null;
    return () => requireUnchanged(store, { id: user.id, broker: user.broker, tokenHash });
  };

  /** Lấy tính năng từ công ty chứng khoán của user. Không có thì 501 trước khi gọi công ty (UnsupportedError) */
  const opOf = <K extends keyof Ops>(c: { get: (k: 'broker') => unknown }, feature: Feature, name: K): NonNullable<Ops<any>[K]> => {
    const broker = c.get('broker') as Broker<any>;
    const op = broker.ops[name];
    if (broker.features[feature] === false || !op) throw new UnsupportedError(broker, feature);
    return op;
  };

  /** Công ty chỉ nhận một số giá trị của tính năng (bảng là mảng) mà giá trị này không có trong bảng thì 400 (UnsupportedValueError). Bảng true thì không làm gì */
  const requireValue = (c: { get: (k: 'broker') => unknown }, feature: Feature, token: string): void => {
    const broker = c.get('broker') as Broker<any>;
    const list = broker.features[feature];
    if (Array.isArray(list) && !list.includes(token)) throw new UnsupportedValueError(broker, feature, list);
  };

  /** Mã chứng khoán của địa chỉ giá — TTCK Việt Nam không có mã ngoại nên luôn kiểm theo chuẩn VN */
  const symbolOf = (c: Context<Env>): string => parseCode(c.req.param('code') ?? '');

  /** Đọc chart query theo từ vựng public API và kiểm kỳ khung/đơn vị có trong bảng công ty đó không */
  const chartQuery = (c: Context<Env>, feature: 'chart' | 'index-chart'): ChartQuery => {
    const periods = feature === 'chart' ? STOCK_CHART_PERIODS : INDEX_CHART_PERIODS;
    const q = parseChartQuery(c.req.query(), periods, vnCompactDate(now()), CHART_UNITS);
    requireValue(c, feature, q.unit === null ? q.period : `${q.period}:${q.unit}`);
    return q;
  };

  api.get('/me', async (c) => {
    const u = c.get('user');
    const broker = c.get('broker');
    const who = { name: u.name, mode: u.mode, permissions: u.permissions };
    // Không đưa tên công ty chứng khoán (broker, brokerName) vào me. Chỉ báo tính năng được phép
    const brokerInfo = { features: broker.features };
    // Số tiểu khoản hỏi công ty chứng khoán. Công ty từ chối thì me vẫn trả 200 kèm lý do vì me dùng để kiểm tra access token.
    // me không trả 501: công ty không có tính năng hỏi tài khoản thì accounts là null
    const refused = c.get('keyRefused');
    if (refused) return c.json({ ...who, accounts: null, accountsError: refused.message, ...brokerInfo });
    const op = broker.ops.accountNumbers;
    if (!op) return c.json({ ...who, accounts: null, ...brokerInfo });
    try {
      const accounts = await op(ctx(c));
      return c.json({ ...who, accounts: accounts.length > 0 ? accounts : null, ...brokerInfo });
    } catch (err) {
      if (!(err instanceof BrokerError)) throw err;
      return c.json({ ...who, accounts: null, accountsError: err.message, ...brokerInfo });
    }
  });

  // Đặt trước /stocks/:code (để "search" không bị đọc thành mã chứng khoán)
  api.get('/stocks/search', async (c) => {
    const op = opOf(c, 'search', 'searchStocks');
    requirePermission(c.get('user'), 'info');
    const q = parseSearchQuery(c.req.query('q'));
    return c.json(stockNames.learnFrom(await op(ctx(c), q)));
  });

  api.get('/stocks/:code', async (c) => {
    const op = opOf(c, 'stock', 'stockInfo');
    requirePermission(c.get('user'), 'info');
    const code = symbolOf(c);
    // Học tên mã trong câu trả lời (dùng cho nhật ký lệnh). Chỉ từ giá hiện tại/tìm mã/danh mục
    return c.json(stockNames.learnFrom(await op(ctx(c), code)));
  });

  api.get('/stocks/:code/chart', async (c) => {
    const op = opOf(c, 'chart', 'stockChart');
    requirePermission(c.get('user'), 'info');
    const code = symbolOf(c);
    return c.json(await op(ctx(c), code, chartQuery(c, 'chart')));
  });

  api.get('/stocks/:code/orderbook', async (c) => {
    const op = opOf(c, 'orderbook', 'orderbook');
    requirePermission(c.get('user'), 'info');
    const code = symbolOf(c);
    return c.json(await op(ctx(c), code));
  });

  api.get('/stocks/:code/profile', async (c) => {
    const op = opOf(c, 'profile', 'stockProfile');
    requirePermission(c.get('user'), 'info');
    const code = symbolOf(c);
    return c.json(await op(ctx(c), code));
  });

  /**
   * GET /api/stocks/:code/packages — gói vay của mã trên tiểu khoản: marginable, tỷ lệ vay/lãi,
   * ngưỡng call margin/force sell, phí giao dịch thật của tài khoản.
   * Agent cần trước khi: chọn loanPackageId override, tư vấn margin, hoặc tính chi phí thật của lệnh.
   */
  api.get('/stocks/:code/packages', async (c) => {
    const op = opOf(c, 'available', 'loanPackages');
    requirePermission(c.get('user'), 'balance');
    const code = symbolOf(c);
    const packages = await op(ctx(c), code);
    if (packages === null) {
      return c.json({ code, packages: null, note: `không lấy được gói vay cho ${code} — mã không giao dịch trên tiểu khoản này hoặc DNSE lỗi; thử lại sau` }, 200);
    }
    const isCash = (r: number | null) => r !== null && r >= 0.999;
    const marginable = packages.some((pkg) => !isCash(pkg.initialRate));
    const cashPackage = packages.find((pkg) => /tiền mặt|tien mat|cash/i.test(pkg.name)) ?? packages.find((pkg) => isCash(pkg.initialRate)) ?? null;
    return c.json({
      code,
      marginable,
      cashPackageId: cashPackage?.id ?? null,
      packages: packages.map((pkg) => ({
        ...pkg,
        /** vay được bao nhiêu % giá trị vị thế: initialRate 0.5 = vay 50% */
        marginLoanPct: pkg.initialRate !== null && pkg.initialRate < 1 ? Math.round((1 - pkg.initialRate) * 1000) / 10 : 0,
        interestRatePctYear: pkg.interestRate !== null ? Math.round(pkg.interestRate * 10000) / 100 : null,
        maintenanceRatePct: pkg.maintenanceRate !== null ? Math.round(pkg.maintenanceRate * 1000) / 10 : null,
        liquidRatePct: pkg.liquidRate !== null ? Math.round(pkg.liquidRate * 1000) / 10 : null,
        buyingFeePct: pkg.buyingFeeRate !== null ? Math.round(pkg.buyingFeeRate * 100000) / 1000 : null,
        sellingFeePct: pkg.sellingFeeRate !== null ? Math.round(pkg.sellingFeeRate * 100000) / 1000 : null,
      })),
      notes: [
        marginable
          ? `${code} ĐƯỢC margin — gói vay có initialRate < 1: marginLoanPct là % giá trị được vay (phần còn lại là tiền mặt tối thiểu)`
          : `${code} KHÔNG được margin trên tiểu khoản này (chỉ có gói tiền mặt) — mua bằng margin sẽ bị DNSE từ chối`,
        'initialRate là tỷ lệ tiền mặt tối thiểu: 1 = tiền mặt 100% (không vay), 0.5 = vay được 50% giá trị vị thế',
        'maintenanceRatePct là ngưỡng tỷ lệ ký quỹ duy trì — tài khoản chạm ngưỡng này bị call margin; liquidRatePct là ngưỡng bị bán giải chấp (force sell) không cần báo trước',
        'buyingFeePct/sellingFeePct là phí giao dịch THẬT của tài khoản theo gói — dùng thay cho ước tính 0.1-0.25% khi tính chi phí lệnh',
        'đặt lệnh mặc định server trung gian tự chọn gói tiền mặt; override bằng loanPackageId trong body buy/sell nếu user muốn vay margin',
      ],
    });
  });

  api.get('/stocks/:code/investors', async (c) => {
    const op = opOf(c, 'investors', 'stockInvestors');
    requirePermission(c.get('user'), 'info');
    const code = parseCode(c.req.param('code'));
    return c.json(await op(ctx(c), code, c.req.query(), vnCompactDate(now())));
  });

  api.get('/index/:code', async (c) => {
    const op = opOf(c, 'index', 'indexInfo');
    requirePermission(c.get('user'), 'info');
    const code = c.req.param('code');
    return c.json(await op(ctx(c), code));
  });

  api.get('/index/:code/chart', async (c) => {
    const op = opOf(c, 'index-chart', 'indexChart');
    requirePermission(c.get('user'), 'info');
    const code = c.req.param('code');
    return c.json(await op(ctx(c), code, chartQuery(c, 'index-chart')));
  });

  // ── Decision-support: phân tích định lượng xác định, chỉ đọc ──────
  // Nến phân tích cố định: ngày, 150 nến (~7 tháng) — đủ cho MA100 và vị trí chu kỳ
  const ANALYSIS_QUERY: ChartQuery = { period: 'day', unit: null, count: 250, date: null };

  /** stockChart op của feature analyze — dùng trong vòng lặp portfolio */
  const brokerOfOps = (c: { get: (k: 'broker') => unknown }) => opOf(c, 'analyze', 'stockChart');

  /** Trạng thái phiên thật của sàn (best-effort, op tùy chọn không thuộc feature) — null thì analyze rơi về logic theo giờ */
  const liveSessionOf = async (c: { get: (k: 'broker') => unknown } & Parameters<typeof ctx>[0]): Promise<{ sessionId: string | null; isWorkingDay: boolean | null } | null> => {
    const broker = c.get('broker') as Broker<any>;
    if (!broker.ops.liveSession) return null;
    try {
      return await broker.ops.liveSession(ctx(c));
    } catch {
      return null;
    }
  };

  /**
   * GET /api/session — trạng thái phiên hiện tại: tên phiên, giờ VN, các thao tác được/không được.
   * Agent gọi trước khi lên kế hoạch giao dịch: phiên định kỳ không hủy/sửa/đặt MP được.
   * Kết hợp trạng thái live từ sàn (trading-session + lịch nghỉ lễ) với logic theo giờ.
   */
  api.get('/session', async (c) => {
    const sessionOp = opOf(c, 'analyze', 'liveSession');
    requirePermission(c.get('user'), 'info');
    let live: { sessionId: string | null; isWorkingDay: boolean | null } | null = null;
    try {
      live = await sessionOp(ctx(c));
    } catch {
      live = null; // lỗi mạng thì rơi về logic theo giờ — vẫn trả phiên hữu ích
    }
    const sc = sessionContext(new Date(now()), live ?? {});
    const inAuction = sc.phase === 'ATO' || sc.phase === 'ATC';
    return c.json({
      phase: sc.phase,
      vnTime: sc.vnTime,
      vnWeekday: sc.vnWeekday,
      isMatchingHours: sc.isMatchingHours,
      isContinuous: sc.isContinuous,
      note: sc.note,
      // Chỉ rõ hai ràng buộc thao tác thật của sàn trong phiên định kỳ — agent cần nhất khi lên kế hoạch
      canAmendOrders: !inAuction,
      acceptsMarketOrders: !inAuction,
      auctionNote: inAuction ? `đang phiên ${sc.phase}: không hủy/sửa được, lệnh MP không được chấp nhận — chờ hết phiên hoặc dùng LO/${sc.phase}` : null,
      live,
      source: live === null ? 'đồng hồ server (sàn không trả lời)' : 'trạng thái live của sàn + giờ VN',
    });
  });

  /**
   * GET /api/analyze/size?entry=&stop=&risk=&target=&code= — toán quản trị rủi ro thuần túy.
   * Không gọi DNSE: phép tính trên con số user nhập. code tùy chọn để cảnh báo bước giá sàn.
   */
  api.get('/analyze/size', async (c) => {
    const chartOp = opOf(c, 'analyze', 'stockChart'); // gate theo feature analyze — endpoint thuần toán nhưng thuộc mặt decision-support
    requirePermission(c.get('user'), 'info');
    const num = (name: string): number | null => {
      const raw = c.req.query(name);
      if (raw === undefined || raw === '') return null;
      const v = Number(raw);
      return Number.isFinite(v) ? v : null;
    };
    try {
      const entry = num('entry');
      let stop = num('stop');
      const risk = num('risk');
      const stopAtr = num('stopAtr');
      const code = c.req.query('code')?.trim().toUpperCase();
      if (stopAtr !== null) {
        // Stop tự động theo ATR14 — đúng quy trình guide khuyên (stop cách entry 1.5-2×ATR) thay vì agent tự tính tay.
        // Chart nghìn đồng → đổi đồng; tròn XUỐNG theo bước giá sàn (stop xa hơn = size nhỏ hơn = chiều an toàn).
        if (stop !== null) return c.json({ error: 'Không truyền đồng thời stop và stopAtr — chọn một: stop tự nhập hoặc stop tự động theo ATR.' }, 400);
        if (!code) return c.json({ error: 'stopAtr cần kèm code để lấy chuỗi nến tính ATR14. Ví dụ: /api/analyze/size?entry=25500&risk=10000000&code=HPG&stopAtr=2' }, 400);
        if (stopAtr <= 0 || stopAtr > 10) return c.json({ error: 'stopAtr là hệ số nhân ATR14 dương, thường 1.5-2 (vượt 10 là vô nghĩa).' }, 400);
        if (entry === null || risk === null) {
          return c.json({ error: 'Cần đủ entry, risk (đồng, số dương) cùng code + stopAtr. Ví dụ: /api/analyze/size?entry=25500&risk=10000000&code=HPG&stopAtr=2' }, 400);
        }
        const chart = await chartOp(ctx(c), code, { period: 'day', unit: null, count: 30, date: null });
        // Chart cổ phiếu đã quy đổi sang ĐỒNG ngay từ tầng parse broker (nghìn đồng × 1000) — KHÔNG nhân lại
        const atr14dong = atr(barsOf(chart), 14);
        if (atr14dong === null) {
          return c.json({ error: `Không đủ nến ngày của ${code} để tính ATR14 (cần ít nhất 15 nến) — nhập stop thủ công thay thế.` }, 422);
        }
        const listed = searchListing(code);
        const rawStop = entry - stopAtr * atr14dong;
        // Tròn xuống theo bước giá sàn — lệnh LO ở stop này phải hợp lệ, và stop xa hơn là chiều an toàn cho size
        const step = listed ? tickStep(listed.exchange, rawStop) : 1;
        stop = Math.floor(rawStop / step) * step;
        if (stop <= 0 || stop >= entry) {
          return c.json({ error: `ATR14 của ${code} quá lớn so với entry: stop tính ra ${Math.round(stop).toLocaleString('vi-VN')}đ không hợp lệ. Kiểm tra lại entry hoặc nhập stop thủ công.` }, 422);
        }
        const result = positionSize({ entry, stop, riskBudget: risk, target: num('target') });
        result.notes.unshift(`stop ${stop.toLocaleString('vi-VN')}đ tự động = entry − ${stopAtr}×ATR14 (${Math.round(atr14dong).toLocaleString('vi-VN')}đ, đã tròn theo bước giá sàn) — stop theo biên lắc thực của mã thay vì con số cảm tính`);
        const result2 = { ...result, atr14: Math.round(atr14dong), stopSource: 'atr' as const };
        if (listed) {
          for (const [label, price] of [['entry', entry]] as const) {
            const stepIn = tickStep(listed.exchange, price);
            if (price % stepIn !== 0) result2.notes.push(`${label} ${price.toLocaleString('vi-VN')}đ không chẵn bước giá ${stepIn}đ của sàn ${listed.exchange} — lệnh LO giá này sẽ bị từ chối`);
          }
        }
        return c.json(result2);
      }
      if (entry === null || stop === null || risk === null) {
        return c.json({ error: 'Cần đủ entry, stop, risk (đồng, số dương). Ví dụ: /api/analyze/size?entry=25500&stop=24000&risk=10000000 — hoặc stop tự động theo ATR: thay stop bằng code + stopAtr=2' }, 400);
      }
      const result = positionSize({ entry, stop, riskBudget: risk, target: num('target') });
      if (code) {
        const listed = searchListing(code);
        if (listed) {
          for (const [label, price] of [['entry', entry], ['stop', stop]] as const) {
            const step = tickStep(listed.exchange, price);
            if (price % step !== 0) result.notes.push(`${label} ${price.toLocaleString('vi-VN')}đ không chẵn bước giá ${step}đ của sàn ${listed.exchange} — lệnh LO giá này sẽ bị từ chối`);
          }
        }
      }
      return c.json(result);
    } catch (err) {
      if (err instanceof SizeInputError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });

  /** best-effort song song: lỗi broker → null, lỗi khác vẫn ném — giữ nguyên ngữ nghĩa try/catch tuần tự cũ */
  const attempt = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof BrokerError)) throw err;
      return null;
    }
  };

  api.get('/analyze/stocks/:code', async (c) => {
    const chartOp = opOf(c, 'analyze', 'stockChart');
    requirePermission(c.get('user'), 'info');
    const code = symbolOf(c);
    const chart = await chartOp(ctx(c), code, ANALYSIS_QUERY);
    // Bốn nguồn best-effort + trạng thái phiên độc lập nhau — song song hết, phân tích nhanh gấp mấy lần tuần tự.
    // Ngữ nghĩa lỗi giữ nguyên: broker lỗi thì nguồn đó null, phân tích vẫn chạy với phần còn lại.
    const mapMinute = (minuteChart: { rows: unknown[] } | null) => minuteChart === null ? null : minuteChart.rows
      .map((r) => r as { time?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown; volume?: unknown })
      .filter((r): r is { time: string; open: number; high: number; low: number; close: number; volume: number } =>
        typeof r.time === 'string' && typeof r.open === 'number' && typeof r.high === 'number' && typeof r.low === 'number' && typeof r.close === 'number' && typeof r.volume === 'number');
    const [info, inv, minuteChart, indexChart, liveSession, book, auction] = await Promise.all([
      // Thiếu giá hiện tại (broker lỗi) vẫn phân tích được phần nến — trần/sàn sẽ null
      attempt(() => opOf(c, 'analyze', 'stockInfo')(ctx(c), code)),
      // Khối ngoại trong ngày (DNSE giới hạn 1 ngày/call nên chỉ lấy phiên hiện tại)
      attempt(() => opOf(c, 'analyze', 'stockInvestors')(ctx(c), code, {}, '') as Promise<{ investors?: Array<{ netQty: number | null }> }>),
      // Nến phút 15' phiên gần nhất — ngữ cảnh intraday: gap, pace khối lượng
      attempt(() => chartOp(ctx(c), code, { period: 'minute', unit: 15, count: 34, date: null })),
      // Chuỗi chỉ số chuẩn THEO SÀN của mã — mã HNX so HNXINDEX chứ không phải VNINDEX
      attempt(() => opOf(c, 'analyze', 'indexChart')(ctx(c), benchmarkIndexOf(searchListing(code)?.exchange), ANALYSIS_QUERY)),
      liveSessionOf(c),
      // Sổ giá hiện tại — cung-cầu tức thời trong phiên
      attempt(() => opOf(c, 'analyze', 'orderbook')(ctx(c), code)),
      // Giá khớp dự kiến phiên định kỳ — chỉ fetch khi đồng hồ VN trong khung ATO/ATC
      // (ngoài khung sàn trả chuỗi cũ của sáng — dữ liệu thiu, fetch làm gì). ATO là 15 phút
      // mở cửa mà agent cần giá dự kiến nhất trong ngày.
      (() => {
        const vnNow = new Date(now() + 7 * 3600_000);
        const mins = vnNow.getUTCHours() * 60 + vnNow.getUTCMinutes();
        const inAuction = (mins >= 540 && mins < 555) || (mins >= 870 && mins < 885);
        if (!inAuction) return Promise.resolve(null);
        const op = opOf(c, 'analyze', 'auctionInfo');
        return op ? attempt(() => op(ctx(c), code)) : Promise.resolve(null);
      })(),
    ]);
    const foreign = inv?.investors?.[0] ?? null;
    const minuteRows = mapMinute(minuteChart);
    const analysis = analyzeStock(code, chart, info, foreign, { live: liveSession ?? {}, minuteRows, indexChart, depth: book, auction: auction ?? null, benchmarkIndex: benchmarkIndexOf(searchListing(code)?.exchange), exchange: searchListing(code)?.exchange ?? null });
    if (!analysis) return c.json({ error: 'Không đủ dữ liệu nến để phân tích (cần ít nhất 20 nến ngày).', code }, 422);
    return c.json(stockNames.learnFrom(analysis));
  });

  // Quét compact nhiều mã một lần — sàng lọc trước khi phân tích sâu 1-2 mã đáng chú ý.
  // Chủ động bỏ nến phút/sổ giá/khối ngoại: scan 30 mã mà kèm các lớp đó là hàng trăm call DNSE (rate-limit),
  // trong khi scan chỉ cần đủ con số để xếp hạng. Chart chỉ số theo sàn fetch một lần dùng chung.
  api.get('/analyze/scan', async (c) => {
    const chartOp = opOf(c, 'analyze', 'stockChart');
    requirePermission(c.get('user'), 'info');
    const codes = parseScanCodes(c.req.query('codes'));
    if (codes.length === 0) {
      return c.json({ error: 'Thiếu tham số codes — danh sách mã cách nhau bởi dấu phẩy. Ví dụ: /api/analyze/scan?codes=HPG,HSG,NKG' }, 400);
    }
    if (codes.length > SCAN_CAP) {
      return c.json({ error: `Tối đa ${SCAN_CAP} mã một lần quét (nhận ${codes.length}) — chia nhỏ danh sách. Giới hạn này giữ scan trong ngưỡng rate-limit của DNSE.` }, 400);
    }
    // Chart chỉ số chuẩn của từng sàn cần thiết — fetch một lần dùng chung cho mọi mã cùng sàn
    const exchanges = [...new Set(codes.map((code) => searchListing(code)?.exchange ?? 'HOSE'))];
    const indexNames = [...new Set(exchanges.map((ex) => benchmarkIndexOf(ex)))];
    const indexEntries = await Promise.all(indexNames.map(async (name) => {
      const chart = await attempt(() => opOf(c, 'analyze', 'indexChart')(ctx(c), name, ANALYSIS_QUERY));
      return [name, chart ?? null] as const;
    }));
    const indexCharts = new Map(indexEntries);
    const live = (await liveSessionOf(c)) ?? {};
    const rows: ScanRow[] = [];
    const errors: Array<{ code: string; error: string }> = [];
    await pooled(codes, SCAN_CONCURRENCY, async (code) => {
      try {
        const exchange = searchListing(code)?.exchange ?? null;
        const [chart, info] = await Promise.all([
          chartOp(ctx(c), code, ANALYSIS_QUERY),
          attempt(() => opOf(c, 'analyze', 'stockInfo')(ctx(c), code)),
        ]);
        const benchmark = benchmarkIndexOf(exchange);
        const analysis = analyzeStock(code, chart, info ?? null, null, {
          live,
          indexChart: indexCharts.get(benchmark) ?? null,
          benchmarkIndex: benchmark,
          exchange,
        });
        if (analysis === null) {
          errors.push({ code, error: 'không đủ dữ liệu nến (cần ít nhất 20 nến ngày)' });
          return;
        }
        rows.push(scanRowOf(analysis, exchange));
      } catch (err) {
        errors.push({ code, error: err instanceof Error ? err.message : 'lỗi không rõ' });
      }
    });
    rows.sort((a, b) => b.score - a.score);
    return c.json(stockNames.learnFrom({
      count: rows.length,
      rows,
      errors,
      note: 'Xếp theo score giảm dần. Scan chỉ sàng lọc — trước khi quyết định hãy phân tích sâu từng mã bằng /api/analyze/stocks/{mã} (đầy đủ nến phút, sổ giá, khối ngoại, mô hình nến).',
    }));
  });

  api.get('/analyze/market', async (c) => {
    const chartOp = opOf(c, 'analyze', 'indexChart');
    requirePermission(c.get('user'), 'info');
    // ?index= chọn sàn: mặc định VNINDEX; mã HNX/UPCOM có regime sàn nhà khác hẳn HOSE
    const indexParam = (c.req.query('index') ?? 'VNINDEX').trim().toUpperCase();
    // Validate trước khi resolve alias — parseIndexCode ném DnseError thành 422, còn input sai
    // cú pháp của agent đáng nhận 400 với thông báo rõ các chỉ số hỗ trợ
    let indexName: string;
    try {
      indexName = parseIndexCode(indexParam);
    } catch {
      indexName = '';
    }
    if (!['VNINDEX', 'HNXINDEX', 'UPCOM'].includes(indexName)) {
      return c.json({ error: `Chỉ số không hỗ trợ cho phân tích thị trường: ${indexParam}. Dùng VNINDEX (mặc định), HNXINDEX hoặc UPCOM.` }, 400);
    }
    // Cấu trúc blue-chip theo sàn: VNINDEX so VN30, HNXINDEX so HNX30; UPCOM không có chỉ số blue-chip
    const bluechipIndex = indexName === 'VNINDEX' ? 'VN30' : indexName === 'HNXINDEX' ? 'HNX30' : null;
    const chart = await chartOp(ctx(c), indexName, ANALYSIS_QUERY);
    const [info, minuteChart, liveSession, bluechipChart] = await Promise.all([
      attempt(() => opOf(c, 'analyze', 'indexInfo')(ctx(c), indexName)),
      // Nến phút 15' của chỉ số — gap/pace toàn thị trường
      attempt(() => chartOp(ctx(c), indexName, { period: 'minute', unit: 15, count: 34, date: null })),
      liveSessionOf(c),
      // Chỉ số blue-chip của sàn — cấu trúc dòng tiền theo vốn hóa
      bluechipIndex !== null
        ? attempt(() => chartOp(ctx(c), bluechipIndex, ANALYSIS_QUERY))
        : Promise.resolve(null),
    ]);
    const minuteRows = minuteChart === null ? null : minuteChart.rows
      .map((r) => r as { time?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown; volume?: unknown })
      .filter((r): r is { time: string; open: number; high: number; low: number; close: number; volume: number } =>
        typeof r.time === 'string' && typeof r.open === 'number' && typeof r.high === 'number' && typeof r.low === 'number' && typeof r.close === 'number' && typeof r.volume === 'number');
    return c.json(analyzeMarket(info, chart, { live: liveSession ?? {}, minuteRows, vn30Chart: bluechipChart }));
  });

  api.get('/analyze/portfolio', async (c) => {
    const balanceOp = opOf(c, 'analyze', 'balance');
    requirePermission(c.get('user'), 'balance');
    const balance = stockNames.learnFrom(await balanceOp(ctx(c)));
    // Quyền + margin account-wide (best-effort song song): rủi ro mất tiền thật phải hiện trong rà soát
    const [live0, rights, loans] = await Promise.all([
      liveSessionOf(c),
      attempt(() => opOf(c, 'analyze', 'corporateActions')(ctx(c))) as Promise<{ warnings: string[]; pendingCount: number } | null>,
      attempt(() => opOf(c, 'analyze', 'loans')(ctx(c))) as Promise<{ warnings: string[]; totalRemainPrincipal: number | null } | null>,
    ]);
    const live = live0 ?? {};
    // Chỉ số chuẩn THEO SÀN của từng mã: danh mục thường một hai sàn nên fetch song song
    // tối đa 3 chỉ số (VNINDEX/HNXINDEX/UPCOM) thay vì một lần nhưng sai chuẩn cho mã HNX/UPCOM.
    const needed = [...new Set(balance.holdings.slice(0, 10).map((h) => benchmarkIndexOf(searchListing(h.code)?.exchange)))];
    const indexCharts = new Map<string, unknown>();
    await Promise.all(needed.map(async (idx) => {
      try {
        indexCharts.set(idx, await opOf(c, 'analyze', 'indexChart')(ctx(c), idx, ANALYSIS_QUERY));
      } catch (err) {
        if (!(err instanceof BrokerError)) throw err;
      }
    }));
    // Phân tích từng mã trong danh mục (tối đa 10) — song song: mỗi mã một chart, độc lập nhau.
    // Tuần tự trước đây khiến danh mục 10 mã chờ 10 round-trip nối tiếp.
    const chartOp = brokerOfOps(c);
    const scores = new Map<string, import('./analyze/index.ts').StockAnalysis | null>();
    await Promise.all(balance.holdings.slice(0, 10).map(async (h) => {
      try {
        const benchmark = benchmarkIndexOf(searchListing(h.code)?.exchange);
        const chart = await chartOp(ctx(c), h.code, ANALYSIS_QUERY);
        scores.set(h.code, analyzeStock(h.code, chart, null, null, {
          live,
          indexChart: (indexCharts.get(benchmark) ?? null) as import('./brokers/results.ts').IndexChartResult | null,
          benchmarkIndex: benchmark,
          exchange: searchListing(h.code)?.exchange ?? null,
        }));
      } catch {
        scores.set(h.code, null);
      }
    }));
    return c.json(scanPortfolio(balance, scores, { rights, loans }));
  });

  api.get('/balance', async (c) => {
    const op = opOf(c, 'balance', 'balance');
    requirePermission(c.get('user'), 'balance');
    return c.json(stockNames.learnFrom(await op(ctx(c))));
  });

  api.get('/loans', async (c) => {
    const op = opOf(c, 'balance', 'loans');
    requirePermission(c.get('user'), 'balance');
    return c.json(stockNames.learnFrom(await op(ctx(c))));
  });

  api.get('/rights', async (c) => {
    const op = opOf(c, 'balance', 'corporateActions');
    requirePermission(c.get('user'), 'balance');
    return c.json(stockNames.learnFrom(await op(ctx(c))));
  });

  api.get('/cash', async (c) => {
    const op = opOf(c, 'cash', 'cash');
    requirePermission(c.get('user'), 'balance');
    return c.json(await op(ctx(c)));
  });

  api.get('/history', async (c) => {
    const op = opOf(c, 'history', 'orderHistory');
    requirePermission(c.get('user'), 'balance');
    return c.json(await op(ctx(c), c.req.query(), vnCompactDate(now())));
  });

  // Tra cứu lệnh: chỉ cần một trong balance/buy/sell. Đường dẫn cố định đặt trước /orders/:orderNo
  const ORDER_VIEW: Permission[] = ['balance', 'buy', 'sell'];

  api.get('/orders/open', async (c) => {
    const op = opOf(c, 'orders', 'openOrders');
    const infoOp = opOf(c, 'analyze', 'stockInfo'); // giá hiện tại cho diễn giải — feature analyze của DNSE luôn có
    const liveOp = opOf(c, 'analyze', 'liveSession');
    requireAnyPermission(c.get('user'), ORDER_VIEW);
    const result = await op(ctx(c));
    // Lệnh mở thô không nói gì về khả năng khớp — bổ sung khoảng cách giá thị trường, tiến độ khớp, tuổi lệnh.
    // Best-effort: giá không lấy được thì thiếu trường giá chứ không 5xx. Tối đa 10 mã khác nhau, song song.
    const codes = [...new Set(result.orders.map((o) => o.code))].slice(0, 10);
    const prices = new Map<string, number | null>();
    await Promise.all(codes.map(async (code) => {
      try {
        prices.set(code, (await infoOp(ctx(c), code)).price ?? null);
      } catch {
        prices.set(code, null);
      }
    }));
    const d = new Date(now() + 7 * 3600_000);
    const nowMinutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    // Cờ sửa/hủy ngay lúc này — phiên khớp định kỳ của HOSE/HNX chặn mọi thao tác.
    // Mirror logic chặn trong cancelOrAmend: chỉ khi sàn xác nhận qua trading-session live.
    let auctionPhase: 'ATO' | 'ATC' | null = null;
    try {
      const live = await liveOp(ctx(c));
      auctionPhase = live?.sessionId === '10' ? 'ATO' : live?.sessionId === '30' ? 'ATC' : null;
    } catch {
      auctionPhase = null;
    }
    for (const row of result.orders) {
      const listed = searchListing(row.code);
      const amend = amendabilityOf(statusWord(row.status), auctionPhase, listed?.exchange ?? null);
      row.canAmend = amend.canAmend;
      row.canCancel = amend.canCancel;
      row.amendNote = amend.reason;
      if (!prices.has(row.code)) continue;
      const enrich = interpretOpenOrder(row, prices.get(row.code) ?? null, nowMinutes);
      row.marketPrice = enrich.marketPrice;
      row.distancePct = enrich.distancePct;
      row.fillPct = enrich.fillPct;
      row.openMinutes = enrich.openMinutes;
      row.note = enrich.note;
    }
    return c.json(result);
  });

  // Không có ngày hoặc ngày hôm nay thì khớp hôm nay, ngày quá khứ thì khớp từng lệnh của ngày đó
  api.get('/orders/filled', async (c) => {
    // Dùng đường nào phải đọc ngày mới biết nhưng ngày đọc sau kiểm tra quyền nên lấy cả hai trước
    const todayOp = opOf(c, 'orders', 'filledOrders');
    const pastOp = opOf(c, 'orders', 'fillsOn');
    requireAnyPermission(c.get('user'), ORDER_VIEW);
    const date = dateParam(c.req.query('date'), 'date');
    if (date === null || date === vnCompactDate(now())) {
      return c.json(await todayOp(ctx(c)));
    }
    return c.json(await pastOp(ctx(c), date));
  });

  api.get('/orders/available', async (c) => {
    const op = opOf(c, 'available', 'available');
    const q = parseAvailable(c.req.query());
    requirePermission(c.get('user'), q.side);
    return c.json(await op(ctx(c), q));
  });

  api.get('/orders/stop', async (c) => {
    const op = opOf(c, 'orders', 'stopOrders');
    requireAnyPermission(c.get('user'), ORDER_VIEW);
    return c.json(await op(ctx(c)));
  });

  for (const side of ['buy', 'sell'] as const) {
    api.post(`/orders/${side}`, async (c) => {
      opOf(c, 'order', 'beginOrder'); // không có thì 501 trước cả xem trước
      requirePermission(c.get('user'), side);
      const order = parseOrder(await c.req.json().catch(() => null));
      requireValue(c, 'order', order.type);
      // Xem trước/chống trùng/ghi log/gửi đúng một lần ở đây độc lập công ty chứng khoán (công ty chỉ gửi và kiểm tra khớp)
      const r = await placeOrder(c.get('broker'), ctx(c), side, order, orderTools, unchangedUser(c), c.get('arrivedAt'));
      return c.json(r.body, r.status);
    });
  }

  // Body hủy/sửa chứa giá trị theo hình thức công ty (mã lệnh…) nên công ty đọc và chỉ mô tả thành PreparedOrder.
  // Gửi hay không (confirm) lấy giá trị gốc từ body trước khi gọi công ty, kiểm tra sau khi công ty dựng PreparedOrder.
  // Xem trước/chống trùng/ghi log/gửi đúng một lần như mua/bán (runPrepared)
  for (const action of ['cancel', 'modify'] as const) {
    api.post(`/orders/${action}`, async (c) => {
      const op = opOf(c, 'amend', 'amendOrder');
      requireAnyPermission(c.get('user'), ['buy', 'sell']);
      const body: unknown = await c.req.json().catch(() => null);
      const confirm = rawConfirm(body);
      const prepared = await op(ctx(c), action, body);
      const r = await runPrepared(c.get('broker'), ctx(c), prepared, parseConfirm(confirm), orderTools, unchangedUser(c));
      return c.json(r.body, r.status);
    });
  }

  // Mã lệnh theo hình thức công ty nên truyền nguyên văn cùng mã chứng khoán (lỗi mã lệnh trước)
  api.get('/orders/:orderNo', async (c) => {
    const op = opOf(c, 'orders', 'orderStatus');
    const infoOp = opOf(c, 'analyze', 'stockInfo');
    const liveOp = opOf(c, 'analyze', 'liveSession');
    requireAnyPermission(c.get('user'), ORDER_VIEW);
    const rawCategory = c.req.query('category');
    if (rawCategory !== undefined && rawCategory !== '' && rawCategory !== 'normal' && rawCategory !== 'stop') {
      throw new InputError("category phải là 'normal' (mặc định) hoặc 'stop'.");
    }
    const category = rawCategory === 'stop' ? 'stop' : rawCategory === 'normal' ? 'normal' : undefined;
    const result = await op(ctx(c), c.req.param('orderNo'), c.req.query('code') ?? '', category);
    // Lệnh STOP: broker đã diễn giải đủ (stopPrice/conditionOperator/durationDateTime, note, canCancel)
    // — không enrich theo kiểu lệnh thường (khoảng cách giá/tiến độ khớp không có nghĩa với STOP)
    if (category === 'stop' || result.category === 'stop') return c.json(result);
    // Diễn giải mọi trạng thái — lệnh còn mở cần khoảng cách giá để quyết định chờ/sửa/hủy,
    // lệnh bị từ chối/hết hạn cần lý do và hướng xử lý tiếp theo. Best-effort.
    if (result.status !== null) {
      const alive = result.status === 'open' || result.status === 'partial';
      let marketPrice: number | null = null;
      if (alive) {
        try {
          marketPrice = (await infoOp(ctx(c), result.code)).price ?? null;
        } catch {
          marketPrice = null;
        }
      }
      let auctionPhase: 'ATO' | 'ATC' | null = null;
      try {
        const live = await liveOp(ctx(c));
        auctionPhase = live?.sessionId === '10' ? 'ATO' : live?.sessionId === '30' ? 'ATC' : null;
      } catch {
        auctionPhase = null;
      }
      const d = new Date(now() + 7 * 3600_000);
      const nowMinutes = d.getUTCHours() * 60 + d.getUTCMinutes();
      const enrich = interpretOpenOrder(
        {
          orderNo: result.orderNo, code: result.code, side: result.side ?? null, status: result.status,
          orderQty: result.orderQty, orderPrice: result.price ?? null, filledQty: result.filledQty, time: result.time ?? null,
          error: result.error ?? null,
        },
        marketPrice, nowMinutes,
      );
      const listed = searchListing(result.code);
      const amend = amendabilityOf(result.status, auctionPhase, listed?.exchange ?? null);
      return c.json({
        ...result,
        marketPrice: enrich.marketPrice, distancePct: enrich.distancePct, fillPct: enrich.fillPct, openMinutes: enrich.openMinutes, note: enrich.note,
        canAmend: amend.canAmend, canCancel: amend.canCancel, amendNote: amend.reason,
      });
    }
    return c.json(result);
  });

  // ── OTP trading token ────────────────────────────────
  // Đặt/sửa/hủy lệnh cần trading token (hiệu lực 8 giờ) có được sau xác thực OTP.
  // Luồng email: POST /otp/email -> user đọc mail lấy mã -> POST /otp/verify {otpType, passcode}
  // Luồng smart OTP: POST /otp/smart -> long-poll chờ user duyệt trong app EntradeX (không cần gõ mã)
  api.get('/otp', async (c) => {
    const op = opOf(c, 'otp', 'otpStatus');
    requireAnyPermission(c.get('user'), ['buy', 'sell']);
    return c.json(await op(ctx(c)));
  });

  api.post('/otp/email', async (c) => {
    const op = opOf(c, 'otp', 'otpRequestEmail');
    requireAnyPermission(c.get('user'), ['buy', 'sell']);
    return c.json(await op(ctx(c)));
  });

  api.post('/otp/verify', async (c) => {
    const op = opOf(c, 'otp', 'otpVerify');
    requireAnyPermission(c.get('user'), ['buy', 'sell']);
    const body: unknown = await c.req.json().catch(() => null);
    return c.json(await op(ctx(c), body));
  });

  api.post('/otp/smart', async (c) => {
    const op = opOf(c, 'otp', 'otpSmartHandoff');
    requireAnyPermission(c.get('user'), ['buy', 'sell']);
    return c.json(await op(ctx(c)));
  });

  app.route('/api', api);

  app.notFound((c) => c.json({ error: 'Không có địa chỉ này.' }, 404));

  app.onError((err, c) => {
    if (err instanceof AuthError) return c.json({ error: err.message }, err.status);
    if (err instanceof InputError) return c.json({ error: err.message }, 400);
    if (err instanceof UnsupportedError) {
      return c.json({ error: err.message, code: 'NOT_SUPPORTED', broker: err.broker.id, feature: err.feature }, 501);
    }
    if (err instanceof UnsupportedValueError) {
      return c.json({ error: err.message, code: 'NOT_SUPPORTED', broker: err.broker.id, feature: err.feature, allowed: err.allowed }, 400);
    }
    if (err instanceof BrokerError) return c.json(err.body(), err.refused ? 422 : 503);
    // Không ghi header/body request (có key). Thay địa chỉ bằng route pattern, thay message bằng tên lỗi
    // (địa chỉ và message lỗi có thể chứa token link)
    console.error(`[app] ${c.req.method} ${routePath(c)} ${err.name}`);
    return c.json({ error: 'Lỗi server.' }, 500);
  });

  return app;
}
