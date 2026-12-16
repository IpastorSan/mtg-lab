#!/usr/bin/env bash
# The deck builder end to end: one `pi -p` run asks for a mono-red aggro deck
# from the collection, simulated against two starters, and must leave behind an
# exported Arena file that holds sixty cards, validates and is mono-red, and the
# simulation's games, which must replay. No human input.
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
# Needs the pool with the collection imported (and tags, for deck_stats roles),
# and the engine simulate_deck plays its games on:
#   mise exec -- pnpm cards build --embed
#   mise exec -- pnpm cards import-collection <exporter.json>
#   mise exec -- pnpm cards tag
#   mise exec -- cargo build --release --bin mtg-engine
# Decks and simulations are written to a scratch MTG_LAB_DECKS_ROOT, never
# data/decks/.
set -euo pipefail

PROMPT='Build a mono-red aggro deck for Standard Bo1 from my collection, 60 cards, simulate 4 games against 2 starters, then export it as arena text'
# What the prompt asks simulate_deck for: 4 games against each of 2 starters.
SIMULATED_GAMES=8
# The name the stand-in exports its deck under.
SCRIPTED_EXPORT='mono-red-aggro.txt'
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

if [[ -z ${MTG_ENGINE_BIN:-} && ! -x target/release/mtg-engine && ! -x target/debug/mtg-engine ]]; then
  echo 'no mtg-engine: run "mise exec -- cargo build --release --bin mtg-engine" first' >&2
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
if [[ $model == scripted/scripted && ${exports[0]##*/} != "$SCRIPTED_EXPORT" ]]; then
  echo "FAIL: the stand-in names its deck, so the export should be $SCRIPTED_EXPORT" >&2
  exit 1
fi
node "$here/check-export.ts" "${exports[0]}"

simulations="$MTG_LAB_DECKS_ROOT/data/decks/simulations"
games=$(find "$simulations" -name 'game-*.json' 2>/dev/null | wc -l)
if [[ $games -ne $SIMULATED_GAMES ]]; then
  echo "FAIL: expected $SIMULATED_GAMES simulated games under $simulations, found $games" >&2
  exit 1
fi
# The stand-in echoes the tool's `Overall:` line; a real model paraphrases it
# ("**Overall**: 12.5%", "12.5% win rate"), so look for the result, not the line.
if ! grep -qiE 'overall|win rate' "$work/answer.txt"; then
  echo 'FAIL: the answer does not carry the simulation' >&2
  exit 1
fi
echo "--- $games simulated games, replayed"
node packages/arena/dist/cli.js verify "$simulations" --quiet
