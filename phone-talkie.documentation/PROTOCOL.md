# Pairing and signalling contract v1

## One-way audio profile

Once both peers confirm, Chrome sends one `audio.offer` with payload `{sdp}` for a single receive-only audio section. Android answers with one `audio.answer` containing a send-only audio section after the user taps Start. Both collect ICE candidates before sending their description. The service checks the sender role, room membership, confirmation, offer/answer order, SDP size, audio section, direction, and host candidate count and type. No STUN or TURN servers are configured. The existing generic routing and trickle ICE messages remain reserved for future work.

Confirmation alone grants neither microphone nor playback consent. Android requests recording permission on Start and Chrome plays after Enable sound. There is no automatic resume. End closes the media session along with signalling.

## Initial implementation profile

The project-root `packages/protocol` contains v1 synthetic invitation fixtures shared by future clients. Invitations contain exactly `v`, `room`, `ticket`, `exp`; unknown keys are rejected. Room identifiers use 1–128 URL-safe alphanumeric, underscore or hyphen characters; tickets use 22–128 of those characters. `exp` is a positive safe integer in Unix seconds. Shape validation does not prove entropy, authenticity or freshness. The server generates 32 random ticket bytes and 16 random room-ID bytes, encoded as base64url, and retains only the ticket's SHA-256 digest.

The internal `services/signalling/pairing.ts` state machine supports one room per socket identity, with a default limit of 1,000 rooms. It consumes claims synchronously in one process. Expiry is exclusive: a ticket fails at `now >= exp`; pending confirmation fails at 60 seconds. Both distinct members must confirm; duplicate confirmations are idempotent. Either member may reject a pending pair or end a room. Confirmed rooms persist until End or disconnect. Removed room IDs return DENIED, while a still-stored expired invitation returns EXPIRED and a pending confirmation past its deadline returns TIMEOUT. Claims against a consumed ticket return BUSY while the room exists.

`packages/protocol/messages.ts` and `packages/protocol/fixtures/messages.v1.json` implement strict v1 envelope and payload validation for `create`, `claim`, `confirm`, `reject`, `end`, `ping` and `pong`, plus server-message validation. Unknown keys (including `__proto__`), invalid versions, non-positive or non-safe-integer sequences, malformed JSON, non-string frames and frames above 65,536 UTF-8 bytes return `BAD_MESSAGE`. Deferred routing and WebRTC message types (`capabilities`, `route.request`, `route.result`, `offer`, `answer`, `ice`, `ready`, `state`) return `UNSUPPORTED` when wrapped in a valid envelope with a valid `room` ID; their payloads are never inspected or forwarded.

`services/signalling/transport.ts` provides an in-memory simulated socket adapter (`PairingTransport`) around `PairingRooms`. The host supplies trusted socket IDs, roles (`web` or `phone`) and explicit `tick()` calls; no real WebSocket listener, interval timer, rate limiting, SDP/ICE forwarding or production readiness is implemented. It bounds live sockets (default 2,000) and rooms (default 1,000), enforces role checks (`web` creates, `phone` claims), enforces strictly increasing safe-integer `seq` per connection, checks room ownership before acting or echoing `room` in errors, and snapshots the host clock once per operation so `PairingRooms.sweep()` and core calls never disagree on timestamps. State is removed before invoking send/close hooks so teardown is re-entrancy safe and resilient to throwing sends.

Heartbeats are **server-initiated**: the service sends `ping` every 10 seconds (`HEARTBEAT_INTERVAL_MS = 10_000`) and expects a valid client `pong`. Three missed intervals (`HEARTBEAT_TIMEOUT_MS = 30_000` since connection open or last valid `pong`) terminate the socket; if paired, both room members receive `end` with `HEARTBEAT_TIMEOUT` and close. Clients may also send `ping`, receiving a server `pong`, without resetting the client-`pong` liveness deadline.

Valid `end` reason codes are fixed:
- Client-allowed `end` reasons: `USER_ENDED`, `CLIENT_ERROR` (sending server-only reasons returns `BAD_MESSAGE`).
- Server-emitted `end` reasons: `USER_ENDED`, `CLIENT_ERROR`, `REJECTED`, `EXPIRED`, `TIMEOUT`, `DISCONNECTED`, `HEARTBEAT_TIMEOUT`.

Socket identities are trusted internal arguments, not client-supplied payload identities. A confirmed pair grants no permission to start audio (`confirmed` explicitly carries `{ "audioAllowed": false }`).

## Loopback WebSocket admission contract (`services/signalling/server.ts`)

The HTTP + `ws` (`noServer`) adapter binds **only** to `127.0.0.1` (`DEFAULT_PORT = 8787`, `0` allowed in tests). It disables compression (`perMessageDeflate: false`), enforces UTF-8 validation (`skipUTF8Validation: false`) and sets `maxPayload: 65536` across fragmented WebSocket messages before JSON parsing.

- **Exact endpoint:** upgrade only on `GET /v1/signal` with no query string (`404` otherwise, `405` for non-GET). `GET /healthz` returns `{"ok":true}` with `Cache-Control: no-store` (`405` non-GET, `404` other paths).
- **Subprotocol selection:** require exactly one `Sec-WebSocket-Protocol` header containing exactly one token: `phone-talkie.web.v1` (web role) or `phone-talkie.phone.v1` (phone role). Missing, duplicate, mixed or unknown protocols fail with `400`. The selected protocol is echoed on `101`. Subprotocols select capability role only, not identity authentication.
- **Origin policy:** web upgrades require exactly one `Origin` header matching `PUBLIC_ORIGIN` verbatim (rejecting missing, `null`, duplicate or foreign origins with `403`). Phone upgrades must have **no** `Origin` header (even `PUBLIC_ORIGIN` is rejected with `403`).
- **Phone first-claim rule:** an unclaimed phone socket is held outside `PairingTransport` for up to 5 seconds (`claimTimeoutMs = 5_000`). Its first application message must be a valid `claim`. `ping`, `pong`, other message types, malformed JSON, binary frames or failed initial claims send a fixed error and close immediately. Credentials stay in JSON payloads, never URLs or logs.
- **Frames and errors:** binary frames return `BAD_MESSAGE` (WS close `1003`) and disconnect the socket (notifying any paired peer with `DISCONNECTED`). Oversized fragmented frames and invalid UTF-8 let `ws` flush its `1009` / `1007` close frame while disconnecting any paired peer and bounding the close wait.
- **Conservative default limits** (keyed strictly on `req.socket.remoteAddress`, ignoring `X-Forwarded-For` / `Forwarded`):
  - `maxTcpConnections`: 128 (`http.Server.maxConnections`)
  - `maxConnections`: 64 live WebSocket connections (`503` when exceeded)
  - `maxConnectionsPerSource`: 16 live WebSocket connections per `remoteAddress` (`429` when exceeded)
  - `maxUpgradesPerWindow`: 30 per 60,000 ms per `remoteAddress` (`429` when exceeded)
  - `maxMessagesPerWindow`: 60 per 10,000 ms per `remoteAddress`, including invalid/binary/unclaimed traffic (`BUSY` + close `1008`)
  - `maxRateLimitEntries`: 1,024 bounded entries per limiter (idle records expire; full active maps fail closed without evicting active penalties; records do not reset on disconnect)
  - `maxBufferedAmountBytes`: 262,144 bytes per socket (overflow terminates the socket and disconnects any peer)
  - `tickIntervalMs`: 1,000 ms interval driving claim deadline sweeps, limiter pruning and `transport.tick()`
  - `closeGraceMs`: 1,000 ms close-handshake grace before `ws.terminate()`
- Behind a single local reverse proxy, all external clients share the `127.0.0.1` source bucket. Signal handlers (`SIGINT` / `SIGTERM`) exist only in `services/signalling/main.ts`. The service relays the one-way audio descriptions; media travels directly between peers.

Use a single authenticated-by-session WSS connection per role at /v1/signal. The initial socket is unpaired. Pin browser sessions to the allowed site origin. A native client must present a valid invitation. Chrome is the sole offerer.

## Invitation and session

1. Chrome sends create. Service generates an opaque random room ID and at least 128 random bits of single-use ticket entropy. Return the ticket only to Chrome. Keep a digest and 90-second expiry in memory.
2. Display QR JSON with v, room, ticket and exp (Unix seconds). Android resolves the endpoint from its trusted environment configuration. Never follow a scanned URL.
3. Android sends claim with room and ticket. Atomically consume on first valid claim. Bind the two sockets. Show both clients the same server-generated six-digit comparison code. Require both confirmations within 60 seconds. The code checks pairing mix-ups and assumes a trusted signalling service.
4. Exchange capabilities and requested routes. Reject unsupported selections. Chrome reserves a sendrecv audio transceiver, offers, then Android answers. Exchange trickled candidates. Hold candidates until remote description is set.
5. After transport and output readiness, require local Start on Android. Attach live tracks only under the corresponding permissions. On end, invalidate the room and close both connections.

## Example application message

```json
{
  "v": 1,
  "room": "example-room",
  "seq": 4,
  "type": "route.request",
  "payload": {"mode": "speaker", "returnAudio": true}
}
```

| Type | Direction | Payload or rule |
|---|---|---|
| create / created | Web → service → web | Empty request, then invitation fields |
| claim / paired | Phone → service → both | Ticket, then code and sanitized peer label |
| confirm / reject | Either → service | Accept or destroy pending pair (empty payload) |
| confirmed | Service → both | `{ audioAllowed: false }` emitted once after both distinct members confirm |
| capabilities | Web → phone | speaker, bridgeReady, returnPicker booleans (deferred; returns `UNSUPPORTED`) |
| route.request / route.result | Phone → web → phone | speaker, mic or combined plus returnAudio. Reply with actual accepted values and reason (deferred; returns `UNSUPPORTED`) |
| offer / answer | Web ↔ phone | SDP string, negotiation generation (deferred; returns `UNSUPPORTED`) |
| ice | Either → peer | Candidate, sdpMid, sdpMLineIndex and generation. Null candidate ends gathering (deferred; returns `UNSUPPORTED`) |
| ready / state | Either → peer | Output ready, mute and actual active routes. Informational only (deferred; returns `UNSUPPORTED`) |
| ping / pong | Service ↔ peer | Server-initiated heartbeat every 10 seconds; timeout after 3 missed intervals (30 seconds) |
| end / error | Either or service | Fixed reason code (`USER_ENDED` / `CLIENT_ERROR` from client; full `END_REASONS` from service), no raw exception text |

Omit `room` for `create`. `room` is optional (connection-scoped) for `ping` and `pong`; if provided by a client it must match that socket's active room or the request returns `DENIED`. Require `room` for `claim`, `confirm`, `reject`, `end` and deferred message types. Increment `seq` per sender per socket. Validate version, sender role, room ownership, state, increasing sequence and payload shape before forwarding. Limit frames to 64 KiB measured in UTF-8 bytes and bound ICE queues to 128 per generation. Discard stale generations. Deny video media sections and unexpected tracks. Return `EXPIRED`, `BUSY`, `DENIED`, `BAD_MESSAGE`, `UNSUPPORTED` or `TIMEOUT`.

On media disconnect, mute immediately and allow Chrome one ICE restart within 15 seconds while both sockets are still authenticated. Require local Resume. If a socket closes, three heartbeats are missed, or recovery fails, end and re-pair. Close tracks locally even when end cannot be delivered. Proposed timers are tunable after testing.
