import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairingRooms } from '../pairing.ts';
import { isInvitation } from '../../../packages/protocol/invitation.ts';

function setup(capacity = 1000) {
  let now = 2_000_000_000_000;
  return { rooms: new PairingRooms(() => now, capacity), advance(ms: number) { now += ms; } };
}
const fails = (fn: () => unknown, code: string) => assert.throws(fn, { code });

test('generated invitation conforms; exact expiry consumes room', () => {
  const { rooms, advance } = setup();
  const invite = rooms.create('web');
  assert.ok(isInvitation(invite));
  advance(90_000);
  fails(() => rooms.claim(invite.room, invite.ticket, 'phone'), 'EXPIRED');
  assert.equal(rooms.size, 0);
});
test('claim before expiry; two distinct confirmations required', () => {
  const { rooms, advance } = setup();
  const invite = rooms.create('web');
  advance(89_999);
  assert.match(rooms.claim(invite.room, invite.ticket, 'phone').code, /^\d{6}$/);
  assert.equal(rooms.confirm(invite.room, 'web'), false);
  assert.equal(rooms.confirm(invite.room, 'web'), false);
  assert.equal(rooms.confirm(invite.room, 'phone'), true);
  advance(60_000);
  assert.deepEqual(rooms.sweep(), []);
});
test('competing claims have one winner and ticket cannot replay', async () => {
  const { rooms } = setup();
  const invite = rooms.create('web');
  const results = await Promise.allSettled(['a', 'b'].map(phone =>
    Promise.resolve().then(() => rooms.claim(invite.room, invite.ticket, phone))));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const loser = results.find(result => result.status === 'rejected');
  assert.equal(loser?.reason.code, 'BUSY');
  fails(() => rooms.claim(invite.room, invite.ticket, 'c'), 'BUSY');
});
test('wrong ticket and wrong socket cannot consume or change a pair', () => {
  const { rooms } = setup();
  const invite = rooms.create('web');
  fails(() => rooms.claim(invite.room, 'wrong-ticket', 'phone'), 'DENIED');
  fails(() => rooms.confirm(invite.room, 'web'), 'DENIED');
  fails(() => rooms.claim(invite.room, invite.ticket, 'web'), 'DENIED');
  rooms.claim(invite.room, invite.ticket, 'phone');
  for (const action of ['confirm', 'reject', 'end'] as const)
    fails(() => rooms[action](invite.room, 'intruder'), 'DENIED');
  assert.equal(rooms.confirm(invite.room, 'web'), false);
  assert.equal(rooms.confirm(invite.room, 'phone'), true);
});
test('confirmation deadline is enforced exactly, including after one approval', () => {
  const { rooms, advance } = setup();
  const invite = rooms.create('web');
  rooms.claim(invite.room, invite.ticket, 'phone');
  rooms.confirm(invite.room, 'web');
  advance(60_000);
  fails(() => rooms.confirm(invite.room, 'phone'), 'TIMEOUT');
  assert.equal(rooms.size, 0);
});
for (const socket of ['web', 'phone']) {
  test(`${socket} rejection invalidates invitation`, () => {
    const { rooms } = setup();
    const invite = rooms.create('web');
    rooms.claim(invite.room, invite.ticket, 'phone');
    rooms.reject(invite.room, socket);
    fails(() => rooms.claim(invite.room, invite.ticket, 'other'), 'DENIED');
    assert.equal(rooms.size, 0);
  });
  test(`${socket} can end confirmed pair and pair again`, () => {
    const { rooms } = setup();
    const invite = rooms.create('web');
    rooms.claim(invite.room, invite.ticket, 'phone');
    rooms.confirm(invite.room, 'web');
    rooms.confirm(invite.room, 'phone');
    rooms.end(invite.room, socket);
    assert.equal(rooms.size, 0);
    fails(() => rooms.confirm(invite.room, socket), 'DENIED');
    assert.ok(isInvitation(rooms.create('web')));
  });
}
test('sweep reports expired and timed-out rooms; disconnect releases ownership', () => {
  const { rooms, advance } = setup();
  const a = rooms.create('web-a');
  const b = rooms.create('web-b');
  rooms.claim(b.room, b.ticket, 'phone-b');
  advance(90_000);
  assert.deepEqual(rooms.sweep(), [
    { room: a.room, reason: 'EXPIRED' }, { room: b.room, reason: 'TIMEOUT' }
  ]);
  const c = rooms.create('web-a');
  assert.deepEqual(rooms.disconnect('web-a'), [c.room]);
  assert.equal(rooms.size, 0);
});
test('capacity, socket reuse and cross-room access are bounded', () => {
  const { rooms } = setup(2);
  const a = rooms.create('web-a');
  const b = rooms.create('web-b');
  fails(() => rooms.create('web-c'), 'BUSY');
  fails(() => rooms.create('web-a'), 'BUSY');
  fails(() => rooms.claim(a.room, a.ticket, 'web-b'), 'BUSY');
  rooms.claim(a.room, a.ticket, 'phone');
  fails(() => rooms.claim(b.room, b.ticket, 'phone'), 'BUSY');
  fails(() => rooms.end(b.room, 'phone'), 'DENIED');
  assert.equal(rooms.size, 2);
});
