#!/usr/bin/env bash
# #zh-speak: take our side of each conflicted file; zh-speak.patch turns git's merge into the resolution.
set -euo pipefail
git checkout --ours crates/chimera-cli/src/main.rs crates/chimera-wasm/src/api.rs crates/chimera/src/phonetics/planner.rs crates/chimera/src/phonetics/syllables.rs src/ui/components/LangPick.tsx src/ui/components/SpeakPanel.tsx src/ui/singing.ts src/ui/speech.ts src/wasm/engine.ts src/wasm/types.ts 
git add crates/chimera-cli/src/main.rs crates/chimera-wasm/src/api.rs crates/chimera/src/phonetics/planner.rs crates/chimera/src/phonetics/syllables.rs src/ui/components/LangPick.tsx src/ui/components/SpeakPanel.tsx src/ui/singing.ts src/ui/speech.ts src/wasm/engine.ts src/wasm/types.ts 
git apply --index "$(dirname "$0")/zh-speak.patch"
