"""Read what `mtg-engine record` writes: `dataset.json` and `records.bin`.

The record layout is `engine/crates/arena/src/policy/record.rs`'s module table,
also in `docs/engine-design.md` § Policy pilot: a 12-byte header (u32 game,
u8 kind, u8 seat, i8 outcome, i8 life margin, u16 options, u16 chosen) followed by the
state vector and the option rows, all little-endian f32.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from pathlib import Path

import numpy as np

HEADER = struct.Struct("<IBBbbHH")


@dataclass
class Dataset:
    """Every record, flattened: one state per record, the options end to end."""

    meta: dict
    game: np.ndarray  # (N,) u32
    kind: np.ndarray  # (N,) u8
    seat: np.ndarray  # (N,) u8
    outcome: np.ndarray  # (N,) i8, 1 won, 0 drew, -1 lost
    life: np.ndarray  # (N,) i8, the seat's final life minus the other's (0 before MTG-49)
    chosen: np.ndarray  # (N,) i64, index within the record's options
    states: np.ndarray  # (N, STATE_DIM) f32
    options: np.ndarray  # (M, OPTION_DIM) f32
    offsets: np.ndarray  # (N + 1,) i64, record i's options are offsets[i]:offsets[i+1]

    def __len__(self) -> int:
        return len(self.game)

    @property
    def kinds(self) -> list[str]:
        """Question kind names by the `kind` byte, as the recorder wrote them."""
        return self.meta["kinds"]


def load(directory: Path) -> Dataset:
    meta = json.loads((directory / "dataset.json").read_text())
    state_dim, option_dim = meta["stateDim"], meta["optionDim"]
    raw = (directory / "records.bin").read_bytes()

    # One pass for the headers, so the arrays can be sized before copying.
    starts, fields = [], []
    at = 0
    while at < len(raw):
        header = HEADER.unpack_from(raw, at)
        _game, _kind, _seat, _outcome, _life, options_here, _chosen = header
        starts.append(at)
        fields.append(header)
        at += HEADER.size + 4 * (state_dim + options_here * option_dim)
    if at != len(raw):
        raise ValueError(f"records.bin does not end on a record boundary ({at} != {len(raw)})")
    game, kind, seat, outcome, life, counts, chosen = (np.array(column) for column in zip(*fields))

    count = len(starts)
    counts = counts.astype(np.int64)
    offsets = np.zeros(count + 1, dtype=np.int64)
    np.cumsum(counts, out=offsets[1:])
    states = np.empty((count, state_dim), dtype=np.float32)
    options = np.empty((offsets[-1], option_dim), dtype=np.float32)
    # The header is twelve bytes, so every float in the file is 4-aligned and
    # one view of the whole buffer serves every record.
    floats = np.frombuffer(raw, dtype="<f4")
    for index, (start, n) in enumerate(zip(starts, counts)):
        body = (start + HEADER.size) // 4
        states[index] = floats[body : body + state_dim]
        rows = floats[body + state_dim : body + state_dim + n * option_dim]
        options[offsets[index] : offsets[index + 1]] = rows.reshape(n, option_dim)

    return Dataset(
        meta=meta,
        game=game.astype(np.uint32),
        kind=kind.astype(np.uint8),
        seat=seat.astype(np.uint8),
        outcome=outcome.astype(np.int8),
        life=life.astype(np.int8),
        chosen=chosen.astype(np.int64),
        states=states,
        options=options,
        offsets=offsets,
    )
