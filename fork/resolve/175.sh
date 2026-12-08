#!/usr/bin/env bash
# #175: take our side of each conflicted file; 175.patch turns git's merge into the resolution.
set -euo pipefail
git checkout --ours README.md crates/chimera-cli/src/main.rs crates/chimera-cli/src/render.rs crates/chimera-wasm/src/api.rs crates/chimera/src/phonetics/syllables.rs docs/language-front-ends.md src/ui/components/LangPick.tsx src/ui/components/SpeakPanel.tsx src/ui/singing.ts src/ui/speech.ts src/wasm/types.ts 
git add README.md crates/chimera-cli/src/main.rs crates/chimera-cli/src/render.rs crates/chimera-wasm/src/api.rs crates/chimera/src/phonetics/syllables.rs docs/language-front-ends.md src/ui/components/LangPick.tsx src/ui/components/SpeakPanel.tsx src/ui/singing.ts src/ui/speech.ts src/wasm/types.ts 
git apply --index "$(dirname "$0")/175.patch"
