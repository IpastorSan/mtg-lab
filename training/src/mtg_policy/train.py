"""Train the native policy pilot by imitation, and export weights Rust can run.

    uv run --project training train --data data/policies/datasets/greedy-v1 \\
        --out data/policies/greedy-v1.json

The network is the one `engine/crates/arena/src/policy/net.rs` runs: a state
tower (Linear + ReLU per layer) whose output is concatenated to each option row
and fed through an option tower (Linear + ReLU, then a last Linear to one
score). The loss is cross-entropy over each record's options against the one
the teacher took; agreement is how often the argmax is that option, on games
held out whole (every tenth game index), so no position of a held-out game was
seen in training.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

from mtg_policy.dataset import Dataset, load

FORMAT = "mtg-lab-policy"


class Scorer(nn.Module):
    def __init__(self, state_dim: int, option_dim: int, state_hidden: list[int], option_hidden: list[int]):
        super().__init__()
        layers: list[nn.Module] = []
        width = state_dim
        for size in state_hidden:
            layers += [nn.Linear(width, size), nn.ReLU()]
            width = size
        self.state = nn.Sequential(*layers)
        layers = []
        width += option_dim
        for size in option_hidden:
            layers += [nn.Linear(width, size), nn.ReLU()]
            width = size
        layers.append(nn.Linear(width, 1))
        self.option = nn.Sequential(*layers)

    def forward(self, states: torch.Tensor, options: torch.Tensor, segment: torch.Tensor) -> torch.Tensor:
        """One score per option row; `segment[j]` is the record option `j` belongs to."""
        context = self.state(states)[segment]
        return self.option(torch.cat([context, options], dim=1)).squeeze(1)


def segment_max(scores: torch.Tensor, segment: torch.Tensor, count: int) -> torch.Tensor:
    """The best score of each record's own options."""
    top = torch.full((count,), -torch.inf, device=scores.device)
    return top.scatter_reduce(0, segment, scores, reduce="amax", include_self=True)


def segment_log_softmax(scores: torch.Tensor, segment: torch.Tensor, count: int) -> torch.Tensor:
    """log_softmax over each record's own options, records laid end to end."""
    top = segment_max(scores, segment, count)
    shifted = scores - top[segment]
    total = torch.zeros(count, device=scores.device).index_add_(0, segment, shifted.exp())
    return shifted - total.log()[segment]


def rows_of(offsets: np.ndarray, records: np.ndarray) -> np.ndarray:
    """The option-row indices of these records, end to end, without a Python loop."""
    starts = offsets[records]
    counts = offsets[records + 1] - starts
    within = np.arange(counts.sum()) - np.repeat(np.cumsum(counts) - counts, counts)
    return np.repeat(starts, counts) + within


def batch(data: dict, records: np.ndarray, device: torch.device):
    """The tensors for a set of record indices: states, options, segments, labels, and the
    option rows' indices into `data["options"]`."""
    offsets = data["offsets"]
    rows = torch.from_numpy(rows_of(offsets, records)).to(device)
    counts = offsets[records + 1] - offsets[records]
    segment = np.repeat(np.arange(len(records)), counts)
    chosen_row = np.concatenate([[0], np.cumsum(counts)[:-1]]) + data["chosen"][records]
    return (
        data["states"][torch.from_numpy(records).to(device)],
        data["options"][rows],
        torch.from_numpy(segment).to(device),
        torch.from_numpy(chosen_row).to(device),
        rows,
    )


def normalised(states: np.ndarray, options: np.ndarray, norms: dict, device: torch.device) -> dict:
    """States and option rows as the network reads them, `(x - mean) / std`, on the device."""
    return {
        "states": torch.from_numpy((states - norms["stateMean"]) / norms["stateStd"]).to(device),
        "options": torch.from_numpy((options - norms["optionMean"]) / norms["optionStd"]).to(device),
    }


def evaluate(
    model: Scorer, data: dict, records: np.ndarray, kinds: np.ndarray, names: list[str], device: torch.device
) -> dict:
    """Held-out loss and agreement, overall and per question kind.

    `agreement` is the argmax being the teacher's option. `sameAnswer` also
    counts an argmax whose row is identical to the teacher's — two copies of a
    land in hand, two identical tokens to target — which no feature can tell
    apart and which the teacher split by object id alone.
    """
    model.eval()
    hits = np.zeros(len(records), dtype=bool)
    same = np.zeros(len(records), dtype=bool)
    loss = 0.0
    with torch.no_grad():
        for start in range(0, len(records), 8192):
            part = records[start : start + 8192]
            states, options, segment, chosen, _ = batch(data, part, device)
            scores = model(states, options, segment)
            logp = segment_log_softmax(scores, segment, len(part))
            loss += -logp[chosen].sum().item()
            top = segment_max(scores, segment, len(part))
            # Ties go to the first option, as `argmax` does in Rust.
            first_best = torch.full((len(part),), torch.iinfo(torch.long).max, device=device)
            index = torch.arange(len(segment), device=device)
            best_rows = torch.where(scores >= top[segment], index, torch.iinfo(torch.long).max)
            first_best = first_best.scatter_reduce(0, segment, best_rows, reduce="amin")
            hits[start : start + len(part)] = (first_best == chosen).cpu().numpy()
            identical = (options[first_best] == options[chosen]).all(dim=1)
            same[start : start + len(part)] = identical.cpu().numpy()
    model.train()
    result = {
        "records": int(len(records)),
        "loss": loss / max(len(records), 1),
        "agreement": float(hits.mean()),
        "sameAnswer": float(same.mean()),
    }
    result["byKind"] = {
        names[k]: {
            "records": int((kinds == k).sum()),
            "agreement": float(hits[kinds == k].mean()),
            "sameAnswer": float(same[kinds == k].mean()),
        }
        for k in np.unique(kinds)
    }
    return result


def export(model: Scorer, norms: dict, meta: dict, training: dict) -> dict:
    """The JSON `Network::from_json` reads, with how it was made alongside."""

    def layers(seq: nn.Sequential) -> list[dict]:
        return [
            {
                "weight": [[float(f"{w:.6g}") for w in row] for row in m.weight.detach().cpu().tolist()],
                "bias": [float(f"{b:.6g}") for b in m.bias.detach().cpu().tolist()],
            }
            for m in seq
            if isinstance(m, nn.Linear)
        ]

    rounded = {k: [float(f"{v:.6g}") for v in values.tolist()] for k, values in norms.items()}
    return {
        "format": FORMAT,
        "featureVersion": meta["featureVersion"],
        "stateDim": meta["stateDim"],
        "optionDim": meta["optionDim"],
        **rounded,
        "stateLayers": layers(model.state),
        "optionLayers": layers(model.option),
        "training": training,
    }


def write_weights(weights: dict, path: Path) -> None:
    """A weights file as `Network::from_json` reads it: compact JSON, one line."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(weights, separators=(",", ":")) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data", type=Path, required=True, help="a directory `mtg-engine record` wrote")
    parser.add_argument("--out", type=Path, required=True, help="the weights JSON to write")
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--batch", type=int, default=2048, help="records per step")
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--state-hidden", type=int, nargs="+", default=[128, 64])
    parser.add_argument("--option-hidden", type=int, nargs="+", default=[96, 48])
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
    device = torch.device(args.device)
    started = time.time()
    dataset: Dataset = load(args.data)
    print(f"{len(dataset)} records, {len(dataset.options)} option rows from {args.data}")

    held_out = dataset.game % 10 == 0
    train_records = np.flatnonzero(~held_out)
    test_records = np.flatnonzero(held_out)
    train_rows = rows_of(dataset.offsets, train_records)
    norms = {
        "stateMean": dataset.states[train_records].mean(axis=0),
        "stateStd": dataset.states[train_records].std(axis=0),
        "optionMean": dataset.options[train_rows].mean(axis=0),
        "optionStd": dataset.options[train_rows].std(axis=0),
    }
    # A feature that never moves is divided by one, not by zero.
    for key in ("stateStd", "optionStd"):
        norms[key] = np.where(norms[key] < 1e-6, 1.0, norms[key]).astype(np.float32)

    data = {
        **normalised(dataset.states, dataset.options, norms, device),
        "offsets": dataset.offsets,
        "chosen": dataset.chosen,
    }
    model = Scorer(dataset.meta["stateDim"], dataset.meta["optionDim"], args.state_hidden, args.option_hidden).to(device)
    parameters = sum(p.numel() for p in model.parameters())
    print(f"{parameters} parameters; {len(train_records)} train / {len(test_records)} held-out records")
    optimiser = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    steps = args.epochs * ((len(train_records) + args.batch - 1) // args.batch)
    schedule = torch.optim.lr_scheduler.OneCycleLR(optimiser, max_lr=args.lr, total_steps=steps)

    for epoch in range(args.epochs):
        order = rng.permutation(train_records)
        total = 0.0
        for start in range(0, len(order), args.batch):
            part = order[start : start + args.batch]
            states, options, segment, chosen, _ = batch(data, part, device)
            logp = segment_log_softmax(model(states, options, segment), segment, len(part))
            loss = -logp[chosen].mean()
            optimiser.zero_grad()
            loss.backward()
            optimiser.step()
            schedule.step()
            total += loss.item() * len(part)
        held = evaluate(model, data, test_records, dataset.kind[test_records], dataset.kinds, device)
        print(
            f"epoch {epoch + 1:2d}  train loss {total / len(order):.4f}  "
            f"held-out loss {held['loss']:.4f}  agreement {held['agreement']:.4f}  "
            f"same answer {held['sameAnswer']:.4f}"
        )

    held = evaluate(model, data, test_records, dataset.kind[test_records], dataset.kinds, device)
    trained = evaluate(model, data, train_records, dataset.kind[train_records], dataset.kinds, device)
    for kind, it in held["byKind"].items():
        print(
            f"  {kind:9s} {it['agreement']:.4f} (same answer {it['sameAnswer']:.4f}) "
            f"over {it['records']} held-out records"
        )
    meta = dataset.meta
    training = {
        "dataset": str(args.data),
        "teacher": meta.get("teacher"),
        "cardsHash": meta.get("cardsHash"),
        "record": (
            f"mtg-engine record --cards data/cards/compiled --pilot {meta['teacher']} "
            + (f"--opponent-pilot {meta['opponent']} " if meta.get("opponent") else "")
            + f"--games {meta['games'] + meta['failed']} --seed {meta['seed']} --out {args.data}"
        ),
        "command": "uv run --project training train " + " ".join(
            f"--{k.replace('_', '-')} {' '.join(map(str, v)) if isinstance(v, list) else v}"
            for k, v in vars(args).items()
            if k != "device"
        ),
        "parameters": parameters,
        "heldOut": held,
        "train": {"records": trained["records"], "agreement": trained["agreement"]},
        "seconds": round(time.time() - started, 1),
    }
    write_weights(export(model, norms, dataset.meta, training), args.out)
    print(f"held-out agreement {held['agreement']:.4f}; written to {args.out} ({args.out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
