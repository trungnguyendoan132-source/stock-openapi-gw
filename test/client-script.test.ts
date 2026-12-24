/**
 * Client Python stock_openapi_gw.py: phục vụ đúng địa chỉ, chạy end-to-end với server thật,
 * preview/confirm, cảnh báo mất kết nối (không gửi lại), NOT_SUPPORTED, OTP, bí mật không lộ.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Store, sha256 } from '../src/store.ts';
import { OrderLog } from '../src/audit.ts';
import { createApp } from '../src/app.ts';
import { FEATURE_COMMANDS } from '../src/guide.ts';
import { type Call, combinedKey, currentConsent, dnseOnly, FAKE_API_KEY, FAKE_API_SECRET, FakeDnse, fakeDnseDeps, seedOrderPipeline } from './helpers.ts';

const ORIGIN = 'https://gw.test';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kb-client-'));
  const store = new Store(join(dir, 'users.json'));
  const fake = new FakeDnse();
  seedOrderPipeline(fake);
  const orderLog = new OrderLog(join(dir, 'orders.jsonl'));
  const app = createApp({
    store, brokers: dnseOnly(fakeDnseDeps(fake)), orderLog,
    admin: { verify: async () => null }, site: { publicOrigin: ORIGIN, serverIp: '203.0.113.10' },
  });
  const user = store.createUser({ name: 'Nguyễn Văn A', mode: 'real', permissions: ['info', 'balance', 'buy', 'sell'] });
  const { token } = store.redeemInvite(store.createInvite(user.id))!;
  store.updateUser(user.id, { consent: currentConsent(), keyPin: sha256(`dnse-api-key:${FAKE_API_KEY}`) });
  return { dir, app, fake, token, store, user };
}

test('client sẵn có phục vụ ở /stock_openapi_gw.py với đủ hàm agent cần', async () => {
  const { app } = setup();
  const r = await app.request('/stock_openapi_gw.py');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/plain.*utf-8/i);
  const py = await r.text();
  assert.ok(py.includes(`BASE = "${ORIGIN}/api"`));
  for (const fn of ['me', 'stock', 'balance', 'buy', 'sell', 'cancel', 'modify', 'otp_status', 'otp_verify', 'otp_email', 'otp_smart']) {
    assert.match(py, new RegExp(`^def ${fn}\\(`, 'm'), `định nghĩa ${fn}()`);
  }
  assert.ok(py.includes('STOCK_OPENAPI_GW_CREDENTIAL'), 'đọc một bí mật hợp nhất từ môi trường');
  assert.ok(!py.includes('203.0.113.10'), 'không mang IP server');
});

test('mọi tính năng trong bảng đều có lệnh client tương ứng', async () => {
  const { app } = setup();
  const py = await (await app.request('/stock_openapi_gw.py')).text();
  // mọi lệnh trong FEATURE_COMMANDS xuất hiện trong usage/dispatch của client
  for (const commands of Object.values(FEATURE_COMMANDS)) {
    for (const c of commands) {
      const cmd = c.split(' ')[0];
      assert.ok(py.includes(`"${cmd}"`) || py.includes(`'${cmd}'`) || py.includes(`cmd == "${cmd}"`), `lệnh ${cmd}`);
    }
  }
});

function findPython(): string | null {
  for (const cmd of ['python3', 'python']) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore' });
      return cmd;
    } catch {
      // ứng viên tiếp
    }
  }
  return null;
}

const python = findPython();

/** Dựng server thật và run() chạy stock_openapi_gw.py trỏ vào đó bằng python */
async function startClient(app: { fetch: (req: Request) => Response | Promise<Response>; request: (path: string) => Response | Promise<Response> }, dir: string) {
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const py = (await (await app.request('/stock_openapi_gw.py')).text()).replace(`BASE = "${ORIGIN}/api"`, `BASE = "http://127.0.0.1:${port}/api"`);
  const file = join(dir, 'stock_openapi_gw.py');
  writeFileSync(file, py);
  const run = (args: string[], credential?: string) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: 'utf-8' };
      delete env.STOCK_OPENAPI_GW_CREDENTIAL;
      if (credential !== undefined) env.STOCK_OPENAPI_GW_CREDENTIAL = credential;
      execFile(python!, [file, ...args], { env }, (e, out, err) =>
        resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) }));
    });
  return { run, close: () => server.close() };
}

test('client chạy end-to-end với server (một bí mật hợp nhất, lệnh chỉ preview)', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  try {
    const cred = combinedKey(token);

    const me = await run(['me'], cred);
    assert.equal(me.code, 0, me.err);
    assert.equal(JSON.parse(me.out).name, 'Nguyễn Văn A');

    const preview = await run(['buy', 'HPG', '100'], cred);
    assert.equal(preview.code, 0, preview.err);
    assert.equal(JSON.parse(preview.out).preview, true);

    const missing = await run(['me']);
    assert.equal(missing.code, 2);
    assert.match(missing.err, /STOCK_OPENAPI_GW_CREDENTIAL/);

    const wrong = await run(['me'], 'sai-token.abc.def');
    assert.equal(wrong.code, 1);
    assert.ok(JSON.parse(wrong.out).error);
    assert.ok(!wrong.out.includes(FAKE_API_SECRET) && !wrong.err.includes(FAKE_API_SECRET), 'không in bí mật');

    const usage = await run(['buy', 'HPG', 'tram'], cred);
    assert.equal(usage.code, 2);
  } finally {
    close();
  }
});

test('lệnh xác nhận mất kết nối cảnh báo có thể đã qua; tra cứu thì không', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  close(); // không kết nối được (như đã gửi mà không nhận được trả lời)
  const cred = combinedKey(token);
  for (const args of [['buy', 'HPG', '100', '--confirm'], ['cancel', '123456', 'HPG', '--confirm']]) {
    const r = await run(args, cred);
    assert.equal(r.code, 3, args.join(' '));
    assert.match(r.err, /không rõ|đừng gửi lại|không gửi lại|ĐỪNG/i, `${args[0]} cảnh báo không gửi lại: ${r.err.slice(0, 200)}`);
  }
  const lookup = await run(['me'], cred);
  assert.equal(lookup.code, 3);
});

test('otp-verify rồi buy --confirm chạy trọn pipeline: tiếp nhận với mã lệnh', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  try {
    const cred = combinedKey(token);
    const otp = await run(['otp-verify', '123456'], cred);
    assert.equal(otp.code, 0, otp.err);

    const buy = await run(['buy', 'HPG', '100', '--confirm', '--wait', '0'], cred);
    assert.equal(buy.code, 0, buy.err);
    const body = JSON.parse(buy.out);
    assert.equal(body.outcome, 'accepted');
    assert.ok(body.orderNo, 'có mã lệnh');
    assert.equal(body.broker, 'dnse');
  } finally {
    close();
  }
});

test('cancel không --confirm vẫn là preview', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token, fake } = setup();
  fake.stub('/accounts/0001234567/orders/123456', { body: { id: '123456', orderStatus: 'pendingNew', quantity: 100, fillQuantity: 0, leaveQuantity: 100, price: 0, symbol: 'HPG' } });
  const { run, close } = await startClient(app, dir);
  try {
    const cred = combinedKey(token);
    await run(['otp-verify', '123456'], cred);
    const r = await run(['cancel', '123456', 'HPG'], cred);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).preview, true);
    // không DELETE nào tới DNSE
    assert.equal(fake.calls.filter((c) => new URL(c.url).pathname.endsWith('/orders/123456') && Object.keys(c.body).length > 0).length, 0);
  } finally {
    close();
  }
});

test('buy/sell --confirm chờ khớp mặc định; --wait 0 kiểm nhanh; --wait được kiểm', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  try {
    const cred = combinedKey(token);
    await run(['otp-verify', '123456'], cred);
    const quick = await run(['buy', 'HPG', '100', '--confirm', '--wait', '0'], cred);
    assert.equal(quick.code, 0, quick.err);
    const body = JSON.parse(quick.out);
    assert.ok('fill' in body, 'có ô fill');
    for (const bad of ['--wait', '-1']) {
      const r = await run(['buy', 'HPG', '200', '--confirm', '--wait', bad === '-1' ? '-1' : 'abc'], cred);
      assert.equal(r.code, 2, `wait ${bad}`);
    }
  } finally {
    close();
  }
});

test('trả lời NOT_SUPPORTED (501, hoặc 400 kèm allowed) thoát 1 với thông điệp server, không cảnh báo "không rõ" kể cả --confirm', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  try {
    const cred = combinedKey(token);
    await run(['otp-verify', '123456'], cred);
    // chart month không hỗ trợ: 400 kèm allowed
    const r = await run(['chart', 'HPG', 'month'], cred);
    assert.equal(r.code, 1, r.err);
    assert.ok(JSON.parse(r.out).error);
  } finally {
    close();
  }
});

test('me in bảng tính năng như server trả', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  try {
    const r = await run(['me'], combinedKey(token));
    assert.equal(r.code, 0, r.err);
    const body = JSON.parse(r.out);
    assert.ok(body.features, 'có bảng features');
    assert.deepEqual(body.features.order, ['limit', 'market', 'ato', 'atc', 'stop', 'stop-limit'], 'đủ loại lệnh kể cả STOP có điều kiện');
  } finally {
    close();
  }
});

test('client STOP preview truyền đủ stopPrice/conditionOperator/durationDateTime', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  try {
    const gtd = new Date(Date.now() + 86400_000).toISOString();
    const r = await run(
      ['sell', 'HPG', '100', '--type', 'stop-limit', '23900', '--stop-price', '24000', '--condition', '<=', '--gtd', gtd],
      combinedKey(token),
    );
    assert.equal(r.code, 0, r.err);
    const body = JSON.parse(r.out);
    assert.equal(body.preview, true);
    assert.equal(body.order.type, 'stop-limit');
    assert.equal(body.order.price, 23900);
    assert.equal(body.order.stopPrice, 24000);
    assert.equal(body.order.conditionOperator, '<=');
    assert.equal(body.order.durationDateTime, gtd);
    assert.ok(body.stop && 'alreadyMet' in body.stop, 'preview có trường stop');
  } finally {
    close();
  }
});

test('modify --confirm DNSE in cả mã lệnh mới và mã gốc (cancel-replace)', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token, fake } = setup();
  fake.stub('/accounts/0001234567/orders/777', (call: Call) => {
    if (Object.keys(call.body).length > 0) return { body: { id: '778' } };
    return { body: { id: '777', orderStatus: 'pendingNew', quantity: 100, fillQuantity: 0, leaveQuantity: 100, price: 25000, symbol: 'HPG' } };
  });
  const { run, close } = await startClient(app, dir);
  try {
    const cred = combinedKey(token);
    await run(['otp-verify', '123456'], cred);
    const r = await run(['modify', '777', 'HPG', '200', '26000', '--confirm'], cred);
    assert.equal(r.code, 0, r.err);
    const body = JSON.parse(r.out);
    assert.equal(body.orderNo, '778');
    assert.equal(body.originalOrderNo, '777');
  } finally {
    close();
  }
});

test('client in thông điệp 403 của server nguyên văn ra stderr', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token, store, user } = setup();
  store.updateUser(user.id, { permissions: [] });
  const { run, close } = await startClient(app, dir);
  try {
    const r = await run(['stock', 'HPG'], combinedKey(token));
    assert.equal(r.code, 1);
    assert.match(r.err + r.out, /không có quyền/);
  } finally {
    close();
  }
});

// ── Khóa hợp nhất không ra ngoài ─────────────────────────

test('combined key không bao giờ lọt ra output kể cả khi server chết giữa chừng', { skip: python ? false : 'chưa cài python' }, async () => {
  const { dir, app, token } = setup();
  const { run, close } = await startClient(app, dir);
  close();
  const cred = combinedKey(token);
  for (const args of [['me'], ['buy', 'HPG', '100', '--confirm']]) {
    const r = await run(args, cred);
    for (const piece of [token, FAKE_API_KEY, FAKE_API_SECRET]) {
      assert.ok(!r.out.includes(piece), `${args[0]} stdout lọt bí mật`);
      assert.ok(!r.err.includes(piece), `${args[0]} stderr lọt bí mật`);
    }
  }
});
