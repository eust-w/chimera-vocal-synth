#!/usr/bin/env bash
# #81: take our side of each conflicted file; 81.patch turns git's merge into the resolution.
set -euo pipefail
git checkout --ours README.md crates/chimera-cli/src/render.rs crates/chimera/src/phonetics/sing.rs crates/chimera/src/phonetics/syllables.rs src/ui/singing.ts src/wasm/engine.ts tests/singing-live.test.ts 
git add README.md crates/chimera-cli/src/render.rs crates/chimera/src/phonetics/sing.rs crates/chimera/src/phonetics/syllables.rs src/ui/singing.ts src/wasm/engine.ts tests/singing-live.test.ts 
git apply --index "$(dirname "$0")/81.patch"
