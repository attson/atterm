#!/usr/bin/env bash
# Run each internal Go fuzz target separately so every target gets a budget.
set -euo pipefail
cd "$(dirname "$0")/.."

fuzz_tmp=$(mktemp -d)
trap 'rm -rf "$fuzz_tmp"' EXIT

# Discover from source, including new targets in an uncommitted checkout.
find internal -name '*_test.go' -exec grep -El '^func Fuzz[[:alnum:]_]+\(' {} + \
  | sed 's|/[^/]*$||' | sort -u > "$fuzz_tmp/packages"
if [ ! -s "$fuzz_tmp/packages" ]; then
  echo 'No internal fuzz packages found' >&2
  exit 1
fi

while IFS= read -r fuzz_pkg; do
  go test -run '^$' -list '^Fuzz' "./$fuzz_pkg" > "$fuzz_tmp/list"
  grep -E '^Fuzz[[:alnum:]_]+$' "$fuzz_tmp/list" > "$fuzz_tmp/targets"
  while IFS= read -r fuzz_target; do
    echo "Fuzzing $fuzz_pkg/$fuzz_target"
    go test -run '^$' -fuzz "^${fuzz_target}$" \
      -fuzztime "${FUZZ_TIME:-30s}" -parallel "${FUZZ_PARALLEL:-2}" \
      -timeout "${FUZZ_TIMEOUT:-120s}" "./$fuzz_pkg"
  done < "$fuzz_tmp/targets"
done < "$fuzz_tmp/packages"
