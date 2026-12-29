import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  isServerMessage,
  utf8ByteLength,
  type Role,
  type ServerMessage,
} from '../../../packages/protocol/messages.ts';
import { isInvitation, type Invitation } from '../../../packages/protocol/invitation.ts';
import { PairingTransport, type TransportSocket } from '../transport.ts';

const createdSockets: SimulatedSocket[] = [];

afterEach(() => {
  const sockets = createdSockets.splice(0, createdSockets.length);
  for (const sock of sockets) {
    // Validate outside PairingTransport.#safeSend so malformed emissions always fail the test.
    for (const raw of sock.rawFrames) {
      const parsed = JSON.parse(raw) as unknown;
      assert.equal(isServerMessage(parsed), true, `invalid server message emitted to ${sock.id}: ${raw}`);
    }
  }
});

class SimulatedSocket implements TransportSocket {
  readonly id: string;
  readonly role: Role;
  readonly rawFrames: string[] = [];
  readonly received: ServerMessage[] = [];
  closed = false;
  closeReason?: string;
  closeCount = 0;
  nextSeq = 1;
  #onSend?: (msg: ServerMessage) => void;
  #onClose?: (reason: string) => void;

  constructor(
    id: string,
    role: Role,
    hooks?: { onSend?: (msg: ServerMessage) => void; onClose?: (reason: string) => void },
  ) {
    this.id = id;
    this.role = role;
    this.#onSend = hooks?.onSend;
    this.#onClose = hooks?.onClose;
    createdSockets.push(this);
  }

  send(data: string): void {
    this.rawFrames.push(data);
    const parsed = JSON.parse(data) as ServerMessage;
    this.received.push(parsed);
    this.#onSend?.(parsed);
  }

  close(reason: string): void {
    this.closed = true;
    this.closeReason = reason;
    this.closeCount += 1;
    this.#onClose?.(reason);
  }

  last(): ServerMessage | undefined {
    return this.received[this.received.length - 1];
  }

  raw(transport: PairingTransport, value: string): void {
    transport.receive(this.id, value);
  }

  emit(
    transport: PairingTransport,
    type: string,
    opts: { room?: string; seq?: number; payload?: Record<string, unknown> } = {},
  ): void {
    const seq = opts.seq ?? this.nextSeq++;
    const envelope: Record<string, unknown> = {
      v: 1,
      seq,
      type,
      payload: opts.payload ?? {},
    };
    if (opts.room !== undefined) envelope.room = opts.room;
    transport.receive(this.id, JSON.stringify(envelope));
  }
}

function setup(options: { maxRooms?: number; maxSockets?: number } = {}) {
  let now = 2_000_000_000_000;
  const transport = new PairingTransport({ clock: () => now, ...options });
  return {
    transport,
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
    tickAfter(ms: number) {
      now += ms;
      transport.tick();
    },
  };
}

function createRoom(transport: PairingTransport, web: SimulatedSocket): Invitation {
  web.emit(transport, 'create');
  const msg = web.last();
  assert.equal(msg?.type, 'created');
  if (msg?.type !== 'created') throw new Error('Expected created message');
  assert.equal(isInvitation(msg.payload), true);
  return msg.payload;
}

test('successful two-client pairing: invite only to web, shared code, mutual confirm required', () => {
  const { transport } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone');
  assert.equal(transport.connect(web), true);
  assert.equal(transport.connect(phone), true);

  const invite = createRoom(transport, web);
  assert.equal(phone.received.length, 0);

  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  const webPaired = web.last();
  const phonePaired = phone.last();
  assert.equal(webPaired?.type, 'paired');
  assert.equal(phonePaired?.type, 'paired');
  if (webPaired?.type !== 'paired' || phonePaired?.type !== 'paired') return;
  assert.equal(webPaired.payload.code, phonePaired.payload.code);
  assert.match(webPaired.payload.code, /^\d{6}$/);
  assert.equal(webPaired.payload.peerLabel, 'phone');
  assert.equal(phonePaired.payload.peerLabel, 'web');
  assert.equal(phone.received.some(m => m.type === 'created'), false);
  assert.equal(JSON.stringify(phone.received).includes(invite.ticket), false);

  // First confirm and duplicate confirm must NOT emit confirmed state.
  web.emit(transport, 'confirm', { room: invite.room });
  web.emit(transport, 'confirm', { room: invite.room });
  assert.equal(web.received.some(m => m.type === 'confirmed'), false);
  assert.equal(phone.received.some(m => m.type === 'confirmed'), false);

  // Second distinct confirm emits confirmed once with audioAllowed: false.
  phone.emit(transport, 'confirm', { room: invite.room });
  assert.deepEqual(web.last()?.type, 'confirmed');
  assert.deepEqual(phone.last()?.type, 'confirmed');
  assert.deepEqual(web.last()?.payload, { audioAllowed: false });
  assert.deepEqual(phone.last()?.payload, { audioAllowed: false });

  // Regression: duplicate confirm in confirmed state must not emit duplicate confirmed event.
  const webCount = web.received.length;
  const phoneCount = phone.received.length;
  phone.emit(transport, 'confirm', { room: invite.room });
  assert.equal(web.received.length, webCount);
  assert.equal(phone.received.length, phoneCount);

  // Server sequence numbers strictly increase per socket.
  for (const sock of [web, phone]) {
    for (let i = 1; i < sock.received.length; i += 1) {
      assert.ok(sock.received[i].seq > sock.received[i - 1].seq);
    }
  }
});

test('role violations and payload role/socketId spoofing are denied or rejected', () => {
  const { transport } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  phone.emit(transport, 'create');
  assert.deepEqual(phone.last()?.payload, { code: 'DENIED' });
  assert.equal(transport.roomCount, 0);

  const invite = createRoom(transport, web);
  web.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  assert.deepEqual(web.last()?.payload, { code: 'DENIED' });

  // Extra role / socketId spoofing fields are rejected as BAD_MESSAGE.
  phone.raw(
    transport,
    JSON.stringify({ v: 1, seq: 99, type: 'create', role: 'web', payload: {} }),
  );
  assert.deepEqual(phone.last()?.payload, { code: 'BAD_MESSAGE' });
  web.raw(
    transport,
    JSON.stringify({ v: 1, seq: 100, type: 'confirm', room: invite.room, socketId: 'phone-1', payload: {} }),
  );
  assert.deepEqual(web.last()?.payload, { code: 'BAD_MESSAGE' });
});

test('wrong-room events do not affect another pair or leak room ID', () => {
  const { transport } = setup();
  const webA = new SimulatedSocket('web-a', 'web');
  const phoneA = new SimulatedSocket('phone-a', 'phone');
  const webB = new SimulatedSocket('web-b', 'web');
  const phoneB = new SimulatedSocket('phone-b', 'phone');
  for (const s of [webA, phoneA, webB, phoneB]) transport.connect(s);

  const inviteA = createRoom(transport, webA);
  const inviteB = createRoom(transport, webB);
  phoneA.emit(transport, 'claim', { room: inviteA.room, payload: { ticket: inviteA.ticket } });
  phoneB.emit(transport, 'claim', { room: inviteB.room, payload: { ticket: inviteB.ticket } });

  for (const action of ['confirm', 'reject', 'end', 'ping', 'pong'] as const) {
    const payload = action === 'end' ? { reason: 'USER_ENDED' } : {};
    phoneA.emit(transport, action, { room: inviteB.room, payload });
    const err = phoneA.last();
    assert.deepEqual(err?.payload, { code: 'DENIED' });
    assert.equal(err?.room, undefined);
  }
  assert.equal(transport.roomCount, 2);
  assert.equal(webB.closed, false);
  assert.equal(phoneB.closed, false);
});

test('replay and non-increasing sequences are rejected per connection', () => {
  const { transport } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  transport.connect(web);

  web.emit(transport, 'ping', { seq: 5 });
  assert.equal(web.last()?.type, 'pong');

  for (const badSeq of [5, 4, 0, -2]) {
    web.emit(transport, 'ping', { seq: badSeq });
    assert.deepEqual(web.last()?.payload, { code: 'BAD_MESSAGE' });
  }
  web.raw(transport, JSON.stringify({ v: 1, seq: 1.5, type: 'ping', payload: {} }));
  assert.deepEqual(web.last()?.payload, { code: 'BAD_MESSAGE' });
  web.raw(transport, JSON.stringify({ v: 1, seq: Number.MAX_SAFE_INTEGER + 1, type: 'ping', payload: {} }));
  assert.deepEqual(web.last()?.payload, { code: 'BAD_MESSAGE' });

  // Next strictly higher sequence succeeds.
  web.emit(transport, 'ping', { seq: 6 });
  assert.equal(web.last()?.type, 'pong');
});

test('malformed, UTF-8 oversized and deferred WebRTC messages are rejected and never forwarded', () => {
  const { transport } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  const webSeenBefore = web.received.length;

  phone.raw(transport, '{bad json');
  assert.deepEqual(phone.last()?.payload, { code: 'BAD_MESSAGE' });

  // Multibyte frame whose UTF-16 length is < 64 KiB but UTF-8 byte length is > 64 KiB.
  const prefix = `{"v":1,"room":"${invite.room}","seq":50,"type":"offer","payload":{"sdp":"`;
  const suffix = '"}}';
  const count = Math.floor((MAX_FRAME_BYTES - utf8ByteLength(prefix) - utf8ByteLength(suffix)) / 4) + 1;
  const overUtf8 = `${prefix}${'😀'.repeat(count)}${suffix}`;
  assert.ok(overUtf8.length < MAX_FRAME_BYTES);
  assert.ok(utf8ByteLength(overUtf8) > MAX_FRAME_BYTES);
  phone.raw(transport, overUtf8);
  assert.deepEqual(phone.last()?.payload, { code: 'BAD_MESSAGE' });

  // Deferred WebRTC / routing messages return UNSUPPORTED and are never forwarded to peer.
  let seq = 60;
  for (const type of ['capabilities', 'route.request', 'route.result', 'offer', 'answer', 'ice', 'ready', 'state']) {
    phone.emit(transport, type, { room: invite.room, seq: seq++, payload: { opaque: 'ignored' } });
    assert.deepEqual(phone.last()?.payload, { code: 'UNSUPPORTED' });
    assert.equal(phone.last()?.room, invite.room);
  }
  // Replay of an UNSUPPORTED seq returns BAD_MESSAGE.
  phone.emit(transport, 'offer', { room: invite.room, seq: 60, payload: { opaque: 'replay' } });
  assert.deepEqual(phone.last()?.payload, { code: 'BAD_MESSAGE' });
  assert.equal(web.received.length, webSeenBefore);
});

test('claim race has one winner, ticket cannot replay, and already-paired phone gets BUSY without probing', async () => {
  const { transport } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const web2 = new SimulatedSocket('web-2', 'web');
  const phoneA = new SimulatedSocket('phone-a', 'phone');
  const phoneB = new SimulatedSocket('phone-b', 'phone');
  for (const s of [web, web2, phoneA, phoneB]) transport.connect(s);

  const invite = createRoom(transport, web);
  const invite2 = createRoom(transport, web2);

  await Promise.all(
    [phoneA, phoneB].map(phone =>
      Promise.resolve().then(() =>
        phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } }),
      ),
    ),
  );
  const winners = [phoneA, phoneB].filter(p => p.last()?.type === 'paired');
  const losers = [phoneA, phoneB].filter(p => p.last()?.type === 'error');
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.deepEqual(losers[0].last()?.payload, { code: 'BUSY' });

  // Regression: already-paired phone gets BUSY even with a wrong ticket on another room.
  winners[0].emit(transport, 'claim', {
    room: invite2.room,
    payload: { ticket: 'wrong-ticket-value-12345' },
  });
  assert.deepEqual(winners[0].last()?.payload, { code: 'BUSY' });
});

for (const actor of ['web', 'phone'] as const) {
  test(`${actor} rejection notifies and closes both clients and releases state`, () => {
    const { transport } = setup();
    const web = new SimulatedSocket('web-1', 'web');
    const phone = new SimulatedSocket('phone-1', 'phone');
    const latePhone = new SimulatedSocket('phone-2', 'phone');
    for (const s of [web, phone, latePhone]) transport.connect(s);

    const invite = createRoom(transport, web);
    phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });

    const rejector = actor === 'web' ? web : phone;
    rejector.emit(transport, 'reject', { room: invite.room });

    for (const member of [web, phone]) {
      assert.equal(member.closed, true);
      assert.equal(member.closeReason, 'REJECTED');
      assert.deepEqual(member.last()?.type, 'end');
      assert.deepEqual(member.last()?.payload, { reason: 'REJECTED' });
    }
    assert.equal(transport.roomCount, 0);
    assert.equal(transport.socketCount, 1); // only latePhone remains

    latePhone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
    assert.deepEqual(latePhone.last()?.payload, { code: 'DENIED' });
  });

  test(`${actor} end notifies and closes both clients with validated reason`, () => {
    const { transport } = setup();
    const web = new SimulatedSocket('web-1', 'web');
    const phone = new SimulatedSocket('phone-1', 'phone');
    transport.connect(web);
    transport.connect(phone);

    const invite = createRoom(transport, web);
    phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
    web.emit(transport, 'confirm', { room: invite.room });
    phone.emit(transport, 'confirm', { room: invite.room });

    const ender = actor === 'web' ? web : phone;
    const reason = actor === 'web' ? 'USER_ENDED' : 'CLIENT_ERROR';
    ender.emit(transport, 'end', { room: invite.room, payload: { reason } });

    for (const member of [web, phone]) {
      assert.equal(member.closed, true);
      assert.equal(member.closeReason, reason);
      assert.deepEqual(member.last()?.type, 'end');
      assert.deepEqual(member.last()?.payload, { reason });
    }
    assert.equal(transport.roomCount, 0);
    assert.equal(transport.socketCount, 0);
  });
}

test('exact invitation expiry and confirmation timeout boundaries notify and close members', () => {
  const { transport, tickAfter } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  // Keep both alive across heartbeats while checking 89_999 ms boundary.
  for (let i = 0; i < 8; i += 1) {
    tickAfter(10_000);
    web.emit(transport, 'pong');
    phone.emit(transport, 'pong');
  }
  tickAfter(9_999);
  assert.equal(web.closed, false);
  assert.equal(transport.roomCount, 1);

  // Claim succeeds at 89_999 ms.
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  assert.equal(phone.last()?.type, 'paired');
  web.emit(transport, 'confirm', { room: invite.room });

  // Confirmation timeout boundary: alive at 59_999 ms, closed at 60_000 ms.
  for (let i = 0; i < 5; i += 1) {
    tickAfter(10_000);
    web.emit(transport, 'pong');
    phone.emit(transport, 'pong');
  }
  tickAfter(9_999);
  assert.equal(web.closed, false);
  assert.equal(phone.closed, false);

  tickAfter(1);
  for (const member of [web, phone]) {
    assert.equal(member.closed, true);
    assert.equal(member.closeReason, 'TIMEOUT');
    assert.equal(member.last()?.type, 'end');
    assert.deepEqual(member.last()?.payload, { reason: 'TIMEOUT' });
  }
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});

test('invitation expiry at exact 90_000 ms notifies web and rejects late claim with EXPIRED/DENIED', () => {
  const { transport, advance } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  // Keep heartbeats fresh before jumping to exact expiry.
  for (let i = 0; i < 8; i += 1) {
    advance(10_000);
    web.emit(transport, 'pong');
    phone.emit(transport, 'pong');
  }
  advance(10_000);
  // Without an explicit tick first, phone's claim triggers sweep so web still receives EXPIRED.
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });

  assert.equal(web.closed, true);
  assert.equal(web.closeReason, 'EXPIRED');
  assert.deepEqual(web.last()?.payload, { reason: 'EXPIRED' });
  assert.deepEqual(phone.last()?.payload, { code: 'DENIED' });
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 1);
});

test('regression: ticking clock during create does not lose expired room notifications', () => {
  let now = 2_000_000_000_000;
  let calls = 0;
  // Clock advances past 90s on the second read inside a single operation unless snapshotted.
  const transport = new PairingTransport({
    clock: () => {
      calls += 1;
      return now;
    },
    maxRooms: 1,
  });
  const web1 = new SimulatedSocket('web-1', 'web');
  const web2 = new SimulatedSocket('web-2', 'web');
  transport.connect(web1);
  transport.connect(web2);
  createRoom(transport, web1);

  // Keep heartbeats fresh while advancing to the 90s room expiry deadline.
  for (let i = 0; i < 8; i += 1) {
    now += 10_000;
    web1.emit(transport, 'pong');
    web2.emit(transport, 'pong');
  }
  // Jump the final 10s so create by web2 must sweep web1, emit EXPIRED, reclaim capacity, and succeed.
  now += 10_000;
  assert.ok(calls > 0);
  const invite2 = createRoom(transport, web2);
  assert.equal(web1.closed, true);
  assert.equal(web1.closeReason, 'EXPIRED');
  assert.deepEqual(web1.last()?.payload, { reason: 'EXPIRED' });
  assert.equal(isInvitation(invite2), true);
  assert.equal(transport.roomCount, 1);
});

test('regression: jumping clock across create never loses events even if clock ticks every read', () => {
  let now = 2_000_000_000_000;
  const transport = new PairingTransport({
    clock: () => {
      now += 1;
      return now;
    },
    maxRooms: 1,
  });
  const web1 = new SimulatedSocket('web-1', 'web');
  const web2 = new SimulatedSocket('web-2', 'web');
  transport.connect(web1);
  transport.connect(web2);
  const invite1 = createRoom(transport, web1);

  // Keep heartbeats fresh up to 80s so only the room deadline edge is exercised.
  for (let i = 0; i < 8; i += 1) {
    now += 10_000;
    web1.emit(transport, 'pong');
    web2.emit(transport, 'pong');
  }
  // Position right at the exact deadline edge where a second un-snapshotted clock read would expire web1.
  now = invite1.exp * 1000 - 2;
  web2.emit(transport, 'create');
  // Either web1 was notified+closed with EXPIRED and web2 succeeded, OR web2 got BUSY while web1 stayed tracked.
  if (web1.closed) {
    assert.equal(web1.closeReason, 'EXPIRED');
    assert.equal(web2.last()?.type, 'created');
    assert.equal(transport.roomCount, 1);
  } else {
    assert.deepEqual(web2.last()?.payload, { code: 'BUSY' });
    assert.equal(transport.roomCount, 1);
  }
});

test('disconnect notifies and closes remaining peer, including re-entrant disconnect in close hook', () => {
  const { transport } = setup();
  let phoneRef: SimulatedSocket | undefined;
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone', {
    onClose: () => {
      if (phoneRef) transport.disconnect(phoneRef.id);
    },
  });
  phoneRef = phone;
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });

  transport.disconnect(web.id);
  assert.equal(phone.closed, true);
  assert.equal(phone.closeReason, 'DISCONNECTED');
  assert.equal(phone.closeCount, 1);
  assert.deepEqual(phone.last()?.payload, { reason: 'DISCONNECTED' });
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});

test('server-initiated heartbeat pings every 10s and times out after 3 missed intervals', () => {
  const { transport, tickAfter } = setup();
  const web = new SimulatedSocket('web-1', 'web');
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  web.emit(transport, 'confirm', { room: invite.room });
  phone.emit(transport, 'confirm', { room: invite.room });

  tickAfter(HEARTBEAT_INTERVAL_MS);
  assert.equal(web.last()?.type, 'ping');
  assert.equal(phone.last()?.type, 'ping');
  // web replies pong; phone stays silent (even if phone sends client ping, it must not mask missed pongs).
  web.emit(transport, 'pong');
  phone.emit(transport, 'ping');
  assert.equal(phone.last()?.type, 'pong');

  tickAfter(HEARTBEAT_INTERVAL_MS);
  assert.equal(web.closed, false);
  assert.equal(phone.closed, false);
  web.emit(transport, 'pong');

  tickAfter(HEARTBEAT_INTERVAL_MS - 1);
  assert.equal(web.closed, false);
  assert.equal(phone.closed, false);

  tickAfter(1);
  assert.equal(HEARTBEAT_TIMEOUT_MS, 30_000);
  for (const member of [web, phone]) {
    assert.equal(member.closed, true);
    assert.equal(member.closeReason, 'HEARTBEAT_TIMEOUT');
    assert.equal(member.last()?.type, 'end');
    assert.deepEqual(member.last()?.payload, { reason: 'HEARTBEAT_TIMEOUT' });
  }
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});

test('unpaired socket heartbeat timeout closes socket and releases slot on clock jump', () => {
  const { transport, tickAfter } = setup({ maxSockets: 1 });
  const web = new SimulatedSocket('web-1', 'web');
  assert.equal(transport.connect(web), true);

  tickAfter(HEARTBEAT_TIMEOUT_MS);
  assert.equal(web.closed, true);
  assert.equal(web.closeReason, 'HEARTBEAT_TIMEOUT');
  assert.deepEqual(web.last()?.payload, { code: 'TIMEOUT' });
  assert.equal(transport.socketCount, 0);

  const web2 = new SimulatedSocket('web-2', 'web');
  assert.equal(transport.connect(web2), true);
  assert.equal(transport.socketCount, 1);
});

test('live socket and room limits are enforced', () => {
  const { transport } = setup({ maxRooms: 1, maxSockets: 2 });
  const web1 = new SimulatedSocket('web-1', 'web');
  const web2 = new SimulatedSocket('web-2', 'web');
  const extra = new SimulatedSocket('phone-1', 'phone');
  assert.equal(transport.connect(web1), true);
  assert.equal(transport.connect(web2), true);
  assert.equal(transport.connect(extra), false);
  assert.equal(extra.closed, true);
  assert.deepEqual(extra.last()?.payload, { code: 'BUSY' });

  createRoom(transport, web1);
  web2.emit(transport, 'create');
  assert.deepEqual(web2.last()?.payload, { code: 'BUSY' });
  assert.equal(transport.roomCount, 1);
  assert.equal(transport.socketCount, 2);
});

test('throwing socket send during teardown still closes and cleans up peer', () => {
  const { transport } = setup();
  const web = new SimulatedSocket('web-1', 'web', {
    onSend: msg => {
      if (msg.type === 'end') throw new Error('broken pipe');
    },
  });
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  phone.emit(transport, 'end', { room: invite.room, payload: { reason: 'USER_ENDED' } });

  assert.equal(web.closed, true);
  assert.equal(phone.closed, true);
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});

test('regression: reject during paired send callback does not emit stale paired to phone', () => {
  const { transport } = setup();
  let rejectedInCallback = false;
  const web = new SimulatedSocket('web-1', 'web', {
    onSend: msg => {
      if (msg.type === 'paired') {
        rejectedInCallback = true;
        transport.receive(
          'web-1',
          JSON.stringify({ v: 1, room: msg.room, seq: 2, type: 'reject', payload: {} }),
        );
      }
    },
  });
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });

  assert.equal(rejectedInCallback, true);
  assert.deepEqual(
    phone.received.map(m => m.type),
    ['end'],
  );
  assert.deepEqual(phone.last()?.payload, { reason: 'REJECTED' });
  assert.equal(web.last()?.type, 'end');
  assert.deepEqual(web.last()?.payload, { reason: 'REJECTED' });
  assert.equal(web.closed, true);
  assert.equal(phone.closed, true);
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});

test('regression: end during confirmed send callback does not emit stale confirmed to phone', () => {
  const { transport } = setup();
  let endedInCallback = false;
  const web = new SimulatedSocket('web-1', 'web', {
    onSend: msg => {
      if (msg.type === 'confirmed') {
        endedInCallback = true;
        transport.receive(
          'web-1',
          JSON.stringify({
            v: 1,
            room: msg.room,
            seq: 3,
            type: 'end',
            payload: { reason: 'USER_ENDED' },
          }),
        );
      }
    },
  });
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  web.emit(transport, 'confirm', { room: invite.room });
  phone.emit(transport, 'confirm', { room: invite.room });

  assert.equal(endedInCallback, true);
  assert.deepEqual(
    phone.received.map(m => m.type),
    ['paired', 'end'],
  );
  assert.deepEqual(phone.last()?.payload, { reason: 'USER_ENDED' });
  assert.equal(web.last()?.type, 'end');
  assert.deepEqual(web.last()?.payload, { reason: 'USER_ENDED' });
  assert.equal(web.closed, true);
  assert.equal(phone.closed, true);
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});

test('regression: disconnect during confirmed send callback does not emit stale confirmed to phone', () => {
  const { transport } = setup();
  let disconnectedInCallback = false;
  const web = new SimulatedSocket('web-1', 'web', {
    onSend: msg => {
      if (msg.type === 'confirmed') {
        disconnectedInCallback = true;
        transport.disconnect('web-1');
      }
    },
  });
  const phone = new SimulatedSocket('phone-1', 'phone');
  transport.connect(web);
  transport.connect(phone);

  const invite = createRoom(transport, web);
  phone.emit(transport, 'claim', { room: invite.room, payload: { ticket: invite.ticket } });
  web.emit(transport, 'confirm', { room: invite.room });
  phone.emit(transport, 'confirm', { room: invite.room });

  assert.equal(disconnectedInCallback, true);
  assert.deepEqual(
    phone.received.map(m => m.type),
    ['paired', 'end'],
  );
  assert.deepEqual(phone.last()?.payload, { reason: 'DISCONNECTED' });
  assert.equal(phone.closed, true);
  assert.equal(transport.roomCount, 0);
  assert.equal(transport.socketCount, 0);
});
