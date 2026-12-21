/**
 * Entry point: mặc định chỉ nghe 127.0.0.1 — bên ngoài vào qua reverse proxy/Cloudflare Tunnel, HTTPS bắt buộc.
 */

import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { makeAccessVerifier } from './access.ts';
import { createApp } from './app.ts';
import { OrderLog } from './audit.ts';
import { StockNames } from './stock-names.ts';
import { loadConfig } from './config.ts';
import { purgeAndNotify } from './link-mail.ts';
import { cloudflareSender, Mailer } from './mailer.ts';
import { hasMailDomain, turnstileVerifier } from './public-guard.ts';
import { serverBrokers } from './server-brokers.ts';
import { Store } from './store.ts';

const config = loadConfig();

const adminReady = config.access.teamDomain !== '' && config.access.aud !== '' && config.access.adminEmails.length > 0;
if (!adminReady) {
  console.warn('[stock-openapi-gw] ACCESS_TEAM_DOMAIN / ACCESS_AUD / ADMIN_EMAILS đang trống — trang quản trị đóng.');
}

const store = new Store(join(config.dataDir, 'users.json'));

// Gửi mail: chỉ bật khi đủ EMAIL_*. Trả lời về hòm thư liên hệ của operator
const mailer = config.email
  ? new Mailer({
    file: join(config.dataDir, 'mail.json'),
    send: cloudflareSender({ ...config.email, replyTo: config.operatorContact }),
    now: Date.now,
    budget: config.mailBudget,
  })
  : undefined;

const orderLog = new OrderLog(join(config.dataDir, 'orders.jsonl'));
const stockNames = new StockNames(join(config.dataDir, 'stock-names.json'));

// Mono-broker DNSE. Log chỉ tên broker, không bao giờ log key/token
const brokers = serverBrokers(config);
console.log(`[stock-openapi-gw] broker đăng ký: ${Object.values(brokers).flatMap((b) => (b ? [b.name] : [])).join(', ')}`);

const app = createApp({
  store,
  brokers,
  orderLog,
  stockNames,
  admin: { verify: makeAccessVerifier(config.access) },
  site: { publicOrigin: config.publicOrigin, serverIp: config.serverIp },
  mailer,
  verifyTurnstile: config.turnstile ? turnstileVerifier(config.turnstile.secretKey) : undefined,
  turnstileSiteKey: config.turnstile?.siteKey,
  hasMailDomain,
  operatorContact: config.operatorContact,
});

// Dọn đơn cũ: lúc khởi động và mỗi giờ. Đơn chờ quá 30 ngày tự từ chối bằng mail (ngân sách operator)
const purge = () => {
  purgeAndNotify({ store, mailer, publicOrigin: config.publicOrigin, operatorContact: config.operatorContact })
    .catch((err: unknown) => console.error(`[stock-openapi-gw] dọn đơn thất bại: ${err instanceof Error ? err.name : typeof err}`));
};
purge();
setInterval(purge, 3600_000).unref();

// Nhật ký lệnh giữ 1 năm (/privacy): lúc khởi động và mỗi ngày xóa phần quá hạn. Lỗi chỉ log tên
const ORDER_LOG_KEEP_MS = 365 * 86_400_000;
const pruneOrderLog = () => {
  try {
    orderLog.pruneOlderThan(ORDER_LOG_KEEP_MS);
  } catch (err) {
    console.error(`[stock-openapi-gw] dọn nhật ký lệnh thất bại: ${err instanceof Error ? err.name : typeof err}`);
  }
};
pruneOrderLog();
setInterval(pruneOrderLog, 86_400_000).unref();

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`[stock-openapi-gw] listening on http://${info.address}:${info.port} (public ${config.publicOrigin})`);
});
