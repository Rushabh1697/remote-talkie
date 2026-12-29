import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_FRAME_BYTES,
  isServerMessage,
  parseClientMessage,
  utf8ByteLength,
} from '../messages.ts';

const fixtures = JSON.parse(
  readFileSync(new URL('../fixtures/messages.v1.json', import.meta.url), 'utf8'),
);

test('v1 shared message fixtures: valid client messages', () => {
  for (const item of fixtures.clientValid) {
    const result = parseClientMessage(JSON.stringify(item));
    assert.equal(result.ok, true, `expected valid: ${JSON.stringify(item)}`);
    if (result.ok) assert.deepEqual(result.message, item);
  }
});

test('v1 shared message fixtures: deferred WebRTC/routing messages return UNSUPPORTED', () => {
  for (const item of fixtures.clientUnsupported) {
    const result = parseClientMessage(JSON.stringify(item));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, 'UNSUPPORTED', `expected UNSUPPORTED for ${item.type}`);
      if (result.code === 'UNSUPPORTED') {
        assert.equal(result.seq, item.seq);
        assert.equal(result.room, item.room);
      }
    }
  }
});

test('v1 shared message fixtures: invalid client messages return BAD_MESSAGE', () => {
  for (const item of fixtures.clientInvalid) {
    const result = parseClientMessage(JSON.stringify(item));
    assert.deepEqual(result, { ok: false, code: 'BAD_MESSAGE' }, `expected BAD_MESSAGE: ${JSON.stringify(item)}`);
  }
});

test('v1 shared message fixtures: server messages', () => {
  for (const item of fixtures.serverValid) {
    assert.equal(isServerMessage(item), true, `expected valid server message: ${JSON.stringify(item)}`);
  }
  for (const item of fixtures.serverInvalid) {
    assert.equal(isServerMessage(item), false, `expected invalid server message: ${JSON.stringify(item)}`);
  }
});

test('malformed JSON, non-string frames and __proto__ keys are rejected', () => {
  for (const bad of ['{', '', 'undefined', 123, null, undefined, Buffer.from('{}')]) {
    assert.deepEqual(parseClientMessage(bad), { ok: false, code: 'BAD_MESSAGE' });
  }
  const protoFrame = '{"v":1,"seq":1,"type":"create","payload":{},"__proto__":{"polluted":true}}';
  assert.deepEqual(parseClientMessage(protoFrame), { ok: false, code: 'BAD_MESSAGE' });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  const protoPayload = '{"v":1,"seq":1,"type":"create","payload":{"__proto__":{"polluted":true}}}';
  assert.deepEqual(parseClientMessage(protoPayload), { ok: false, code: 'BAD_MESSAGE' });
});

test('exact 64 KiB UTF-8 frame limit is enforced including multibyte characters', () => {
  const prefix = '{"v":1,"room":"fixture-room","seq":1,"type":"offer","payload":{"d":"';
  const suffix = '"}}';
  const overhead = utf8ByteLength(prefix) + utf8ByteLength(suffix);

  const exactAscii = `${prefix}${'a'.repeat(MAX_FRAME_BYTES - overhead)}${suffix}`;
  assert.equal(utf8ByteLength(exactAscii), MAX_FRAME_BYTES);
  const exactResult = parseClientMessage(exactAscii);
  assert.equal(exactResult.ok, false);
  if (!exactResult.ok) assert.equal(exactResult.code, 'UNSUPPORTED');

  const overAscii = `${prefix}${'a'.repeat(MAX_FRAME_BYTES - overhead + 1)}${suffix}`;
  assert.ok(overAscii.length > MAX_FRAME_BYTES);
  assert.equal(utf8ByteLength(overAscii), MAX_FRAME_BYTES + 1);
  assert.deepEqual(parseClientMessage(overAscii), { ok: false, code: 'BAD_MESSAGE' });

  // Raw oversized ASCII string (fast-path raw.length check before TextEncoder allocation).
  assert.deepEqual(parseClientMessage('a'.repeat(MAX_FRAME_BYTES + 1)), {
    ok: false,
    code: 'BAD_MESSAGE',
  });

  // Each emoji is 4 UTF-8 bytes but only 2 UTF-16 code units.
  const remaining = MAX_FRAME_BYTES - overhead;
  const emojiCount = Math.floor(remaining / 4) + 1;
  const overUtf8 = `${prefix}${'😀'.repeat(emojiCount)}${suffix}`;
  assert.ok(overUtf8.length < MAX_FRAME_BYTES, 'UTF-16 length should stay under 64 KiB');
  assert.ok(utf8ByteLength(overUtf8) > MAX_FRAME_BYTES, 'UTF-8 byte length must exceed 64 KiB');
  assert.deepEqual(parseClientMessage(overUtf8), { ok: false, code: 'BAD_MESSAGE' });
});
