/**
 * Biến môi trường → cấu hình. API key/secret DNSE của user không nằm ở đây (user gửi theo từng request).
 */

import type { AccessConfig } from './access.ts';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  publicOrigin: string;
  serverIp: string;
  access: AccessConfig;
  /** DNSE OpenAPI. rest: DNSE_REST (bỏ / cuối), version: DNSE_API_VERSION (header version ghim hành vi API) */
  dnse: { rest: string; version: string };
  /** Gửi mail (Cloudflare Email Sending). EMAIL_ACCOUNT_ID, EMAIL_API_TOKEN, EMAIL_FROM đủ cả ba mới bật */
  email: { accountId: string; apiToken: string; from: string } | null;
  /** Liên hệ người vận hành (OPERATOR_CONTACT). reply_to của mail */
  operatorContact: string | null;
  /** Ngân sách mail: theo ngày giờ VN từng loại, và tháng tổng */
  mailBudget: { confirm: number; recover: number; admin: number; monthly: number };
  /** Turnstile của màn hình đăng ký công khai. Đủ hai khóa mới bật */
  turnstile: { siteKey: string; secretKey: string } | null;
}

/**
 * Phần dành riêng trong ngân sách mail người vận hành (mailBudget.admin) mà thông báo từ chối không dùng.
 * Mail duyệt/cấp lại/đồng ý được dùng tới cả phần này
 */
export const ADMIN_MAIL_RESERVE = 10;

type EnvMap = Record<string, string | undefined>;

function required(env: EnvMap, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`Cần biến môi trường ${name}.`);
  return v;
}

function optionalInt(env: EnvMap, name: string, fallback: number): number {
  const v = env[name]?.trim();
  if (!v) return fallback;
  if (!/^[0-9]+$/.test(v)) throw new Error(`Biến môi trường ${name} phải là số nguyên không âm.`);
  return Number(v);
}

/** Địa chỉ DNSE: chỉ https:// (api key/secret/chữ ký không được đi không mã hóa). Bỏ trống = địa chỉ chính thức */
function dnseRest(env: EnvMap): string {
  const v = (env.DNSE_REST?.trim() || 'https://openapi.dnse.com.vn').replace(/\/+$/, '');
  if (!v.startsWith('https://')) throw new Error('Biến môi trường DNSE_REST phải là địa chỉ https:// (bỏ trống = https://openapi.dnse.com.vn).');
  return v;
}

/** Địa chỉ công khai: agent gửi combined key tới địa chỉ này. Chỉ https:// */
function publicOrigin(env: EnvMap): string {
  const v = required(env, 'PUBLIC_ORIGIN').trim().replace(/\/+$/, '');
  if (!v.startsWith('https://')) throw new Error('Biến môi trường PUBLIC_ORIGIN phải là địa chỉ https://.');
  return v;
}

export function loadConfig(env: EnvMap = process.env): Config {
  const emailAccountId = env.EMAIL_ACCOUNT_ID?.trim();
  const emailApiToken = env.EMAIL_API_TOKEN?.trim();
  const emailFrom = env.EMAIL_FROM?.trim();
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim();
  const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim();
  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port: Number(env.PORT ?? 8787),
    dataDir: env.DATA_DIR?.trim() || './data',
    publicOrigin: publicOrigin(env),
    serverIp: required(env, 'SERVER_IP'),
    access: {
      teamDomain: env.ACCESS_TEAM_DOMAIN?.trim() ?? '',
      aud: env.ACCESS_AUD?.trim() ?? '',
      adminEmails: (env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean),
    },
    dnse: {
      rest: dnseRest(env),
      version: env.DNSE_API_VERSION?.trim() || '2026-07-23',
    },
    email: emailAccountId && emailApiToken && emailFrom ? { accountId: emailAccountId, apiToken: emailApiToken, from: emailFrom } : null,
    operatorContact: env.OPERATOR_CONTACT?.trim() || null,
    mailBudget: {
      confirm: optionalInt(env, 'MAIL_DAILY_CONFIRM', 50),
      recover: optionalInt(env, 'MAIL_DAILY_RECOVER', 20),
      admin: optionalInt(env, 'MAIL_DAILY_ADMIN', 30),
      monthly: optionalInt(env, 'MAIL_MONTHLY', 2700),
    },
    turnstile: turnstileSiteKey && turnstileSecretKey ? { siteKey: turnstileSiteKey, secretKey: turnstileSecretKey } : null,
  };
}
