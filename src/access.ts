/**
 * Xác minh đăng nhập Cloudflare Access (cho trang quản trị).
 * Tự kiểm Cf-Access-Jwt-Assertion mà Access chuyển tới origin.
 * Thiếu bất kỳ cấu hình nào thì luôn từ chối (fail-closed).
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface AccessConfig {
  /** ví dụ: myteam.cloudflareaccess.com */
  teamDomain: string;
  /** thẻ AUD của ứng dụng Access */
  aud: string;
  /** email quản trị (cùng danh sách với policy Access) */
  adminEmails: string[];
}

export function makeAccessVerifier(cfg: AccessConfig, keySet?: JWTVerifyGetKey) {
  const team = cfg.teamDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const allowed = new Set(cfg.adminEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const configured = team !== '' && cfg.aud !== '' && allowed.size > 0;
  const issuer = `https://${team}`;
  const keys = keySet ?? (configured ? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)) : undefined);

  return async (jwt: string | undefined): Promise<string | null> => {
    if (!configured || !keys || !jwt) return null;
    try {
      const { payload } = await jwtVerify(jwt, keys, { issuer, audience: cfg.aud, algorithms: ['RS256'] });
      const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
      return allowed.has(email) ? email : null;
    } catch {
      return null;
    }
  };
}
