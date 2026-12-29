# Instructions for coding agents

Read [AI handoff](AI_HANDOFF.md) first. Use [PRD](PRD.md) IDs in tasks and [acceptance tests](TESTING.md) in completion reports.

- Inspect current work and preserve unrelated edits. Keep each change focused and reversible.
- Keep protocol fixtures consistent across Android, web and service. Add a regression test when fixing a defect.
- Require local consent for capture and playback. No automatic unmute, hidden recording, screen video transmission or silent fallback to speakers.
- Do not install privileged drivers, incur costs, publish builds or enable external telemetry without owner approval.
- Use synthetic audio for automation. Keep secrets, raw signalling traces, personal media and signing keys out of Git.
- Run relevant checks and state which physical-device tests remain pending. Never present targets as measured results.
- Update AI_HANDOFF.md after every task. Update affected specifications in the same change when behaviour changes.
