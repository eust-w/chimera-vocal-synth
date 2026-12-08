#!/usr/bin/env bash
# Rebuild the `integration` branch: upstream/main, then each PR in fork/prs.txt merged in order,
# then this fork/ directory on top. A `branch:<name>` line carries one of our own branches instead
# (fetched from origin): work we keep only here. A PR that conflicts is resolved by fork/resolve/<n>.sh when
# there is one; otherwise the script stops and leaves the conflict for you.
#   fork/integrate.sh            rebuild (needs a clean tree)
#   fork/integrate.sh --push     rebuild, then force-push integration to origin
# After a rebuild, run AGENTS.md's checks; re-bless goldens (twice) if only goldens fail.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "the tree isn't clean" >&2; exit 1; }
keep=$(mktemp -d)
cp -R fork "$keep/"
fetch() { for i in 1 2 3 4 5; do git fetch -q "$@" && return 0; sleep 2; done; return 1; }
fetch upstream main
git checkout -q -B "${BRANCH:-integration}" upstream/main
for e in $(grep -Eo '^([0-9]+|branch:[A-Za-z0-9._/-]+)' "$keep/fork/prs.txt"); do
  if [ "${e#branch:}" != "$e" ]; then
    n=${e#branch:}; ref=refs/fork/branch/$n; what="fork branch $n"
    fetch origin "+$n:$ref" || { echo "$n: fetch failed" >&2; exit 1; }
  else
    n=$e; ref=refs/fork/pr/$n; what="upstream PR #$n"
    fetch upstream "pull/$n/head:$ref" || { echo "#$n: fetch failed" >&2; exit 1; }
  fi
  if ! git merge -q --no-ff --no-edit -m "Fork: merge $what" "$ref"; then
    # a stored resolution (fork/resolve/<n>.sh) replays how we resolved it last time
    if [ -x "$keep/fork/resolve/$n.sh" ] && "$keep/fork/resolve/$n.sh" && [ -z "$(git diff --name-only --diff-filter=U)" ]; then
      git commit -q --no-edit
      echo "merged #$n (stored resolution)"
      continue
    fi
    echo "#$n conflicts: resolve and commit, update fork/resolve/$n.*, then rerun (or drop it from prs.txt)" >&2
    exit 1
  fi
  echo "merged #$n"
done
rm -rf fork && cp -R "$keep/fork" fork && rm -rf "$keep"
git add fork && git commit -q -m "Fork: the integration list and its rebuild script"
echo "integration = upstream/main + $(grep -cE '^([0-9]+|branch:)' fork/prs.txt) PRs and branches"
[ "${1:-}" = "--push" ] && git push -f origin "${BRANCH:-integration}"
