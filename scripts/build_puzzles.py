"""Build public/data/puzzles/** from the lichess puzzle database (CC0).

Source: scripts/data_cache/lichess_db_puzzle.csv.zst
Columns: PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,
         GameUrl,OpeningTags,DailyDate

Produces (compact array rows `[id, fen, moves, rating, themes, opening, popularity]`):
  /data/puzzles/manifest.json
  /data/puzzles/rated/r{band}.json          band in 400,500,...,3000
  /data/puzzles/themes/{theme}/r{band}.json
  /data/puzzles/openings/{slug}.json        top ~40 opening families
  /data/puzzles/daily.json                  3650 rows, deterministic order
"""
import csv
import io
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "scripts" / "data_cache" / "lichess_db_puzzle.csv.zst"
OUT = ROOT / "public" / "data" / "puzzles"

sys.path.insert(0, str(ROOT / ".venv" / "Lib" / "site-packages"))
import zstandard as zstd  # noqa: E402

BANDS = list(range(400, 3001, 100))  # 400..3000 inclusive, 27 bands
# ---------------------------------------------------------------- settings
THEME_BAND_CAP = 120
RARE_THEME_CAP = 500
RATED_BAND_CAP = 5000
OPENING_CAP = 1500
OPENING_TOP_N = 40
DAILY_COUNT = 3650
DAILY_MIN_RATING, DAILY_MAX_RATING = 1100, 2300

STRICT = dict(rd=100, pop=70, plays=50)
RELAXED = dict(rd=200, pop=40, plays=10)

RARE_THEMES = {
    "anastasiaMate", "arabianMate", "backRankMate", "bodenMate",
    "doubleBishopMate", "dovetailMate", "hookMate", "killBoxMate",
    "smotheredMate", "vukovicMate", "operaMate", "mateIn4", "mateIn5",
    "underPromotion", "attackingF2F7", "doubleCheck",
}

THEME_INFO = {
    "advancedPawn": ("Advanced Pawn", "A pawn deep in enemy territory, close to promoting."),
    "advantage": ("Advantage", "A move that seizes a decisive (≥ +2) advantage."),
    "anastasiaMate": ("Anastasia's Mate", "A knight and rook/queen trap the king against the board edge."),
    "arabianMate": ("Arabian Mate", "A knight and rook corner the king against a board edge."),
    "attackingF2F7": ("Attacking f2/f7", "An attack targeting the weak f2 or f7 square."),
    "attraction": ("Attraction", "A sacrifice or exchange that drags a piece to a bad square."),
    "backRankMate": ("Back-Rank Mate", "Checkmate delivered along the opponent's back rank."),
    "bishopEndgame": ("Bishop Endgame", "An endgame with only bishops and pawns remaining."),
    "bodenMate": ("Boden's Mate", "Two crossing bishops deliver checkmate around the king."),
    "capturingDefender": ("Capturing the Defender", "Removing the piece that defends a key square or piece."),
    "castling": ("Castling", "A puzzle built around castling, often to escape danger or activate a rook."),
    "clearance": ("Clearance", "A move that vacates a square or line for another piece."),
    "crushing": ("Crushing", "A move that wins the game outright with a huge material or mating advantage."),
    "defensiveMove": ("Defensive Move", "The only move that holds off the opponent's threat."),
    "deflection": ("Deflection", "Luring a defending piece away from its duty."),
    "discoveredAttack": ("Discovered Attack", "Moving one piece unveils an attack from another."),
    "doubleBishopMate": ("Double Bishop Mate", "Two bishops on adjacent diagonals deliver checkmate."),
    "doubleCheck": ("Double Check", "A single move that checks the king with two pieces at once."),
    "dovetailMate": ("Dovetail Mate", "A queen delivers mate next to the king with its own pawns blocking escape."),
    "enPassant": ("En Passant", "The solution involves (or depends on) the en passant capture."),
    "endgame": ("Endgame", "A puzzle from an endgame position."),
    "equality": ("Equality", "A move that saves a lost or losing position to equality."),
    "exposedKing": ("Exposed King", "Exploiting a king with too little pawn cover."),
    "fork": ("Fork", "A move where the moved piece attacks two opponent pieces at once."),
    "hangingPiece": ("Hanging Piece", "Capturing a piece left undefended by the opponent."),
    "hookMate": ("Hook Mate", "A rook, knight and pawn combine with the king's own pawn to mate."),
    "interference": ("Interference", "Blocking the line between an opponent's piece and its target."),
    "intermezzo": ("Intermezzo (In-Between Move)", "Inserting a forcing move before the expected recapture."),
    "kingsideAttack": ("Kingside Attack", "An attack against a king castled on the kingside."),
    "killBoxMate": ("Kill Box Mate", "A queen next to the king, supported from a knight's distance, delivers mate."),
    "knightEndgame": ("Knight Endgame", "An endgame with only knights and pawns remaining."),
    "long": ("Long Puzzle", "A puzzle whose solution is four moves long."),
    "master": ("Master Game", "Taken from a game with at least one titled player."),
    "masterVsMaster": ("Master vs Master", "Taken from a game between two titled players."),
    "mate": ("Checkmate", "The solution ends the game with checkmate."),
    "mateIn1": ("Mate in 1", "Checkmate is delivered in a single move."),
    "mateIn2": ("Mate in 2", "Checkmate is forced in two moves."),
    "mateIn3": ("Mate in 3", "Checkmate is forced in three moves."),
    "mateIn4": ("Mate in 4", "Checkmate is forced in four moves."),
    "mateIn5": ("Mate in 5+", "A long forced checkmate sequence."),
    "middlegame": ("Middlegame", "A puzzle from the middlegame phase."),
    "oneMove": ("One Move", "A puzzle solved in a single move."),
    "opening": ("Opening", "A puzzle from the opening phase of the game."),
    "operaMate": ("Opera Mate", "A rook or queen mates on the back rank with a bishop guarding the escape."),
    "pawnEndgame": ("Pawn Endgame", "An endgame with only kings and pawns remaining."),
    "pin": ("Pin", "Immobilizing a piece because moving it would expose something more valuable."),
    "promotion": ("Promotion", "The solution involves promoting a pawn."),
    "queenEndgame": ("Queen Endgame", "An endgame with only queens and pawns remaining."),
    "queenRookEndgame": ("Queen and Rook Endgame", "An endgame with queens and rooks (and pawns) remaining."),
    "queensideAttack": ("Queenside Attack", "An attack against a king castled on the queenside."),
    "quietMove": ("Quiet Move", "A non-forcing move that still sets up a decisive threat."),
    "rookEndgame": ("Rook Endgame", "An endgame with only rooks and pawns remaining."),
    "sacrifice": ("Sacrifice", "Giving up material to force a winning follow-up."),
    "short": ("Short Puzzle", "A puzzle whose solution is two moves long."),
    "skewer": ("Skewer", "Attacking a valuable piece that must move, exposing a piece behind it."),
    "smotheredMate": ("Smothered Mate", "A knight delivers mate to a king hemmed in by its own pieces."),
    "superGM": ("Super-GM Game", "Taken from a game between elite (2700+) grandmasters."),
    "trappedPiece": ("Trapped Piece", "A piece with no safe square to escape capture."),
    "underPromotion": ("Underpromotion", "Promoting to a knight, bishop or rook instead of a queen."),
    "veryLong": ("Very Long Puzzle", "A puzzle whose solution is five or more moves long."),
    "vukovicMate": ("Vukovic Mate", "A rook and knight trap the king on the edge of the board."),
    "xRayAttack": ("X-Ray Attack", "A piece attacks through another piece along a shared line."),
    "zugzwang": ("Zugzwang", "The opponent is forced to make a move that worsens their position."),
}


def band_of(rating):
    if rating <= BANDS[0]:
        return BANDS[0]
    if rating >= BANDS[-1]:
        return BANDS[-1]
    return (rating // 100) * 100


def theme_name(key):
    if key in THEME_INFO:
        return THEME_INFO[key]
    # Fallback: camelCase -> Title Case, generic description.
    import re

    words = re.sub(r"(?<!^)(?=[A-Z])", " ", key).split()
    name = " ".join(w.capitalize() for w in words)
    return name, f"Puzzles themed around '{name}'."


def passes(row, crit):
    try:
        rd = int(row["RatingDeviation"])
        pop = int(row["Popularity"])
        plays = int(row["NbPlays"])
    except ValueError:
        return False
    return rd <= crit["rd"] and pop >= crit["pop"] and plays >= crit["plays"]


def compact_row(row, opening_slug):
    return [
        row["PuzzleId"],
        row["FEN"],
        row["Moves"],
        int(row["Rating"]),
        row["Themes"],
        opening_slug,
        int(row["Popularity"]),
    ]


def opening_slug_of(tags):
    if not tags:
        return None
    first = tags.split(" ")[0]
    return first.lower().replace("_", "-")


def main():
    rated_primary = {b: [] for b in BANDS}
    rated_fallback = {b: [] for b in BANDS}
    rated_seen = {b: set() for b in BANDS}

    theme_primary = {}
    theme_fallback = {}
    theme_seen = {}

    family_counts = {}  # slug -> total strict-pass occurrences (for ranking)
    family_primary = {}  # slug -> rows (strict), capped
    family_fallback = {}  # slug -> rows (relaxed only), capped

    daily_candidates = []  # (popularity, id) scored pool, rows stored separately
    daily_rows = {}

    total_strict = 0
    n_scanned = 0

    dctx = zstd.ZstdDecompressor()
    with open(SRC, "rb") as fh:
        with dctx.stream_reader(fh) as reader:
            text = io.TextIOWrapper(reader, encoding="utf-8", newline="")
            for row in csv.DictReader(text):
                n_scanned += 1
                rating = int(row["Rating"])
                b = band_of(rating)
                strict_ok = passes(row, STRICT)
                relaxed_ok = strict_ok or passes(row, RELAXED)
                if not relaxed_ok:
                    continue
                if strict_ok:
                    total_strict += 1

                opening_slug = opening_slug_of(row["OpeningTags"])
                row_id = row["PuzzleId"]

                # --- rated bands ---
                if row_id not in rated_seen[b]:
                    if strict_ok and len(rated_primary[b]) < RATED_BAND_CAP:
                        rated_primary[b].append(compact_row(row, opening_slug))
                        rated_seen[b].add(row_id)
                    elif not strict_ok and len(rated_fallback[b]) < RATED_BAND_CAP:
                        rated_fallback[b].append(compact_row(row, opening_slug))

                # --- theme shards ---
                themes = row["Themes"].split() if row["Themes"] else []
                for th in themes:
                    cap = RARE_THEME_CAP if th in RARE_THEMES else THEME_BAND_CAP
                    key = (th, b)
                    if key not in theme_primary:
                        theme_primary[key] = []
                        theme_fallback[key] = []
                        theme_seen[key] = set()
                    if row_id in theme_seen[key]:
                        continue
                    if strict_ok and len(theme_primary[key]) < cap:
                        theme_primary[key].append(compact_row(row, opening_slug))
                        theme_seen[key].add(row_id)
                    elif not strict_ok and len(theme_fallback[key]) < cap:
                        theme_fallback[key].append(compact_row(row, opening_slug))

                # --- opening families (strict-pass only, ranked by true frequency) ---
                if opening_slug:
                    family_counts[opening_slug] = family_counts.get(opening_slug, 0) + (1 if strict_ok else 0)
                    if strict_ok:
                        lst = family_primary.setdefault(opening_slug, [])
                        if len(lst) < OPENING_CAP:
                            lst.append(compact_row(row, opening_slug))
                    else:
                        lst = family_fallback.setdefault(opening_slug, [])
                        if len(lst) < OPENING_CAP:
                            lst.append(compact_row(row, opening_slug))

                # --- daily candidates ---
                if strict_ok and DAILY_MIN_RATING <= rating <= DAILY_MAX_RATING:
                    pop = int(row["Popularity"])
                    if pop >= 85 and len(daily_rows) < DAILY_COUNT * 6:
                        daily_rows[row_id] = compact_row(row, opening_slug)
                        daily_candidates.append((pop, row_id))

    print(f"scanned {n_scanned} rows, {total_strict} passed strict filter", file=sys.stderr)

    # top up any short rated bands from fallback
    for b in BANDS:
        if len(rated_primary[b]) < RATED_BAND_CAP:
            need = RATED_BAND_CAP - len(rated_primary[b])
            rated_primary[b].extend(rated_fallback[b][:need])

    # top up short theme/band shards from fallback
    for key in list(theme_primary.keys()):
        th, b = key
        cap = RARE_THEME_CAP if th in RARE_THEMES else THEME_BAND_CAP
        if len(theme_primary[key]) < cap:
            need = cap - len(theme_primary[key])
            theme_primary[key].extend(theme_fallback[key][:need])

    # pick top N opening families by true strict frequency
    top_families = sorted(family_counts.items(), key=lambda kv: -kv[1])[:OPENING_TOP_N]
    top_slugs = [s for s, _ in top_families]
    for slug in top_slugs:
        rows = family_primary.get(slug, [])
        if len(rows) < OPENING_CAP:
            rows = rows + family_fallback.get(slug, [])[: OPENING_CAP - len(rows)]
        family_primary[slug] = rows[:OPENING_CAP]

    # daily: deterministic selection + deterministic shuffle
    daily_candidates.sort(key=lambda t: (-t[0], t[1]))
    chosen_ids = [pid for _, pid in daily_candidates[:DAILY_COUNT]]
    rng = random.Random(20240101)
    rng.shuffle(chosen_ids)
    daily_final = [daily_rows[pid] for pid in chosen_ids]

    # ---------------------------------------------------------------- write
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "rated").mkdir(exist_ok=True)
    (OUT / "themes").mkdir(exist_ok=True)
    (OUT / "openings").mkdir(exist_ok=True)

    manifest_bands = []
    for b in BANDS:
        rows = rated_primary[b]
        label = "≤400" if b == BANDS[0] else ("≥3000" if b == BANDS[-1] else str(b))
        (OUT / "rated" / f"r{b}.json").write_text(
            json.dumps(rows, separators=(",", ":")), encoding="utf-8"
        )
        manifest_bands.append({"band": b, "label": label, "count": len(rows)})

    manifest_themes = []
    themes_all = sorted({k[0] for k in theme_primary.keys()})
    for th in themes_all:
        th_dir = OUT / "themes" / th
        th_dir.mkdir(parents=True, exist_ok=True)
        count = 0
        present = []
        for b in BANDS:
            rows = theme_primary.get((th, b), [])
            if not rows:
                continue
            (th_dir / f"r{b}.json").write_text(
                json.dumps(rows, separators=(",", ":")), encoding="utf-8"
            )
            count += len(rows)
            present.append(b)
        name, desc = theme_name(th)
        manifest_themes.append({"key": th, "name": name, "description": desc, "count": count, "bands": present})

    manifest_openings = []
    for slug in top_slugs:
        rows = family_primary.get(slug, [])
        if not rows:
            continue
        (OUT / "openings" / f"{slug}.json").write_text(
            json.dumps(rows, separators=(",", ":")), encoding="utf-8"
        )
        name = slug.replace("-", " ").title()
        manifest_openings.append({"slug": slug, "name": name, "count": len(rows)})

    (OUT / "daily.json").write_text(
        json.dumps(daily_final, separators=(",", ":")), encoding="utf-8"
    )

    total = sum(b["count"] for b in manifest_bands)
    manifest = {
        "total": total,
        "themes": manifest_themes,
        "bands": manifest_bands,
        "openings": manifest_openings,
        "daily": len(daily_final),
    }
    (OUT / "manifest.json").write_text(
        json.dumps(manifest, separators=(",", ":")), encoding="utf-8"
    )

    print(f"rated total: {total}")
    print(f"themes: {len(manifest_themes)}, openings: {len(manifest_openings)}, daily: {len(daily_final)}")


if __name__ == "__main__":
    main()
