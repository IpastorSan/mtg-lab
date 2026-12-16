"""Improve a policy by playing it: self-play policy gradient over the native runner.

    uv run --project training selfplay --init data/policies/greedy-v1.json \\
        --hours 1.5 --bench data/benchmarks/2026-12-16-selfplay

A generation is record → train → evaluate:

1. `mtg-engine selfplay` plays the current weights, sampling at `--temperature`,
   in three slots: against itself (both seats recorded), against greedy, and
   against a league opponent drawn from the past checkpoints and `--init`. Every
   record carries its seat's outcome and final life margin.
2. PPO over the sampled decisions. The return is the outcome (±1, a draw 0)
   plus `--shaping` × the life margin over 20, clamped to ±1; advantages are
   GAE(λ) along each seat's decisions in a game, against a value network that
   lives only here (it reads the state and which slot the game was in). A KL
   term against the generation that played, and an entropy bonus, keep the
   policy from collapsing onto one line.
3. The new weights play greedy and `--init` at temperature zero on held-out
   seeds (`--eval-seed`, never a training seed), `--eval-games` per ordered
   pair of the ten starters.

Checkpoints go to `--checkpoints/gen-<n>.json` (gitignored); the curve to
`<bench>/curve.jsonl`. At the end the best generation (the higher of its two
held-out win rates' minimum) is played again on fresh seeds (`--final-seed`)
and, with its recipe inside, copied to `--promote`.
"""

from __future__ import annotations

import argparse
import json
import random
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

from mtg_policy.dataset import load
from mtg_policy.evaluate import evaluate
from mtg_policy.train import FORMAT, Scorer, export, rows_of, segment_log_softmax

ENGINE = Path("target/release/mtg-engine")
CARDS = Path("data/cards/compiled")
SLOTS = ("mirror", "greedy", "league")


def load_weights(path: Path, device: torch.device) -> tuple[Scorer, dict[str, np.ndarray], dict]:
    """A weights file as a trainable `Scorer`, its input norms and its `training` block."""
    weights = json.loads(path.read_text())
    if weights["format"] != FORMAT:
        raise ValueError(f"{path} is not a policy weights file")
    state_hidden = [len(layer["bias"]) for layer in weights["stateLayers"]]
    option_hidden = [len(layer["bias"]) for layer in weights["optionLayers"][:-1]]
    model = Scorer(weights["stateDim"], weights["optionDim"], state_hidden, option_hidden)
    linears = [m for m in [*model.state, *model.option] if isinstance(m, nn.Linear)]
    with torch.no_grad():
        for module, layer in zip(linears, weights["stateLayers"] + weights["optionLayers"], strict=True):
            module.weight.copy_(torch.tensor(layer["weight"]))
            module.bias.copy_(torch.tensor(layer["bias"]))
    norms = {
        key: np.array(weights[key], dtype=np.float32) for key in ("stateMean", "stateStd", "optionMean", "optionStd")
    }
    meta = {key: weights[key] for key in ("featureVersion", "stateDim", "optionDim")}
    return model.to(device), norms, {"meta": meta, "training": weights.get("training", {})}


class Value(nn.Module):
    """How good a state is for the seat asked, given which slot the game is in."""

    def __init__(self, state_dim: int):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(state_dim + len(SLOTS), 128), nn.ReLU(), nn.Linear(128, 64), nn.ReLU(), nn.Linear(64, 1)
        )

    def forward(self, states: torch.Tensor, slots: torch.Tensor) -> torch.Tensor:
        onehot = nn.functional.one_hot(slots, len(SLOTS)).float()
        return self.net(torch.cat([states, onehot], dim=1)).squeeze(1)


def play(policy: Path, slot: str, opponent: Path | None, games: int, seed: str, temperature: float, out: Path) -> None:
    command = [
        str(ENGINE), "selfplay", "--cards", str(CARDS), "--policy", str(policy),
        "--temperature", str(temperature), "--games", str(games), "--seed", seed, "--out", str(out),
    ]  # fmt: skip
    if slot == "greedy":
        command += ["--opponent-pilot", "greedy"]
    elif slot == "league" and opponent is not None:
        command += ["--opponent-policy", str(opponent)]
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL)


def gather(directories: list[tuple[int, Path]], norms: dict[str, np.ndarray], device: torch.device) -> dict:
    """Every record of a generation's datasets, normalised and on the device."""
    parts = [(slot, load(directory)) for slot, directory in directories]
    offsets, base = [np.zeros(1, dtype=np.int64)], 0
    for _, it in parts:
        offsets.append(it.offsets[1:] + base)
        base += it.offsets[-1]
    # A seat in a game of one dataset is a trajectory: (dataset, game, seat).
    trajectory = np.concatenate(
        [(np.uint64(i) << np.uint64(40)) | (it.game.astype(np.uint64) << np.uint64(1)) | it.seat for i, (_, it) in enumerate(parts)]
    )
    states = np.concatenate([it.states for _, it in parts])
    options = np.concatenate([it.options for _, it in parts])
    return {
        "states": torch.from_numpy((states - norms["stateMean"]) / norms["stateStd"]).to(device),
        "options": torch.from_numpy((options - norms["optionMean"]) / norms["optionStd"]).to(device),
        "offsets": np.concatenate(offsets),
        "chosen": np.concatenate([it.chosen for _, it in parts]),
        "slot": np.concatenate([np.full(len(it), slot, dtype=np.int64) for slot, it in parts]),
        "outcome": np.concatenate([it.outcome for _, it in parts]).astype(np.float32),
        "life": np.concatenate([it.life for _, it in parts]).astype(np.float32),
        "trajectory": trajectory,
        "kind": np.concatenate([it.kind for _, it in parts]),
    }


def batch(data: dict, records: np.ndarray, device: torch.device):
    """States, options, the option rows' indices and segments, and each record's chosen row."""
    offsets = data["offsets"]
    rows = rows_of(offsets, records)
    counts = offsets[records + 1] - offsets[records]
    segment = np.repeat(np.arange(len(records)), counts)
    chosen_row = np.concatenate([[0], np.cumsum(counts)[:-1]]) + data["chosen"][records]
    rows_t = torch.from_numpy(rows).to(device)
    return (
        data["states"][torch.from_numpy(records).to(device)],
        data["options"][rows_t],
        rows_t,
        torch.from_numpy(segment).to(device),
        torch.from_numpy(chosen_row).to(device),
    )


def all_log_probs(model: Scorer, data: dict, temperature: float, device: torch.device) -> torch.Tensor:
    """log π(row) for every option row, at the temperature the games were sampled at."""
    out = torch.empty(len(data["options"]), device=device)
    count = len(data["offsets"]) - 1
    with torch.no_grad():
        for start in range(0, count, 16384):
            records = np.arange(start, min(start + 16384, count))
            states, options, rows, segment, _ = batch(data, records, device)
            out[rows] = segment_log_softmax(model(states, options, segment) / temperature, segment, len(records))
    return out


def values_of(value: Value, data: dict, device: torch.device) -> np.ndarray:
    with torch.no_grad():
        slots = torch.from_numpy(data["slot"]).to(device)
        return np.concatenate(
            [
                value(data["states"][start : start + 65536], slots[start : start + 65536]).cpu().numpy()
                for start in range(0, len(data["slot"]), 65536)
            ]
        )


def advantages(data: dict, values: np.ndarray, shaping: float, lam: float) -> tuple[np.ndarray, np.ndarray]:
    """GAE(λ) with γ = 1 along each trajectory, the return paid at its last decision."""
    reward = data["outcome"] + shaping * np.clip(data["life"] / 20.0, -1.0, 1.0)
    # A stable sort keeps each trajectory's decisions in the order they were made.
    order = np.argsort(data["trajectory"], kind="stable")
    key = data["trajectory"][order].tolist()
    value = values[order].tolist()
    paid = reward[order].tolist()
    advantage = [0.0] * len(order)
    running = 0.0
    for i in range(len(order) - 1, -1, -1):
        last = i == len(order) - 1 or key[i + 1] != key[i]
        if last:
            delta, running = paid[i] - value[i], 0.0
        else:
            delta = value[i + 1] - value[i]
        running = delta + lam * running
        advantage[i] = running
    out = np.empty(len(order), dtype=np.float32)
    out[order] = advantage
    return out, out + values


def fit_value(value: Value, optimiser, data: dict, targets: np.ndarray, epochs: int, batch_size: int, device, rng) -> float:
    targets_t = torch.from_numpy(targets.astype(np.float32)).to(device)
    slots = torch.from_numpy(data["slot"]).to(device)
    total = 0.0
    for _ in range(epochs):
        order = torch.from_numpy(rng.permutation(len(targets))).to(device)
        total = 0.0
        for start in range(0, len(order), batch_size):
            part = order[start : start + batch_size]
            loss = ((value(data["states"][part], slots[part]) - targets_t[part]) ** 2).mean()
            optimiser.zero_grad()
            loss.backward()
            optimiser.step()
            total += loss.item() * len(part)
    return total / len(targets)


def ppo(model: Scorer, optimiser, value: Value, value_optimiser, data: dict, args, device, rng) -> dict:
    """One generation's update; returns what it did, for the curve."""
    count = len(data["offsets"]) - 1
    old = all_log_probs(model, data, args.temperature, device)
    values = values_of(value, data, device)
    adv, targets = advantages(data, values, args.shaping, args.gae_lambda)
    normalised = (adv - adv.mean()) / (adv.std() + 1e-8)
    adv_t = torch.from_numpy(normalised).to(device)
    targets_t = torch.from_numpy(targets.astype(np.float32)).to(device)
    slots = torch.from_numpy(data["slot"]).to(device)
    stats = {"pg": 0.0, "kl": 0.0, "entropy": 0.0, "clipped": 0.0, "valueLoss": 0.0, "steps": 0}
    for _ in range(args.epochs):
        order = rng.permutation(count)
        for start in range(0, count, args.batch):
            records = order[start : start + args.batch]
            states, options, rows, segment, chosen = batch(data, records, device)
            records_t = torch.from_numpy(records).to(device)
            logp = segment_log_softmax(model(states, options, segment) / args.temperature, segment, len(records))
            old_rows = old[rows]
            ratio = (logp[chosen] - old_rows[chosen]).exp()
            a = adv_t[records_t]
            pg = -torch.min(ratio * a, ratio.clamp(1 - args.clip, 1 + args.clip) * a).mean()
            per_record = torch.zeros(len(records), device=device)
            kl = per_record.index_add(0, segment, old_rows.exp() * (old_rows - logp)).mean()
            entropy = per_record.index_add(0, segment, -logp.exp() * logp).mean()
            loss = pg + args.kl * kl - args.entropy * entropy
            optimiser.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimiser.step()

            value_loss = ((value(states, slots[records_t]) - targets_t[records_t]) ** 2).mean()
            value_optimiser.zero_grad()
            value_loss.backward()
            value_optimiser.step()

            stats["pg"] += pg.item()
            stats["kl"] += kl.item()
            stats["entropy"] += entropy.item()
            stats["clipped"] += ((ratio - 1).abs() > args.clip).float().mean().item()
            stats["valueLoss"] += value_loss.item()
            stats["steps"] += 1
    steps = max(stats.pop("steps"), 1)
    out = {key: round(total / steps, 5) for key, total in stats.items()}
    out["records"] = int(count)
    out["meanReturn"] = round(float((data["outcome"]).mean()), 4)
    return out


def write_weights(model: Scorer, norms: dict, meta: dict, training: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(export(model, norms, meta, training), separators=(",", ":")) + "\n")


def held_out(policy: Path, init: Path, games: int, seed: str, scratch: Path) -> dict:
    """Temperature zero against greedy and against `init`, on seeds no game was trained on."""
    shutil.rmtree(scratch, ignore_errors=True)
    greedy = evaluate(pilot="policy", opponent="greedy", policy=policy, games=games, seed=seed, out=scratch / "greedy")
    imitation = evaluate(
        pilot="policy", opponent="policy", policy=policy, opponent_policy=init, games=games, seed=seed, out=scratch / "init"
    )
    shutil.rmtree(scratch, ignore_errors=True)
    return {"greedy": greedy.as_dict(), "init": imitation.as_dict()}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--init", type=Path, default=Path("data/policies/greedy-v1.json"))
    parser.add_argument("--bench", type=Path, required=True, help="where curve.jsonl and final.json go")
    parser.add_argument("--checkpoints", type=Path, default=Path("data/policies/selfplay"))
    parser.add_argument("--datasets", type=Path, default=Path("data/policies/datasets/selfplay"))
    parser.add_argument("--promote", type=Path, default=Path("data/policies/selfplay-v1.json"))
    parser.add_argument("--generations", type=int, default=1000, help="at most this many")
    parser.add_argument("--hours", type=float, default=1.5, help="stop starting generations after this")
    parser.add_argument("--games", type=int, nargs=3, default=[4000, 3000, 3000], metavar=("MIRROR", "GREEDY", "LEAGUE"))
    parser.add_argument("--temperature", type=float, default=1.0)
    parser.add_argument("--soften", type=float, default=1.0, help="divide the init's scores by this first")
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--value-lr", type=float, default=1e-3)
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--batch", type=int, default=4096, help="records per step")
    parser.add_argument("--clip", type=float, default=0.2)
    parser.add_argument("--kl", type=float, default=0.1, help="KL(previous generation ‖ new) weight")
    parser.add_argument("--entropy", type=float, default=0.003)
    parser.add_argument("--shaping", type=float, default=0.1, help="weight of the life margin in the return")
    parser.add_argument("--gae-lambda", type=float, default=0.95)
    parser.add_argument("--eval-games", type=int, default=20, help="games per ordered starter pair")
    parser.add_argument("--eval-seed", default="heldout-eval")
    parser.add_argument("--final-games", type=int, default=40)
    parser.add_argument("--final-seed", default="heldout-final")
    parser.add_argument("--resume", action="store_true", help="carry on from --bench's curve and its checkpoints")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()

    curve_path = args.bench / "curve.jsonl"
    value_path = args.checkpoints / "value.pt"
    # Resuming reads the run back from what it wrote: the curve and the last
    # generation's weights; the value network too, when it was saved.
    curve = [json.loads(line) for line in curve_path.read_text().splitlines()] if args.resume else []
    first = curve[-1]["generation"] + 1 if curve else 1
    torch.manual_seed(args.seed + first)
    rng = np.random.default_rng(args.seed + first)
    league_rng = random.Random(args.seed + first)
    device = torch.device(args.device)
    current = args.checkpoints / f"gen-{first - 1}.json"
    model, norms, init_info = load_weights(current if curve else args.init, device)
    meta = init_info["meta"]
    if not curve:
        with torch.no_grad():
            # Imitation leaves the scores so far apart that sampling never
            # leaves the argmax (attacks and mulligans have no entropy even at
            # a temperature of 3); shrinking the last layer keeps every argmax
            # and gives the sampled games somewhere to explore.
            model.option[-1].weight /= args.soften
            model.option[-1].bias /= args.soften
    optimiser = torch.optim.Adam(model.parameters(), lr=args.lr)
    value = Value(meta["stateDim"]).to(device)
    value_optimiser = torch.optim.Adam(value.parameters(), lr=args.value_lr)
    command = "uv run --project training selfplay " + " ".join(sys.argv[1:])

    args.bench.mkdir(parents=True, exist_ok=True)
    scratch = args.datasets / "eval"
    warm_value = True
    if curve:
        if value_path.exists():
            value.load_state_dict(torch.load(value_path))
            warm_value = False
        played = curve[-1]["trainingGames"]
        league = [args.init] + [args.checkpoints / f"gen-{it['generation']}.json" for it in curve[1:]]
        previous = json.loads(current.read_text())["training"].get("command", "")
        command = f"{previous}; resumed at generation {first}: {command}"
        started = time.time() - curve[-1]["seconds"]
    else:
        started = time.time()
        league = [args.init]
        write_weights(model, norms, meta, {"init": str(args.init), "generation": 0}, current)
        zero = held_out(current, args.init, args.eval_games, args.eval_seed, scratch)
        curve = [{"generation": 0, "trainingGames": 0, "seconds": round(time.time() - started), "heldOut": zero}]
        curve_path.write_text(json.dumps(curve[0]) + "\n")
        print(f"gen 0: {zero['greedy']['winRate']:.3f} vs greedy, {zero['init']['winRate']:.3f} vs init", flush=True)
        played = 0
    budget_end = time.time() + args.hours * 3600

    for generation in range(first, args.generations + 1):
        if time.time() > budget_end:
            break
        tick = time.time()
        directory = args.datasets / f"gen-{generation}"
        shutil.rmtree(args.datasets, ignore_errors=True)
        opponent = league_rng.choice(league)
        dirs = []
        for slot, (name, games) in enumerate(zip(SLOTS, args.games, strict=True)):
            if games > 0:
                out = directory / name
                play(current, name, opponent, games, f"selfplay-g{generation}-{name}", args.temperature, out)
                dirs.append((slot, out))
                played += games
        sampled = {
            name: json.loads((directory / name / "dataset.json").read_text())
            for name, games in zip(SLOTS, args.games, strict=True)
            if games > 0
        }
        record_seconds = time.time() - tick
        data = gather(dirs, norms, device)
        if warm_value:
            # A fresh value network is noise; fit it to the plain returns first.
            reward = data["outcome"] + args.shaping * np.clip(data["life"] / 20.0, -1.0, 1.0)
            fit_value(value, value_optimiser, data, reward, 2, args.batch, device, rng)
            warm_value = False
        stats = ppo(model, optimiser, value, value_optimiser, data, args, device, rng)
        del data
        torch.cuda.empty_cache()
        torch.save(value.state_dict(), value_path)

        current = args.checkpoints / f"gen-{generation}.json"
        training = {
            "init": str(args.init),
            "generation": generation,
            "command": command,
            "trainingGames": played,
        }
        write_weights(model, norms, meta, training, current)
        result = held_out(current, args.init, args.eval_games, args.eval_seed, scratch)
        league.append(current)
        entry = {
            "generation": generation,
            "trainingGames": played,
            "seconds": round(time.time() - started),
            "recordSeconds": round(record_seconds),
            "leagueOpponent": str(opponent),
            "sampledWinRate": {
                name: round(it["teacherWins"] / max(it["games"], 1), 4) for name, it in sampled.items()
            },
            "update": stats,
            "heldOut": result,
        }
        curve.append(entry)
        with curve_path.open("a") as file:
            file.write(json.dumps(entry) + "\n")
        print(
            f"gen {generation}: {result['greedy']['winRate']:.3f} vs greedy, {result['init']['winRate']:.3f} vs init; "
            f"sampled {entry['sampledWinRate']}; kl {stats['kl']:.4f} entropy {stats['entropy']:.3f} "
            f"value {stats['valueLoss']:.3f}; {time.time() - tick:.0f} s",
            flush=True,
        )
    shutil.rmtree(args.datasets, ignore_errors=True)
    promote(curve, args, command, started)


def promote(curve: list[dict], args, command: str, started: float) -> None:
    """Play the best generation on fresh seeds and copy it, recipe inside, to `--promote`."""
    best = max(curve[1:] or curve, key=lambda it: min(it["heldOut"]["greedy"]["winRate"], it["heldOut"]["init"]["winRate"]))
    generation = best["generation"]
    weights = args.checkpoints / f"gen-{generation}.json"
    final = held_out(weights, args.init, args.final_games, args.final_seed, args.datasets / "final")
    summary = {
        "generation": generation,
        "selectedOn": {"seed": args.eval_seed, "gamesPerPair": args.eval_games, **best["heldOut"]},
        "final": {"seed": args.final_seed, "gamesPerPair": args.final_games, **final},
        "trainingGames": best["trainingGames"],
        "seconds": round(time.time() - started),
    }
    (args.bench / "final.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(
        f"best gen {generation}: final {final['greedy']['winRate']:.3f} vs greedy, "
        f"{final['init']['winRate']:.3f} vs init over {final['greedy']['games']} games each",
        flush=True,
    )
    content = json.loads(weights.read_text())
    content["training"] = {
        "init": str(args.init),
        "method": "PPO self-play: mirror, greedy and a league of past checkpoints; GAE(λ) on win/loss "
        "plus life-margin shaping; KL to the previous generation and an entropy bonus",
        "command": command,
        "selfplay": f"mtg-engine selfplay --cards {CARDS} --policy gen-<n-1>.json --temperature {args.temperature} "
        "--games <n> --seed selfplay-g<n>-<slot> [--opponent-pilot greedy | --opponent-policy <league>]",
        "generation": generation,
        "trainingGames": best["trainingGames"],
        "heldOut": summary["final"],
        "selectedOn": summary["selectedOn"],
    }
    args.promote.write_text(json.dumps(content, separators=(",", ":")) + "\n")
    print(f"written to {args.promote} ({args.promote.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
