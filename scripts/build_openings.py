"""Build /data/openings/catalog.json from the lichess-org/chess-openings TSVs
(CC0) already fetched into scripts/data_cache/openings/{a,b,c,d,e}.tsv.

Each catalog entry: {eco, name, moves: [SAN...], positionKey}
positionKey matches explorer.js's positionKey(fen) = first 3 FEN fields
(piece placement, side to move, castling rights) of the FINAL position of
the line, so catalog.js.identify() can match transpositions by position,
not just move-order.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "scripts" / "data_cache" / "openings"
OUT = ROOT / "public" / "data" / "openings" / "catalog.json"

sys.path.insert(0, str(ROOT / ".venv" / "Lib" / "site-packages"))
import chess  # noqa: E402

MOVE_NUM_RE = re.compile(r"^\d+\.(\.\.)?$")


def pgn_to_sans(pgn):
    """Lichess tsv 'pgn' column: '1. e4 e5 2. Nf3 Nc6 3. Bb5' -> ['e4','e5','Nf3','Nc6','Bb5']"""
    tokens = pgn.strip().split()
    sans = []
    for tok in tokens:
        if MOVE_NUM_RE.match(tok):
            continue
        # strip any leading move-number glued to the move, e.g. "3.Bb5" (rare)
        tok = re.sub(r"^\d+\.(\.\.)?", "", tok)
        if tok:
            sans.append(tok)
    return sans


def position_key(board):
    fen = board.fen()
    parts = fen.split(" ")
    return " ".join(parts[0:3])


def main():
    entries = []
    seen_lines = set()
    for letter in "abcde":
        path = CACHE / f"{letter}.tsv"
        text = path.read_text(encoding="utf-8")
        lines = text.splitlines()
        header = lines[0].split("\t")
        assert header == ["eco", "name", "pgn"], header
        for line in lines[1:]:
            if not line.strip():
                continue
            eco, name, pgn = line.split("\t", 2)
            sans = pgn_to_sans(pgn)
            if not sans:
                continue
            key = (eco, name, tuple(sans))
            if key in seen_lines:
                continue
            seen_lines.add(key)
            board = chess.Board()
            ok = True
            for san in sans:
                try:
                    board.push_san(san)
                except Exception:
                    ok = False
                    break
            if not ok:
                continue
            entries.append(
                {
                    "eco": eco,
                    "name": name,
                    "moves": sans,
                    "positionKey": position_key(board),
                }
            )

    entries.sort(key=lambda e: (e["eco"], len(e["moves"]), e["name"]))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(entries, separators=(",", ":")), encoding="utf-8")
    print(f"catalog.json: {len(entries)} openings, {OUT.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
