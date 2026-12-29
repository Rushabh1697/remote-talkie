# Android sender

The Flutter app in `apps/mobile` implements invitation scanning, comparison, confirmation, rejection, and End. It claims over `phone-talkie.phone.v1` with no browser Origin and resolves the WebSocket endpoint through the build's `SIGNAL_URL`. The scanned data contains only invitation fields. The scanner uses [mobile_scanner](https://pub.dev/packages/mobile_scanner) with on-device decoding, and the camera closes before the app connects. A paired phone displays that audio is off.

## Implementation sequence

1. Build distinct session, permission and audio controllers. The session controller owns transitions from idle to scanning, pending, ready, live, interrupted and ended. Keep handles out of widgets.
2. Request camera permission only for scanning. Parse a bounded JSON document, validate the environment and close the camera immediately. If denied, explain how to retry. Never transmit camera frames.
3. After pairing, show the capability matrix. On Start while the activity is visible, request RECORD_AUDIO. On denial keep capture off and offer retry or End.
4. For background use, declare INTERNET, CAMERA, RECORD_AUDIO, FOREGROUND_SERVICE and the applicable FOREGROUND_SERVICE_MICROPHONE permission. Declare the service type microphone. Handle notification permission on applicable Android versions. Start the microphone foreground service from the visible user action after permission. Show Mute and End in the ongoing notification.
5. Bind the WebRTC audio track to the negotiated sender. Keep transmission gated until the PC is ready. Route received audio through Android's communication audio route. Display the actual route after changes.
6. On End, detach and stop local tracks, dispose remote renderers and peer connection, release audio focus, restore audio mode, cancel retries and stop the service. Make repeated cleanup safe.

## Edge cases

- On an incoming call or loss of focus, mute transmission, suspend playback and require Resume. Never resume capture on reboot.
- On headset removal pause the return path before changing to loudspeaker. Ask before playing private audio publicly.
- On permission revocation or service failure end capture immediately and inform the receiver. Test screen lock with device battery optimization enabled.
- If a Flutter plugin cannot support the required lifecycle or audio routes, isolate the missing function behind a Kotlin adapter. Verify binding support for mDNS, track replacement and statistics before expanding the UI.

Minimum Android version is pending the device pilot. Record the exact target SDK, plugin versions, handset and OS in the release matrix. See [platform sources](REFERENCES.md).
