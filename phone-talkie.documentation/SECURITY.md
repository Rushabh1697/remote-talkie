# Security design and review

Protect microphone audio, shared PC audio, the locally captured display, pairing credentials and network metadata. Assume an untrusted LAN, visible QR codes and malicious browser clients. The pilot trusts the served code and signalling operator.

| Threat | Control | Verification |
|---|---|---|
| Photograph or replay of QR | Random single-use ticket, atomic claim, short expiry and mutual confirmation | Race two claims. Exactly one reaches confirmation. Reject invalidates both |
| Forged peer or cross-room messages | Bind room and role to the socket. Validate every transition server-side | Swap room IDs and send a second answer |
| Malicious QR | Fixed trusted endpoint, strict JSON bounds and no URL execution | Scan an arbitrary URL and malformed input |
| Unwanted capture | Local gestures, visible indicators, independent stop actions | Send forged ready and unmute events before consent |
| Video leakage | Audio-only negotiation and sender allowlist | Assert no outbound video sender or video RTP bytes |
| Injection | Escape labels, deny arbitrary HTML, restrict origins and framing | Render markup as inert text and reject foreign browser origins |
| Resource exhaustion | Bounded rooms, message and ICE limits, expiry and per-source throttling | Burst malformed messages and verify memory recovery |
| Information leakage | No raw SDP, ICE, ticket, screenshot, voice or device-label logs | Inspect browser, proxy, crash and service logs after failures |

## Deployment controls

Use HTTPS and WSS with validated certificates. Rely on standard WebRTC DTLS-SRTP transport. A compromised signalling service can manipulate negotiation. The server-issued comparison code does not authenticate against that operator. Avoid claims of independently verified peer identity.

Set a restrictive Content Security Policy with self-hosted scripts and explicit connection origins, frame-ancestors 'none', object-src 'none' and base-uri 'none'. Disable camera and microphone on the receiver origin via Permissions Policy while permitting display capture for self. Test sink selection under this policy. Use no-store for invitation responses and no-referrer for the site. Keep secrets out of frontend bundles.

## Incident procedure

Disable new session creation, revoke affected rooms, terminate active sessions if needed and rotate compromised server credentials. Preserve only authorized redacted evidence. Identify affected builds, reproduce with synthetic audio, patch, retest abuse cases and document the release decision. Establish a real support channel before public rollout.
