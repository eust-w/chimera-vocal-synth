#!/usr/bin/env bash
# #142: take our side of each conflicted file; 142.patch turns git's merge into the resolution.
set -euo pipefail
git checkout --ours src/ui/components/SingPanel.tsx src/ui/singing.ts tests/singing-live.test.ts 
git add src/ui/components/SingPanel.tsx src/ui/singing.ts tests/singing-live.test.ts 
git apply --index "$(dirname "$0")/142.patch"
