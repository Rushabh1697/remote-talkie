# Optional Windows audio bridge

**Problem** — a Chrome audio stream cannot register a Windows recording device. The proposed pilot uses an existing, appropriately licensed and signed virtual cable with paired playback and recording endpoints. No custom desktop UI is required for that experiment.

## Routing proof

1. On a dedicated Windows 10 test PC, record existing defaults. Obtain approval before installing a system component. Verify publisher, signature, commercial rights, supported OS and uninstall procedure.
2. Keep physical speakers as the Windows default. In Chrome select the cable's **playback** endpoint for the incoming phone voice. Do not send unrelated Windows sound to the cable.
3. In a separate test app, select the cable's **recording** endpoint as microphone. Verify the input meter responds to a spoken phrase while the room stays silent.
4. For combined mode, create a separate monitor element on the physical speakers. Turn off Windows “Listen to this device” to prevent double playback.
5. Mute each route, unplug or disable the cable, restart Chrome and verify that a lost virtual endpoint cannot cause unexpected speaker playback. Restore defaults and verify uninstall.

## Capability and distribution gates

Chrome cannot prove that another app selected the correct input. Mark bridgeReady only after a selectable output and a user-confirmed input test. Invalidate the result on device changes. Browser sink IDs may rotate. Never rely on a display-name match alone.

If Chrome cannot reliably isolate outputs, evaluate a small native routing helper with a separate security review. A custom driver is a separate engineering project requiring signing, compatibility, deployment and recovery tests. Microsoft's SysVAD is a sample. It does not provide a finished audio cable.

Do not bundle third-party installers or promise a free commercial driver until redistribution and usage rights are verified. Keep the browser pilot usable independently.
