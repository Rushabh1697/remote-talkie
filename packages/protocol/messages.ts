import { isInvitation, type Invitation } from './invitation.ts';

export const PROTOCOL_VERSION = 1 as const;
export const MAX_FRAME_BYTES = 65_536;
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const HEARTBEAT_MAX_MISSED = 3;
export const HEARTBEAT_TIMEOUT_MS = HEARTBEAT_INTERVAL_MS * HEARTBEAT_MAX_MISSED;

export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const TICKET_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
export const COMPARISON_CODE_PATTERN = /^\d{6}$/;

export const ROLES = ['web', 'phone'] as const;
export type Role = (typeof ROLES)[number];

export const ERROR_CODES = [
  'EXPIRED',
  'BUSY',
  'DENIED',
  'BAD_MESSAGE',
  'UNSUPPORTED',
  'TIMEOUT',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const CLIENT_END_REASONS = ['USER_ENDED', 'CLIENT_ERROR'] as const;
export type ClientEndReason = (typeof CLIENT_END_REASONS)[number];

export const END_REASONS = [
  'USER_ENDED',
  'CLIENT_ERROR',
  'REJECTED',
  'EXPIRED',
  'TIMEOUT',
  'DISCONNECTED',
  'HEARTBEAT_TIMEOUT',
] as const;
export type EndReason = (typeof END_REASONS)[number];

export const DEFERRED_MESSAGE_TYPES = [
  'capabilities',
  'route.request',
  'route.result',
  'offer',
  'answer',
  'ice',
  'ready',
  'state',
] as const;
export type DeferredMessageType = (typeof DEFERRED_MESSAGE_TYPES)[number];

export type CreateMessage = {
  v: 1;
  seq: number;
  type: 'create';
  payload: Record<string, never>;
};
export type ClaimMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'claim';
  payload: { ticket: string };
};
export type ConfirmMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'confirm';
  payload: Record<string, never>;
};
export type RejectMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'reject';
  payload: Record<string, never>;
};
export type ClientEndMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'end';
  payload: { reason: ClientEndReason };
};
export type PingMessage = {
  v: 1;
  room?: string;
  seq: number;
  type: 'ping';
  payload: Record<string, never>;
};
export type PongMessage = {
  v: 1;
  room?: string;
  seq: number;
  type: 'pong';
  payload: Record<string, never>;
};

export type ClientMessage =
  | CreateMessage
  | ClaimMessage
  | ConfirmMessage
  | RejectMessage
  | ClientEndMessage
  | PingMessage
  | PongMessage;

export type CreatedMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'created';
  payload: Invitation;
};
export type PairedMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'paired';
  payload: { code: string; peerLabel: Role };
};
export type ConfirmedMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'confirmed';
  payload: { audioAllowed: false };
};
export type ServerEndMessage = {
  v: 1;
  room: string;
  seq: number;
  type: 'end';
  payload: { reason: EndReason };
};
export type ErrorMessage = {
  v: 1;
  room?: string;
  seq: number;
  type: 'error';
  payload: { code: ErrorCode };
};

export type ServerMessage =
  | CreatedMessage
  | PairedMessage
  | ConfirmedMessage
  | ServerEndMessage
  | PingMessage
  | PongMessage
  | ErrorMessage;

export type ParseClientResult =
  | { ok: true; message: ClientMessage }
  | { ok: false; code: 'BAD_MESSAGE' }
  | { ok: false; code: 'UNSUPPORTED'; seq: number; room: string };

const utf8Encoder = new TextEncoder();
const deferredTypeSet: ReadonlySet<string> = new Set(DEFERRED_MESSAGE_TYPES);
const errorCodeSet: ReadonlySet<string> = new Set(ERROR_CODES);
const clientEndReasonSet: ReadonlySet<string> = new Set(CLIENT_END_REASONS);
const endReasonSet: ReadonlySet<string> = new Set(END_REASONS);
const roleSet: ReadonlySet<string> = new Set(ROLES);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(obj: Record<string, unknown>, expectedSorted: string): boolean {
  return Object.keys(obj).sort().join(',') === expectedSorted;
}

function isRoomId(value: unknown): value is string {
  return typeof value === 'string' && ROOM_ID_PATTERN.test(value);
}

function isTicket(value: unknown): value is string {
  return typeof value === 'string' && TICKET_PATTERN.test(value);
}

function isSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function validateEnvelopeKeys(
  obj: Record<string, unknown>,
  roomMode: 'forbidden' | 'required' | 'optional',
): boolean {
  if (roomMode === 'forbidden') return hasExactKeys(obj, 'payload,seq,type,v');
  if (roomMode === 'required') return hasExactKeys(obj, 'payload,room,seq,type,v');
  return Object.prototype.hasOwnProperty.call(obj, 'room')
    ? hasExactKeys(obj, 'payload,room,seq,type,v')
    : hasExactKeys(obj, 'payload,seq,type,v');
}

export function validateClientMessageValue(value: unknown): ParseClientResult {
  if (!isPlainObject(value)) return { ok: false, code: 'BAD_MESSAGE' };
  if (value.v !== PROTOCOL_VERSION) return { ok: false, code: 'BAD_MESSAGE' };
  if (!isSequence(value.seq)) return { ok: false, code: 'BAD_MESSAGE' };
  if (typeof value.type !== 'string') return { ok: false, code: 'BAD_MESSAGE' };
  if (!isPlainObject(value.payload)) return { ok: false, code: 'BAD_MESSAGE' };

  const { seq, type, payload } = value;

  if (deferredTypeSet.has(type)) {
    if (!validateEnvelopeKeys(value, 'required') || !isRoomId(value.room)) {
      return { ok: false, code: 'BAD_MESSAGE' };
    }
    return { ok: false, code: 'UNSUPPORTED', seq, room: value.room };
  }

  switch (type) {
    case 'create':
      if (!validateEnvelopeKeys(value, 'forbidden') || !hasExactKeys(payload, '')) {
        return { ok: false, code: 'BAD_MESSAGE' };
      }
      return { ok: true, message: { v: 1, seq, type: 'create', payload: {} } };

    case 'claim':
      if (
        !validateEnvelopeKeys(value, 'required') ||
        !isRoomId(value.room) ||
        !hasExactKeys(payload, 'ticket') ||
        !isTicket(payload.ticket)
      ) {
        return { ok: false, code: 'BAD_MESSAGE' };
      }
      return {
        ok: true,
        message: { v: 1, room: value.room, seq, type: 'claim', payload: { ticket: payload.ticket } },
      };

    case 'confirm':
    case 'reject':
      if (
        !validateEnvelopeKeys(value, 'required') ||
        !isRoomId(value.room) ||
        !hasExactKeys(payload, '')
      ) {
        return { ok: false, code: 'BAD_MESSAGE' };
      }
      return { ok: true, message: { v: 1, room: value.room, seq, type, payload: {} } };

    case 'end':
      if (
        !validateEnvelopeKeys(value, 'required') ||
        !isRoomId(value.room) ||
        !hasExactKeys(payload, 'reason') ||
        typeof payload.reason !== 'string' ||
        !clientEndReasonSet.has(payload.reason)
      ) {
        return { ok: false, code: 'BAD_MESSAGE' };
      }
      return {
        ok: true,
        message: {
          v: 1,
          room: value.room,
          seq,
          type: 'end',
          payload: { reason: payload.reason as ClientEndReason },
        },
      };

    case 'ping':
    case 'pong': {
      if (!validateEnvelopeKeys(value, 'optional') || !hasExactKeys(payload, '')) {
        return { ok: false, code: 'BAD_MESSAGE' };
      }
      if (Object.prototype.hasOwnProperty.call(value, 'room')) {
        if (!isRoomId(value.room)) return { ok: false, code: 'BAD_MESSAGE' };
        return { ok: true, message: { v: 1, room: value.room, seq, type, payload: {} } };
      }
      return { ok: true, message: { v: 1, seq, type, payload: {} } };
    }

    default:
      return { ok: false, code: 'BAD_MESSAGE' };
  }
}

export function parseClientMessage(raw: unknown): ParseClientResult {
  if (typeof raw !== 'string') return { ok: false, code: 'BAD_MESSAGE' };
  // Every UTF-16 code unit encodes to at least 1 UTF-8 byte, so skip TextEncoder for huge strings.
  if (raw.length > MAX_FRAME_BYTES) return { ok: false, code: 'BAD_MESSAGE' };
  if (utf8ByteLength(raw) > MAX_FRAME_BYTES) return { ok: false, code: 'BAD_MESSAGE' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'BAD_MESSAGE' };
  }
  return validateClientMessageValue(parsed);
}

export function isServerMessage(value: unknown): value is ServerMessage {
  if (!isPlainObject(value)) return false;
  if (value.v !== PROTOCOL_VERSION || !isSequence(value.seq)) return false;
  if (typeof value.type !== 'string' || !isPlainObject(value.payload)) return false;
  const { type, payload } = value;

  switch (type) {
    case 'created':
      return (
        validateEnvelopeKeys(value, 'required') &&
        isRoomId(value.room) &&
        isInvitation(payload) &&
        payload.room === value.room
      );

    case 'paired':
      return (
        validateEnvelopeKeys(value, 'required') &&
        isRoomId(value.room) &&
        hasExactKeys(payload, 'code,peerLabel') &&
        typeof payload.code === 'string' &&
        COMPARISON_CODE_PATTERN.test(payload.code) &&
        typeof payload.peerLabel === 'string' &&
        roleSet.has(payload.peerLabel)
      );

    case 'confirmed':
      return (
        validateEnvelopeKeys(value, 'required') &&
        isRoomId(value.room) &&
        hasExactKeys(payload, 'audioAllowed') &&
        payload.audioAllowed === false
      );

    case 'end':
      return (
        validateEnvelopeKeys(value, 'required') &&
        isRoomId(value.room) &&
        hasExactKeys(payload, 'reason') &&
        typeof payload.reason === 'string' &&
        endReasonSet.has(payload.reason)
      );

    case 'ping':
    case 'pong':
      if (!validateEnvelopeKeys(value, 'optional') || !hasExactKeys(payload, '')) return false;
      return !Object.prototype.hasOwnProperty.call(value, 'room') || isRoomId(value.room);

    case 'error':
      if (
        !validateEnvelopeKeys(value, 'optional') ||
        !hasExactKeys(payload, 'code') ||
        typeof payload.code !== 'string' ||
        !errorCodeSet.has(payload.code)
      ) {
        return false;
      }
      return !Object.prototype.hasOwnProperty.call(value, 'room') || isRoomId(value.room);

    default:
      return false;
  }
}
