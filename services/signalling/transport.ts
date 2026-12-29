import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  parseClientMessage,
  type EndReason,
  type ErrorCode,
  type Role,
  type ServerMessage,
} from '../../packages/protocol/messages.ts';
import { PairingError, PairingRooms } from './pairing.ts';

export type TransportSocket = {
  readonly id: string;
  readonly role: Role;
  send(data: string): void;
  close(reason: string): void;
};

export type PairingTransportOptions = {
  clock?: () => number;
  maxRooms?: number;
  maxSockets?: number;
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Connection = {
  socket: TransportSocket;
  lastClientSeq: number;
  nextServerSeq: number;
  lastPongAt: number;
  nextPingAt: number;
};

type RoomRecord = {
  web: string;
  phone?: string;
  confirmed: boolean;
  audio?: 'offered' | 'answered';
};

// In-memory pairing transport adapter over PairingRooms.
// Host supplies trusted socket IDs, roles and explicit tick() calls for timers.
// No network listener, WebRTC forwarding, rate limiting or production readiness is implied.
export class PairingTransport {
  #clock: () => number;
  #now: number;
  #maxSockets: number;
  #rooms: PairingRooms;
  #connections = new Map<string, Connection>();
  #socketRoom = new Map<string, string>();
  #roomRecords = new Map<string, RoomRecord>();

  constructor(options: PairingTransportOptions = {}) {
    const clock = options.clock ?? Date.now;
    const maxRooms = options.maxRooms ?? 1000;
    const maxSockets = options.maxSockets ?? 2000;
    if (!Number.isSafeInteger(maxRooms) || maxRooms < 1) throw new RangeError('Invalid maxRooms');
    if (!Number.isSafeInteger(maxSockets) || maxSockets < 1) throw new RangeError('Invalid maxSockets');
    this.#clock = clock;
    this.#now = clock();
    this.#maxSockets = maxSockets;
    // Snapshot the host clock per operation so PairingRooms.sweep() and transport
    // never observe conflicting timestamps during a single call.
    this.#rooms = new PairingRooms(() => this.#now, maxRooms);
  }

  get socketCount(): number {
    return this.#connections.size;
  }

  get roomCount(): number {
    return this.#roomRecords.size;
  }

  #syncClock(): void {
    this.#now = this.#clock();
  }

  #safeSend(socket: TransportSocket, message: ServerMessage): void {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Ignore send errors during notification/teardown so cleanup always completes.
    }
  }

  #safeClose(socket: TransportSocket, reason: string): void {
    try {
      socket.close(reason);
    } catch {
      // Ignore close errors so remaining peer and map cleanup always complete.
    }
  }

  #sendRaw(conn: Connection, message: DistributiveOmit<ServerMessage, 'v' | 'seq'>): void {
    const seq = conn.nextServerSeq;
    conn.nextServerSeq += 1;
    this.#safeSend(conn.socket, { v: 1, seq, ...message } as ServerMessage);
  }

  #send(conn: Connection, message: DistributiveOmit<ServerMessage, 'v' | 'seq'>): void {
    if (this.#connections.get(conn.socket.id) !== conn) return;
    this.#sendRaw(conn, message);
  }

  #sendIfRoomLive(
    roomId: string,
    record: RoomRecord,
    conn: Connection,
    message: DistributiveOmit<ServerMessage, 'v' | 'seq'>,
  ): void {
    if (this.#connections.get(conn.socket.id) !== conn) return;
    if (this.#roomRecords.get(roomId) !== record) return;
    if (this.#socketRoom.get(conn.socket.id) !== roomId) return;
    this.#sendRaw(conn, message);
  }

  #sendError(conn: Connection, code: ErrorCode, authorizedRoom?: string): void {
    if (authorizedRoom && this.#socketRoom.get(conn.socket.id) === authorizedRoom) {
      this.#send(conn, { room: authorizedRoom, type: 'error', payload: { code } });
      return;
    }
    this.#send(conn, { type: 'error', payload: { code } });
  }

  #sendTerminalError(conn: Connection, code: ErrorCode): void {
    this.#sendRaw(conn, { type: 'error', payload: { code } });
  }

  #terminateRoom(roomId: string, reason: EndReason, alreadyRemovedFromCore = false): void {
    const record = this.#roomRecords.get(roomId);
    const memberIds = record
      ? [record.web, record.phone].filter((id): id is string => id !== undefined)
      : [];
    const liveConns: Connection[] = [];

    // Remove all state before invoking send/close callbacks to remain re-entrancy safe.
    this.#roomRecords.delete(roomId);
    for (const id of memberIds) {
      if (this.#socketRoom.get(id) === roomId) this.#socketRoom.delete(id);
      const conn = this.#connections.get(id);
      if (conn) {
        this.#connections.delete(id);
        liveConns.push(conn);
      }
      if (!alreadyRemovedFromCore) {
        this.#rooms.disconnect(id);
      }
    }

    for (const conn of liveConns) {
      // Explicit terminal delivery after removing room/socket state so teardown is re-entrancy safe.
      this.#sendRaw(conn, { room: roomId, type: 'end', payload: { reason } });
      this.#safeClose(conn.socket, reason);
    }
  }

  #sweepRooms(): void {
    const expired = this.#rooms.sweep();
    for (const entry of expired) {
      this.#terminateRoom(entry.room, entry.reason, true);
    }
  }

  #sweepHeartbeats(): void {
    const timedOut: string[] = [];
    for (const [id, conn] of this.#connections) {
      if (this.#now - conn.lastPongAt >= HEARTBEAT_TIMEOUT_MS) {
        timedOut.push(id);
      }
    }
    for (const id of timedOut) {
      const conn = this.#connections.get(id);
      if (!conn) continue;
      const roomId = this.#socketRoom.get(id);
      if (roomId) {
        this.#terminateRoom(roomId, 'HEARTBEAT_TIMEOUT');
        continue;
      }
      this.#connections.delete(id);
      this.#sendTerminalError(conn, 'TIMEOUT');
      this.#safeClose(conn.socket, 'HEARTBEAT_TIMEOUT');
    }

    const pingTargets = [...this.#connections.entries()];
    for (const [id, conn] of pingTargets) {
      if (this.#connections.get(id) !== conn) continue;
      if (this.#now >= conn.nextPingAt) {
        conn.nextPingAt = this.#now + HEARTBEAT_INTERVAL_MS;
        const room = this.#socketRoom.get(id);
        if (room) {
          this.#send(conn, { room, type: 'ping', payload: {} });
        } else {
          this.#send(conn, { type: 'ping', payload: {} });
        }
      }
    }
  }

  tick(): void {
    this.#syncClock();
    this.#sweepRooms();
    this.#sweepHeartbeats();
  }

  connect(socket: TransportSocket): boolean {
    this.tick();
    if (!socket || typeof socket.id !== 'string' || socket.id.length === 0) return false;
    if (socket.role !== 'web' && socket.role !== 'phone') {
      this.#safeSend(socket, { v: 1, seq: 1, type: 'error', payload: { code: 'DENIED' } });
      this.#safeClose(socket, 'DENIED');
      return false;
    }
    if (this.#connections.has(socket.id) || this.#connections.size >= this.#maxSockets) {
      this.#safeSend(socket, { v: 1, seq: 1, type: 'error', payload: { code: 'BUSY' } });
      this.#safeClose(socket, 'BUSY');
      return false;
    }
    this.#connections.set(socket.id, {
      socket,
      lastClientSeq: 0,
      nextServerSeq: 1,
      lastPongAt: this.#now,
      nextPingAt: this.#now + HEARTBEAT_INTERVAL_MS,
    });
    return true;
  }

  disconnect(socketId: string): void {
    this.#syncClock();
    this.#sweepRooms();
    const roomId = this.#socketRoom.get(socketId);
    const conn = this.#connections.get(socketId);
    this.#connections.delete(socketId);
    this.#socketRoom.delete(socketId);
    const endedInCore = this.#rooms.disconnect(socketId);
    if (roomId) {
      this.#terminateRoom(roomId, 'DISCONNECTED', true);
    }
    for (const id of endedInCore) {
      if (id !== roomId) this.#terminateRoom(id, 'DISCONNECTED', true);
    }
    if (conn && !roomId && endedInCore.length === 0) {
      // Ensure unpaired disconnect releases everything cleanly.
      this.#connections.delete(socketId);
    }
  }

  closeSocketWithError(socketId: string, code: ErrorCode, closeReason: string = code): void {
    this.#syncClock();
    this.#sweepRooms();
    const conn = this.#connections.get(socketId);
    const roomId = this.#socketRoom.get(socketId);
    this.#connections.delete(socketId);
    this.#socketRoom.delete(socketId);
    const endedInCore = this.#rooms.disconnect(socketId);
    if (roomId) {
      this.#terminateRoom(roomId, 'DISCONNECTED', true);
    }
    for (const id of endedInCore) {
      if (id !== roomId) this.#terminateRoom(id, 'DISCONNECTED', true);
    }
    if (conn) {
      this.#sendTerminalError(conn, code);
      this.#safeClose(conn.socket, closeReason);
    }
  }

  #handleRoomError(conn: Connection, roomId: string, err: unknown): void {
    if (err instanceof PairingError) {
      if (err.code === 'EXPIRED' || err.code === 'TIMEOUT') {
        const wasMember = this.#socketRoom.get(conn.socket.id) === roomId;
        this.#terminateRoom(roomId, err.code, true);
        if (!wasMember) {
          this.#sendError(conn, err.code);
        }
        return;
      }
      this.#sendError(conn, err.code, roomId);
      return;
    }
    this.#sendError(conn, 'BAD_MESSAGE');
  }

  receive(socketId: string, raw: unknown): void {
    this.tick();
    const conn = this.#connections.get(socketId);
    if (!conn) return;

    const result = parseClientMessage(raw);
    if (!result.ok) {
      if (result.code === 'UNSUPPORTED') {
        if (result.seq <= conn.lastClientSeq) {
          this.#sendError(conn, 'BAD_MESSAGE');
          return;
        }
        conn.lastClientSeq = result.seq;
        this.#sendError(conn, 'UNSUPPORTED', result.room);
        return;
      }
      this.#sendError(conn, 'BAD_MESSAGE');
      return;
    }

    const message = result.message;
    if (message.seq <= conn.lastClientSeq) {
      this.#sendError(conn, 'BAD_MESSAGE');
      return;
    }
    conn.lastClientSeq = message.seq;

    const { role } = conn.socket;

    switch (message.type) {
      case 'audio.offer':
      case 'audio.answer': {
        const record = this.#roomRecords.get(message.room);
        const offer = message.type === 'audio.offer';
        if (!record?.confirmed || this.#socketRoom.get(socketId) !== message.room ||
            (offer ? role !== 'web' || record.audio !== undefined : role !== 'phone' || record.audio !== 'offered')) {
          this.#sendError(conn, 'DENIED', message.room);
          return;
        }
        const peer = this.#connections.get((offer ? record.phone : record.web) ?? '');
        if (!peer) {
          this.#sendError(conn, 'DENIED', message.room);
          return;
        }
        record.audio = offer ? 'offered' : 'answered';
        this.#sendIfRoomLive(message.room, record, peer, {
          room: message.room, type: message.type, payload: message.payload,
        });
        return;
      }
      case 'ping': {
        if (message.room !== undefined && this.#socketRoom.get(socketId) !== message.room) {
          this.#sendError(conn, 'DENIED');
          return;
        }
        if (message.room !== undefined) {
          this.#send(conn, { room: message.room, type: 'pong', payload: {} });
        } else {
          const activeRoom = this.#socketRoom.get(socketId);
          this.#send(
            conn,
            activeRoom ? { room: activeRoom, type: 'pong', payload: {} } : { type: 'pong', payload: {} },
          );
        }
        return;
      }

      case 'pong': {
        if (message.room !== undefined && this.#socketRoom.get(socketId) !== message.room) {
          this.#sendError(conn, 'DENIED');
          return;
        }
        conn.lastPongAt = this.#now;
        return;
      }

      case 'create': {
        if (role !== 'web') {
          this.#sendError(conn, 'DENIED');
          return;
        }
        if (this.#socketRoom.has(socketId)) {
          this.#sendError(conn, 'BUSY');
          return;
        }
        try {
          const invitation = this.#rooms.create(socketId);
          const record: RoomRecord = { web: socketId, confirmed: false };
          this.#roomRecords.set(invitation.room, record);
          this.#socketRoom.set(socketId, invitation.room);
          this.#sendIfRoomLive(invitation.room, record, conn, {
            room: invitation.room,
            type: 'created',
            payload: invitation,
          });
        } catch (err) {
          if (err instanceof PairingError) this.#sendError(conn, err.code);
          else this.#sendError(conn, 'BAD_MESSAGE');
        }
        return;
      }

      case 'claim': {
        if (role !== 'phone') {
          this.#sendError(conn, 'DENIED');
          return;
        }
        if (this.#socketRoom.has(socketId)) {
          this.#sendError(conn, 'BUSY');
          return;
        }
        try {
          const { code } = this.#rooms.claim(message.room, message.payload.ticket, socketId);
          const record = this.#roomRecords.get(message.room);
          if (!record) {
            this.#rooms.disconnect(socketId);
            this.#sendError(conn, 'DENIED');
            return;
          }
          record.phone = socketId;
          this.#socketRoom.set(socketId, message.room);
          const webConn = this.#connections.get(record.web);
          if (webConn) {
            this.#sendIfRoomLive(message.room, record, webConn, {
              room: message.room,
              type: 'paired',
              payload: { code, peerLabel: 'phone' },
            });
          }
          this.#sendIfRoomLive(message.room, record, conn, {
            room: message.room,
            type: 'paired',
            payload: { code, peerLabel: 'web' },
          });
        } catch (err) {
          this.#handleRoomError(conn, message.room, err);
        }
        return;
      }

      case 'confirm': {
        const record = this.#roomRecords.get(message.room);
        if (this.#socketRoom.get(socketId) !== message.room || !record) {
          this.#sendError(conn, 'DENIED');
          return;
        }
        if (record.confirmed) return;
        try {
          const confirmed = this.#rooms.confirm(message.room, socketId);
          if (confirmed && !record.confirmed) {
            record.confirmed = true;
            const webConn = this.#connections.get(record.web);
            const phoneConn = record.phone ? this.#connections.get(record.phone) : undefined;
            if (webConn) {
              this.#sendIfRoomLive(message.room, record, webConn, {
                room: message.room,
                type: 'confirmed',
                payload: { audioAllowed: false },
              });
            }
            if (phoneConn) {
              this.#sendIfRoomLive(message.room, record, phoneConn, {
                room: message.room,
                type: 'confirmed',
                payload: { audioAllowed: false },
              });
            }
          }
        } catch (err) {
          this.#handleRoomError(conn, message.room, err);
        }
        return;
      }

      case 'reject': {
        if (this.#socketRoom.get(socketId) !== message.room) {
          this.#sendError(conn, 'DENIED');
          return;
        }
        try {
          this.#rooms.reject(message.room, socketId);
          this.#terminateRoom(message.room, 'REJECTED', true);
        } catch (err) {
          this.#handleRoomError(conn, message.room, err);
        }
        return;
      }

      case 'end': {
        if (this.#socketRoom.get(socketId) !== message.room) {
          this.#sendError(conn, 'DENIED');
          return;
        }
        try {
          this.#rooms.end(message.room, socketId);
          this.#terminateRoom(message.room, message.payload.reason, true);
        } catch (err) {
          this.#handleRoomError(conn, message.room, err);
        }
        return;
      }
    }
  }
}
