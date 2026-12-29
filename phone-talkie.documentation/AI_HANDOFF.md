# AI handoff · Pixell Forge phone audio

**Last updated** — 29 December 2026. **Current state** — Chrome and Android pairing clients, direct one-way WebRTC microphone audio, shared protocol fixtures, and the loopback WebSocket service are implemented.

## Preserve these decisions

- Android app with a Windows 10 Chrome receiver. Speaker mode requires no Windows installation; microphone/combined modes retain the optional bridge boundary.
- Optional PC-to-phone audio is selected at pairing. Local consent is always required for capture/playback; confirmation does not start audio.
- Free-first, no mandatory account or recording. No public deployment, costs, drivers or telemetry changes without approval.
- Keep documents here and source packages in the project root. No Git repository exists yet.

## Implemented

- `packages/protocol`: v1 invitation/message validators and synthetic JSON fixtures. Strict fields/version/sequence validation, 64 KiB UTF-8 size cap, and validated one-way audio descriptions. Generic routing and trickle ICE remain unsupported.
- `services/signalling/pairing.ts`: random single-use invitations, digest-only ticket storage, expiry, atomic claim, mutual confirmation, rejection and cleanup.
- `services/signalling/transport.ts`: trusted host socket identities/roles, ownership and replay checks, heartbeat deadlines, termination notifications and re-entrant callback guards.
- `services/signalling/server.ts`: real HTTP/ws adapter bound only to 127.0.0.1; exact path and subprotocol checks, web Origin pinning, native phone first-claim deadline, bounded connections/rates/queues, interval-driven cleanup and shutdown.
- `services/signalling/main.ts`: explicit CLI with environment validation and signal handling. Commands: `npm run start:signalling`, `npm test`, `npm run typecheck`.
- Locked dependencies: ws 8.23.4, TypeScript 5.9.3, @types/node 24.19.5, @types/ws 8.18.2; installed without lifecycle scripts or optional native modules. See DEVELOPMENT.md for licenses and configuration.

## Current work · P1, P5; partial T14

- Removed the obsolete coordination task/configuration files and their documentation references at the owner's request. Application code and shared fixtures are preserved.
- Fixed the startup/shutdown race that could leave the listener and interval running after close resolved. Concurrent listen calls now share startup; shutdown waits for pending binding.
- Rejected upgrade paths/methods now consume the source rate budget. Outbound queue limits include the next frame before enqueueing.
- Added six loopback regressions for lifecycle races, bind failures, invalid-upgrade throttling, periodic expiry and outbound buffer limits. Verified 57/57 tests with `npm test` and strict static checks with `npm run typecheck`.
- Previous baseline: 51/51 tests and strict typecheck passed. `npm audit --json` reported zero known vulnerabilities for the locked dependency tree on 29 December 2026.

## Chrome receiver pairing · P1, P5

- Added `apps/receiver` and `npm run start:receiver`. The combined entry point serves the browser bundle from the signalling origin. The screen creates and renders disposable invitations, handles comparison and dual confirmation, responds to heartbeats, and supports rejection and End.
- Added pinned esbuild and qrcode-generator build dependencies. The browser renders the QR locally from the shared invitation JSON.
- Passed strict typecheck, browser bundle build, all 57 tests, and a live CLI smoke check for the three receiver assets and WebSocket invitation exchange.

## Android pairing · P1, P5; partial T14

- Added the Flutter Android app in `apps/mobile` with on-device QR scanning, shared invitation fixture checks, native WebSocket claim and heartbeat, code comparison, mutual confirmation, rejection, and End.
- The app reads its endpoint from `SIGNAL_URL`. Debug builds default to loopback for USB forwarding. Profile and release builds require WSS.
- The Dart integration test starts the real signalling CLI on an ephemeral port and verifies claim, matching codes, confirmation from both peers, and End. See the mobile README for the device walkthrough.
- Verification passed: strict Flutter analysis, all 3 Flutter tests, all 57 Node tests, and TypeScript type checking. ADB found no connected Android device.

## One-way microphone audio · P1, P5 and partial T14

- Chrome prepares a receive-only offer after both peers confirm. Android uses flutter_webrtc 1.8.0 to request microphone capture only on Start, then sends its audio answer. Chrome requires Enable sound before playing. End, socket loss, and Android backgrounding tear down active media.
- The service relays one bounded, single-section audio offer and answer, checks direction and direct host candidates, and rejects video, out-of-order descriptions, and wrong-role messages. Signalling stays separate from the direct media connection.
- Loopback service tests exercised audio offer/answer and rejection. A headless Chromium smoke test paired the real receiver with a synthetic audio sender, verified playback and outbound RTP packets, and checked track detachment on End.

## Next task

During the physical test the phone returned from the QR scanner to the Scan QR code screen. Receiver health and USB forwarding were checked independently. On reconnect, the forwarding rule was missing, and the receiver later stopped listening between runs. The debug client now gives USB-specific recovery instructions when the socket cannot connect. A fresh physical scan is needed to verify whether these failures explain the reported symptom.

Verify camera scanning, microphone permission, audio playback and teardown on a physical Android device with Chrome. Check mDNS and direct ICE on the target LAN before adding additional output modes or recovery. Follow ROADMAP.md and TESTING.md.

## Limitations

Physical microphone capture, phone QR scanning, Windows Chrome output, WSS/TLS and physical acceptance T01–T19 remain pending. Return audio, output routing and the Windows bridge remain future milestones. All clients behind a local reverse proxy share rate buckets because forwarded source headers are intentionally ignored.

Update this file after each task with actual checks, changed behavior, outstanding work and any commit. Never include real invitation codes, SDP, credentials or recordings.
