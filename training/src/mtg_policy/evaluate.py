"""Play a pilot against another over the ten Standard starters, every deck as the subject.

    uv run --project training evaluate --policy data/policies/greedy-v1.json \\
        --pilot policy --opponent random --games 20

One `mtg-engine run-match --deck-b starters` per starter, each starter in turn as
`--deck-a`, so every ordered pair of the ten is played `--games` times with the
seats alternating. Prints the win rate of `--pilot` over all of them and the
games per second the engine reported; `--out` keeps the run directories, and
`--game-files` writes the replayable game files `pnpm arena verify` reads.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
import time
from pathlib import Path

STARTERS = Path("data/decks/starters")


def standard_starters() -> list[Path]:
    """The decks of the README table whose tier is `standard`, as the engine reads it."""
    table = (STARTERS / "README.md").read_text()
    names = [
        row.split("|")[1].strip()
        for row in table.splitlines()
        if row.startswith("|") and row.rstrip().endswith("| standard |")
    ]
    return [STARTERS / (re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") + ".json") for name in names]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pilot", default="policy")
    parser.add_argument("--opponent", default="random")
    parser.add_argument("--policy", type=Path, help="weights, when either pilot is `policy`")
    parser.add_argument("--games", type=int, default=20, help="games per ordered deck pair")
    parser.add_argument("--seed", default="evaluate")
    parser.add_argument("--engine", type=Path, default=Path("target/release/mtg-engine"))
    parser.add_argument("--cards", type=Path, default=Path("data/cards/compiled"))
    parser.add_argument("--out", type=Path, help="keep the run directories here")
    parser.add_argument("--game-files", action="store_true", help="also write game-<i>.json")
    args = parser.parse_args()

    out = args.out or Path(tempfile.mkdtemp(prefix="mtg-evaluate-"))
    wins = losses = draws = games = failed = 0
    seconds = 0.0
    started = time.time()
    for deck in standard_starters():
        command = [
            str(args.engine), "run-match",
            "--deck-a", str(deck), "--deck-b", "starters",
            "--pilot", args.pilot, "--opponent-pilot", args.opponent,
            "--games", str(args.games), "--seed", args.seed,
            "--cards", str(args.cards), "--allow-partial",
            "--out", str(out / deck.stem),
        ]  # fmt: skip
        if args.policy:
            command += ["--policy", str(args.policy)]
        if not args.game_files:
            command.append("--summary-only")
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL)
        for summary_path in sorted((out / deck.stem).glob("*/summary.json")):
            summary = json.loads(summary_path.read_text())
            wins += summary["wins"]
            losses += summary["losses"]
            draws += summary["draws"]
            games += summary["games"]
            failed += summary["failed"]
            seconds += summary["seconds"]
    print(
        f"{args.pilot} vs {args.opponent}: {wins}-{losses}-{draws} over {games} games "
        f"({failed} failed), win rate {wins / games:.1%}, "
        f"{games / seconds:.0f} games/s in the engine ({time.time() - started:.0f} s wall)"
    )
    print(f"runs in {out}")


if __name__ == "__main__":
    main()
