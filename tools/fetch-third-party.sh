#!/usr/bin/env bash
# Clones the external sources at pinned commits, so a laptop and GitHub
# Actions build the same WASM and ship the same WAM SDK. Bump a commit here
# (and rebuild with cmake --build build-wasm) to update a dependency.
set -euo pipefail
REPO_ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"

WAM_EXAMPLES_URL=https://github.com/webaudiomodules/wam-examples
WAM_EXAMPLES_COMMIT=2179e50cf7bbc1f038a6e423651d9915505621f8
NAM_CORE_URL=https://github.com/sdatkinson/NeuralAmpModelerCore
NAM_CORE_COMMIT=0b3d3c97b0859a3a8c92a8628c4dd89a25eb5842

fetch() {
  local dir="$1" url="$2" commit="$3"
  echo "==> ${dir#"$REPO_ROOT"/} @ ${commit:0:7}"
  [[ -d "$dir/.git" ]] || git clone --quiet "$url" "$dir"
  git -C "$dir" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$dir" fetch --quiet origin "$commit"
  git -C "$dir" -c advice.detachedHead=false checkout --quiet "$commit"
  git -C "$dir" submodule update --quiet --init --recursive
}

fetch "$REPO_ROOT/third_party/wam-examples" "$WAM_EXAMPLES_URL" "$WAM_EXAMPLES_COMMIT"
fetch "$REPO_ROOT/third_party/NeuralAmpModelerCore" "$NAM_CORE_URL" "$NAM_CORE_COMMIT"
