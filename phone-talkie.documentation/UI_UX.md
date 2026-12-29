# Connection and session design

## Receiver in Chrome

1. Show **Connect your phone** with a large high-contrast QR, expiry countdown, Regenerate and a short network hint. Keep the ticket out of the address bar.
2. Replace the QR with the requesting device label and a comparison code. Offer **Allow** and **Reject**. Reject destroys the ticket.
3. Summarize the phone's route selection. Provide **Enable sound** as a direct user action. If return audio is requested, show **Choose PC audio** separately to open Chrome's picker.
4. Show **Live** only after playback or the selected virtual route succeeds. Present independent meters for voice and return, output selector, room volume, stop sharing and **End session**. Show bridge status only when relevant.

## Android

Home → Scan → Compare code → Choose mode → Start → Live.

| Control | Behaviour |
|---|---|
| Three mode cards | Each states who will hear the voice. Disabled cards offer setup help |
| Hear PC audio on phone | Off initially. When selected, explain the next action happens in Chrome |
| Start speaking | Requests microphone access just in time. Wait for receiver readiness |
| Mic mute | Silences all outgoing destinations. Incoming sound continues |
| Hold to talk | Release, touch cancellation, focus loss and screen lock all close the voice gate |
| Phone volume | Affects only incoming audio |
| End | Stops both directions and returns to idle |

## Recovery copy

| Condition | Message and action |
|---|---|
| QR expired | “This code expired. Refresh it on your PC and scan again.” |
| Network isolated | “The devices cannot reach each other. Try a shared hotspot.” |
| Browser blocked playback | “Click Enable sound in Chrome.” |
| No audio shared | “Chrome didn't share sound. Choose a tab with audio sharing enabled or continue one-way.” |
| Virtual output lost | “Microphone route disconnected. Reconnect it or choose another mode.” Freeze the affected route |
| Session interrupted | “Connection lost. Your mic is muted.” Offer Resume only when verified |

Use a graphite background and bright blue primary controls as a proposed visual direction. Use text and icons alongside colour. Support keyboard navigation, visible focus, TalkBack, 200% zoom and reduced motion. Announce state changes without reading every meter update. Provide persistent mute and End controls even when the waveform is hidden.
