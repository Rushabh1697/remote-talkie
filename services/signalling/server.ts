import { randomUUID } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  MAX_FRAME_BYTES,
  parseClientMessage,
  type ErrorCode,
  type Role,
  type ServerMessage,
} from '../../packages/protocol/messages.ts';
import { PairingTransport, type TransportSocket } from './transport.ts';

export const SIGNAL_PATH = '/v1/signal';
export const HEALTH_PATH = '/healthz';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;
export const WEB_SUBPROTOCOL = 'phone-talkie.web.v1';
export const PHONE_SUBPROTOCOL = 'phone-talkie.phone.v1';

export const DEFAULT_LIMITS = {
  maxTcpConnections: 128,
  maxConnections: 64,
  maxConnectionsPerSource: 16,
  maxRooms: 1000,
  maxUpgradesPerWindow: 30,
  upgradeWindowMs: 60_000,
  maxMessagesPerWindow: 60,
  messageWindowMs: 10_000,
  maxRateLimitEntries: 1024,
  maxBufferedAmountBytes: 262_144,
  claimTimeoutMs: 5_000,
  tickIntervalMs: 1_000,
  closeGraceMs: 1_000,
} as const;

export type SignallingConfigErrorCode =
  | 'INVALID_ORIGIN'
  | 'INSECURE_ORIGIN'
  | 'INVALID_HOST'
  | 'INVALID_PORT'
  | 'INVALID_OPTION';

export class SignallingConfigError extends Error {
  readonly code: SignallingConfigErrorCode;
  constructor(code: SignallingConfigErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type SignallingServerOptions = {
  publicOrigin: string;
  receiverAssets?: ReadonlyMap<string, { body: string; contentType: string }>;
  allowInsecureLocalhost?: boolean;
  host?: string;
  port?: number;
  clock?: () => number;
  maxTcpConnections?: number;
  maxConnections?: number;
  maxConnectionsPerSource?: number;
  maxRooms?: number;
  maxUpgradesPerWindow?: number;
  upgradeWindowMs?: number;
  maxMessagesPerWindow?: number;
  messageWindowMs?: number;
  maxRateLimitEntries?: number;
  maxBufferedAmountBytes?: number;
  claimTimeoutMs?: number;
  tickIntervalMs?: number;
  closeGraceMs?: number;
};

export type SignallingServer = {
  readonly port: number;
  readonly host: string;
  readonly connectionCount: number;
  readonly roomCount: number;
  listen(): Promise<number>;
  tick(): void;
  close(): Promise<void>;
};

type WindowRecord = {
  count: number;
  resetAt: number;
};

class BoundedWindowLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #maxEntries: number;
  readonly #entries = new Map<string, WindowRecord>();

  constructor(limit: number, windowMs: number, maxEntries: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#maxEntries = maxEntries;
  }

  prune(now: number): void {
    for (const [key, record] of this.#entries) {
      if (now >= record.resetAt) this.#entries.delete(key);
    }
  }

  consume(key: string, now: number): boolean {
    const existing = this.#entries.get(key);
    if (existing) {
      if (now >= existing.resetAt) {
        existing.count = 1;
        existing.resetAt = now + this.#windowMs;
        return true;
      }
      if (existing.count >= this.#limit) return false;
      existing.count += 1;
      return true;
    }
    if (this.#entries.size >= this.#maxEntries) {
      this.prune(now);
      // Fail closed when full of active entries so attackers cannot evict active penalties.
      if (this.#entries.size >= this.#maxEntries) return false;
    }
    this.#entries.set(key, { count: 1, resetAt: now + this.#windowMs });
    return true;
  }

  clear(): void {
    this.#entries.clear();
  }
}

type ConnectionEntry = {
  readonly id: string;
  readonly role: Role;
  readonly source: string;
  readonly ws: WebSocket;
  readonly adapter: TransportSocket;
  connectedToTransport: boolean;
  awaitingClaim: boolean;
  claimed: boolean;
  claimDeadline: number;
  claimTimer?: ReturnType<typeof setTimeout>;
  closeGraceTimer?: ReturnType<typeof setTimeout>;
  closing: boolean;
  cleaned: boolean;
  closedPromise: Promise<void>;
  resolveClosed: () => void;
};

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

function assertPositiveInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new SignallingConfigError('INVALID_OPTION', `Invalid ${name}`);
  }
  return value;
}

export function validatePublicOrigin(raw: string, allowInsecureLocalhost = false): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.trim() !== raw) {
    throw new SignallingConfigError('INVALID_ORIGIN', 'PUBLIC_ORIGIN must be a valid origin');
  }
  if (raw.includes('?') || raw.includes('#')) {
    throw new SignallingConfigError('INVALID_ORIGIN', 'PUBLIC_ORIGIN must not include query or fragment');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SignallingConfigError('INVALID_ORIGIN', 'PUBLIC_ORIGIN must be a valid URL origin');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new SignallingConfigError('INVALID_ORIGIN', 'PUBLIC_ORIGIN must not include credentials');
  }
  if (parsed.pathname !== '/' || raw !== parsed.origin) {
    throw new SignallingConfigError('INVALID_ORIGIN', 'PUBLIC_ORIGIN must be an exact origin without path');
  }
  if (parsed.protocol === 'https:') {
    return parsed.origin;
  }
  if (parsed.protocol === 'http:' && allowInsecureLocalhost && isLoopbackHostname(parsed.hostname)) {
    return parsed.origin;
  }
  throw new SignallingConfigError(
    'INSECURE_ORIGIN',
    'PUBLIC_ORIGIN must use HTTPS unless ALLOW_INSECURE_LOCALHOST=true with a loopback HTTP origin',
  );
}

function getRawHeaderValues(rawHeaders: string[], targetLower: string): string[] {
  const values: string[] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === targetLower) {
      values.push(rawHeaders[i + 1]);
    }
  }
  return values;
}

function parseSingleSubprotocol(rawHeaders: string[]): { role: Role; protocol: string } | null {
  const headers = getRawHeaderValues(rawHeaders, 'sec-websocket-protocol');
  if (headers.length !== 1) return null;
  const parts = headers[0].split(',').map(part => part.trim());
  if (parts.length !== 1 || parts[0].length === 0) return null;
  const token = parts[0];
  if (token === WEB_SUBPROTOCOL) return { role: 'web', protocol: token };
  if (token === PHONE_SUBPROTOCOL) return { role: 'phone', protocol: token };
  return null;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function closeReasonToWsCode(reason: string): number {
  switch (reason) {
    case 'SHUTDOWN':
      return 1001;
    case 'BAD_MESSAGE':
      return 1003;
    case 'DENIED':
    case 'BUSY':
    case 'HEARTBEAT_TIMEOUT':
      return 1008;
    case 'BACKPRESSURE':
    case 'SEND_ERROR':
      return 1011;
    default:
      return 1000;
  }
}

function safeCloseReason(reason: string): string {
  const sanitized = reason.replace(/[^\x20-\x7e]/g, '').slice(0, 64);
  return sanitized.length > 0 ? sanitized : 'CLOSED';
}

function writeHttpResponse(
  res: ServerResponse,
  statusCode: number,
  body: string,
  contentType: string,
): void {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function rejectUpgrade(socket: Duplex, statusCode: number, reasonText: string): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${reasonText}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n`,
    );
  }
  socket.destroy();
}

export function createSignallingServer(options: SignallingServerOptions): SignallingServer {
  const allowInsecureLocalhost = options.allowInsecureLocalhost === true;
  const publicOrigin = validatePublicOrigin(options.publicOrigin, allowInsecureLocalhost);

  const host = options.host ?? DEFAULT_HOST;
  if (host !== DEFAULT_HOST) {
    throw new SignallingConfigError('INVALID_HOST', 'Only loopback 127.0.0.1 binding is permitted');
  }

  const requestedPort = options.port ?? DEFAULT_PORT;
  if (!Number.isSafeInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new SignallingConfigError('INVALID_PORT', 'PORT must be an integer between 0 and 65535');
  }

  const clock = options.clock ?? Date.now;
  const maxTcpConnections = assertPositiveInt(
    options.maxTcpConnections ?? DEFAULT_LIMITS.maxTcpConnections,
    'maxTcpConnections',
  );
  const maxConnections = assertPositiveInt(
    options.maxConnections ?? DEFAULT_LIMITS.maxConnections,
    'maxConnections',
  );
  const maxConnectionsPerSource = assertPositiveInt(
    options.maxConnectionsPerSource ?? DEFAULT_LIMITS.maxConnectionsPerSource,
    'maxConnectionsPerSource',
  );
  const maxRooms = assertPositiveInt(options.maxRooms ?? DEFAULT_LIMITS.maxRooms, 'maxRooms');
  const maxUpgradesPerWindow = assertPositiveInt(
    options.maxUpgradesPerWindow ?? DEFAULT_LIMITS.maxUpgradesPerWindow,
    'maxUpgradesPerWindow',
  );
  const upgradeWindowMs = assertPositiveInt(
    options.upgradeWindowMs ?? DEFAULT_LIMITS.upgradeWindowMs,
    'upgradeWindowMs',
  );
  const maxMessagesPerWindow = assertPositiveInt(
    options.maxMessagesPerWindow ?? DEFAULT_LIMITS.maxMessagesPerWindow,
    'maxMessagesPerWindow',
  );
  const messageWindowMs = assertPositiveInt(
    options.messageWindowMs ?? DEFAULT_LIMITS.messageWindowMs,
    'messageWindowMs',
  );
  const maxRateLimitEntries = assertPositiveInt(
    options.maxRateLimitEntries ?? DEFAULT_LIMITS.maxRateLimitEntries,
    'maxRateLimitEntries',
  );
  const maxBufferedAmountBytes = assertPositiveInt(
    options.maxBufferedAmountBytes ?? DEFAULT_LIMITS.maxBufferedAmountBytes,
    'maxBufferedAmountBytes',
  );
  const claimTimeoutMs = assertPositiveInt(
    options.claimTimeoutMs ?? DEFAULT_LIMITS.claimTimeoutMs,
    'claimTimeoutMs',
  );
  const tickIntervalMs = assertPositiveInt(
    options.tickIntervalMs ?? DEFAULT_LIMITS.tickIntervalMs,
    'tickIntervalMs',
  );
  const closeGraceMs = assertPositiveInt(
    options.closeGraceMs ?? DEFAULT_LIMITS.closeGraceMs,
    'closeGraceMs',
  );

  const transport = new PairingTransport({
    clock,
    maxRooms,
    maxSockets: maxConnections,
  });

  const upgradeLimiter = new BoundedWindowLimiter(
    maxUpgradesPerWindow,
    upgradeWindowMs,
    maxRateLimitEntries,
  );
  const messageLimiter = new BoundedWindowLimiter(
    maxMessagesPerWindow,
    messageWindowMs,
    maxRateLimitEntries,
  );

  const connections = new Map<string, ConnectionEntry>();
  const sourceCounts = new Map<string, number>();

  let boundPort = requestedPort;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let shuttingDown = false;
  let listenPromise: Promise<number> | undefined;
  let closePromise: Promise<void> | undefined;

  function clearClaimTimer(entry: ConnectionEntry): void {
    if (entry.claimTimer !== undefined) {
      clearTimeout(entry.claimTimer);
      entry.claimTimer = undefined;
    }
  }

  function clearCloseGraceTimer(entry: ConnectionEntry): void {
    if (entry.closeGraceTimer !== undefined) {
      clearTimeout(entry.closeGraceTimer);
      entry.closeGraceTimer = undefined;
    }
  }

  function decrementSourceCount(source: string): void {
    const count = sourceCounts.get(source);
    if (count === undefined) return;
    if (count <= 1) sourceCounts.delete(source);
    else sourceCounts.set(source, count - 1);
  }

  function releaseEntryTracking(entry: ConnectionEntry): void {
    if (entry.cleaned) return;
    entry.cleaned = true;
    clearClaimTimer(entry);
    if (connections.delete(entry.id)) {
      decrementSourceCount(entry.source);
    }
  }

  function startCloseGrace(entry: ConnectionEntry, code: number, reason: string, forceTerminate = false): void {
    if (entry.ws.readyState === WebSocket.CLOSED) {
      clearCloseGraceTimer(entry);
      entry.resolveClosed();
      return;
    }
    if (forceTerminate) {
      clearCloseGraceTimer(entry);
      try {
        entry.ws.terminate();
      } catch {
        // Ignore terminate errors during teardown.
      }
      return;
    }
    if (entry.closeGraceTimer === undefined) {
      entry.closeGraceTimer = setTimeout(() => {
        entry.closeGraceTimer = undefined;
        try {
          entry.ws.terminate();
        } catch {
          // Ignore terminate errors on half-open sockets.
        }
      }, closeGraceMs);
    }
    if (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING) {
      try {
        entry.ws.close(code, safeCloseReason(reason));
      } catch {
        try {
          entry.ws.terminate();
        } catch {
          // Ignore terminate errors.
        }
      }
    }
  }

  function sendDirectFrame(entry: ConnectionEntry, message: ServerMessage, forceCloseAfter?: () => void): void {
    if (entry.ws.readyState !== WebSocket.OPEN) {
      forceCloseAfter?.();
      return;
    }
    const data = JSON.stringify(message);
    if (entry.ws.bufferedAmount + Buffer.byteLength(data) > maxBufferedAmountBytes) {
      terminateOnTransportError(entry, 1011, 'BACKPRESSURE', true);
      return;
    }
    try {
      entry.ws.send(data, err => {
        if (err) {
          terminateOnTransportError(entry, 1011, 'SEND_ERROR', true);
          return;
        }
        forceCloseAfter?.();
      });
    } catch {
      terminateOnTransportError(entry, 1011, 'SEND_ERROR', true);
    }
  }

  function terminateOnTransportError(
    entry: ConnectionEntry,
    wsCode: number,
    reason: string,
    forceTerminate = false,
  ): void {
    if (entry.closing && forceTerminate) {
      releaseEntryTracking(entry);
      if (entry.connectedToTransport) {
        entry.connectedToTransport = false;
        transport.disconnect(entry.id);
      }
      startCloseGrace(entry, wsCode, reason, true);
      return;
    }
    if (entry.closing) return;
    entry.closing = true;
    releaseEntryTracking(entry);
    if (entry.connectedToTransport) {
      entry.connectedToTransport = false;
      transport.disconnect(entry.id);
    }
    startCloseGrace(entry, wsCode, reason, forceTerminate);
  }

  function closeWithError(entry: ConnectionEntry, code: ErrorCode, wsCode: number, reason: string): void {
    if (entry.closing) return;
    entry.closing = true;
    const wasInTransport = entry.connectedToTransport;
    entry.connectedToTransport = false;
    releaseEntryTracking(entry);
    if (wasInTransport) {
      transport.closeSocketWithError(entry.id, code, reason);
      startCloseGrace(entry, wsCode, reason, false);
      return;
    }
    sendDirectFrame(entry, { v: 1, seq: 1, type: 'error', payload: { code } }, () => {
      startCloseGrace(entry, wsCode, reason, false);
    });
  }

  function sweepClaimDeadlines(now: number): void {
    const expired: ConnectionEntry[] = [];
    for (const entry of connections.values()) {
      if (entry.awaitingClaim && !entry.closing && now >= entry.claimDeadline) {
        expired.push(entry);
      }
    }
    for (const entry of expired) {
      closeWithError(entry, 'TIMEOUT', 1008, 'TIMEOUT');
    }
  }

  function runTick(): void {
    if (shuttingDown) return;
    const now = clock();
    upgradeLimiter.prune(now);
    messageLimiter.prune(now);
    sweepClaimDeadlines(now);
    transport.tick();
  }

  function handleUpgradeMessage(entry: ConnectionEntry, data: RawData, isBinary: boolean): void {
    if (entry.closing || shuttingDown) return;

    const now = clock();
    if (!messageLimiter.consume(entry.source, now)) {
      closeWithError(entry, 'BUSY', 1008, 'BUSY');
      return;
    }

    if (entry.awaitingClaim && now >= entry.claimDeadline) {
      closeWithError(entry, 'TIMEOUT', 1008, 'TIMEOUT');
      return;
    }

    if (isBinary) {
      closeWithError(entry, 'BAD_MESSAGE', 1003, 'BAD_MESSAGE');
      return;
    }

    const text = rawDataToString(data);

    if (entry.awaitingClaim) {
      clearClaimTimer(entry);
      const parsed = parseClientMessage(text);
      if (!parsed.ok) {
        closeWithError(entry, parsed.code, 1008, parsed.code);
        return;
      }
      if (parsed.message.type !== 'claim') {
        closeWithError(entry, 'DENIED', 1008, 'DENIED');
        return;
      }
      entry.connectedToTransport = true;
      if (!transport.connect(entry.adapter)) {
        entry.connectedToTransport = false;
        if (!entry.closing) {
          entry.closing = true;
          releaseEntryTracking(entry);
          startCloseGrace(entry, 1008, 'BUSY', false);
        }
        return;
      }
      transport.receive(entry.id, text);
      if (entry.claimed) {
        entry.awaitingClaim = false;
        return;
      }
      if (!entry.closing) {
        // Initial claim was rejected by PairingTransport; transport already sent error JSON.
        entry.closing = true;
        entry.connectedToTransport = false;
        releaseEntryTracking(entry);
        transport.disconnect(entry.id);
        startCloseGrace(entry, 1008, 'DENIED', false);
      }
      return;
    }

    transport.receive(entry.id, text);
  }

  function registerSocket(ws: WebSocket, role: Role, source: string): void {
    const id = randomUUID();
    let resolveClosed = () => {};
    const closedPromise = new Promise<void>(resolve => {
      resolveClosed = resolve;
    });

    const adapter: TransportSocket = {
      id,
      role,
      send(data: string): void {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount + Buffer.byteLength(data) > maxBufferedAmountBytes) {
          terminateOnTransportError(entry, 1011, 'BACKPRESSURE', true);
          return;
        }
        if (role === 'phone' && entry.awaitingClaim) {
          try {
            const parsed = JSON.parse(data) as { type?: unknown };
            if (parsed.type === 'paired') {
              entry.claimed = true;
            }
          } catch {
            // Leave entry.claimed false on unexpected payload.
          }
        }
        try {
          ws.send(data, err => {
            if (err) {
              terminateOnTransportError(entry, 1011, 'SEND_ERROR', true);
            }
          });
        } catch {
          terminateOnTransportError(entry, 1011, 'SEND_ERROR', true);
        }
      },
      close(reason: string): void {
        entry.closing = true;
        entry.connectedToTransport = false;
        releaseEntryTracking(entry);
        startCloseGrace(entry, closeReasonToWsCode(reason), reason, false);
      },
    };

    const entry: ConnectionEntry = {
      id,
      role,
      source,
      ws,
      adapter,
      connectedToTransport: false,
      awaitingClaim: role === 'phone',
      claimed: false,
      claimDeadline: clock() + claimTimeoutMs,
      closing: false,
      cleaned: false,
      closedPromise,
      resolveClosed,
    };

    connections.set(id, entry);
    sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + 1);

    ws.on('message', (data: RawData, isBinary: boolean) => {
      handleUpgradeMessage(entry, data, isBinary);
    });

    ws.on('error', (err: Error & { code?: string }) => {
      if (err.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' || err.code === 'WS_ERR_INVALID_UTF8') {
        // Let ws finish flushing its own 1009 / 1007 close frame while disconnecting peer and bounding wait.
        if (entry.closing) return;
        entry.closing = true;
        const wasInTransport = entry.connectedToTransport;
        entry.connectedToTransport = false;
        releaseEntryTracking(entry);
        if (wasInTransport) {
          transport.disconnect(entry.id);
        }
        if (entry.closeGraceTimer === undefined) {
          entry.closeGraceTimer = setTimeout(() => {
            entry.closeGraceTimer = undefined;
            try {
              entry.ws.terminate();
            } catch {
              // Ignore terminate errors on half-open sockets.
            }
          }, closeGraceMs);
        }
        return;
      }
      terminateOnTransportError(entry, 1011, 'SEND_ERROR', true);
    });

    ws.on('close', () => {
      clearCloseGraceTimer(entry);
      entry.closing = true;
      const wasInTransport = entry.connectedToTransport;
      entry.connectedToTransport = false;
      releaseEntryTracking(entry);
      if (wasInTransport) {
        transport.disconnect(entry.id);
      }
      entry.resolveClosed();
    });

    if (role === 'phone') {
      entry.claimTimer = setTimeout(() => {
        entry.claimTimer = undefined;
        if (entry.awaitingClaim && !entry.closing) {
          closeWithError(entry, 'TIMEOUT', 1008, 'TIMEOUT');
        }
      }, claimTimeoutMs);
      return;
    }

    entry.connectedToTransport = true;
    if (!transport.connect(adapter)) {
      entry.connectedToTransport = false;
      if (!entry.closing) {
        entry.closing = true;
        releaseEntryTracking(entry);
        startCloseGrace(entry, 1008, 'BUSY', false);
      }
    }
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
    skipUTF8Validation: false,
    handleProtocols(protocols) {
      if (protocols.size !== 1) return false;
      const [selected] = protocols;
      if (selected === WEB_SUBPROTOCOL || selected === PHONE_SUBPROTOCOL) return selected;
      return false;
    },
  });

  const httpServer: HttpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const asset = req.method === 'GET' && req.url ? options.receiverAssets?.get(req.url) : undefined;
    if (asset) {
      res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), display-capture=()');
      writeHttpResponse(res, 200, asset.body, asset.contentType);
      return;
    }
    if (req.url === HEALTH_PATH) {
      if (req.method === 'GET') {
        writeHttpResponse(res, 200, '{"ok":true}\n', 'application/json; charset=utf-8');
        return;
      }
      writeHttpResponse(res, 405, 'Method Not Allowed\n', 'text/plain; charset=utf-8');
      return;
    }
    writeHttpResponse(res, 404, 'Not Found\n', 'text/plain; charset=utf-8');
  });

  httpServer.maxConnections = maxTcpConnections;

  httpServer.on('clientError', (_err, socket) => {
    if (!socket.destroyed && socket.writable) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n');
    }
    socket.destroy();
  });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {
      socket.destroy();
    });

    if (shuttingDown) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    // Use actual TCP peer address only; ignore X-Forwarded-For / Forwarded headers.
    const source = req.socket.remoteAddress;
    if (!source) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    if (!upgradeLimiter.consume(source, clock())) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    // Count rejected methods/paths as attempts too; otherwise they bypass throttling.
    if (req.method !== 'GET') {
      rejectUpgrade(socket, 405, 'Method Not Allowed');
      return;
    }

    if (req.url !== SIGNAL_PATH) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const protocolInfo = parseSingleSubprotocol(req.rawHeaders);
    if (!protocolInfo) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    const origins = getRawHeaderValues(req.rawHeaders, 'origin');
    if (protocolInfo.role === 'web') {
      if (origins.length !== 1 || origins[0] !== publicOrigin) {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
    } else if (origins.length !== 0) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    if (connections.size >= maxConnections) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    if ((sourceCounts.get(source) ?? 0) >= maxConnectionsPerSource) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      registerSocket(ws, protocolInfo.role, source);
    });
  });

  return {
    get port(): number {
      return boundPort;
    },
    get host(): string {
      return host;
    },
    get connectionCount(): number {
      return connections.size;
    },
    get roomCount(): number {
      return transport.roomCount;
    },
    tick(): void {
      runTick();
    },
    listen(): Promise<number> {
      if (shuttingDown) {
        return Promise.reject(new Error('Server is shutting down'));
      }
      if (listenPromise) return listenPromise;
      listenPromise = new Promise((resolve, reject) => {
        const onError = () => {
          httpServer.off('listening', onListening);
          reject(new Error('Signalling server failed to bind loopback address'));
        };
        const onListening = () => {
          httpServer.off('error', onError);
          const addr = httpServer.address();
          if (addr && typeof addr === 'object') {
            boundPort = addr.port;
          }
          if (!shuttingDown) tickTimer = setInterval(runTick, tickIntervalMs);
          resolve(boundPort);
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        try {
          httpServer.listen(requestedPort, host);
        } catch {
          httpServer.off('error', onError);
          onError();
        }
      });
      return listenPromise;
    },
    close(): Promise<void> {
      if (closePromise) return closePromise;
      shuttingDown = true;
      closePromise = (async () => {
        // A pending listen can bind after close() is called. Wait for it before
        // closing HTTP, and never start the tick interval during shutdown.
        await listenPromise?.catch(() => undefined);
        if (tickTimer !== undefined) {
          clearInterval(tickTimer);
          tickTimer = undefined;
        }
        const pending = [...connections.values()];
        const closedWaiters = pending.map(entry => entry.closedPromise);
        for (const entry of pending) {
          entry.closing = true;
          clearClaimTimer(entry);
          const wasInTransport = entry.connectedToTransport;
          entry.connectedToTransport = false;
          releaseEntryTracking(entry);
          if (wasInTransport) transport.disconnect(entry.id);
          startCloseGrace(entry, 1001, 'SHUTDOWN', false);
        }

        const wsClosePromise = new Promise<void>(resolve => {
          wss.close(() => resolve());
        });
        const httpClosePromise = new Promise<void>(resolve => {
          if (!httpServer.listening) {
            resolve();
            return;
          }
          httpServer.close(() => resolve());
        });

        const shutdownForceTimer = setTimeout(() => {
          for (const entry of pending) {
            clearCloseGraceTimer(entry);
            try {
              entry.ws.terminate();
            } catch {
              // Ignore terminate errors during forced shutdown.
            }
          }
          httpServer.closeAllConnections?.();
        }, closeGraceMs);

        await Promise.allSettled([wsClosePromise, ...closedWaiters]);
        httpServer.closeIdleConnections?.();
        await httpClosePromise;
        clearTimeout(shutdownForceTimer);
        upgradeLimiter.clear();
        messageLimiter.clear();
      })();

      return closePromise;
    },
  };
}
