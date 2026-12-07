"""Owner administration without printing secrets.

  secrets  Create the owner access code and session secret. Hashes/secrets go
           to ignored .env.cloud; the code you type goes to ignored
           data/owner-access.txt. Set CHESS_ORIGIN and BLOB_READ_WRITE_TOKEN
           yourself once you know the deployed domain / Blob store.
  init     Create empty progress in private cloud storage (refuses to overwrite).
  serve    Run locally on http://127.0.0.1:8790 with progress in data/ and
           public/ served statically (same app process as production).
"""

import argparse
import hashlib
import os
from pathlib import Path
import secrets
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
ENV = ROOT / ".env.cloud"
DATA = ROOT / "data"


def load_env():
    if ENV.exists():
        for line in ENV.read_text(encoding="utf-8").splitlines():
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                os.environ.setdefault(key, value)


def make_secrets():
    existing = ENV.read_text(encoding="utf-8") if ENV.exists() else ""
    if "CHESS_ACCESS_HASH=" in existing:
        raise SystemExit(".env.cloud already has owner secrets; delete those lines first to rotate.")
    DATA.mkdir(exist_ok=True)
    access = secrets.token_urlsafe(18)
    lines = [
        f"CHESS_ACCESS_HASH={hashlib.sha256(access.encode()).hexdigest()}",
        f"CHESS_SESSION_SECRET={secrets.token_urlsafe(48)}",
    ]
    with ENV.open("a", encoding="utf-8") as handle:
        if existing and not existing.endswith("\n"):
            handle.write("\n")
        handle.write("\n".join(lines) + "\n")
    (DATA / "owner-access.txt").write_text(access + "\n", encoding="utf-8")
    print("Wrote .env.cloud and data/owner-access.txt (both gitignored).")
    print("Still set CHESS_ORIGIN (your deployed origin) and BLOB_READ_WRITE_TOKEN before deploying.")


def init():
    load_env()
    import state

    if state.load_raw()[0] is not None:
        raise SystemExit("Progress already exists; refusing to overwrite.")
    state.save_state(state.initial_state())
    print("Empty local progress created." if os.environ.get("CHESS_STORE") == "local" else "Empty private progress created.")


def serve(port):
    load_env()
    os.environ.update(
        CHESS_STORE="local", CHESS_LOCAL_HTTP="1", CHESS_ORIGIN=f"http://127.0.0.1:{port}",
    )
    import state

    if not state.LOCAL_PATH.exists():
        state.save_state(state.initial_state())
    from app import app

    app.run(host="127.0.0.1", port=port, debug=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["secrets", "init", "serve"])
    parser.add_argument("--port", type=int, default=8790)
    args = parser.parse_args()
    if args.action == "secrets":
        make_secrets()
    elif args.action == "init":
        init()
    else:
        serve(args.port)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # surface storage errors without tracebacks that might echo URLs
        if error.__class__.__name__ in ("StorageError", "StateConflict"):
            raise SystemExit(str(error)) from None
        raise
