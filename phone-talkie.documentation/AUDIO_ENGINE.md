# Audio routing and performance

## Signal paths

| Path | Processing order |
|---|---|
| Voice | Android mic → one voice processing stage → mute or talk gate → WebRTC Opus → Chrome remote track |
| Monitor | Remote track → independent volume → physical output |
| Virtual microphone | Remote track → separate sink → virtual cable → recording input |
| Return | User-selected display audio → audio-only sender → Android headphones or approved speaker |

Prefer mono speech, 48 kHz processing where supported and a 20 ms initial packetization target. Inspect negotiated codec and actual settings before tuning. Start with WebRTC defaults for jitter buffering, loss concealment and bitrate adaptation. Avoid editing SDP by string substitution. Evaluate 10 ms packets only after measuring device cost and loss.

## Control rules

- Mic mute gates both outgoing destinations. Label it **Muted** while the source may still be open. End releases the hardware.
- Monitoring volume and return volume are independent. Combined mode uses separate sinks for the same incoming track. Reject duplicate physical and virtual sink IDs.
- Start at low speaker volume. Use headphones for two-way testing. Acoustic echo cancellation can help with speaker leakage. A digital loop from full-system capture needs routing changes. Stop return first and offer tab audio.
- Test native echo cancellation, noise suppression and gain control before adding extra processing. Avoid double gain control. Compare clean speech, a fan, keyboard noise and music on the return channel.
- Never enable a new public output without confirmation. On mode change prepare the new sink muted, verify its ID, switch over and dispose unused elements.

## Measurement

Poll getStats once per second during diagnostics. Show packet loss from interval deltas, jitter converted from seconds to milliseconds and candidate-pair RTT when available. Reset baselines when the stream changes. Use unavailable for missing metrics. RTT does not measure mouth-to-speaker delay.

For one-way timing, capture the test click at the phone and PC output on two synchronized channels of a single recorder. Use synthetic clicks only. Measure sample offset divided by recording sample rate, account for acoustic distances and report median and p95 over at least 30 clicks after warm-up. Repeat per network and route. Store aggregate values only. See [test plan](TESTING.md).
