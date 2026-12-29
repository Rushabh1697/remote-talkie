# Milestones and dependencies

| Stage | Work | Exit evidence |
|---|---|---|
| 0 · Feasibility | Prove Android to Chrome audio on Wi-Fi and hotspot. Investigate sink selection and cable licensing in parallel | Device matrix and recorded blockers. No driver assumption |
| 1 · Pairing | Specify schemas, expiry, mutual approval and role checks | Passing lifecycle, replay, race and malformed-message tests |
| 2 · Live voice | Add Android permissions, foreground use, Chrome playback, mute, push-to-talk and End | P1, P5 and P7 demonstrated on physical devices |
| 3 · Return audio | Add connection-time switch, Chrome picker, audio-only sender and independent stop | P4 passes including denial and video exclusion |
| 4 · Browser pilot | Add recovery, output changes, diagnostics, accessibility and load checks | P6, security review and pilot test report |
| 5 · Windows microphone | Validate optional licensed cable, separate sinks and removal recovery | P2 and P3 pass in independent applications |
| 6 · Offline validation | Prove trusted cold startup and pairing with no WAN | Publish exact prerequisites or keep offline support unclaimed |

## First implementation backlog

1. Define valid and invalid invitation fixtures shared by Dart and TypeScript.
2. Implement the in-memory room lifecycle with a fake clock. Test claim races and timeout cleanup.
3. Build the receiver QR view and Android scanner against the same contract.
4. Establish a single audio transceiver. Verify mDNS behaviour across the target devices.
5. Make a complete one-way session work before adding filters or visual polish.

If local ICE fails, isolate address resolution, firewall and hotspot restrictions in separate tests. If the virtual driver cannot be distributed affordably, keep those modes in an explicitly experimental track. Do not silently drop their requirements.
