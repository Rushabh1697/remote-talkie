# Acceptance and regression plan

The one-way audio smoke test used headless Chromium with a synthetic Web Audio tone and the actual Chrome receiver bundle and signalling service. It verified explicit playback, an active direct connection with audio RTP packets, and media detachment on End. The Flutter integration test checks that receiving an offer makes Start available while capture stays off. These checks cover parts of P1, P5 and T14. Android microphone permission, device-to-device ICE and Windows output remain physical tests.

The mobile `flutter test` suite checks the shared invitation fixtures and exercises the Dart phone client against the loopback Node service. It compares the codes exchanged with a simulated Chrome peer, confirms on each socket, and verifies that End reaches the receiver. This adds automated evidence for P1, P5 and part of T14. Camera scanning and the physical scenarios below still require a device.

**Status** — physical acceptance tests below remain pending. On 29 December 2026, `npm run typecheck` passed (`tsc -p tsconfig.json`, strict NodeNext, zero errors) and `npm test` passed 57/57 local tests on Node.js 24+ (protocol fixtures, pairing core, simulated `PairingTransport`, and loopback `ws://127.0.0.1` WebSocket integration tests). These provide partial automated evidence toward T14 (exact path/subprotocol/Origin admission, 5 s phone first-claim deadline, binary/fragmented oversize/invalid UTF-8 rejection, race, replay, expiry, confirmation timeout, heartbeat timeout, rate/connection limits ignoring forged forwarding headers, disconnect, re-entrant send-callback safety and bounded shutdown with half-open sockets, shutdown during startup, bind failure cleanup, rate accounting for rejected upgrade paths and methods, periodic expiry, and outbound queue limits), plus session-state and loopback signalling foundations for P1/P5. **Loopback `ws://` results do not prove `WSS`/TLS reverse-proxy behaviour, Chrome/Android interoperability or audio routing.** Physical T01–T19 acceptance remains pending.

Use a physical Android phone and a Windows 10 PC. Record Windows edition and build, patch status, Chrome version, phone model, Android version, network, output devices and commit. Repeat on a second phone before general release.

| Test | Action | Expected result |
|---|---|---|
| T01 · P1 | Pair on household Wi-Fi and speak | One audible copy through chosen speakers. No Windows installation |
| T02 · P1 | Repeat on phone hotspot, then isolated guest Wi-Fi | Reachable peers work. Isolation produces a clear retry path |
| T03 · P1 | Block autoplay then click Enable sound | No false Live state. One click starts playback |
| T04 · P2 | Select virtual input in OBS and a calling app separately | Input meters follow phone speech while physical monitor stays silent |
| T05 · P3 | Activate both sinks then mute the monitor | Windows input continues. Mic mute silences both |
| T06 · P4 | Select return during pairing. Share a different tab with sound | Hear that tab on phone. No video sender or remote video track |
| T07 · P4 | Cancel picker, omit audio, then stop sharing from Chrome | One-way voice remains usable. Return status follows reality |
| T08 · P4 | Try system audio if offered, using headphones and synthetic tones | Warning shown. Stop return breaks any loop |
| T09 · P5 | End from phone, PC and notification in separate runs | Capture indicators clear, tracks stop and invitation is unusable |
| T10 · P6 | Drop media for five seconds while signalling survives | Voice mutes. One retry. Explicit Resume required |
| T11 · P6 | Close signalling connection or exceed recovery deadline | Both clients return to safe idle after detection. Fresh pairing required |
| T12 · P7 | Deny camera, mic and revoke mic mid-session | No unauthorized capture. Correct recovery action |
| T13 · P7 | Lock phone during continuous mode and during hold-to-talk | Foreground controls remain available. Hold-to-talk releases |
| T14 · Security | Race claims, replay expired ticket and inject wrong-room events | Only one authorized pair. No cross-room data |
| T15 · Privacy | End while picker is open and later approve it | Late tracks stop immediately. No transmission |
| T16 · Routing | Disable virtual endpoint and unplug headphones | No unexpected public playback. Active route label changes |
| T17 · Accessibility | Use keyboard, TalkBack, reduced motion and 200% zoom | Start, mute, route and End remain accessible |
| T18 · Stability | Run a 60-minute session then 20 start/end cycles | No orphaned service, active capture, growing room count or duplicate audio |
| T19 · Offline | Disconnect WAN before a cold launch | Document exact dependency. Only mark offline supported if cold pairing and audio succeed |

## Performance evidence

Follow [audio measurement procedure](AUDIO_ENGINE.md). For each route log median and p95 delay, packet loss, jitter, CPU, RAM and battery change. Compare a quiet room, busy LAN and background operation. Report missed targets openly. Never substitute network RTT for acoustic delay.

## Test record template

- Build, date, tester and device matrix
- Test ID and configuration
- Expected and actual behaviour
- Result — Pass, Fail, Blocked or Pending
- Redacted evidence, issue ID, fix commit and retest date

Browser pilot excludes T04, T05 and the cable part of T16. T19 gates offline claims separately. Block release on unintended audio, leaked video, unauthorized pairing, silent route substitution or failure to stop capture.
