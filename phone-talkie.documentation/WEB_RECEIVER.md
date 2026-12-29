# Chrome receiver on Windows 10

The pairing screen is implemented in `apps/receiver` and served by `npm run start:receiver`. It opens the same-origin `/v1/signal` WebSocket with subprotocol `phone-talkie.web.v1`, renders the invitation JSON as a QR code locally, and clears the invitation on claim, expiry, or close. Compare the six-digit code on both devices before confirming. End and rejection close the pairing session. The screen responds to service heartbeats and reports pairing separately from audio. This milestone uses browser DOM and Canvas with an esbuild bundle. The QR encoder is `qrcode-generator` 2.0.4 (MIT), bundled locally without an external QR service.

The current one-way path prepares a receive-only connection after confirmation. Chrome attaches the phone audio track to the page's audio element and starts playback on **Enable sound**. Playback uses Chrome's current output. The sink selection and return-audio sections below describe future work.

Serve via trusted HTTPS. Check secure context, RTCPeerConnection, mediaDevices, getDisplayMedia and HTMLMediaElement.setSinkId separately. Missing return capture must leave speaker playback available.

## Incoming audio

Listen for the remote audio track. Wrap it in a MediaStream even if the track event provides no stream. Bind to one audio element per active sink. Keep new elements muted until the selected device is verified. Handle play() rejection with **Enable sound**. Refresh outputs on devicechange and never reroute a private stream silently.

If output selection is unavailable, offer the Windows default for loudspeaker mode after confirmation. Disable bridge-dependent routes until the virtual sink is selectable and tested. Do not request the PC microphone merely to display a meter.

## Optional return channel

Invoke the following illustrative TypeScript directly from a Chrome button click after the phone requests return. The sender must already be negotiated for audio. Reject a second capture while one is active.

```ts
async function shareSound(sender: RTCRtpSender, onStopped: () => void) {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true, audio: true
  })
  const stopAll = () => stream.getTracks().forEach(track => track.stop())
  const audio = stream.getAudioTracks()[0]
  if (!audio) {
    stopAll()
    throw new Error("NO_AUDIO_SELECTED")
  }
  let closed = false
  const end = async () => {
    if (closed) return
    closed = true
    stopAll()
    onStopped()
    await sender.replaceTrack(null)
  }
  try {
    await sender.replaceTrack(audio)
    for (const track of stream.getTracks()) {
      track.addEventListener("ended", () => void end().catch(onStopped))
    }
    if (stream.getTracks().some(t => t.readyState === "ended")) {
      await end()
      throw new Error("SHARE_ENDED")
    }
    return end
  } catch (error) {
    stopAll()
    throw error
  }
}
```

Chrome's picker includes a visual surface. Explain that the browser captures it locally while sharing. Never add its video track to WebRTC, render it, retain it or include it in logs. Keep the returned cleanup function for Stop, End and teardown. Scope async results to the current session and immediately stop a stream returned after cancellation. If detaching fails, close the peer connection.

Catch denial or missing sound and offer retry or one-way use. Prefer another tab. Warn before whole-system capture. Only mark return live after audio attachment. Check outgoing RTP statistics for zero video and confirm the receiver has no video track. No automatic re-prompt after revocation.
