import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Invitation } from '../../packages/protocol/invitation.ts';

type Failure = 'EXPIRED' | 'BUSY' | 'DENIED' | 'TIMEOUT';
export class PairingError extends Error {
  code: Failure;
  constructor(code: Failure) { super(code); this.code = code; }
}
type Room = {
  web: string;
  phone?: string;
  digest?: Buffer;
  deadline: number;
  state: 'invited' | 'pending' | 'confirmed';
  confirmed: Set<string>;
  code?: string;
};
const digest = (ticket: string) => createHash('sha256').update(ticket).digest();

// Internal synchronous state machine; callers supply trusted socket identities.
// This is not yet a network message parser or a WebSocket server.
export class PairingRooms {
  #rooms = new Map<string, Room>();
  #clock: () => number;
  #capacity: number;
  constructor(clock: () => number = Date.now, capacity = 1000) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid capacity');
    this.#clock = clock;
    this.#capacity = capacity;
  }
  get size() { return this.#rooms.size; }

  #get(id: string): Room {
    const room = this.#rooms.get(id);
    if (!room) throw new PairingError('DENIED');
    if (room.state !== 'confirmed' && this.#clock() >= room.deadline) {
      this.#rooms.delete(id);
      throw new PairingError(room.state === 'invited' ? 'EXPIRED' : 'TIMEOUT');
    }
    return room;
  }
  #member(room: Room, socket: string) {
    if (socket !== room.web && socket !== room.phone) throw new PairingError('DENIED');
  }
  #inUse(socket: string) {
    return [...this.#rooms.values()].some(room => room.web === socket || room.phone === socket);
  }
  create(web: string): Invitation {
    this.sweep();
    if (!web) throw new PairingError('DENIED');
    if (this.#inUse(web) || this.size >= this.#capacity) throw new PairingError('BUSY');
    const id = randomBytes(16).toString('base64url');
    const ticket = randomBytes(32).toString('base64url');
    const exp = Math.floor(this.#clock() / 1000) + 90;
    this.#rooms.set(id, { web, digest: digest(ticket), deadline: exp * 1000,
      state: 'invited', confirmed: new Set() });
    return { v: 1, room: id, ticket, exp };
  }
  claim(id: string, ticket: string, phone: string): { code: string } {
    const room = this.#get(id);
    if (room.state !== 'invited') throw new PairingError('BUSY');
    if (typeof ticket !== 'string' || ticket.length > 128 || !phone || phone === room.web)
      throw new PairingError('DENIED');
    if (!room.digest || !timingSafeEqual(room.digest, digest(ticket))) throw new PairingError('DENIED');
    if (this.#inUse(phone)) throw new PairingError('BUSY');
    // No await between validation and consumption: one winner per JS process.
    room.digest = undefined;
    room.phone = phone;
    room.state = 'pending';
    room.deadline = this.#clock() + 60_000;
    room.code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    return { code: room.code };
  }
  confirm(id: string, socket: string): boolean {
    const room = this.#get(id);
    this.#member(room, socket);
    if (room.state === 'invited') throw new PairingError('DENIED');
    room.confirmed.add(socket);
    if (room.confirmed.size === 2) room.state = 'confirmed';
    return room.state === 'confirmed';
  }
  reject(id: string, socket: string): void {
    const room = this.#get(id);
    this.#member(room, socket);
    if (room.state !== 'pending') throw new PairingError('DENIED');
    this.#rooms.delete(id);
  }
  end(id: string, socket: string): void {
    this.#member(this.#get(id), socket);
    this.#rooms.delete(id);
  }
  disconnect(socket: string): string[] {
    const ended: string[] = [];
    for (const [id, room] of this.#rooms) {
      if (room.web === socket || room.phone === socket) {
        this.#rooms.delete(id);
        ended.push(id);
      }
    }
    return ended;
  }
  sweep(): { room: string; reason: 'EXPIRED' | 'TIMEOUT' }[] {
    const expired: { room: string; reason: 'EXPIRED' | 'TIMEOUT' }[] = [];
    for (const [id, room] of this.#rooms) {
      if (room.state !== 'confirmed' && this.#clock() >= room.deadline) {
        this.#rooms.delete(id);
        expired.push({ room: id, reason: room.state === 'invited' ? 'EXPIRED' : 'TIMEOUT' });
      }
    }
    return expired;
  }
}
