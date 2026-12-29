# Primary technical references

Review the current documentation again before pinning versions or publishing compatibility claims.

| Decision | Source and use |
|---|---|
| Windows 10 Chrome target | [Google Chrome system requirements](https://support.google.com/chrome/a/answer/7100626?hl=en) — verify listed operating systems before release |
| Windows security lifecycle | [Microsoft Windows 10 release information](https://learn.microsoft.com/windows/release-health/release-information) — check edition and servicing dates |
| Phone capture in background | [Android foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types) — review microphone permissions and foreground startup rules |
| Peer negotiation | [WebRTC peer connections](https://webrtc.org/getting-started/peer-connections) — signalling, SDP and ICE |
| Return capture | [MDN getDisplayMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia) — required video surface, fresh permission and optional sound |
| Source selection | [Chrome sharing controls](https://developer.chrome.com/blog/avoiding-oversharing-when-screen-sharing) — system audio and tab selection |
| Output routing | [MDN setSinkId](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/setSinkId) — permissions, device IDs and errors |
| Windows virtual input | [Microsoft sample audio drivers](https://learn.microsoft.com/en-us/windows-hardware/drivers/audio/sample-audio-drivers) and [SysVAD limitations](https://learn.microsoft.com/en-us/samples/microsoft/windows-driver-samples/sysvad-virtual-audio-device-sample/) — driver scope and sample limitations |

These sources describe platform capabilities. Product performance, permission behaviour on specific devices and commercial rights for any chosen third-party package require separate checks.
