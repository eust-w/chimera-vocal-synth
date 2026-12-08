#!/usr/bin/env bash
# #171 (polyphony) conflicts with #185, #217 and upstream's sung vibrato (#194). Take #171's side
# of the two textual conflicts and #185's voices.ts, then 171.patch redoes the resolution:
# #171's voices.ts as src/ui/liveVoices.ts, #217's bend range per voice, the sung vibrato on every
# voice (plugin and worklet), and a chord test for RPN 0.
set -euo pipefail
git checkout --theirs crates/chimera-plugin/src/core.rs src/audio/AudioEngine.ts
git checkout --ours src/ui/voices.ts
git add -A
git apply --index "$(dirname "$0")/171.patch"
