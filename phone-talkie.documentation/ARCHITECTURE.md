# System architecture

## Proposed stack

Flutter for Android UI with a maintained WebRTC binding and Kotlin lifecycle integration. TypeScript with React and Vite for a static receiver. A small TypeScript WebSocket service handles pairing. Use standard browser APIs for media and audio output. Validate dependencies and licences before pinning. No persistent database is needed for the pilot.

```mermaid
flowchart TD
  A[Android app] <-->|WSS signalling| S[Ephemeral session service]
  C[Chrome receiver] <-->|WSS signalling| S
  A -->|WebRTC voice| C
  C -->|Optional WebRTC audio| A
  C -->|Monitor| P[PC speakers]
  C -->|Virtual playback endpoint| B[Optional audio bridge]
  B -->|Recording endpoint| D[Windows application]
```

## Boundaries and ownership

| Module | Owns | Must never do |
|---|---|---|
| Session service | Single-use invitations, peer authorization, negotiation messages, expiry | Store recordings or forward media |
| Android capture | Permissions, mic state, notification, source DSP, return playback | Start capture from an unsolicited remote message |
| Chrome receiver | Output sinks, playback, return picker, route status | Publish display video or capture the PC microphone automatically |
| Bridge | Local virtual audio routing | Expose a network listener for the pilot |

Keep one peer connection per pair. Chrome creates the offer and reserves one audio transceiver for both directions. Use silent or absent senders until both users consent. Attach the phone microphone on Android and optional return audio on Chrome. Keep state handling separate from UI so a future BridgeOS client can reuse the protocol.

## Network profiles

- **Developer LAN** — serve the frontend and WebSocket endpoint under one trusted HTTPS origin on a reachable development machine. Only that host needs development tooling.
- **Hosted pilot** — deploy the same origin behind TLS. Both peers need signalling access. Configure no external ICE servers for the LAN pilot. Check the selected candidate pair and reject relay candidates. Avoid promises about routing based solely on SSID.
- **Offline milestone** — prototype a reachable local signalling host and trusted origin. Test cold launch with WAN disconnected. Cached HTML alone does not provide signalling. Do not require a private root certificate on customer devices.

Some hotspots isolate clients and some browsers obscure local addresses using mDNS. Test Android interoperability early. If negotiation fails, show network guidance. Do not silently relay traffic. See [Protocol](PROTOCOL.md).
