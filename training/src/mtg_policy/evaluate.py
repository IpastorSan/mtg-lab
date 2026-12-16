"""Play a pilot against another over the ten Standard starters, every deck as the subject.

    uv run --project training evaluate --policy data/policies/greedy-v1.json \\
        --pilot policy --opponent random --games 20
    uv run --project training evaluate --policy data/policies/selfplay-v1.json \\
        --pilot policy --opponent policy --opponent-policy data/policies/greedy-v1.json

One `mtg-engine run-match --deck-b starters` per starter, each starter in turn as
`--deck-a`, so every ordered pair of the ten is played `--games` times with the
seats alternating; the ten runs go side by side. Prints the win rate of `--pilot`
over all of them (draws count as games not won) and the games per second the
engine reported; `--out` keeps the run directories, and `--game-files` writes
the replayable game files `pnpm arena verify` reads.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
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


@dataclass
class Result:
    """What `--pilot` came to over every starter pair."""

    wins: int = 0
    losses: int = 0
    draws: int = 0
    games: int = 0
    failed: int = 0
    seconds: float = 0.0

    @property
    def win_rate(self) -> float:
        return self.wins / self.games if self.games else 0.0

    def as_dict(self) -> dict:
        return {
            "wins": self.wins,
            "losses": self.losses,
            "draws": self.draws,
            "games": self.games,
            "failed": self.failed,
            "winRate": round(self.win_rate, 4),
        }


def evaluate(
    *,
    pilot: str,
    opponent: str,
    policy: Path | None,
    opponent_policy: Path | None = None,
    games: int,
    seed: str,
    out: Path,
    engine: Path = Path("target/release/mtg-engine"),
    cards: Path = Path("data/cards/compiled"),
    game_files: bool = False,
    threads_each: int = 2,
) -> Result:
    """Every starter as `--deck-a` against the ten, `games` per ordered pair."""

    def run(deck: Path) -> Path:
        command = [
            str(engine), "run-match",
            "--deck-a", str(deck), "--deck-b", "starters",
            "--pilot", pilot, "--opponent-pilot", opponent,
            "--games", str(games), "--seed", seed,
            "--cards", str(cards), "--allow-partial",
            "--threads", str(threads_each),
            "--out", str(out / deck.stem),
        ]  # fmt: skip
        if policy:
            command += ["--policy", str(policy)]
        if opponent_policy:
            command += ["--opponent-policy", str(opponent_policy)]
        if not game_files:
            command.append("--summary-only")
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL)
        return out / deck.stem

    decks = standard_starters()
    with ThreadPoolExecutor(max_workers=len(decks)) as pool:
        directories = list(pool.map(run, decks))
    result = Result()
    for directory in directories:
        for summary_path in sorted(directory.glob("*/summary.json")):
            summary = json.loads(summary_path.read_text())
            result.wins += summary["wins"]
            result.losses += summary["losses"]
            result.draws += summary["draws"]
            result.games += summary["games"]
            result.failed += summary["failed"]
            result.seconds += summary["seconds"]
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pilot", default="policy")
    parser.add_argument("--opponent", default="random")
    parser.add_argument("--policy", type=Path, help="weights, when either pilot is `policy`")
    parser.add_argument("--opponent-policy", type=Path, help="other weights for the opponent's seat")
    parser.add_argument("--games", type=int, default=20, help="games per ordered deck pair")
    parser.add_argument("--seed", default="evaluate")
    parser.add_argument("--engine", type=Path, default=Path("target/release/mtg-engine"))
    parser.add_argument("--cards", type=Path, default=Path("data/cards/compiled"))
    parser.add_argument("--out", type=Path, help="keep the run directories here")
    parser.add_argument("--game-files", action="store_true", help="also write game-<i>.json")
    args = parser.parse_args()

    out = args.out or Path(tempfile.mkdtemp(prefix="mtg-evaluate-"))
    started = time.time()
    result = evaluate(
        pilot=args.pilot,
        opponent=args.opponent,
        policy=args.policy,
        opponent_policy=args.opponent_policy,
        games=args.games,
        seed=args.seed,
        out=out,
        engine=args.engine,
        cards=args.cards,
        game_files=args.game_files,
    )
    print(
        f"{args.pilot} vs {args.opponent}: {result.wins}-{result.losses}-{result.draws} over {result.games} games "
        f"({result.failed} failed), win rate {result.win_rate:.1%} "
        f"({time.time() - started:.0f} s wall)"
    )
    print(f"runs in {out}")


if __name__ == "__main__":
    main()
