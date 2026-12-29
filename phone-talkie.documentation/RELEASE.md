# Deployment and commercial readiness

## Before a pilot

- [ ] Record the supported OS and browser builds. Windows 10 standard support ended on 14 October 2025. Check the particular edition and security servicing status of test machines. Do not imply that Chrome support guarantees OS security.
- [ ] Review direct and transitive dependency licences, native binaries, codecs, assets, fonts, hosting and redistribution terms. Maintain a component register with version, source, licence, notices, permitted use and reviewer.
- [ ] Use approved free resources only. Check commercial-use restrictions, bandwidth limits and billing defaults. Do not enable paid infrastructure, driver signing or store publication without approval.
- [ ] Run schema, lifecycle, Android, browser and physical-device tests. Retain a redacted results table alongside the release.
- [ ] Verify a signed Android build and protect signing keys outside Git. Check permissions and store disclosure text against the final build.
- [ ] Confirm the privacy notice, incident contact, retention settings and deletion behaviour.

## Deployment order

1. Stage a single signalling instance behind HTTPS with WebSocket upgrades. In-memory rooms require a single owner. Add coordinated room storage or sticky routing before scaling horizontally.
2. Check health, expiry, rate limits, allowed origins and sanitized logging. Keep the previous compatible release available.
3. Deploy versioned receiver assets. Serve current HTML with revalidation and never cache live invitations. Test a fresh tab and a stale client.
4. Distribute the approved Android pilot build privately. Run a fresh pairing, one-way voice, return sharing and both stop paths.
5. Publish only tested features. Document the need for internet during hosted setup and optional Windows components for system mic use.

## Rollback

Stop new pairings if a security issue is suspected. End affected sessions, roll back the receiver and signalling service to the last compatible versions and block incompatible clients with an update message. For Android, prepare a corrected signed build with an appropriate higher version code. Retest affected flows and record the cause before reopening.

Release notes should list build IDs, verified device combinations, measured latency, known issues, user-visible changes, migration instructions and rollback owner. Final brand, domain, pricing and licensing remain open.
