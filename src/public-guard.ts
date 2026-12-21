/**
 * Các bộ phận bảo vệ màn hình công khai (/apply, /recover, link POST): khóa IP truy cập, kiểm tra cùng nguồn,
 * đếm lượt theo ngày, xác nhận Turnstile, kiểm tra domain email (MX), giới hạn kích thước body.
 * Header/body/token/IP không ghi vào log. IP chỉ đếm trong bộ nhớ một ngày.
 */

import { promises as dnsPromises } from 'node:dns';
import { isIP } from 'node:net';

export const PUBLIC_BODY_LIMIT = 8 * 1024;

/** 6 thì 4 cụm 16-bit đầu (/64), 4 thì nguyên vẹn. Bỏ khoảng trắng đầu cuối và zone id */
function ipv6Prefix64(ip: string): string {
  let addr = ip.split('%')[0];
  // đuôi dạng chấm (IPv4) thì đổi thành hai khối 16-bit
  const dotted = addr.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const [, head, a, b, c, d] = dotted;
    addr = `${head}${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`;
  }
  const [left, right] = addr.split('::');
  const l = left ? left.split(':') : [];
  const r = right === undefined ? [] : right ? right.split(':') : [];
  const groups = right === undefined ? l : [...l, ...Array<string>(8 - l.length - r.length).fill('0'), ...r];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}

/** Khóa IP truy cập. Chỉ tin cf-connecting-ip (không thay bằng header khác/địa chỉ socket). Không có hoặc không phải IP thì null */
export function clientIpKey(headers: Headers): string | null {
  const raw = headers.get('cf-connecting-ip')?.trim();
  if (!raw) return null;
  const v = isIP(raw.split('%')[0]);
  if (v === 4) return raw;
  if (v === 6) return `${ipv6Prefix64(raw)}::/64`;
  return null;
}

/** Chặn submit tự động từ site khác: Sec-Fetch-Site là same-origin hoặc Origin là địa chỉ ta */
export function sameOrigin(headers: Headers, publicOrigin: string): boolean {
  if (headers.get('sec-fetch-site') === 'same-origin') return true;
  const origin = headers.get('origin');
  return origin !== null && origin === publicOrigin;
}

const VN_MS = 7 * 3600_000;
const vnDay = (ms: number) => new Date(ms + VN_MS).toISOString().slice(0, 10);

/** Lượt theo ngày giờ Việt Nam. Chỉ đếm trong bộ nhớ, qua ngày bỏ phần cũ */
export class DailyCounter {
  private day = '';
  private counts = new Map<string, number>();

  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /** Trong hạn mức thì đếm và true, hết hạn mức thì false */
  hit(key: string, limit: number): boolean {
    this.roll();
    const n = this.counts.get(key) ?? 0;
    if (n >= limit) return false;
    this.counts.set(key, n + 1);
    return true;
  }

  size(): number {
    this.roll();
    return this.counts.size;
  }

  private roll(): void {
    const day = vnDay(this.now());
    if (day !== this.day) {
      this.day = day;
      this.counts.clear();
    }
  }
}

export type VerifyTurnstile = (token: string, ip: string) => Promise<boolean>;

export function turnstileVerifier(secretKey: string, fetchImpl: typeof fetch = fetch): VerifyTurnstile {
  return async (token, ip) => {
    if (!token) return false;
    try {
      const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: secretKey, response: token, remoteip: ip }).toString(),
        signal: AbortSignal.timeout(5000),
      });
      if (res.status !== 200) return false;
      const json = (await res.json()) as { success?: boolean };
      return json.success === true;
    } catch {
      return false;
    }
  };
}

export type HasMailDomain = (domain: string) => Promise<boolean>;

interface Resolver {
  resolveMx(domain: string): Promise<{ exchange: string }[]>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
}

/** Có MX thì true, không thì A/AAAA (quy tắc mặc định của máy chủ mail). Null MX (RFC 7505) và lỗi tra cứu thì false */
export function makeHasMailDomain(resolver: Resolver): HasMailDomain {
  const ok = async (p: () => Promise<unknown[]>) => {
    try {
      return (await p()).length > 0;
    } catch {
      return false;
    }
  };
  return async (domain) => {
    const d = domain.trim();
    if (!d) return false;
    try {
      const mx = await resolver.resolveMx(d);
      if (mx.length > 0) return mx.some((r) => r.exchange !== '' && r.exchange !== '.');
    } catch {
      // không có MX hoặc lỗi: chuyển sang A/AAAA
    }
    return (await ok(() => resolver.resolve4(d))) || (await ok(() => resolver.resolve6(d)));
  };
}

export const hasMailDomain: HasMailDomain = makeHasMailDomain(dnsPromises);
