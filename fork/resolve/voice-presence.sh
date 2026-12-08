#!/usr/bin/env bash
# #voice-presence: take our side of each conflicted file; voice-presence.patch turns git's merge into the resolution.
set -euo pipefail
git checkout --ours crates/chimera/src/phonetics/planner.rs crates/chimera/tests/golden/planning.json docs/hill-climb/log.md 
git add crates/chimera/src/phonetics/planner.rs crates/chimera/tests/golden/planning.json docs/hill-climb/log.md 
git apply --index "$(dirname "$0")/voice-presence.patch"
