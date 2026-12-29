# Pixell Forge • Phone audio for Windows

**Product and engineering brief · 28 December 2026 · Revision 0.1**

Speak into an Android phone and hear yourself through a Windows 10 PC running Chrome. Scan a QR code, choose where the sound goes, then start. Switch on **Hear PC audio on phone** during pairing for an optional return channel.

This directory contains specifications and proposed acceptance tests. The parent project now includes an internal pairing core and synthetic protocol tests. No app, website, driver or measured audio performance results are included. The product name is open.

## Start here

| Your task | Read in order |
|---|---|
| Review scope | [Product requirements](PRD.md) → [Experience](UI_UX.md) |
| Plan the build | [Architecture](ARCHITECTURE.md) → [Development setup](DEVELOPMENT.md) → [Milestones](ROADMAP.md) |
| Implement pairing | [Signalling contract](PROTOCOL.md) → [Security](SECURITY.md) |
| Route sound | [Android](ANDROID.md) → [Chrome](WEB_RECEIVER.md) → [Audio engine](AUDIO_ENGINE.md) → [Windows bridge](WINDOWS_BRIDGE.md) |
| Prepare a pilot | [Privacy](PRIVACY.md) → [Tests](TESTING.md) → [Release](RELEASE.md) → [User guide](USER_GUIDE.md) |
| Continue with a coding agent | [Handoff](AI_HANDOFF.md) → [Agent instructions](AGENTS.md) |
| Verify platform assumptions | [Technical references](REFERENCES.md) |

## Three decisions that shape the build

- Chrome can play the incoming voice directly. A Windows recording endpoint is needed to make the phone selectable in games, calls and OBS. Keep microphone and combined modes visible with clear setup requirements.
- Two-way audio is a separate switch. Chrome must approve sharing on each new capture. Only the audio track may leave the PC.
- Design for direct local media. A hosted site and pairing service still need connectivity for initial setup. Prove fully offline startup separately before advertising it.

**First demonstration** — one Android phone, one Windows 10 Chrome tab, a disposable QR code and a sentence heard through the PC speakers. Start with low volume. End from either device and verify capture stops.
