"""Build /data/explorer/**, /data/legends/** and /data/masters/** from
pgnmentor.com player collections (CC0) already downloaded + extracted into
scripts/data_cache/players/extracted/<id>/<Name>.pgn.

Produces:
  /data/explorer/meta.json, /data/explorer/{xx}.json   (256 shards, xx = fnv1a(key)&255 as 2-digit lowercase hex)
  /data/legends/index.json, /data/legends/{id}.json
  /data/masters/index.json, /data/masters/{id}.json, /data/masters/famous.json
"""
import json
import random
import re
import sys
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLAYERS_DIR = ROOT / "scripts" / "data_cache" / "players"
EXTRACT_DIR = PLAYERS_DIR / "extracted"
OUT_EXPLORER = ROOT / "public" / "data" / "explorer"
OUT_LEGENDS = ROOT / "public" / "data" / "legends"
OUT_MASTERS = ROOT / "public" / "data" / "masters"
CATALOG_PATH = ROOT / "public" / "data" / "openings" / "catalog.json"

sys.path.insert(0, str(ROOT / ".venv" / "Lib" / "site-packages"))
import chess  # noqa: E402
import chess.pgn  # noqa: E402

EXPLORER_MAX_PLY = 20
EXPLORER_MIN_GAMES = 3
LEGEND_BOOK_MAX_PLY = 20
LEGEND_MIN_N_DEEP = 2          # beyond LEGEND_MIN_N_DEEP_PLY, require at least this many games
LEGEND_MIN_N_DEEP_PLY = 8      # ply threshold (0-based) beyond which the min-n filter applies
LEGEND_POSITION_CAP = 3000     # max distinct positions kept per legend book
LEGEND_FILE_BYTE_CAP = 300_000 # hard per-file size budget (bytes of the written JSON)
NOTABLE_PER_LEGEND = 120
NOTABLE_MIN_PLY, NOTABLE_MAX_PLY = 40, 120  # 20..60 full moves
RNG_SEED = 20240602

IMPORTANT_EVENT_WORDS = [
    "wch", "world championship", "candidates", "olympiad", "interzonal",
    "championship", "zonal", "memorial", "tata steel", "hoogovens",
    "linares", "wijk", "dortmund", "amber", "grand prix", "grand chess tour",
]

# --------------------------------------------------------------- legends
LEGENDS = [
    dict(id="morphy", surname="Morphy", name="Paul Morphy", years="1837–1884",
         style="Dazzling rapid development and sacrificial attacks against anyone who fell behind in mobilization.",
         bio="Paul Morphy was an American chess prodigy who dominated the game in the late 1850s, demolishing Europe's leading masters with brilliancies such as the 'Opera Game'. He retired from competitive chess at the height of his powers and is remembered as the first truly modern attacking player, understanding rapid development decades before his contemporaries."),
    dict(id="anderssen", surname="Anderssen", name="Adolf Anderssen", years="1818–1879",
         style="Romantic-era combinative attacker, willing to sacrifice material for the initiative.",
         bio="Adolf Anderssen was a German mathematics teacher regarded as the world's leading player after winning the first international tournament, London 1851. He is immortalized by two of chess's most celebrated brilliancies, the Immortal Game and the Evergreen Game, both built on fearless piece sacrifice for a mating attack."),
    dict(id="steinitz", surname="Steinitz", name="Wilhelm Steinitz", years="1836–1900",
         style="Founder of positional chess: pawn structure, weak squares, and accumulating small advantages before attacking.",
         bio="Wilhelm Steinitz became the first official World Chess Champion in 1886 and is considered the father of modern positional theory, replacing the Romantic era's pure tactics with principles of accumulated small advantages. His writings on king safety, pawn structure and the bishop pair shaped how every champion after him thought about chess."),
    dict(id="lasker", surname="Lasker", name="Emanuel Lasker", years="1868–1941",
         style="Psychological fighter who played the opponent as much as the board, thriving in murky complications.",
         bio="Emanuel Lasker held the World Championship for 27 years, the longest reign in history, combining deep positional understanding with a willingness to steer games into unbalanced, fighting positions that unsettled opponents. A mathematician by training, he viewed chess as a struggle of wills rather than pure calculation."),
    dict(id="capablanca", surname="Capablanca", name="Jose Raul Capablanca", years="1888–1942",
         style="Effortless, almost error-free technique with crystal-clear endgame mastery.",
         bio="Jose Raul Capablanca, the 'Chess Machine', was renowned for his natural, seemingly error-free style and peerless endgame technique, going years at the top level without losing a single game. His clarity and simplicity made him the model of classical technique for generations of players."),
    dict(id="alekhine", surname="Alekhine", name="Alexander Alekhine", years="1892–1946",
         style="Combinative calculator who conjured complex tactical storms from seemingly quiet positions.",
         bio="Alexander Alekhine dethroned Capablanca in 1927 through ferocious preparation and a gift for conjuring sharp tactics from balanced positions. He remains the only champion to die while holding the title, and his attacking games are still studied for their combinational depth."),
    dict(id="euwe", surname="Euwe", name="Max Euwe", years="1901–1981",
         style="Scientific, well-prepared classical player and respected theoretician.",
         bio="Max Euwe, a mathematics professor, won the World Championship from Alekhine in 1935 through rigorous preparation and sound positional play, then lost the rematch two years later. He went on to become a leading chess author and served as FIDE President, shaping the sport's organization long after his playing peak."),
    dict(id="nimzowitsch", surname="Nimzowitsch", name="Aron Nimzowitsch", years="1886–1935",
         style="Hypermodern pioneer: control the center with pieces, blockade, overprotect, and strangle from a distance.",
         bio="Aron Nimzowitsch was the leading theorist of the hypermodern movement, arguing the center could be controlled from afar rather than occupied directly with pawns. His book 'My System' introduced concepts like the blockade, overprotection and prophylaxis that remain foundational chess vocabulary today."),
    dict(id="rubinstein", surname="Rubinstein", name="Akiba Rubinstein", years="1880–1961",
         style="Endgame virtuoso and positional purist, especially in rook endings.",
         bio="Akiba Rubinstein was among the strongest players never to contest a World Championship match, admired for technique so refined that his rook endgames are still used as the gold standard in chess instruction. His handling of the Queen's Gambit Declined and Four Knights opening bears his name to this day."),
    dict(id="botvinnik", surname="Botvinnik", name="Mikhail Botvinnik", years="1911–1995",
         style="Scientific, deeply prepared play and a pioneer of systematic opening and physical training.",
         bio="Mikhail Botvinnik won the first post-war World Championship in 1948 and, through three reigns, became the patriarch of the Soviet chess school, treating preparation, fitness and analysis as a science. He later mentored Karpov and Kasparov and pioneered early computer chess research."),
    dict(id="smyslov", surname="Smyslov", name="Vasily Smyslov", years="1921–2010",
         style="Harmonious, elegant piece coordination and a natural feel for the endgame.",
         bio="Vasily Smyslov was renowned for the natural harmony of his piece placement, winning the World Championship from Botvinnik in 1957 with effortless-looking, classically balanced chess. He remained a world-class player into his sixties and was also a trained opera singer."),
    dict(id="tal", surname="Tal", name="Mikhail Tal", years="1936–1992",
         style="The 'Magician from Riga': audacious, intuitive sacrifices that made objective evaluation nearly impossible.",
         bio="Mikhail Tal, the 'Magician from Riga', became the youngest World Champion of his era in 1960 through electrifying, often unsound-looking sacrificial attacks that overwhelmed opponents with complications rather than pure calculation. His swashbuckling style remains the archetype of attacking chess."),
    dict(id="petrosian", surname="Petrosian", name="Tigran Petrosian", years="1929–1984",
         style="Supreme prophylaxis: neutralizing the opponent's plans before they begin.",
         bio="Tigran Petrosian, nicknamed 'Iron Tigran', was famous for prophylactic play that snuffed out opponents' counterplay before it could start, making him almost impossible to attack. His defensive mastery and positional exchange sacrifices remain a model for safety-first, strategically sound chess."),
    dict(id="spassky", surname="Spassky", name="Boris Spassky", years="1937–2025",
         style="Universal player, equally comfortable attacking or defending, with excellent intuition.",
         bio="Boris Spassky was a supremely well-rounded, 'universal' player equally dangerous in sharp attacks or quiet maneuvering, who won the title in 1969 before famously losing it to Bobby Fischer in the 1972 'Match of the Century'. His adaptability made him one of the hardest champions to prepare against."),
    dict(id="fischer", surname="Fischer", name="Bobby Fischer", years="1943–2008",
         style="Fiercely independent, razor-sharp calculation paired with near-perfect technique.",
         bio="Bobby Fischer became the 11th World Champion in 1972 by defeating Boris Spassky in the 'Match of the Century', ending 24 years of Soviet domination of the title amid Cold War fervor. A genius renowned for razor-sharp calculation and near-perfect technique, he forfeited the title in 1975 without defending it and largely disappeared from competitive chess."),
    dict(id="karpov", surname="Karpov", name="Anatoly Karpov", years="1951–",
         style="Python-like positional squeeze: small, risk-free advantages converted with suffocating technique.",
         bio="Anatoly Karpov succeeded Bobby Fischer by forfeit in 1975 and defended the World Championship through the late 1970s and early 1980s with a suffocating positional style built on prophylaxis and technique. He fought Garry Kasparov in five grueling World Championship matches, among the most famous rivalries in chess history."),
    dict(id="kasparov", surname="Kasparov", name="Garry Kasparov", years="1963–",
         style="Explosive, deeply prepared attacking play backed by the era's most aggressive opening theory.",
         bio="Garry Kasparov became the youngest undisputed World Champion in 1985 at age 22 and dominated the top of chess for two decades with ferocious preparation and attacking flair. He later became a leading voice on computer chess after his matches against IBM's Deep Blue and remains widely regarded as one of the greatest players ever."),
    dict(id="kramnik", surname="Kramnik", name="Vladimir Kramnik", years="1975–",
         style="Deep strategic understanding and flawless technique.",
         bio="Vladimir Kramnik dethroned Garry Kasparov in 2000 by neutralizing his dangerous 1.e4 with the solid Berlin Defense, a result that reshaped opening theory at the top level. He held the undisputed title after unifying it in 2006 and was known for deep strategic preparation and near-flawless technique."),
    dict(id="anand", surname="Anand", name="Viswanathan Anand", years="1969–",
         style="Lightning calculation and universal versatility across every phase and opening.",
         bio="Viswanathan Anand became India's first grandmaster and later its first World Champion, winning the title in 2007 and defending it three times. Famous for his speed of calculation and versatility across every opening and time control, he remains one of the most universally skilled champions."),
    dict(id="topalov", surname="Topalov", name="Veselin Topalov", years="1975–",
         style="Hyper-aggressive, uncompromising attacking chess that sacrifices material for dynamic initiative.",
         bio="Veselin Topalov reached world number one and won the FIDE World Championship in 2005 with relentlessly aggressive, double-edged chess. His 1999 brilliancy against Garry Kasparov, sacrificing a rook for a mating attack, is considered one of the greatest games of the modern era."),
    dict(id="aronian", surname="Aronian", name="Levon Aronian", years="1982–",
         style="Imaginative, resourceful attacker with a flair for the unexpected tactical idea.",
         bio="Levon Aronian has spent much of his career among the world's top five players, famous for original, imaginative play and a willingness to enter unbalanced positions most grandmasters avoid. He has won the Candidates and numerous elite tournaments representing Armenia and later the United States."),
    dict(id="carlsen", surname="Carlsen", name="Magnus Carlsen", years="1990–",
         style="Relentless, universal technique that squeezes winning chances from equal positions better than anyone.",
         bio="Magnus Carlsen became the youngest World Chess Champion of the modern era in 2013 and dominated the sport for a decade, reaching the highest rating in history. Renowned for squeezing wins out of seemingly dead-equal positions through relentless technique, he voluntarily relinquished the classical title in 2023 while remaining the world's top-rated player."),
    dict(id="nakamura", surname="Nakamura", name="Hikaru Nakamura", years="1987–",
         style="Fast, intuitive, tactically sharp play honed in blitz and online speed chess.",
         bio="Hikaru Nakamura is a five-time US Champion who became one of the strongest online and blitz players in history, parlaying lightning-fast calculation into elite classical results as well. He is also among the most popular chess streamers, bringing top-level play to a mass audience."),
    dict(id="caruana", surname="Caruana", name="Fabiano Caruana", years="1992–",
         style="Immense opening preparation paired with precise, resilient defense and technique.",
         bio="Fabiano Caruana challenged Magnus Carlsen for the World Championship in 2018, drawing every classical game before losing a rapid tiebreak, and has remained a fixture of the world's top three for years. Known for monumental opening preparation, he represents the United States after also holding Italian citizenship."),
    dict(id="ding", surname="Ding", name="Ding Liren", years="1992–",
         style="Calm, technically precise classical player with deep opening understanding.",
         bio="Ding Liren became China's first World Chess Champion in 2023, capping a career that included a record 100-game unbeaten streak in classical chess. His calm, technically precise style has made him one of the strongest classical players of his generation."),
    dict(id="nepomniachtchi", surname="Nepomniachtchi", name="Ian Nepomniachtchi", years="1990–",
         style="Fast, intuitive and combative, thriving in sharp theoretical battles.",
         bio="Ian Nepomniachtchi twice challenged for the World Championship, first against Magnus Carlsen and then Ding Liren, known for his speed of thought and willingness to play sharp, theoretical lines with minimal time on the clock. He has been a fixture of the Russian and world elite since his teenage years."),
    dict(id="firouzja", surname="Firouzja", name="Alireza Firouzja", years="2003–",
         style="Ambitious, hyper-aggressive young attacker unafraid of chaotic complications.",
         bio="Alireza Firouzja became one of the youngest players ever to cross a 2800 rating as a teenager, playing under the FIDE flag after relocating from Iran. His ambitious, attacking style has made him one of the most exciting young talents in the world."),
    dict(id="gukesh", surname="Gukesh", name="Gukesh Dommaraju", years="2006–",
         style="Relentless fighting spirit and remarkable composure, grinding out wins from small edges.",
         bio="Gukesh Dommaraju became the youngest undisputed World Chess Champion in history in 2024, defeating Ding Liren at age 18. Representing India, his relentless fighting spirit and composure well beyond his years mark him as the leading figure of chess's new generation."),
    dict(id="polgar", surname="Polgar", name="Judit Polgar", years="1976–",
         style="Fearless, attacking style from the strongest female player in history.",
         bio="Judit Polgar is widely regarded as the strongest female chess player in history, the only woman to break into the world's top ten and to defeat Garry Kasparov in a classical game. Trained from childhood by her father's unconventional chess education program alongside her sisters Susan and Sofia, she played aggressive, attacking chess among the world's elite for two decades."),
]

# Specific famous games to pull into masters/famous.json, matched by header fields.
FAMOUS_MATCHERS = [
    dict(id="immortal-game", legend="anderssen",
         match=lambda h: "immortal" in h.get("Event", "").lower()),
    dict(id="evergreen-game", legend="anderssen",
         match=lambda h: "evergreen" in h.get("Event", "").lower()),
    dict(id="opera-game", legend="morphy",
         match=lambda h: "isouard" in h.get("Black", "").lower()),
    dict(id="game-of-the-century", legend="fischer",
         match=lambda h: h.get("Event") == "New York Rosenwald" and "byrne" in h.get("White", "").lower()),
    dict(id="rubinsteins-immortal", legend="rubinstein",
         match=lambda h: h.get("ECO") == "D40" and "rotlewi" in h.get("White", "").lower() and "rubinstein" in h.get("Black", "").lower()),
    dict(id="avro-1938-botvinnik-capablanca", legend="botvinnik",
         match=lambda h: h.get("Event") == "AVRO" and "capablanca" in h.get("Black", "").lower() and "botvinnik" in h.get("White", "").lower() and h.get("Result") == "1-0"),
    dict(id="kasparovs-immortal", legend="kasparov",
         match=lambda h: h.get("Event") == "Hoogovens" and h.get("Round") == "4" and h.get("Date", "").startswith("1999") and "topalov" in h.get("Black", "").lower()),
    dict(id="fischer-spassky-1972-g6", legend="fischer",
         match=lambda h: h.get("Event") == "World Championship 28th" and h.get("Round") == "6"),
    dict(id="karpov-kasparov-1985-g16", legend="kasparov",
         match=lambda h: h.get("Event") == "World Championship 32th-KK2" and h.get("Round") == "16"),
    dict(id="carlsen-anand-2013-g9", legend="carlsen",
         match=lambda h: h.get("Event") == "WCh 2013" and h.get("Round") == "9"),
]


def fnv1a(s: str) -> int:
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def position_key(board: chess.Board) -> str:
    return " ".join(board.fen().split(" ")[0:3])


def first_token(name: str) -> str:
    return re.split(r"[,\s]+", name.strip())[0].lower() if name else ""


def legend_color(headers, surname_lower):
    w = first_token(headers.get("White", ""))
    b = first_token(headers.get("Black", ""))
    if w == surname_lower and b == surname_lower:
        return None
    if w == surname_lower:
        return chess.WHITE
    if b == surname_lower:
        return chess.BLACK
    return None


def pgn_path_for(legend_id):
    d = EXTRACT_DIR / legend_id
    pgns = list(d.glob("*.pgn"))
    return pgns[0] if pgns else None


def load_catalog():
    entries = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    # longest moves list first, for longest-prefix matching
    entries.sort(key=lambda e: -len(e["moves"]))
    return entries


def identify_opening(sans, catalog):
    for e in catalog:
        m = e["moves"]
        if len(m) <= len(sans) and sans[: len(m)] == m:
            return e["eco"], e["name"]
    return "", None


def score_game(headers, result):
    event = headers.get("Event", "").lower()
    score = 0
    if any(w in event for w in IMPORTANT_EVENT_WORDS):
        score += 3
    for elo_key in ("WhiteElo", "BlackElo"):
        try:
            elo = int(headers.get(elo_key) or 0)
        except ValueError:
            elo = 0
        if elo >= 2650:
            score += 2
        elif elo >= 2450:
            score += 1
    return score


def main():
    rng = random.Random(RNG_SEED)
    catalog = load_catalog()

    explorer_counts = {}  # key -> {uci: [n,w,d,b]}
    root_key = position_key(chess.Board())

    legends_out = []
    legend_game_counts = {}
    missing_legends = []
    total_games = 0

    famous_candidates = {m["id"]: None for m in FAMOUS_MATCHERS}

    for legend in LEGENDS:
        lid = legend["id"]
        path = pgn_path_for(lid)
        if path is None:
            missing_legends.append(lid)
            continue

        surname_lower = legend["surname"].lower()
        book = defaultdict(lambda: defaultdict(int))  # key -> uci -> n
        book_ply = {}  # key -> ply at which it was first recorded
        notable = []
        games_for_legend = 0

        with open(path, encoding="utf-8", errors="replace") as fh:
            while True:
                game = chess.pgn.read_game(fh)
                if game is None:
                    break
                headers = game.headers
                result = headers.get("Result", "*")
                color = legend_color(headers, surname_lower)
                if color is None:
                    continue
                games_for_legend += 1
                total_games += 1

                board = game.board()
                sans = []
                ply = 0
                try:
                    for mv in game.mainline_moves():
                        san = board.san(mv)
                        if ply < EXPLORER_MAX_PLY:
                            key = position_key(board)
                            uci = mv.uci()
                            rec = explorer_counts.setdefault(key, {})
                            stat = rec.setdefault(uci, [0, 0, 0, 0])
                            stat[0] += 1
                            if result == "1-0":
                                stat[1] += 1
                            elif result == "1/2-1/2":
                                stat[2] += 1
                            elif result == "0-1":
                                stat[3] += 1
                        if ply < LEGEND_BOOK_MAX_PLY and board.turn == color:
                            key = position_key(board)
                            book[key][mv.uci()] += 1
                            if key not in book_ply:
                                book_ply[key] = ply
                        sans.append(san)
                        board.push(mv)
                        ply += 1
                except Exception:
                    continue

                # famous-game matching (any legend's games can match any famous entry)
                for fm in FAMOUS_MATCHERS:
                    if fm["legend"] != lid or famous_candidates[fm["id"]] is not None:
                        continue
                    if fm["match"](headers):
                        famous_candidates[fm["id"]] = dict(headers=dict(headers), sans=list(sans))

                legend_won = (result == "1-0" and color == chess.WHITE) or (
                    result == "0-1" and color == chess.BLACK
                )
                if legend_won and NOTABLE_MIN_PLY <= ply <= NOTABLE_MAX_PLY:
                    notable.append(
                        dict(
                            headers=dict(headers),
                            sans=sans,
                            score=score_game(headers, result),
                            eco=(headers.get("ECO") or "X")[:1] or "X",
                        )
                    )

        legend_game_counts[lid] = games_for_legend

        # legend book -> output format {key: [[uci, n], ...]}, filtered + capped so
        # each legend file stays small enough for phone downloads.
        filtered = {}
        for key, moves in book.items():
            key_ply = book_ply[key]
            if key_ply >= LEGEND_MIN_N_DEEP_PLY:
                rows = [(uci, n) for uci, n in moves.items() if n >= LEGEND_MIN_N_DEEP]
            else:
                rows = list(moves.items())
            if not rows:
                continue
            rows.sort(key=lambda kv: -kv[1])
            filtered[key] = rows

        # priority: shallow (earlier) positions first, then better-supported ones
        ordered_keys = sorted(
            filtered.keys(),
            key=lambda k: (book_ply[k], -sum(n for _, n in filtered[k])),
        )[:LEGEND_POSITION_CAP]

        def build_book(keys):
            return {k: [[uci, n] for uci, n in filtered[k]] for k in keys}

        content = json.dumps({"book": build_book(ordered_keys)}, separators=(",", ":"))
        if len(content.encode("utf-8")) > LEGEND_FILE_BYTE_CAP:
            lo, hi = 0, len(ordered_keys)
            while lo < hi:
                mid = (lo + hi + 1) // 2
                c = json.dumps({"book": build_book(ordered_keys[:mid])}, separators=(",", ":"))
                if len(c.encode("utf-8")) <= LEGEND_FILE_BYTE_CAP:
                    lo = mid
                else:
                    hi = mid - 1
            ordered_keys = ordered_keys[:lo]
            content = json.dumps({"book": build_book(ordered_keys)}, separators=(",", ":"))

        OUT_LEGENDS.mkdir(parents=True, exist_ok=True)
        (OUT_LEGENDS / f"{lid}.json").write_text(content, encoding="utf-8")


        legends_out.append(
            {
                "id": lid,
                "name": legend["name"],
                "years": legend["years"],
                "games": games_for_legend,
                "style": legend["style"],
                "bio": legend["bio"],
            }
        )

        # --- notable collection: diversify by ECO letter via round robin ---
        notable.sort(key=lambda c: (-c["score"], rng.random()))
        groups = defaultdict(deque)
        for c in notable:
            groups[c["eco"]].append(c)
        selected = []
        keys = list(groups.keys())
        while len(selected) < NOTABLE_PER_LEGEND and any(groups[k] for k in keys):
            for k in keys:
                if groups[k]:
                    selected.append(groups[k].popleft())
                    if len(selected) >= NOTABLE_PER_LEGEND:
                        break

        rows = []
        for i, c in enumerate(selected):
            h = c["headers"]
            eco_code, opening_name = (h.get("ECO") or ""), None
            eco_code2, opening_name = identify_opening(c["sans"], catalog)
            eco_final = h.get("ECO") or eco_code2 or ""
            try:
                year = int((h.get("Date") or "").split(".")[0])
            except ValueError:
                year = None
            rows.append(
                {
                    "id": f"{lid}-{i+1:03d}",
                    "white": h.get("White", ""),
                    "black": h.get("Black", ""),
                    "event": h.get("Event", ""),
                    "site": h.get("Site", ""),
                    "year": year,
                    "result": h.get("Result", "*"),
                    "eco": eco_final,
                    "opening": opening_name,
                    "whiteElo": (int(h["WhiteElo"]) if (h.get("WhiteElo") or "").strip().isdigit() else None),
                    "blackElo": (int(h["BlackElo"]) if (h.get("BlackElo") or "").strip().isdigit() else None),
                    "moves": " ".join(c["sans"]),
                }
            )
        OUT_MASTERS.mkdir(parents=True, exist_ok=True)
        (OUT_MASTERS / f"{lid}.json").write_text(
            json.dumps(rows, separators=(",", ":")), encoding="utf-8"
        )

    # ---------------------------------------------------------------- explorer
    pruned = {}
    for key, moves in explorer_counts.items():
        if key == root_key:
            kept = moves
        else:
            kept = {uci: s for uci, s in moves.items() if s[0] >= EXPLORER_MIN_GAMES}
        if kept:
            pruned[key] = kept

    shards = defaultdict(dict)
    for key, moves in pruned.items():
        shard = fnv1a(key) & 255
        rows = sorted(moves.items(), key=lambda kv: -kv[1][0])
        shards[shard][key] = [[uci, n, w, d, b] for uci, (n, w, d, b) in rows]

    OUT_EXPLORER.mkdir(parents=True, exist_ok=True)
    position_count = 0
    for shard in range(256):
        data = shards.get(shard, {})
        position_count += len(data)
        (OUT_EXPLORER / f"{shard:02x}.json").write_text(
            json.dumps(data, separators=(",", ":")), encoding="utf-8"
        )

    (OUT_EXPLORER / "meta.json").write_text(
        json.dumps(
            {
                "games": total_games,
                "sources": ["pgnmentor.com player game collections (CC0)"],
                "maxPly": EXPLORER_MAX_PLY,
                "positions": position_count,
            },
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )

    # ---------------------------------------------------------------- legends index
    (OUT_LEGENDS / "index.json").write_text(
        json.dumps(legends_out, separators=(",", ":")), encoding="utf-8"
    )

    # ---------------------------------------------------------------- famous collection
    famous_rows = []
    for fm in FAMOUS_MATCHERS:
        cand = famous_candidates[fm["id"]]
        if cand is None:
            continue
        h = cand["headers"]
        sans = cand["sans"]
        eco_code2, opening_name = identify_opening(sans, catalog)
        try:
            year = int((h.get("Date") or "").split(".")[0])
        except ValueError:
            year = None
        famous_rows.append(
            {
                "id": fm["id"],
                "white": h.get("White", ""),
                "black": h.get("Black", ""),
                "event": h.get("Event", ""),
                "site": h.get("Site", ""),
                "year": year,
                "result": h.get("Result", "*"),
                "eco": h.get("ECO") or eco_code2 or "",
                "opening": opening_name,
                "whiteElo": (int(h["WhiteElo"]) if (h.get("WhiteElo") or "").strip().isdigit() else None),
                "blackElo": (int(h["BlackElo"]) if (h.get("BlackElo") or "").strip().isdigit() else None),
                "moves": " ".join(sans),
            }
        )
    (OUT_MASTERS / "famous.json").write_text(
        json.dumps(famous_rows, separators=(",", ":")), encoding="utf-8"
    )

    # ---------------------------------------------------------------- masters index
    masters_index = [
        {
            "id": "famous",
            "name": "Famous Games",
            "description": "Legendary games every chess player should know, from the Immortal Game to modern World Championship classics.",
            "count": len(famous_rows),
            "file": "famous.json",
        }
    ]
    for legend in legends_out:
        lid = legend["id"]
        n = len(json.loads((OUT_MASTERS / f"{lid}.json").read_text(encoding="utf-8")))
        masters_index.append(
            {
                "id": lid,
                "name": legend["name"],
                "description": f"Notable games by {legend['name']} for guess-the-move study.",
                "count": n,
                "file": f"{lid}.json",
            }
        )
    (OUT_MASTERS / "index.json").write_text(
        json.dumps(masters_index, separators=(",", ":")), encoding="utf-8"
    )

    print(f"total legend games processed: {total_games}")
    print(f"explorer positions: {position_count}, shards written: 256")
    print(f"famous games found: {len(famous_rows)}/{len(FAMOUS_MATCHERS)}")
    if missing_legends:
        print(f"MISSING legend PGNs: {missing_legends}")
    for lid, n in legend_game_counts.items():
        print(f"  {lid}: {n} games")


if __name__ == "__main__":
    main()
