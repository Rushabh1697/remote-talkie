import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocket } from 'ws';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  isServerMessage,
  type ServerMessage,
} from '../../../packages/protocol/messages.ts';
import { isInvitation } from '../../../packages/protocol/invitation.ts';
import {
  PHONE_SUBPROTOCOL,
  SignallingConfigError,
  WEB_SUBPROTOCOL,
  createSignallingServer,
  validatePublicOrigin,
  type SignallingServer,
  type SignallingServerOptions,
} from '../server.ts';

const TEST_ORIGIN = 'https://audio.example.test';

class WsClient {
  readonly ws: WebSocket;
  readonly messages: ServerMessage[] = [];
  readonly closedPromise: Promise<{ code: number; reason: string }>;
  #waiters: Array<() => void> = [];

  constructor(url: string, protocol: string, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(url, protocol, { headers });
    this.ws.on('message', data => {
      const parsed = JSON.parse(data.toString('utf8')) as unknown;
      assert.equal(isServerMessage(parsed), true, `invalid emitted message: ${data.toString('utf8')}`);
      this.messages.push(parsed as ServerMessage);
      const pending = this.#waiters.splice(0, this.#waiters.length);
      for (const notify of pending) notify();
    });
    this.closedPromise = new Promise(resolve => {
      this.ws.once('close', (code, reason) => {
        resolve({ code, reason: reason.toString('utf8') });
      });
    });
  }

  async waitOpen(timeoutMs = 2_000): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for open')), timeoutMs);
      this.ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.once('error', err => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  async waitMessage(index: number, timeoutMs = 2_000): Promise<ServerMessage> {
    const deadline = Date.now() + timeoutMs;
    while (this.messages.length <= index) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`Timed out waiting for message index ${index}`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for message ${index}`)), remaining);
        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return this.messages[index];
  }

  async waitClose(timeoutMs = 2_500): Promise<{ code: number; reason: string }> {
    return await Promise.race([
      this.closedPromise,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for close')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  }

  sendJson(value: unknown): void {
    this.ws.send(JSON.stringify(value));
  }
}

async function withServer(
  opts: Partial<SignallingServerOptions>,
  run: (ctx: {
    server: SignallingServer;
    port: number;
    url: string;
    advance: (ms: number) => void;
    tickAfter: (ms: number) => void;
  }) => Promise<void>,
): Promise<void> {
  let now = 2_000_000_000_000;
  const server = createSignallingServer({
    publicOrigin: TEST_ORIGIN,
    port: 0,
    clock: () => now,
    tickIntervalMs: 60_000,
    closeGraceMs: 300,
    ...opts,
  });
  const port = await server.listen();
  try {
    await run({
      server,
      port,
      url: `ws://127.0.0.1:${port}/v1/signal`,
      advance: ms => {
        now += ms;
      },
      tickAfter: ms => {
        now += ms;
        server.tick();
      },
    });
  } finally {
    await server.close();
  }
}

function rawUpgrade(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let response = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timed out waiting for raw upgrade response'));
    }, 2_000);
    socket.on('connect', () => {
      socket.write(rawRequest);
    });
    socket.on('data', chunk => {
      response += chunk.toString('utf8');
      if (response.includes('\r\n\r\n')) {
        clearTimeout(timer);
        socket.end();
        resolve(response);
      }
    });
    socket.on('end', () => {
      clearTimeout(timer);
      resolve(response);
    });
    socket.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function buildUpgrade(path: string, headers: string[]): string {
  return [
    `GET ${path} HTTP/1.1`,
    'Host: 127.0.0.1',
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    ...headers,
    '',
    '',
  ].join('\r\n');
}

function httpRequest(port: number, method: string, path: string): Promise<{ status: number; cacheControl?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path }, res => {
      let body = '';
      res.on('data', chunk => {
        body += chunk.toString('utf8');
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          cacheControl: res.headers['cache-control'],
          body,
        });
      });
    });
    req.on('error', reject);
    req.setTimeout(2_000, () => req.destroy(new Error('HTTP request timed out')));
    req.end();
  });
}

test('configuration validation enforces HTTPS origin and loopback-only binding', () => {
  assert.equal(validatePublicOrigin('https://audio.example.test'), 'https://audio.example.test');
  assert.equal(
    validatePublicOrigin('http://127.0.0.1:8787', true),
    'http://127.0.0.1:8787',
  );
  assert.equal(validatePublicOrigin('http://localhost:5173', true), 'http://localhost:5173');

  for (const bad of [
    '',
    ' https://audio.example.test',
    'https://audio.example.test/',
    'https://audio.example.test/path',
    'https://audio.example.test?a=1',
    'https://audio.example.test#frag',
    'https://user:pass@audio.example.test',
    'not-a-url',
  ]) {
    assert.throws(() => validatePublicOrigin(bad, true), SignallingConfigError);
  }
  assert.throws(() => validatePublicOrigin('http://127.0.0.1:8787', false), {
    code: 'INSECURE_ORIGIN',
  });
  assert.throws(() => validatePublicOrigin('http://audio.example.test', true), {
    code: 'INSECURE_ORIGIN',
  });
  assert.throws(
    () => createSignallingServer({ publicOrigin: TEST_ORIGIN, host: '0.0.0.0', port: 0 }),
    { code: 'INVALID_HOST' },
  );
  assert.throws(
    () => createSignallingServer({ publicOrigin: TEST_ORIGIN, host: '::', port: 0 }),
    { code: 'INVALID_HOST' },
  );
  assert.throws(
    () => createSignallingServer({ publicOrigin: TEST_ORIGIN, port: 70_000 }),
    { code: 'INVALID_PORT' },
  );
});

test('closing during startup waits for the listener and prevents later connections', { timeout: 3_000 }, async t => {
  const server = createSignallingServer({ publicOrigin: TEST_ORIGIN, port: 0, closeGraceMs: 20 });
  t.after(() => server.close());
  const starting = server.listen();
  const closing = server.close();
  assert.equal(server.close(), closing);
  const port = await starting;
  await closing;
  await assert.rejects(httpRequest(port, 'GET', '/healthz'));
  await assert.rejects(server.listen(), /shutting down/);
  assert.equal(server.connectionCount, 0);
});

test('concurrent listen calls share startup; closing before startup is safe', { timeout: 3_000 }, async t => {
  const server = createSignallingServer({ publicOrigin: TEST_ORIGIN, port: 0 });
  t.after(() => server.close());
  const first = server.listen();
  assert.equal(server.listen(), first);
  const port = await first;
  assert.equal(await server.listen(), port);
  assert.equal((await httpRequest(port, 'GET', '/healthz')).status, 200);
  await server.close();

  const unopened = createSignallingServer({ publicOrigin: TEST_ORIGIN, port: 0 });
  await unopened.close();
  await assert.rejects(unopened.listen(), /shutting down/);
});

test('bind failure settles startup and shutdown without exposing raw errors', { timeout: 3_000 }, async t => {
  const owner = createSignallingServer({ publicOrigin: TEST_ORIGIN, port: 0 });
  t.after(() => owner.close());
  const port = await owner.listen();
  const contender = createSignallingServer({ publicOrigin: TEST_ORIGIN, port });
  t.after(() => contender.close());
  const failed = assert.rejects(contender.listen(), {
    message: 'Signalling server failed to bind loopback address',
  });
  await Promise.all([failed, contender.close()]);
  assert.equal((await httpRequest(port, 'GET', '/healthz')).status, 200);
});

test('rejected upgrade paths and methods consume the same source rate budget', { timeout: 5_000 }, async () => {
  for (const request of [
    buildUpgrade('/wrong', []),
    buildUpgrade('/v1/signal?ticket=synthetic', []),
    buildUpgrade('/v1/signal', []).replace('GET ', 'POST '),
  ]) {
    await withServer({ maxUpgradesPerWindow: 1 }, async ({ port }) => {
      const rejected = await rawUpgrade(port, request);
      assert.match(rejected, /^HTTP\/1\.1 (404|405) /);
      const blocked = await rawUpgrade(port, buildUpgrade('/v1/signal', [
        `Origin: ${TEST_ORIGIN}`,
        `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`,
        'X-Forwarded-For: 192.0.2.10',
      ]));
      assert.match(blocked, /^HTTP\/1\.1 429 /);
    });
  }
});

test('the real tick interval expires invitations without a manual tick', { timeout: 3_000 }, async t => {
  let now = 2_000_000_000_000;
  const server = createSignallingServer({
    publicOrigin: TEST_ORIGIN, port: 0, clock: () => now, tickIntervalMs: 10, closeGraceMs: 20,
  });
  t.after(() => server.close());
  const port = await server.listen();
  const client = new WsClient(`ws://127.0.0.1:${port}/v1/signal`, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
  t.after(() => client.ws.terminate());
  await client.waitOpen();
  client.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
  assert.equal((await client.waitMessage(0)).type, 'created');
  now += 90_000;
  assert.deepEqual((await client.waitMessage(1)).payload, { reason: 'EXPIRED' });
  await client.waitClose();
  assert.equal(server.roomCount, 0);
});

test('outbound buffer limit includes the next frame and releases its room', { timeout: 3_000 }, async () => {
  await withServer({ maxBufferedAmountBytes: 16 }, async ({ server, url }) => {
    const client = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
    await client.waitOpen();
    client.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
    await client.waitClose();
    assert.equal(client.messages.length, 0);
    assert.equal(server.roomCount, 0);
    assert.equal(server.connectionCount, 0);
  });
});

test('healthz returns minimal status with no-store and other HTTP paths are 404/405', async () => {
  await withServer({}, async ({ port }) => {
    const ok = await httpRequest(port, 'GET', '/healthz');
    assert.equal(ok.status, 200);
    assert.equal(ok.cacheControl, 'no-store');
    assert.equal(ok.body, '{"ok":true}\n');

    const badMethod = await httpRequest(port, 'POST', '/healthz');
    assert.equal(badMethod.status, 405);
    assert.equal(badMethod.cacheControl, 'no-store');

    const notFound = await httpRequest(port, 'GET', '/');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.cacheControl, 'no-store');
  });
});

test('upgrade admission enforces exact path, single subprotocol and role-specific Origin', async () => {
  await withServer({}, async ({ port }) => {
    // Bad paths / queries
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal?x=1', [`Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 404 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal/', [`Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 404 /,
    );

    // Missing / mixed / duplicate / unknown subprotocol
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`])),
      /^HTTP\/1\.1 400 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}, ${PHONE_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 400 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 400 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`, 'Sec-WebSocket-Protocol: unknown.v1'])),
      /^HTTP\/1\.1 400 /,
    );

    // Web Origin checks: missing, null, duplicate, foreign
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 403 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', ['Origin: null', `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 403 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`, `Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 403 /,
    );
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', ['Origin: https://evil.example', `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 403 /,
    );

    // Phone must have NO Origin header (even the allowed browser origin)
    assert.match(
      await rawUpgrade(port, buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${PHONE_SUBPROTOCOL}`])),
      /^HTTP\/1\.1 403 /,
    );

    // Valid web upgrade echoes selected subprotocol
    const validWeb = await rawUpgrade(
      port,
      buildUpgrade('/v1/signal', [`Origin: ${TEST_ORIGIN}`, `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`]),
    );
    assert.match(validWeb, /^HTTP\/1\.1 101 /);
    assert.match(validWeb, new RegExp(`Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`, 'i'));
  });
});

test('loopback full pairing, dual confirm, UNSUPPORTED WebRTC message and End', async () => {
  await withServer({}, async ({ server, url }) => {
    const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
    const phone = new WsClient(url, PHONE_SUBPROTOCOL);
    await Promise.all([web.waitOpen(), phone.waitOpen()]);
    assert.equal(web.ws.protocol, WEB_SUBPROTOCOL);
    assert.equal(phone.ws.protocol, PHONE_SUBPROTOCOL);

    web.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
    const created = await web.waitMessage(0);
    assert.equal(created.type, 'created');
    if (created.type !== 'created') return;
    assert.equal(isInvitation(created.payload), true);

    phone.sendJson({
      v: 1,
      room: created.payload.room,
      seq: 1,
      type: 'claim',
      payload: { ticket: created.payload.ticket },
    });
    const webPaired = await web.waitMessage(1);
    const phonePaired = await phone.waitMessage(0);
    assert.equal(webPaired.type, 'paired');
    assert.equal(phonePaired.type, 'paired');
    if (webPaired.type !== 'paired' || phonePaired.type !== 'paired') return;
    assert.equal(webPaired.payload.code, phonePaired.payload.code);

    web.sendJson({ v: 1, room: created.payload.room, seq: 2, type: 'confirm', payload: {} });
    phone.sendJson({ v: 1, room: created.payload.room, seq: 2, type: 'confirm', payload: {} });
    const webConfirmed = await web.waitMessage(2);
    const phoneConfirmed = await phone.waitMessage(1);
    assert.equal(webConfirmed.type, 'confirmed');
    assert.equal(phoneConfirmed.type, 'confirmed');
    assert.deepEqual(webConfirmed.payload, { audioAllowed: false });
    assert.deepEqual(phoneConfirmed.payload, { audioAllowed: false });

    const description = (direction: string) =>
      ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', `a=${direction}`,
        'a=candidate:1 1 udp 1 192.0.2.1 12345 typ host', ''].join('\r\n');
    const room = created.payload.room;
    const offer = description('recvonly');
    const answer = description('sendonly');
    phone.sendJson({ v: 1, room, seq: 3, type: 'audio.answer', payload: { sdp: answer } });
    assert.deepEqual((await phone.waitMessage(2)).payload, { code: 'DENIED' });
    web.sendJson({ v: 1, room, seq: 3, type: 'audio.offer', payload: { sdp: offer + 'm=video 9 x 1\r\n' } });
    assert.deepEqual((await web.waitMessage(3)).payload, { code: 'BAD_MESSAGE' });
    web.sendJson({ v: 1, room, seq: 4, type: 'audio.offer', payload: { sdp: offer } });
    assert.equal((await phone.waitMessage(3)).type, 'audio.offer');
    phone.sendJson({ v: 1, room, seq: 4, type: 'audio.answer', payload: { sdp: answer } });
    assert.equal((await web.waitMessage(4)).type, 'audio.answer');

    // Deferred WebRTC message returns UNSUPPORTED and is never forwarded.
    web.sendJson({ v: 1, room: created.payload.room, seq: 5, type: 'offer', payload: { sdp: 'fake' } });
    const unsupported = await web.waitMessage(5);
    assert.equal(unsupported.type, 'error');
    assert.deepEqual(unsupported.payload, { code: 'UNSUPPORTED' });
    assert.equal(phone.messages.length, 4);

    phone.sendJson({
      v: 1,
      room: created.payload.room,
      seq: 5,
      type: 'end',
      payload: { reason: 'USER_ENDED' },
    });
    const webEnd = await web.waitMessage(6);
    const phoneEnd = await phone.waitMessage(4);
    assert.deepEqual(webEnd.payload, { reason: 'USER_ENDED' });
    assert.deepEqual(phoneEnd.payload, { reason: 'USER_ENDED' });

    await Promise.all([web.waitClose(), phone.waitClose()]);
    assert.equal(server.roomCount, 0);
    assert.equal(server.connectionCount, 0);
  });
});

async function waitFor(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for server state');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('unclaimed phone enforces first claim, rejects ping/malformed/wrong-ticket and times out', async () => {
  await withServer({ claimTimeoutMs: 120 }, async ({ server, url }) => {
    // 1. Ping cannot keep unclaimed phone alive
    const pinger = new WsClient(url, PHONE_SUBPROTOCOL);
    await pinger.waitOpen();
    pinger.sendJson({ v: 1, seq: 1, type: 'ping', payload: {} });
    assert.deepEqual((await pinger.waitMessage(0)).payload, { code: 'DENIED' });
    await pinger.waitClose();

    // 2. Malformed JSON closes immediately
    const badJson = new WsClient(url, PHONE_SUBPROTOCOL);
    await badJson.waitOpen();
    badJson.ws.send('{bad');
    assert.deepEqual((await badJson.waitMessage(0)).payload, { code: 'BAD_MESSAGE' });
    await badJson.waitClose();

    // 3. Wrong ticket closes immediately
    const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
    await web.waitOpen();
    web.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
    const created = await web.waitMessage(0);
    assert.equal(created.type, 'created');
    if (created.type !== 'created') return;

    const wrongTicket = new WsClient(url, PHONE_SUBPROTOCOL);
    await wrongTicket.waitOpen();
    wrongTicket.sendJson({
      v: 1,
      room: created.payload.room,
      seq: 1,
      type: 'claim',
      payload: { ticket: 'wrong-ticket-not-valid-1234' },
    });
    assert.deepEqual((await wrongTicket.waitMessage(0)).payload, { code: 'DENIED' });
    await wrongTicket.waitClose();

    // 4. Silent phone hits 5s (overridden 120ms) claim deadline
    const silent = new WsClient(url, PHONE_SUBPROTOCOL);
    await silent.waitOpen();
    assert.deepEqual((await silent.waitMessage(0)).payload, { code: 'TIMEOUT' });
    await silent.waitClose();

    web.ws.close();
    await web.waitClose();
    await waitFor(() => server.connectionCount === 0 && server.roomCount === 0);
    assert.equal(server.connectionCount, 0);
    assert.equal(server.roomCount, 0);
  });
});

test('binary frames, fragmented oversize payload and invalid UTF-8 tear down cleanly and notify peer', async () => {
  await withServer({}, async ({ server, url }) => {
    const pair = async () => {
      const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
      const phone = new WsClient(url, PHONE_SUBPROTOCOL);
      await Promise.all([web.waitOpen(), phone.waitOpen()]);
      web.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
      const created = await web.waitMessage(0);
      assert.equal(created.type, 'created');
      if (created.type !== 'created') throw new Error('expected created');
      phone.sendJson({
        v: 1,
        room: created.payload.room,
        seq: 1,
        type: 'claim',
        payload: { ticket: created.payload.ticket },
      });
      await Promise.all([web.waitMessage(1), phone.waitMessage(0)]);
      return { web, phone, room: created.payload.room };
    };

    // Binary frame
    {
      const { web, phone } = await pair();
      phone.ws.send(Buffer.from([1, 2, 3, 4]), { binary: true });
      assert.deepEqual((await phone.waitMessage(1)).payload, { code: 'BAD_MESSAGE' });
      assert.deepEqual((await web.waitMessage(2)).payload, { reason: 'DISCONNECTED' });
      await Promise.all([web.waitClose(), phone.waitClose()]);
    }

    // Fragmented frame exceeding 64 KiB aggregate size (ws enforces maxPayload across fragments)
    {
      const { web, phone } = await pair();
      const half = Math.ceil((MAX_FRAME_BYTES + 10) / 2);
      phone.ws.send('a'.repeat(half), { fin: false });
      phone.ws.send('b'.repeat(half), { fin: true });
      const phoneClose = await phone.waitClose();
      assert.equal(phoneClose.code, 1009);
      assert.deepEqual((await web.waitMessage(2)).payload, { reason: 'DISCONNECTED' });
      await web.waitClose();
    }

    // Invalid UTF-8 text frame (raw masked client frame over TCP)
    {
      const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
      await web.waitOpen();
      const sock = (web.ws as unknown as { _socket: net.Socket })._socket;
      const badUtf8 = Buffer.from([0xc3, 0x28]);
      const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
      const masked = Buffer.from(badUtf8.map((b, i) => b ^ mask[i % 4]));
      sock.write(Buffer.concat([Buffer.from([0x81, 0x80 | badUtf8.length]), mask, masked]));
      const closeInfo = await web.waitClose();
      assert.equal(closeInfo.code, 1007);
    }

    assert.equal(server.connectionCount, 0);
    assert.equal(server.roomCount, 0);
  });
});

test('competing loopback phone claims have one winner and disconnect notifies peer', async () => {
  await withServer({}, async ({ server, url }) => {
    const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
    const phoneA = new WsClient(url, PHONE_SUBPROTOCOL);
    const phoneB = new WsClient(url, PHONE_SUBPROTOCOL);
    await Promise.all([web.waitOpen(), phoneA.waitOpen(), phoneB.waitOpen()]);

    web.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
    const created = await web.waitMessage(0);
    assert.equal(created.type, 'created');
    if (created.type !== 'created') return;

    const claimMsg = {
      v: 1,
      room: created.payload.room,
      seq: 1,
      type: 'claim',
      payload: { ticket: created.payload.ticket },
    };
    phoneA.sendJson(claimMsg);
    phoneB.sendJson(claimMsg);

    const [resA, resB] = await Promise.all([phoneA.waitMessage(0), phoneB.waitMessage(0)]);
    const types = [resA.type, resB.type].sort();
    assert.deepEqual(types, ['error', 'paired']);
    const winner = resA.type === 'paired' ? phoneA : phoneB;
    const loser = resA.type === 'paired' ? phoneB : phoneA;
    assert.equal(winner.messages[0].type, 'paired');
    assert.deepEqual(loser.messages[0].payload, { code: 'BUSY' });
    await loser.waitClose();

    // Disconnect winner -> web receives DISCONNECTED and closes.
    winner.ws.close();
    await winner.waitClose();
    assert.deepEqual((await web.waitMessage(2)).payload, { reason: 'DISCONNECTED' });
    await web.waitClose();
    assert.equal(server.connectionCount, 0);
    assert.equal(server.roomCount, 0);
  });
});

test('heartbeat timeout and invitation expiry work via injected clock and tick()', async () => {
  await withServer({}, async ({ server, url, tickAfter }) => {
    const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
    await web.waitOpen();
    web.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
    await web.waitMessage(0);

    tickAfter(HEARTBEAT_INTERVAL_MS);
    assert.equal((await web.waitMessage(1)).type, 'ping');
    web.sendJson({ v: 1, seq: 2, type: 'pong', payload: {} });

    tickAfter(HEARTBEAT_TIMEOUT_MS);
    const endMsg = await web.waitMessage(2);
    assert.equal(endMsg.type, 'end');
    assert.deepEqual(endMsg.payload, { reason: 'HEARTBEAT_TIMEOUT' });
    await web.waitClose();

    // Invitation expiry while keeping heartbeat alive.
    const web2 = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
    await web2.waitOpen();
    web2.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
    await web2.waitMessage(0);
    let seq = 2;
    for (let i = 0; i < 8; i += 1) {
      tickAfter(10_000);
      web2.sendJson({ v: 1, seq: seq++, type: 'pong', payload: {} });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    tickAfter(10_000);
    const last = await web2.waitMessage(web2.messages.length);
    assert.deepEqual(last.payload, { reason: 'EXPIRED' });
    await web2.waitClose();
    assert.equal(server.connectionCount, 0);
    assert.equal(server.roomCount, 0);
  });
});

test('connection cap, per-source limits, upgrade/message rate limits ignore forged forwarding headers', async () => {
  await withServer(
    {
      maxConnections: 2,
      maxConnectionsPerSource: 1,
      maxUpgradesPerWindow: 2,
      upgradeWindowMs: 5_000,
      maxMessagesPerWindow: 3,
      messageWindowMs: 5_000,
    },
    async ({ port, url, advance }) => {
      const web1 = new WsClient(url, WEB_SUBPROTOCOL, {
        Origin: TEST_ORIGIN,
        'X-Forwarded-For': '203.0.113.1',
      });
      await web1.waitOpen();

      // Forged X-Forwarded-For / Forwarded do not bypass per-source connection limit.
      const blockedPerSource = await rawUpgrade(
        port,
        buildUpgrade('/v1/signal', [
          `Origin: ${TEST_ORIGIN}`,
          `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`,
          'X-Forwarded-For: 198.51.100.7',
          'Forwarded: for=198.51.100.9',
        ]),
      );
      assert.match(blockedPerSource, /^HTTP\/1\.1 429 /);

      // Third upgrade attempt in window hits upgrade rate limit even after disconnect.
      web1.ws.close();
      await web1.waitClose();
      const blockedUpgrade = await rawUpgrade(
        port,
        buildUpgrade('/v1/signal', [
          `Origin: ${TEST_ORIGIN}`,
          `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`,
          'X-Forwarded-For: 192.0.2.5',
        ]),
      );
      assert.match(blockedUpgrade, /^HTTP\/1\.1 429 /);

      // Advance past upgrade window -> allowed again.
      advance(5_000);
      const web2 = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
      await web2.waitOpen();

      // Message limiter counts invalid frames too; 4th message triggers BUSY and closes.
      web2.ws.send('{bad1');
      assert.deepEqual((await web2.waitMessage(0)).payload, { code: 'BAD_MESSAGE' });
      web2.ws.send('{bad2');
      assert.deepEqual((await web2.waitMessage(1)).payload, { code: 'BAD_MESSAGE' });
      web2.ws.send('{bad3');
      assert.deepEqual((await web2.waitMessage(2)).payload, { code: 'BAD_MESSAGE' });
      web2.ws.send('{bad4');
      assert.deepEqual((await web2.waitMessage(3)).payload, { code: 'BUSY' });
      await web2.waitClose();

      // Reconnecting within same message window must NOT reset message rate limit.
      const web3 = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
      await web3.waitOpen();
      web3.sendJson({ v: 1, seq: 1, type: 'ping', payload: {} });
      assert.deepEqual((await web3.waitMessage(0)).payload, { code: 'BUSY' });
      await web3.waitClose();
    },
  );
});

test('total live connection cap returns 503', async () => {
  await withServer(
    {
      maxConnections: 1,
      maxConnectionsPerSource: 2,
      maxUpgradesPerWindow: 10,
    },
    async ({ port, url }) => {
      const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
      await web.waitOpen();
      const blocked = await rawUpgrade(
        port,
        buildUpgrade('/v1/signal', [
          `Origin: ${TEST_ORIGIN}`,
          `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`,
        ]),
      );
      assert.match(blocked, /^HTTP\/1\.1 503 /);
      web.ws.close();
      await web.waitClose();
    },
  );
});

test('abrupt TCP destroy and shutdown with active + half-open sockets clean up within bounded time', async () => {
  const server = createSignallingServer({
    publicOrigin: TEST_ORIGIN,
    port: 0,
    closeGraceMs: 150,
    tickIntervalMs: 60_000,
  });
  const port = await server.listen();
  const url = `ws://127.0.0.1:${port}/v1/signal`;

  // Abrupt TCP destroy notifies surviving peer.
  const web = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
  const phone = new WsClient(url, PHONE_SUBPROTOCOL);
  await Promise.all([web.waitOpen(), phone.waitOpen()]);
  web.sendJson({ v: 1, seq: 1, type: 'create', payload: {} });
  const created = await web.waitMessage(0);
  assert.equal(created.type, 'created');
  if (created.type !== 'created') return;
  phone.sendJson({
    v: 1,
    room: created.payload.room,
    seq: 1,
    type: 'claim',
    payload: { ticket: created.payload.ticket },
  });
  await Promise.all([web.waitMessage(1), phone.waitMessage(0)]);
  phone.ws.terminate();
  assert.deepEqual((await web.waitMessage(2)).payload, { reason: 'DISCONNECTED' });
  await web.waitClose();

  // Active normal client + raw half-open upgraded socket during shutdown.
  const active = new WsClient(url, WEB_SUBPROTOCOL, { Origin: TEST_ORIGIN });
  await active.waitOpen();
  const halfOpen = net.createConnection({ host: '127.0.0.1', port });
  await new Promise<void>(resolve => {
    halfOpen.once('connect', () => {
      halfOpen.write(
        buildUpgrade('/v1/signal', [
          `Origin: ${TEST_ORIGIN}`,
          `Sec-WebSocket-Protocol: ${WEB_SUBPROTOCOL}`,
        ]),
      );
      halfOpen.once('data', () => resolve());
    });
  });

  const startedAt = Date.now();
  await server.close();
  const elapsed = Date.now() - startedAt;
  halfOpen.destroy();
  await active.waitClose();
  assert.ok(elapsed < 2_000, `shutdown should finish quickly, took ${elapsed}ms`);
  assert.equal(server.connectionCount, 0);
  assert.equal(server.roomCount, 0);
});
