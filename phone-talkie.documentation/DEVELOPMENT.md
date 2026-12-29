# Development setup

Application packages live in the parent project root; planning documents remain in `phone-talkie.documentation`. The protocol validators, pairing core, in-memory `PairingTransport`, and loopback-only WebSocket signalling service (`services/signalling/server.ts` + `main.ts`) now exist. Android and Chrome receiver scaffolding remain pending.

Run from the project root with Node.js 24 or newer:

- `npm test` — runs protocol, pairing core, simulated transport, and loopback WebSocket integration tests.
- `npm run typecheck` — runs strict `tsc -p tsconfig.json` (`noEmit`, NodeNext, `.ts` imports).
- `npm run start:signalling` — starts the loopback CLI on `127.0.0.1:${PORT:-8787}`.

## Reviewed dependencies (pinned)

| Package | Version | Licence | Scope & notes |
|---|---|---|---|
| `ws` | `8.23.4` | MIT | Runtime WebSocket server (`noServer`, `perMessageDeflate: false`, `skipUTF8Validation: false`, `maxPayload: 65536`). No mandatory runtime dependencies. [Release 8.23.4](https://github.com/websockets/ws/releases/tag/8.23.4) (patches two DoS defects) · [API docs](https://github.com/websockets/ws/blob/master/doc/ws.md). |
| `typescript` | `5.9.3` | Apache-2.0 | Dev static type checker (`npm run typecheck`). |
| `@types/node` | `24.19.5` | MIT | Dev Node.js 24 type definitions (transitive `undici-types` locked in `package-lock.json`). |
| `@types/ws` | `8.18.2` | MIT | Dev `ws` type definitions. |

Installed without lifecycle scripts or optional native modules. Run `npm audit` separately before release.

## Local signalling start (loopback only)

The service binds **only** to `127.0.0.1` and rejects public-binding hosts (`0.0.0.0`, `::`, etc.) in this milestone.

```powershell
$env:PUBLIC_ORIGIN="http://127.0.0.1:5173"
$env:ALLOW_INSECURE_LOCALHOST="true"
$env:PORT="8787"
npm run start:signalling
```

Omit `ALLOW_INSECURE_LOCALHOST` when `PUBLIC_ORIGIN` is an `https://` origin (required for non-loopback origins). `GET /healthz` returns `{"ok":true}` with `Cache-Control: no-store`.

## Trusted reverse-proxy TLS boundary (example)

Do not expose the loopback `ws://` server directly to a LAN or the internet. Terminate HTTPS/WSS at a trusted reverse proxy on the same host and forward only `/v1/signal` (and `/healthz` if needed) to `127.0.0.1:8787`. Example Caddyfile snippet (untested; replace host with a real certificate-backed origin):

```text
audio.example.test {
  handle /v1/signal {
    reverse_proxy 127.0.0.1:8787
  }
  respond 404
}
```

Because the service keys rate limits and connection caps strictly on `req.socket.remoteAddress` (ignoring `X-Forwarded-For` and `Forwarded`), **all clients behind a single reverse proxy share the same source bucket** (`maxConnectionsPerSource`, `maxUpgradesPerWindow`, `maxMessagesPerWindow`). Tune proxy-side per-IP limits before any shared deployment.

| Path to create | Responsibility |
|---|---|
| apps/mobile | Flutter project and Android platform integration |
| apps/receiver | React TypeScript browser app |
| services/signalling | WebSocket service and in-memory session state |
| packages/protocol | JSON schemas, test fixtures and protocol version |
| tests/interop | Cross-client integration tests and device reports |
| experiments/windows | Isolated routing experiments and licence findings |

## First workstation

Install Git, a supported Node.js LTS, Flutter stable, Android SDK and a compatible JDK. Use a physical Android handset and Windows 10 PC with updated Chrome. Record actual versions. Check the working directory for existing files before scaffolding.

```powershell
git --version
node --version
npm --version
flutter doctor -v
flutter devices
```

For a new repository, after dependency review, scaffold from its root. Skip existing directories.

```powershell
flutter create --platforms=android --project-name=phone_audio apps/mobile
npm create vite@latest apps/receiver -- --template react-ts
New-Item -ItemType Directory -Force -Path services/signalling
Set-Location services/signalling
npm init -y
Set-Location ../..
```

Select a controlled Android application ID before publishing. Commit lockfiles after review. Add signalling and WebRTC dependencies separately. The scaffold commands alone do not create a working product.

## Configuration contract

| Setting | Example | Scope |
|---|---|---|
| PUBLIC_ORIGIN | https://audio.example.test | Exact origin only (no credentials, path, query or fragment); HTTPS unless loopback HTTP with `ALLOW_INSECURE_LOCALHOST=true` |
| ALLOW_INSECURE_LOCALHOST | false | Server; set `true` only for local loopback HTTP development |
| HOST | 127.0.0.1 | Server; only `127.0.0.1` is accepted in this milestone |
| PORT | 8787 | Server CLI default (`0` allowed in programmatic tests) |
| SIGNAL_URL | wss://audio.example.test/v1/signal | Build-time trusted client configuration |
| TICKET_TTL_SECONDS | 90 | Server |
| CONFIRM_TTL_SECONDS | 60 | Server |
| MAX_FRAME_BYTES | 65536 | Server (`ws` `maxPayload` across fragments + protocol UTF-8 byte check) |
| ENABLE_BRIDGE | false | Pilot feature flag, never proof of device readiness |

Replace example hosts with a trusted reachable origin. Keep private keys outside the repository. Do not disable TLS validation. Use one reverse proxy for static assets and WebSocket upgrades. Bind the backend to loopback when co-hosted. Restrict the developer firewall rule to the private test network.

## First integration check

Test the session service with two simulated sockets before using the mic. Then verify QR exchange, audio-only SDP, candidate exchange and Chrome playback with a synthetic tone. Replace the tone with real speech only after validating local consent and End. Keep test fixtures free of real credentials and network addresses.
