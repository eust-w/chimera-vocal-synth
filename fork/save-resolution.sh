#!/usr/bin/env bash
# Store how a PR merge commit resolved its conflicts, for integrate.sh to replay:
#   fork/save-resolution.sh <PR number> <the merge commit>  ->  fork/resolve/<n>.sh and <n>.patch
#   (a fork branch's resolution: its name, as in prs.txt without "branch:")
set -euo pipefail
n=$1; m=$2; d=$(git rev-parse --show-toplevel)/fork/resolve; w=/tmp/res-wt-$n
rm -rf $w; git worktree add -q --detach $w $m^1
( cd $w; ref=refs/fork/pr/$n; [[ $n =~ ^[0-9]+$ ]] || ref=refs/fork/branch/$n
  git merge -q --no-ff --no-edit $ref >/dev/null 2>&1 || true
  c=$(git diff --name-only --diff-filter=U | tr '\n' ' ')
  git checkout --ours $c; git add $c
  base=$(git write-tree)
  git diff --binary $base $m^{tree} > $d/$n.patch
  { echo '#!/usr/bin/env bash'
    echo "# #$n: take our side of each conflicted file; $n.patch turns git's merge into the resolution."
    echo 'set -euo pipefail'
    echo "git checkout --ours $c"
    echo "git add $c"
    echo 'git apply --index "$(dirname "$0")/'$n'.patch"'; } > $d/$n.sh
  chmod +x $d/$n.sh )
git worktree remove --force $w
echo "#$n: $(grep -c '^diff' $d/$n.patch) files in the patch"
