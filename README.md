# Phone Talkie

Android-to-Windows phone audio project. Start with the [planning package](phone-talkie.documentation/README.md) and [handoff](phone-talkie.documentation/AI_HANDOFF.md).

Phone Talkie pairs Android with Chrome and streams the phone microphone over a direct WebRTC connection. After confirming the same code on both devices, tap **Start** on Android and **Enable sound** in Chrome. Keep the Android app open during playback.

Start the receiver locally from PowerShell, then open [the receiver](http://127.0.0.1:8787/) in Chrome:

```powershell
npm ci
$env:PUBLIC_ORIGIN = 'http://127.0.0.1:8787'
$env:ALLOW_INSECURE_LOCALHOST = 'true'
npm run start:receiver
```

For an Android debug walkthrough, including USB forwarding to the local service, see [Android pairing](apps/mobile/README.md).

With Node.js 24 or newer:

- `npm test` — run unit and loopback WebSocket integration tests (57 tests).
- `npm run typecheck` — run strict `tsc -p tsconfig.json` checking (`noEmit`, NodeNext).
- `npm run start:signalling` — start the loopback-only CLI (`127.0.0.1:8787` by default); requires `PUBLIC_ORIGIN` (HTTPS origin, or loopback HTTP only with `ALLOW_INSECURE_LOCALHOST=true`).

- `packages/protocol`: invitation and message validators and versioned synthetic JSON fixtures for future Dart and TypeScript clients.
- `services/signalling`: synchronous room lifecycle, validated `PairingTransport`, loopback `ws` server (`server.ts`, `main.ts`) and tests.

The loopback service enforces origin/subprotocol admission, 5-second phone first-claim deadlines, bounded connections/rate limits and `UNSUPPORTED` responses for deferred WebRTC messages. Production deployment requires a trusted TLS reverse proxy; plaintext remote exposure is unsupported. Confirmation alone must never start microphone capture or playback.
