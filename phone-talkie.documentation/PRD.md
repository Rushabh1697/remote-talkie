# Product requirements

**Owner** — Pixell Forge. **Audience** — presenters, gamers, creators and people with a broken or missing PC microphone.

## User outcomes

| ID | User story | Acceptance condition |
|---|---|---|
| P1 | I can use a shared PC without installing software | Open the HTTPS receiver in Chrome, scan, confirm both ends and hear live speech through the chosen output without an account |
| P2 | I can send my voice to a Windows application | With a verified bridge, select the virtual recording endpoint in a separate app. Local monitoring stays off |
| P3 | I can address the room and a call together | Combined sends the same voice to both destinations. Muting room playback leaves the call active |
| P4 | I can hear computer sound on my phone | Select the return switch during connection. Chrome asks for a source. Cancelling leaves the original voice route available |
| P5 | I can stop immediately | Either device ends the session. Tracks, audio output and session credentials are released. Reopening requires pairing |
| P6 | I can recover from a short interruption | Show the outage, retry transport within a bounded interval and require explicit resume before sending voice |
| P7 | I know who can hear me | Both screens display active routes and mute states. Android shows an ongoing session notification during background capture |

## Mode matrix

| Selection | Physical PC output | Windows recording input | Requires bridge |
|---|---|---|---|
| Loudspeaker | On | Off | No |
| Microphone | Off | On | Yes |
| Combined | On | On | Yes |

Offer **Hear PC audio on phone** independently for each available row. Default it off every session. Prefer another Chrome tab for return audio. Where Chrome offers system audio, warn that calls, notifications and the transmitted voice may be included. Pause return if feedback becomes likely.

## Release boundaries

The browser pilot covers P1 and P4–P7 on a shared Wi-Fi network or reachable hotspot. Full release also requires P2 and P3. Keep locked modes labelled with the missing requirement. Never silently replace microphone mode with room playback.

Aim for median mouth-to-speaker latency below 100 ms on the reference LAN. Report the distribution and equipment used. Keep the product usable without a subscription, mandatory account or recording. Commercial pricing, final name, distribution channels and hosting are undecided.

Defer USB, direct Bluetooth transport, iOS, internet relay, multi-receiver broadcast, app-specific native capture, BridgeOS and NITRO integrations. Bluetooth headphones may be tested as an Android output route.
