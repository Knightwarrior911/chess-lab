"""Private cloud files in Supabase, with conditional writes and kept versions.

The same file is copied into every app; edit it in app-storage/ and copy it again. Needs APP_STORE_URL
(https://<project>.supabase.co), APP_STORE_ANON (publishable key) and APP_STORE_KEY (this app's secret).
An etag is the sha256 of the content, so every read and every save is checked end to end.
"""

import base64
import hashlib
import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class StoreError(RuntimeError):
    """The storage could not be reached, or refused. Nothing is known to be saved."""


class StoreConflict(StoreError):
    """Another save came first; nothing was written."""


def _call(function, timeout, **arguments):
    url, anon, key = (os.environ.get(name, "").strip() for name in ("APP_STORE_URL", "APP_STORE_ANON", "APP_STORE_KEY"))
    if not (url and anon and key):
        raise StoreError("Private cloud storage is not configured.")
    request = Request(
        f"{url.rstrip('/')}/rest/v1/rpc/{function}",
        data=json.dumps({"p_key": key, **arguments}).encode(),
        headers={"apikey": anon, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except HTTPError as exc:
        if exc.code == 409:
            raise StoreConflict("Another request changed this file.") from exc
        raise StoreError(f"Private cloud storage answered {exc.code}.") from exc
    except (URLError, OSError, ValueError) as exc:
        raise StoreError("Private cloud storage cannot be reached.") from exc


def read(path, timeout=15):
    """(bytes, etag) of the newest version, or (None, None) when there is none."""
    found = _call("store_get", timeout, p_path=path)
    if found is None:
        return None, None
    raw = base64.b64decode(found["data"])
    if hashlib.sha256(raw).hexdigest() != found["etag"]:
        raise StoreError("The stored file arrived damaged.")
    return raw, found["etag"]


def write(path, payload, etag=None, overwrite=False, timeout=20):
    """Create (no etag), replace exactly the version read (etag), or replace anything (overwrite). Returns the etag."""
    saved = _call("store_put", timeout, p_path=path, p_data=base64.b64encode(payload).decode("ascii"), p_etag=etag, p_overwrite=overwrite)
    if saved != hashlib.sha256(payload).hexdigest():
        raise StoreError("Private cloud storage did not confirm the save.")
    return saved
