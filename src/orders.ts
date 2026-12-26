/**
 * Luồng lệnh không broker nào bỏ qua được. Mọi yêu cầu lệnh (mua/bán/hủy/sửa) đều qua file này:
 * xem trước (không confirm thì không gửi), chặn trùng lệnh trong 10 giây, nhật ký lệnh, gửi đúng một lần (phân biệt từ chối/không rõ).
 * Mua/bán (placeOrder): broker chỉ gửi và xác nhận khớp (phiên của Ops.beginOrder).
 * Hủy/sửa (runPrepared): broker đọc thân request rồi mô tả thành PreparedOrder, còn gửi hay không do đây quyết.
 */

import type { OrderEntry, OrderLog } from './audit.ts';
import { BrokerError, type Broker, type OpCtx } from './brokers/types.ts';
import { ORDER_TYPE_INFO, type OrderInput } from './input.ts';
import { orderSessionNote } from './analyze/session.ts';

/** Trạng thái phiên thật từ sàn (best-effort) — broker không hỗ trợ hoặc lỗi mạng thì rơi về logic theo giờ */
async function liveSessionOf<C>(port: Broker<C>, ctx: OpCtx<C>): Promise<{ sessionId: string | null; isWorkingDay: boolean | null } | null> {
  if (!port.ops.liveSession) return null;
  try {
    return await port.ops.liveSession(ctx);
  } catch {
    return null;
  }
}
import type { BrokerId } from './store.ts';

/** Những gì các tính năng lệnh dùng chung trong một app (createApp tạo, chỉ file này dùng — không đưa cho broker) */
export interface OrderTools {
  log: OrderLog;
  now: () => number;
  /** Lệnh mua/bán đã gửi gần đây → mốc gửi (không gửi lại lệnh giống hệt trong 10 giây) */
  recentOrders: Map<string, number>;
  /** Mã cổ phiếu → tên server biết (ghi kèm vào nhật ký). Không hỏi broker */
  nameOf?: (code: string) => string | undefined;
}

/** Ô tên mã ghi vào nhật ký: chỉ khi biết tên */
function nameField(tools: OrderTools, code: string): { name?: string } {
  const name = tools.nameOf?.(code);
  return name ? { name } : {};
}

/** n: tên ngắn công ty chứng khoán (Broker.shortName) */
const unknownMessage = (n: string) =>
  `Không nhận được trả lời của ${n} nên không rõ lệnh đã được tiếp nhận chưa. Kiểm tra danh mục hoặc sổ lệnh trước, rồi hỏi user có đặt lại không.`;

const DUPLICATE_WINDOW_MS = 10_000;
/** n: tên ngắn công ty chứng khoán (Broker.shortName) */
const duplicateMessage = (n: string) => `Lệnh giống hệt (mã·khối lượng·loại·giá) vừa gửi trong 10 giây nên đã chặn. Chưa gửi gì tới ${n}. `
  + 'Kiểm tra lệnh trước đã vào chưa bằng order-status, orders, fills rồi hẵng hỏi user nếu thật sự muốn đặt thêm một lần nữa.';

/** true nếu lệnh giống hệt vừa gửi trong 10 giây. Không thì ghi nhận lệnh đang gửi (bất kể kết quả) */
export function isDuplicate(tools: OrderTools, key: string): boolean {
  const now = tools.now();
  for (const [k, at] of tools.recentOrders) if (now - at >= DUPLICATE_WINDOW_MS) tools.recentOrders.delete(k);
  if (tools.recentOrders.has(key)) return true;
  tools.recentOrders.set(key, now);
  return false;
}

/** Chữ của giá trị bị ném. Đọc mà bị ném (Object.create(null)…) hoặc không phải chuỗi thì null */
function textOf(e: unknown): string | null {
  try {
    const text = e instanceof Error ? e.message : String(e);
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

/** Giá trị bị ném → chữ dùng cho nhật ký/trả lời. Không đọc được thì dùng chữ cố định */
function errorText(e: unknown): string {
  return textOf(e) ?? 'lỗi không rõ';
}

/** Broker trả lời từ chối thì trả câu đó, không thì null. Không đọc được refused/chữ thì không coi là từ chối (không biết tiếp nhận chưa) */
function refusalText(e: unknown): string | null {
  try {
    return e instanceof BrokerError && e.refused ? textOf(e) : null;
  } catch {
    return null;
  }
}

/** Bản sao của o bỏ keys (giá trị broker không ghi đè ô do code chung định). Thứ tự ô còn lại giữ nguyên */
function without<T extends object, K extends string>(o: T, keys: readonly K[]): Omit<T, K> {
  const copy = { ...o } as Record<string, unknown>;
  for (const k of keys) delete copy[k];
  return copy as Omit<T, K>;
}

/**
 * Bản sao qua vòng JSON ghi/đọc. Nhật ký/trả lời chỉ dùng bản sao này (để lần sau không bị ném hay ra giá trị khác: getter/toJSON chỉ chạy một lần ở đây).
 * Không ghi JSON được (BigInt, getter ném…) thì ném. undefined giữ nguyên (giá trị rơi mất trong JSON)
 */
function jsonCopy<T>(value: T): T {
  const text = JSON.stringify(value);
  return (text === undefined ? undefined : JSON.parse(text)) as T;
}

/** Trước khi gửi: bản sao JSON của giá trị sẽ dùng cho nhật ký/trả lời dù kết quả nào. Không sao chép được thì ném 500 — không gửi không ghi */
function beforeSend<T>(values: T): T {
  try {
    return jsonCopy(values);
  } catch {
    throw new Error('giá trị lệnh không ghi log hay trả lời được nên không gửi');
  }
}

/** Bản sao JSON là object thì trả các ô của nó, không thì rỗng (ô broker trải ra trong trả lời) */
function fieldsOf(copy: unknown): Record<string, unknown> {
  return copy !== null && typeof copy === 'object' && !Array.isArray(copy) ? (copy as Record<string, unknown>) : {};
}

// Các ô dưới bị rút ra SAU khi tạo bản sao JSON của giá trị broker (rút trước thì toJSON còn lại có thể hồi sinh ô đã rút hoặc đổi cả trả lời)
/** Ô trong trả lời xem trước mà ô broker không được ghi (không được làm giống kết quả đã gửi. Xem trước không có số lệnh) */
const PREVIEW_OWN = ['preview', 'order', 'ok', 'outcome', 'error', 'fill', 'orderNo', 'notice', 'sessionNote', 'broker', 'brokerName'] as const;
/** Ô trong trả lời tiếp nhận mà hồi đáp broker (Sent.reply) không được ghi */
const REPLY_OWN = ['ok', 'outcome', 'message', 'order', 'preview', 'error', 'fill', 'notice', 'broker', 'brokerName'] as const;

/** Hai ô cuối của xem trước/kết quả lệnh (tiếp nhận/từ chối/không rõ). Code chung định qua port (ô broker không ghi đè) */
const brokerOf = (port: Broker<any>) => ({ broker: port.id, brokerName: port.name });

const PREVIEW_MSG = 'Chưa đặt lệnh. Hỏi user xác nhận nội dung này, rồi gửi lại y nguyên kèm "confirm": true là lệnh được tiếp nhận.';

/** Công ty không có mô phỏng (modes không có mock) thì xem trước mua/bán nhắc thêm mọi lệnh đều là lệnh thật */
const previewMessage = (port: Broker<any>) =>
  (port.modes.includes('mock') ? PREVIEW_MSG : `${PREVIEW_MSG} ${port.shortName} không có mô phỏng nên mọi lệnh đều là lệnh thật bằng tiền thật.`);

const RECEIPT_UNREADABLE_MSG = 'Đã tiếp nhận nhưng không đọc được trả lời của công ty chứng khoán nên không biết mã lệnh. ĐỪNG gửi lại — kiểm tra sổ lệnh trước.';

/** Một dòng nhật ký trừ kết quả. broker bắt buộc có */
export type LogBase = Omit<OrderEntry, 'outcome' | 'orderNo' | 'message' | 'broker'> & { broker: BrokerId };

/** Khi tiếp nhận: mã ghi nhật ký (log) và mã trả về (reply), thông điệp broker */
export interface Sent<R> {
  log: Pick<OrderEntry, 'orderNo'>;
  reply: R;
  message: string;
}

/**
 * Gửi yêu cầu lệnh đúng một lần và ghi kết quả một dòng. Thất bại không gửi lại.
 * base·summary·unknownMsg là giá trị đã qua beforeSend (không ném giữa chừng khi đang viết nhật ký/trả lời).
 * Trong try chỉ có send. send xong (resolve) thì kết quả là tiếp nhận và đọc gì sau đó cũng không đổi:
 * biên nhận read lấy ra không đọc được hoặc không phải JSON thì mã null·thông điệp cố định; reply hỏng thì ghi/trả không có ô reply.
 * Trả lời tiếp nhận của broker không ghi đè ô chung (ok, outcome, message, order, user/broker của nhật ký…)
 */
export async function sendOnce<T, S>(
  send: () => Promise<T>, read: (r: T) => Sent<object>, base: LogBase, summary: S, log: OrderLog, unknownMsg: string,
) {
  let r: T;
  try {
    r = await send();
  } catch (e) {
    // Chỉ khi broker trả lời từ chối mới là "rejected". Còn lại (timeout/mạng/5xx/lỗi không đọc được) không biết tiếp nhận chưa
    const refusal = refusalText(e);
    if (refusal !== null) {
      log.append({ ...base, outcome: 'rejected', orderNo: null, message: refusal });
      return { status: 422 as const, body: { ok: false as const, outcome: 'rejected' as const, error: refusal, order: summary } };
    }
    log.append({ ...base, outcome: 'unknown', orderNo: null, message: errorText(e) });
    return { status: 500 as const, body: { ok: false as const, outcome: 'unknown' as const, error: unknownMsg, order: summary } };
  }
  // Từ đây là tiếp nhận. Giá trị broker đọc cẩn thận
  let sent: Sent<object> | undefined;
  try {
    sent = read(r);
  } catch {
    // không đọc được: tiếp nhận không mã bên dưới
  }
  // Nhật ký chỉ nhận mã lệnh và thông điệp
  let receipt: Pick<OrderEntry, 'orderNo' | 'message'> = { orderNo: null, message: RECEIPT_UNREADABLE_MSG };
  try {
    const { orderNo } = sent!.log;
    receipt = jsonCopy({ orderNo, message: sent!.message });
  } catch {
    // tiếp nhận không mã
  }
  let reply: Record<string, unknown> = {};
  try {
    reply = without(fieldsOf(jsonCopy(sent!.reply)), REPLY_OWN);
  } catch {
    // tiếp nhận không ô reply
  }
  log.append({ ...base, outcome: 'accepted', ...receipt });
  return { status: 200 as const, body: { ok: true as const, outcome: 'accepted' as const, ...reply, message: receipt.message, order: summary } };
}

/**
 * Kiểm tra gọi ngay trước khi gửi (route đưa vào): nếu user request này bị đình chỉ hoặc access token đổi trong lúc chờ
 * thì ném bằng trả lời request mới sẽ nhận (AuthError). Ném thì không gửi gì không ghi gì. Không đổi thì không làm gì
 */
export type UnchangedCheck = () => void;

/**
 * Mua/bán. Route đã kiểm opOf xem port có beginOrder chưa.
 * arrivedAt: mốc request tới server (theo Date.now). Chờ khớp đếm từ đây (thời gian ghim key làm ngắn lại)
 * unchanged: sau khi chờ broker chuẩn bị (beginOrder), gọi ngay trước khi gửi (bảng trùng lệnh đã ghi từ trước khi chờ)
 */
export async function placeOrder<C>(
  port: Broker<C>, ctx: OpCtx<C>, side: 'buy' | 'sell', order: OrderInput, tools: OrderTools, unchanged: UnchangedCheck, arrivedAt = Date.now(),
) {
  const stopFields = order.stop
    ? { stopPrice: order.stop.stopPrice, conditionOperator: order.stop.conditionOperator, durationDateTime: order.stop.durationDateTime }
    : {};
  const summary = {
    side, code: order.code, qty: order.qty, type: order.type, price: order.price, ...stopFields, mode: ctx.user.mode,
    ...(order.currency ? { currency: order.currency } : {}),
  };
  if (!order.confirm) {
    const sessionNote = orderSessionNote(new Date(tools.now()), (await liveSessionOf(port, ctx)) ?? {});
    // Kiểm tra sớm ở xem trước (nếu broker hỗ trợ): lỗi rõ ràng (sàn/bước giá/biên) là 400 ngay,
    // agent sửa trước khi hỏi user thay vì sau khi user đã duyệt
    const limits = port.ops.validateOrder ? await port.ops.validateOrder(ctx, side, order) : null;
    // Lệnh định kỳ ato/atc: giá khớp dự kiến của phiên (best-effort) — user biết lệnh mình sắp khớp quanh giá nào
    let auction = null;
    if ((order.type === 'ato' || order.type === 'atc') && port.ops.auctionInfo) {
      try {
        const info = await port.ops.auctionInfo(ctx, order.code);
        if (info && info.expectedPrice !== null) auction = info;
      } catch {
        auction = null; // best-effort: thiếu giá dự kiến không được chặn xem trước
      }
    }
    // Ước giá trị lệnh trước phí: lệnh giá thì qty × price; lệnh không giá thì qty × tham chiếu (giá khớp thật lệch)
    const basePrice = order.price ?? limits?.reference ?? null;
    const estimatedValue = basePrice !== null ? order.qty * basePrice : null;
    // Thuế bán 0.1% trên giá trị khớp là CỐ ĐỊNH theo luật (thuế TNCN chuyển nhượng chứng khoán) — con số chính xác,
    // không phải ước đoán. Phí môi giới thì theo gói tài khoản nên chỉ ghi chú, không suy diễn số liệu.
    // Phí môi giới THẬT của tài khoản theo gói tiền mặt mặc định (DNSE trả brokerFirmBuying/SellingFeeRate
    // trong loan-packages). Có số thật thì tính luôn — không còn phải ước đoán 0.1-0.25%.
    // Lệnh override loanPackageId có thể theo gói khác — ghi chú nói rõ phí đang theo gói mặc định.
    const feeRate = side === 'buy' ? (limits?.buyingFeeRate ?? null) : (limits?.sellingFeeRate ?? null);
    const brokerFee = estimatedValue !== null && feeRate !== null ? Math.round(estimatedValue * feeRate) : null;
    const costs = estimatedValue !== null ? {
      sellTax: side === 'sell' ? Math.round(estimatedValue * 0.001) : 0,
      brokerFee,
      brokerFeePct: feeRate !== null ? Math.round(feeRate * 100000) / 1000 : null,
      netBeforeFees: side === 'sell' ? estimatedValue - Math.round(estimatedValue * 0.001) : estimatedValue,
      netAfterAll: brokerFee !== null
        ? (side === 'sell' ? estimatedValue - Math.round(estimatedValue * 0.001) - brokerFee : estimatedValue + brokerFee)
        : null,
      note: brokerFee !== null
        ? side === 'sell'
          ? `netAfterAll là tiền thực nhận sau thuế 0.1% (cố định theo luật) VÀ phí môi giới ${Math.round(feeRate! * 100000) / 1000}% của tài khoản — con số thật theo gói tiền mặt mặc định, không phải ước đoán`
          : `netAfterAll là tổng tiền phải có gồm phí môi giới ${Math.round(feeRate! * 100000) / 1000}% của tài khoản (theo gói tiền mặt mặc định) — lệnh mua không chịu thuế`
        : side === 'sell'
          ? 'netBeforeFees là tiền thực nhận sau thuế 0.1% (cố định theo luật) nhưng chưa trừ phí môi giới theo gói tài khoản (thường 0.1-0.25%)'
          : 'chưa gồm phí môi giới theo gói tài khoản (thường 0.1-0.25%) — lệnh mua không chịu thuế',
    } : null;

    // Tỷ trọng sức mua mà lệnh chiếm — cảnh báo tập trung: typo thêm một số 0 là all-in tài khoản,
    // user đọc con số tuyệt đối khó nhận ra, tỷ trọng thì thấy ngay
    // Tác động giá: lệnh chiếm tỷ trọng lớn trong thanh khoản ngày của mã thì tự nó đẩy giá —
    // small-cap VN khớp vài tỷ/phiên, lệnh vài trăm triệu đã là phần lớn thanh khoản
    const avgDailyValue = limits?.avgDailyValue ?? null;
    const liquidityImpact = avgDailyValue !== null && avgDailyValue > 0 && estimatedValue !== null
      ? {
        sharePct: Math.round((estimatedValue / avgDailyValue) * 1000) / 10,
        avgDailyTy: Math.round(avgDailyValue / 1e7) / 100,
        note: estimatedValue / avgDailyValue >= 0.25
          ? `TÁC ĐỘNG GIÁ LỚN: lệnh chiếm ~${Math.round((estimatedValue / avgDailyValue) * 100)}% thanh khoản trung bình ngày của ${order.code} — tự lệnh này đẩy giá, trượt giá nặng gần như chắc chắn; chia nhỏ ra nhiều phần trong ngày, dùng LO không dùng MP`
          : estimatedValue / avgDailyValue >= 0.1
            ? `lệnh chiếm ~${Math.round((estimatedValue / avgDailyValue) * 100)}% thanh khoản ngày — có tác động giá, nên dùng LO và cân nhắc chia nhỏ`
            : 'lệnh nhỏ so với thanh khoản ngày của mã — tác động giá không đáng kể',
      }
      : null;
    const ppBuy = limits?.ppBuy ?? null;
    const powerUse = side === 'buy' && ppBuy !== null && ppBuy > 0 && estimatedValue !== null
      ? {
        pct: Math.round((estimatedValue / ppBuy) * 1000) / 10,
        note: estimatedValue / ppBuy >= 0.95
          ? `CẢNH BÁO TẬP TRUNG: lệnh chiếm gần như TOÀN BỘ sức mua tài khoản (~${Math.round((estimatedValue / ppBuy) * 100)}%) — kiểm tra kỹ khối lượng/giá trước khi xin user duyệt, typo một chữ số cũng thành all-in`
          : estimatedValue / ppBuy >= 0.8
            ? `lệnh chiếm phần lớn sức mua tài khoản (~${Math.round((estimatedValue / ppBuy) * 100)}%) — xác nhận user thật sự muốn tập trung vậy vào một mã`
            : 'tỷ trọng sức mua lệnh này chiếm — tham khảo mức tập trung danh mục',
      }
      : null;
    // Khoảng cách giá đặt so thị trường — typo kiểu thiếu/thừa một chữ số vẫn nằm trong biên trần/sàn
    // nên validation cứng không bắt được, nhưng lệnh "không bao giờ khớp" hoặc "khớp ngay giá xấu" là hậu quả thật
    const lastClose = limits?.lastClose ?? null;
    const priceDistance = (order.type === 'limit' || order.type === 'stop-limit') && typeof order.price === 'number' && order.price > 0 && lastClose !== null && lastClose > 0
      ? (() => {
        const passiveGap = side === 'buy'
          ? (lastClose - order.price!) / lastClose
          : (order.price! - lastClose) / lastClose;
        const gapPct = Math.round(passiveGap * 1000) / 10;
        const dir = side === 'buy' ? 'thấp hơn' : 'cao hơn';
        let note: string;
        if (passiveGap >= 0.05) {
          note = `giá đặt ${dir} thị trường ~${gapPct}% — lệnh gần như KHÔNG THỂ khớp hôm nay trừ khi thị trường biến động rất mạnh; nếu ý định là khớp được thì kiểm tra kỹ có phải typo thiếu/thừa một chữ số không`;
        } else if (passiveGap >= 0.01) {
          note = `giá đặt ${dir} thị trường ~${gapPct}% — chỉ khớp khi giá quay đầu tới mức này (đặt thấp/xa là chiến lược hợp lệ nếu cố ý)`;
        } else if (passiveGap <= -0.03) {
          note = `giá đặt ${side === 'buy' ? 'CAO HƠN' : 'THẤP HƠN'} thị trường ~${Math.abs(gapPct)}% — lệnh sẽ khớp gần như ngay ở giá thị trường (không phải giá đặt); nếu không cố ý trả giá cao/nhận giá thấp để khớp chắc thì kiểm tra lại typo`;
        } else {
          note = 'giá đặt sát thị trường — có thể khớp sớm';
        }
        return {
          marketPrice: lastClose,
          passiveGapPct: gapPct,
          note,
        };
      })()
      : null;
    // Lệnh STOP: diễn giải điều kiện kích hoạt + cảnh báo nếu điều kiện ĐÃ THOẢ với giá thị trường gần nhất
    // (khi đó lệnh STOP kích hoạt ngay, sinh lệnh thường luôn — thường là typo stopPrice/conditionOperator)
    const stop = order.stop ? (() => {
      const sp = order.stop.stopPrice;
      const op = order.stop.conditionOperator;
      const last = limits?.lastClose ?? null;
      const alreadyMet = last === null ? null : op === '<=' ? last <= sp : last >= sp;
      const cond = op === '<=' ? 'nhỏ hơn hoặc bằng' : 'lớn hơn hoặc bằng';
      const base = `kích hoạt khi giá thị trường ${cond} ${sp.toLocaleString('vi-VN')}đ — hiệu lực đến ${order.stop.durationDateTime} (GTD); quá thời điểm đó mà chưa kích hoạt thì lệnh hết hạn`;
      const note = alreadyMet === true
        ? `CẢNH BÁO: điều kiện ĐÃ THOẢ với giá gần nhất ${last!.toLocaleString('vi-VN')}đ — lệnh STOP sẽ kích hoạt NGAY và sinh lệnh thường luôn. Nếu ý định là đặt chờ thì kiểm tra lại stopPrice và conditionOperator`
        : alreadyMet === false
          ? `${base}; giá gần nhất ${last!.toLocaleString('vi-VN')}đ nên CHƯA kích hoạt`
          : `${base}; không lấy được giá thị trường để kiểm điều kiện có thoả sẵn không — đối chiếu lại stopPrice trước khi xác nhận`;
      return {
        stopPrice: sp,
        conditionOperator: op,
        durationDateTime: order.stop.durationDateTime,
        alreadyMet,
        triggeredOrder: order.type === 'stop' ? 'thị giá (MTL)' : `giới hạn (LO) ${order.price!.toLocaleString('vi-VN')}đ`,
        note,
      };
    })() : null;
    return {
      status: 200 as const,
      body: {
        preview: true,
        order: summary,
        typeName: ORDER_TYPE_INFO[order.type].name,
        message: previewMessage(port),
        ...(estimatedValue !== null ? { estimatedValue } : {}),
        ...(costs !== null ? { costs } : {}),
        ...(powerUse !== null ? { powerUse } : {}),
        ...(liquidityImpact !== null ? { liquidityImpact } : {}),
        ...(priceDistance !== null ? { priceDistance } : {}),
        // Trạng thái khác thường của mã trên sàn (đình chỉ/hạn chế/cảnh cáo) — money-safety phải nổi bật,
        // không chìm trong limits; cũng nằm sẵn trong limits.restrictions cho ai đọc sâu
        ...(limits?.restrictions?.length ? { tradingRestrictions: limits.restrictions } : {}),
        ...(limits ? { limits } : {}),
        ...(auction ? { auction } : {}),
        ...(stop ? { stop } : {}),
        sessionNote,
        ...brokerOf(port),
      },
    };
  }

  const base: LogBase = {
    at: new Date().toISOString(),
    userId: ctx.user.id,
    userName: ctx.user.name,
    email: ctx.user.email,
    mode: ctx.user.mode,
    broker: port.id,
    side,
    code: order.code,
    ...nameField(tools, order.code),
    qty: order.qty,
    type: order.type,
    price: order.price,
    ...(order.stop ? { stopPrice: order.stop.stopPrice, conditionOperator: order.stop.conditionOperator, durationDateTime: order.stop.durationDateTime } : {}),
  };
  const checked = beforeSend({ base, summary, unknownMessage: unknownMessage(port.shortName) });

  const dupKey = [
    port.id, ctx.user.id, side, order.code, order.qty, order.type, order.price ?? '',
    order.stop?.stopPrice ?? '', order.stop?.conditionOperator ?? '', order.stop?.durationDateTime ?? '',
  ].join('|');
  if (isDuplicate(tools, dupKey)) {
    return { status: 409 as const, body: { ok: false, error: duplicateMessage(port.shortName), order: summary } };
  }

   // Chuẩn bị phía broker xong trước khi gửi
  const session = await port.ops.beginOrder!(ctx, side, order);
  try {
    // Sau khi chờ: user bị đình chỉ hoặc access token đổi trong lúc đó thì ném — không gửi (phiên do finally dưới đóng)
    unchanged();
    // Chỉ gửi một lần ở đây (qua method của phiên). Không đường nào dưới đây gửi lại
    const sent = await sendOnce(
      () => session.send(),
      (r) => ({ log: { orderNo: r.orderNo }, reply: { orderNo: r.orderNo }, message: r.message }),
      checked.base, checked.summary, tools.log, checked.unknownMessage,
    );
    if (sent.status !== 200) return { status: sent.status, body: { ...sent.body, ...brokerOf(port) } };
    // Kiểm tra SAU khi đã ghi nhật ký tiếp nhận. Kiểm tra có ném hoặc trả giá trị không JSON được thì lệnh vẫn đã tiếp nhận — trả lời vẫn là tiếp nhận
    let fill: unknown;
    try {
      const orderNo = (sent.body as Record<string, unknown>).orderNo;
      fill = jsonCopy(await session.fill(typeof orderNo === 'string' ? orderNo : null, arrivedAt));
    } catch (e) {
      fill = { status: 'unknown', error: errorText(e) };
    }
    return { status: sent.status, body: { ...sent.body, fill, ...brokerOf(port) } };
  } finally {
    // Đóng có ném hay trả promise rejected (async close) thì trả lời không đổi, cũng không để rejection bỏ ngỏ
    try {
      const closed = session.close() as unknown as PromiseLike<unknown> | null | undefined;
      if (typeof closed?.then === 'function') closed.then(undefined, () => {});
    } catch {
      // Bỏ qua
    }
  }
}

/**
 * Một yêu cầu lệnh broker đã đọc (hủy/sửa). Tạo xong chưa gửi gì.
 * confirm không nằm ở đây: gửi hay không do runPrepared quyết theo confirm route đọc trực tiếp từ thân request
 */
export interface PreparedOrder<S extends object = object, R extends object = object> {
  /** Ô order của mọi trả lời */
  summary: S;
  /**
   * Các ô sau order trong trả lời xem trước (đúng thứ tự broker định). Chỉ đọc.
   * Không được ghi các ô preview/order và ô kết quả đã gửi (ok/outcome/error/fill/orderNo)
   */
  preview: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Chặn trùng lệnh 10 giây: key là giá trị bỏ user/broker, message là error của 409. Không chặn thì null (broker bắt buộc định) */
  duplicate: { key: string; message: string } | null;
  /** Ô nhật ký broker định. Thứ tự key là thứ tự cột trong dòng nhật ký */
  log: Pick<OrderEntry, 'side' | 'code' | 'qty' | 'type' | 'price'> & Partial<Pick<OrderEntry, 'originalOrderNo'>>;
  unknownMessage: string;
  /** Code chung chỉ gọi method của object này đúng một lần khi confirm của request đúng là true và không trùng lệnh (this là PreparedOrder này) */
  send: () => Promise<Sent<R>>;
}

/**
 * Hủy/sửa. Route lấy op qua opOf và broker đã tạo PreparedOrder (lỗi thân request là 400 lúc đó).
 * confirm: giá trị route đọc trực tiếp từ thân request (broker không định).
 * confirm không đúng true thì xem trước. Không sao chép được giá trị cho nhật ký/trả lời thì 500 (không gửi), trùng lệnh thì 409,
 * không thì vừa ghi vừa gọi send đúng một lần. unchanged: gọi ngay trước kiểm trùng lệnh (chặn user bị đổi trong lúc route chờ op broker)
 */
export async function runPrepared<C>(port: Broker<C>, ctx: OpCtx<C>, p: PreparedOrder, confirm: boolean, tools: OrderTools, unchanged: UnchangedCheck):
  Promise<{ status: 200 | 409 | 422 | 500; body: Record<string, unknown> }> {
  if (confirm !== true) {
    return { status: 200, body: { preview: true, order: p.summary, ...without(fieldsOf(jsonCopy(await p.preview())), PREVIEW_OWN), sessionNote: orderSessionNote(new Date(tools.now()), (await liveSessionOf(port, ctx)) ?? {}), ...brokerOf(port) } };
  }
   // Chỉ chuyển các ô nhật ký broker định theo thứ tự này (không ghi đè ô user/broker/kết quả)
  const { side, code, qty, type, price, originalOrderNo } = p.log;
  const base: LogBase = {
    at: new Date().toISOString(),
    userId: ctx.user.id,
    userName: ctx.user.name,
    email: ctx.user.email,
    mode: ctx.user.mode,
    broker: port.id,
    side,
    code,
    ...nameField(tools, code),
    qty,
    type,
    price,
    ...(originalOrderNo === undefined ? {} : { originalOrderNo }),
  };
  const checked = beforeSend({ base, summary: p.summary, unknownMessage: p.unknownMessage });
   // User bị đình chỉ hoặc access token đổi trong lúc chờ thì ném — không gửi.
   // Trước cả kiểm trùng lệnh: lệnh bị chặn không nằm trong bảng trùng, user bị đổi nhận trả lời của request mới chứ không phải 409
  unchanged();
  const duplicate = p.duplicate;
  if (duplicate && isDuplicate(tools, [port.id, ctx.user.id, duplicate.key].join('|'))) {
    return { status: 409, body: { ok: false, error: duplicate.message, order: checked.summary } };
  }
   // Chỉ gửi một lần ở đây (method của PreparedOrder). Từ chối/không rõ cũng không gửi lại
  const sent = await sendOnce(() => p.send(), (r) => r, checked.base, checked.summary, tools.log, checked.unknownMessage);
  return { status: sent.status, body: { ...sent.body, ...brokerOf(port) } };
}
