# Phone Talkie for Android

Run the Chrome receiver from the project root with PUBLIC_ORIGIN set to
http://127.0.0.1:8787 and ALLOW_INSECURE_LOCALHOST set to true. See the root README.

For a USB-connected Android device with debugging enabled, run these commands
from this directory:

```powershell
adb reverse tcp:8787 tcp:8787
flutter pub get
flutter run
```

The Android debug app defaults to ws://127.0.0.1:8787/v1/signal through the USB
forward. Create an invitation in Chrome, tap **Scan QR code** on Android, then
compare and confirm the six-digit code on both devices. Either device can end
the pairing. After both confirm, tap **Start** on Android, allow microphone
access, and select **Enable sound** in Chrome. Keep the phone and PC on a
network where they can reach each other for audio. USB forwarding carries
signalling only. End or leaving Android in the background stops capture.

For a reachable TLS reverse proxy, configure the app at build time, for example
`flutter run --dart-define=SIGNAL_URL=wss://audio.example.test/v1/signal`.
Use the actual receiver origin in PUBLIC_ORIGIN. Profile and release builds
require WSS, and Android must trust the server certificate. The QR contains
invitation fields only, so it cannot choose a network destination.

Run `flutter analyze` and `flutter test` here. The integration test uses Node.js
from PATH to start the repository's service. Install its dependencies first by
running `npm ci` at the repository root.
