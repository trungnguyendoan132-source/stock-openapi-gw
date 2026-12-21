/**
 * Phán định lỗi DNSE. Từ chối (refused) chỉ khi DNSE trả 4xx (trừ 408) kèm thân lỗi đọc được
 * ({ status: "error", code, message } hoặc { status: <số>, code, message }).
 * 5xx, 408, hết giờ, mất kết nối, thân không đọc được là "không rõ" (không biết lệnh đã được tiếp nhận chưa).
 */

import { BrokerError } from '../types.ts';

export interface DnseErrorInit {
  answered: boolean;
  refused: boolean;
  status?: number | null;
  code?: string | null;
}

export class DnseError extends BrokerError {
  readonly answered: boolean;
  readonly refused: boolean;
  /** HTTP status DNSE trả về (không có câu trả lời hoặc relay tự từ chối thì null) */
  readonly status: number | null;
  /** Mã lỗi DNSE (OA-100, OA-400 …). DNSE không cho mã thì null */
  readonly code: string | null;

  constructor(message: string, init: DnseErrorInit) {
    super(message);
    this.answered = init.answered;
    this.refused = init.refused;
    this.status = init.status ?? null;
    this.code = init.code ?? null;
  }

  body(): Record<string, unknown> {
    return this.code === null ? { error: this.message } : { error: this.message, brokerCode: this.code };
  }
}

/** Thân lỗi DNSE đọc được: { status: "error"|number, code, message } */
export function envelopeOf(data: Record<string, unknown> | null): { code: string; message: string } | null {
  if (!data) return null;
  const code = typeof data.code === 'string' && data.code !== '' ? data.code : null;
  const message = typeof data.message === 'string' ? data.message : '';
  if (code === null) return null;
  return { code, message };
}

/**
 * DNSE đã trả lời nhưng không phải thành công. Từ chối chỉ khi 4xx (trừ 408, 429) và đọc được mã lỗi.
 * Còn lại là "không rõ" — đặc biệt với lệnh, vì không biết lệnh đã vào hệ thống chưa.
 */
export function answerError(status: number, data: Record<string, unknown> | null): DnseError {
  const env = envelopeOf(data);
  const refused = status >= 400 && status < 500 && status !== 408 && status !== 429 && env !== null;
  const detail = env ? `${env.message !== '' ? `${env.message} ` : ''}(${env.code})` : `HTTP ${status}`;
  // 4xx kèm mã lỗi là DNSE từ chối yêu cầu; 5xx/408/429 là DNSE lỗi hoặc quá tải — KHÔNG phải từ chối
  const verb = refused ? 'DNSE từ chối yêu cầu' : 'DNSE trả lời lỗi';
  return new DnseError(`${verb}: ${detail}`, { answered: true, refused, status, code: env?.code ?? null });
}

/** Không nhận được câu trả lời (mất mạng, hết giờ) — "không rõ" chứ không phải từ chối */
export function noAnswer(cause: unknown): DnseError {
  const why = cause instanceof Error ? cause.message : String(cause);
  return new DnseError(`DNSE không trả lời (${why}).`, { answered: false, refused: false });
}

/** DNSE trả lời nhưng thân không đọc được theo hình thức đã biết */
export function unreadable(status: number): DnseError {
  return new DnseError(`Không đọc được câu trả lời của DNSE (HTTP ${status}).`, { answered: true, refused: false, status });
}

/**
 * Lệnh chưa được gửi đi (nghẽn hàng đợi, không xác định được tài khoản, thiếu trading token).
 * Vì chắc chắn chưa gửi gì nên là "từ chối" chứ không phải "không rõ".
 */
export function notSent(kind: string, why: string, detail: string | null): DnseError {
  const text = `Không gửi ${kind} tới DNSE (${why}).${detail ? ` ${detail}` : ''} Lệnh này chưa hề được gửi đi.`;
  return new DnseError(text, { answered: true, refused: true });
}
