#!/usr/bin/env bash
# The deck builder end to end: one `pi -p` run asks for a mono-red aggro deck
# from the collection and must leave an exported Arena file behind that holds
# sixty cards, validates and is mono-red. No human input.
#
#   MTG_E2E_MODEL=scripted packages/deckbuilder/scripts/e2e.sh   # stand-in model, no key
#   MTG_E2E_MODEL=anthropic/claude-haiku-5-5 packages/deckbuilder/scripts/e2e.sh
#
# The model comes from MTG_E2E_MODEL (any pi `--model` pattern, with its
# credentials set up for pi), and defaults to Claude Haiku when
# ANTHROPIC_API_KEY or ANTHROPIC_OAUTH_TOKEN is set. With neither, it skips and
# exits 0. `scripted` runs scripts/scripted-model/, an OpenAI-compatible
# endpoint that walks the deck-building skill by a fixed script, so CI can run
# the whole tool path without a key.
#
# Needs the pool with the collection imported (and tags, for deck_stats roles):
#   mise exec -- pnpm cards build --embed
#   mise exec -- pnpm cards import-collection <exporter.json>
#   mise exec -- pnpm cards tag
# Decks are written to a scratch MTG_LAB_DECKS_ROOT, never data/decks/built/.
set -euo pipefail

PROMPT='Build a mono-red aggro deck for Standard Bo1 from my collection, 60 cards, export it as arena text'
DEFAULT_ANTHROPIC_MODEL='anthropic/claude-haiku-5-5'

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../../.." && pwd)
cd "$root"

model=${MTG_E2E_MODEL:-}
if [[ -z $model && -n ${ANTHROPIC_API_KEY:-}${ANTHROPIC_OAUTH_TOKEN:-} ]]; then
  model=$DEFAULT_ANTHROPIC_MODEL
fi
if [[ -z $model ]]; then
  echo 'skipped: no model (set MTG_E2E_MODEL=scripted for the stand-in, or a pi model with its key)'
  exit 0
fi

if [[ ! -f data/cards.sqlite ]]; then
  echo 'no data/cards.sqlite: run "mise exec -- pnpm cards build --embed" first' >&2
  exit 1
fi

# The extension and check-export.ts import the packages through their builds.
pnpm --silent --filter '@mtg-lab/deckbuilder...' run build >/dev/null

work=$(mktemp -d)
server=''
cleanup() {
  if [[ -n $server ]]; then kill "$server" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
export MTG_LAB_DECKS_ROOT="$work/decks"

extensions=(-e packages/deckbuilder/pi/index.ts)
if [[ $model == scripted ]]; then
  node "$here/scripted-model/server.ts" 0 >"$work/server.log" 2>&1 &
  server=$!
  for _ in $(seq 50); do
    grep -q '^listening ' "$work/server.log" && break
    sleep 0.1
  done
  port=$(sed -n 's/^listening //p' "$work/server.log")
  if [[ -z $port ]]; then
    echo 'the scripted model did not start:' >&2
    cat "$work/server.log" >&2
    exit 1
  fi
  export MTG_SCRIPTED_MODEL_PORT=$port
  extensions+=(-e "$here/scripted-model/provider.ts")
  model=scripted/scripted
fi

echo "e2e: pi -p --model $model \"$PROMPT\""
# --no-approve: the extension is loaded once, explicitly, whatever the
# project's trust says. </dev/null: `pi -p` reads a stdin that is not a
# terminal as more prompt, and would wait for ever on one that never closes.
pi -p --no-session --no-approve "${extensions[@]}" --model "$model" "$PROMPT" </dev/null |
  tee "$work/answer.txt"

if [[ -n $server ]]; then
  echo '--- the scripted model, one line per reply'
  sed 1d "$work/server.log"
fi

built="$MTG_LAB_DECKS_ROOT/data/decks/built"
shopt -s nullglob
exports=("$built"/*.txt)
if [[ ${#exports[@]} -ne 1 ]]; then
  echo "FAIL: expected one exported .txt in $built, found ${#exports[@]}" >&2
  exit 1
fi
echo "--- ${exports[0]#"$MTG_LAB_DECKS_ROOT/"}"
cat "${exports[0]}"
node "$here/check-export.ts" "${exports[0]}"
