/**
 * Công ty chứng khoán mà server đang chạy (src/server.ts) đăng ký. Relay chuyên biệt TTCK Việt Nam:
 * chỉ DNSE. fetchImpl chỉ thay trong test.
 */

import { DnseClient } from './brokers/dnse/client.ts';
import { dnseBroker } from './brokers/dnse/index.ts';
import type { Brokers } from './brokers/types.ts';
import type { Config } from './config.ts';

export function serverBrokers(config: Pick<Config, 'dnse'>, fetchImpl?: typeof fetch): Brokers {
  return {
    dnse: dnseBroker({ client: new DnseClient({ rest: config.dnse.rest, version: config.dnse.version, fetch: fetchImpl }) }),
  };
}
