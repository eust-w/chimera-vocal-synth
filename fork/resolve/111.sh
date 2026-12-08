#!/usr/bin/env bash
# #111: take our side of each conflicted file; 111.patch turns git's merge into the resolution.
# It also fixes #111's breath gap against current main: the next phrase's onset is taken from
# plan_song's own next_onset (main's Mandarin medials made the re-derived one 90 ms short), and
# gives the Breath and Level dials a step, as main's Tempo and Key have, so arrow keys move them
# (Level is linear for that: the encoder steps only linear dials).
set -euo pipefail
git checkout --ours README.md src/ui/components/SingPanel.tsx src/ui/singing.ts tests/singing-live.test.ts 
git add README.md src/ui/components/SingPanel.tsx src/ui/singing.ts tests/singing-live.test.ts 
git apply --index "$(dirname "$0")/111.patch"
