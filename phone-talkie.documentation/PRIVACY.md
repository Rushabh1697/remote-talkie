# Privacy inventory and consent copy

Draft for product review. Verify the actual deployed data flow and provider policies before publishing a privacy notice.

| Data | Where processed | Proposed lifetime |
|---|---|---|
| QR camera frames | Android scanner | In memory until scanned or cancelled |
| Invite digest and pairing code | Session service memory | Until consumed, rejected or expired |
| Connection metadata including IP addresses and ICE | Peers and signalling infrastructure | Forward transiently. Audit provider log retention separately |
| Voice and return audio | Peer media buffers | Live processing only. No app recording |
| Display video | Chrome capture stream on PC | Stop all tracks on return end. Never forward |
| Preferences | Local device | Until reset. Store volume and visual preferences only |
| Diagnostics | Local session counters | Clear on End. Export only by explicit user action |

## Permission copy

- **Scan QR** — “Use your camera to read the code on your PC. Camera images stay on this phone.”
- **Start speaking** — “Your microphone will send sound to the paired PC. You can mute or end the session at any time.”
- **Share computer audio** — “Chrome will ask you to choose a tab or screen. Only its audio goes to the phone. System audio can include private calls and alerts.”
- **Background use** — “Your microphone can stay active when you lock the phone. Use the session notification to mute or stop.”

Provide a local reset action. Never remember consent, tickets or automatic mic activation. Explain that a separate receiving app may record what it receives. Avoid analytics and third-party tracking in the pilot. Before launch document operator identity, support contact, data requests, incident handling and actual retention. Review applicable legal and store requirements for each market.
