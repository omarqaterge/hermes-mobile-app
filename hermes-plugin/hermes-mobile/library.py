"""Library: canvas documents the user chose to keep, each with a category. Independent of chats (a deleted chat
keeps them). One library for all profiles, like the canvas.

Storage: ~/.hermes/mobile/library/<id>.json. Used from two processes (the agent's `canvas` tool and the dashboard
REST API), so changes happen under an exclusive file lock and are written atomically, like canvas.py.

Pure stdlib on purpose: the plugin must load anywhere Hermes does.
"""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(os.path.expanduser("~")) / ".hermes" / "mobile" / "library"
MAX_CHARS = 400_000  # one item
MAX_ITEMS = 500
_DIR_MTIME_GUARD_NS = 2_000_000_000  # 2s coarse filesystem mtime-granularity guard
_EMPTY_ETAG = '"empty"'
_EMPTY_LIST_BYTES = b'{"items":[],"categories":{}}'

_CACHE_LOCK = threading.Lock()
_META_CACHE: Dict[str, Tuple[Tuple[int, int, int], Dict[str, Any]]] = {}  # path -> ((ino, mtime_ns, size), meta)
# (root_str, dir_stamp, entries_tuple, items_list, cats_dict, etag, raw_bytes)
_LIST_CACHE: Optional[Tuple[str, Tuple[int, int, int], Tuple[Tuple[str, int, int, int], ...], List[Dict[str, Any]], Dict[str, int], str, bytes]] = None


class LibraryError(Exception):
    """A problem worth telling the caller about (bad id, too big, library full…)."""


@contextlib.contextmanager
def _locked():
    ROOT.mkdir(parents=True, exist_ok=True)
    with open(ROOT / ".lock", "a+") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lk, fcntl.LOCK_UN)


def _path(item_id: str) -> Path:
    if not re.fullmatch(r"[a-z0-9-]{1,60}", item_id or ""):
        raise LibraryError("bad id")
    return ROOT / f"{item_id}.json"


def _write(p: Path, item: Dict[str, Any]) -> None:
    tmp = p.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(item, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)


def _category(c: str) -> str:
    c = re.sub(r"\s+", " ", (c or "").strip())[:40]
    return c or "Unsorted"


def _meta(item: Dict[str, Any]) -> Dict[str, Any]:
    return {k: item.get(k) for k in ("id", "title", "type", "lang", "category", "saved", "chars", "source")}


def _invalidate_cache(p: Optional[Path] = None) -> None:
    global _LIST_CACHE
    with _CACHE_LOCK:
        _LIST_CACHE = None
        if p is not None:
            _META_CACHE.pop(str(p), None)


def _dir_stat(d: Path) -> Optional[Tuple[int, int, int]]:
    try:
        st = os.stat(d)
        return (st.st_ino, st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _scan_dir(d: Path, dir_stamp: Optional[Tuple[int, int, int]] = None):
    try:
        if dir_stamp is None:
            dst = os.stat(d)
            dir_stamp = (dst.st_ino, dst.st_mtime_ns, dst.st_size)
        entries = []
        with os.scandir(d) as it:
            for e in it:
                if not e.name.endswith(".json"):
                    continue
                try:
                    st = e.stat()
                    entries.append((e.name, st.st_ino, st.st_mtime_ns, st.st_size))
                except OSError:
                    continue
        entries.sort(key=lambda x: x[0])
        return dir_stamp, tuple(entries)
    except OSError:
        return None, ()


def _make_etag(dir_stamp, entries) -> str:
    if not entries:
        return _EMPTY_ETAG
    h = hashlib.blake2b(repr((dir_stamp, entries)).encode("utf-8"), digest_size=12).hexdigest()
    return f'"{h}"'


def save(doc: Dict[str, Any], category: str, source_session: str = "") -> Dict[str, Any]:
    """Copy a canvas document (its current content and title) into the library."""
    content = doc.get("content") or ""
    if len(content) > MAX_CHARS:
        raise LibraryError(f"too large ({len(content):,} characters, limit {MAX_CHARS:,})")
    with _locked():
        if len(list(ROOT.glob("*.json"))) >= MAX_ITEMS:
            raise LibraryError(f"the library is full ({MAX_ITEMS} items): delete some first")
        title = (doc.get("title") or "").strip() or "Untitled"
        slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:32].strip("-") or "item"
        item = {"id": f"{slug}-{secrets.token_hex(3)}", "title": title[:120], "type": doc.get("type") or "markdown",
                "lang": doc.get("lang") or "", "category": _category(category), "saved": round(time.time(), 3),
                "chars": len(content), "content": content,
                "source": {"session": source_session or "", "doc": doc.get("id") or ""}}
        target = _path(item["id"])
        _write(target, item)
        _invalidate_cache(target)
        return _meta(item)


def _peek_cached_list():
    """1-stat dir-mtime fast-path (with 2 s granularity guard) -> (items, cats, etag, raw_bytes) or None."""
    global _LIST_CACHE
    dir_stamp = _dir_stat(ROOT)
    if dir_stamp is None:
        return [], {}, _EMPTY_ETAG, _EMPTY_LIST_BYTES
    root_str = str(ROOT)
    now_ns = time.time_ns()
    with _CACHE_LOCK:
        hit = _LIST_CACHE
        if hit is not None and hit[0] == root_str and hit[1] == dir_stamp and (now_ns - dir_stamp[1]) >= _DIR_MTIME_GUARD_NS:
            return hit[3], hit[4], hit[5], hit[6]
    dir_stamp, entries = _scan_dir(ROOT, dir_stamp)
    if dir_stamp is None:
        return [], {}, _EMPTY_ETAG, _EMPTY_LIST_BYTES
    if not entries:
        with _CACHE_LOCK:
            _LIST_CACHE = (root_str, dir_stamp, (), [], {}, _EMPTY_ETAG, _EMPTY_LIST_BYTES)
        return [], {}, _EMPTY_ETAG, _EMPTY_LIST_BYTES
    with _CACHE_LOCK:
        hit = _LIST_CACHE
        if hit is not None and hit[0] == root_str and hit[1] == dir_stamp and hit[2] == entries:
            return hit[3], hit[4], hit[5], hit[6]
    return None


def peek_list_bytes() -> Optional[Tuple[bytes, str]]:
    """Fast non-reading check for GET /library: returns (utf8_json_bytes, etag) on cache hit, else None."""
    hit = _peek_cached_list()
    if hit is None:
        return None
    return hit[3], hit[2]


def _load_list_entry() -> Tuple[List[Dict[str, Any]], Dict[str, int], str, bytes]:
    global _LIST_CACHE
    hit = _peek_cached_list()
    if hit is not None:
        return hit
    dir_stamp, entries = _scan_dir(ROOT)
    if dir_stamp is None or not entries:
        if dir_stamp is not None:
            with _CACHE_LOCK:
                _LIST_CACHE = (str(ROOT), dir_stamp, (), [], {}, _EMPTY_ETAG, _EMPTY_LIST_BYTES)
        return [], {}, _EMPTY_ETAG, _EMPTY_LIST_BYTES
    root_str = str(ROOT)
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for name, ino, mtime_ns, size in entries:
        p = ROOT / name
        p_str = str(p)
        seen.add(p_str)
        stamp = (ino, mtime_ns, size)
        with _CACHE_LOCK:
            mhit = _META_CACHE.get(p_str)
        if mhit is not None and mhit[0] == stamp:
            out.append(mhit[1])
            continue
        try:
            meta = _meta(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
        with _CACHE_LOCK:
            if len(_META_CACHE) >= MAX_ITEMS * 2:
                _META_CACHE.clear()
            _META_CACHE[p_str] = (stamp, meta)
        out.append(meta)
    out.sort(key=lambda m: m.get("saved") or 0, reverse=True)
    cats = categories(out)
    etag = _make_etag(dir_stamp, entries)
    raw_bytes = json.dumps({"items": out, "categories": cats}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with _CACHE_LOCK:
        stale = [k for k in _META_CACHE if k.startswith(root_str + os.sep) and k not in seen]
        for k in stale:
            _META_CACHE.pop(k, None)
        _LIST_CACHE = (root_str, dir_stamp, entries, out, cats, etag, raw_bytes)
    return out, cats, etag, raw_bytes


def list_items_bytes() -> Tuple[bytes, str]:
    """Return pre-serialized (utf8_json_bytes, etag) for GET /library."""
    _, _, etag, raw_bytes = _load_list_entry()
    return raw_bytes, etag


def list_items() -> List[Dict[str, Any]]:
    """Every item without its content, newest first."""
    items, _, _, _ = _load_list_entry()
    return [dict(m) for m in items]


def categories(items: Optional[List[Dict[str, Any]]] = None) -> Dict[str, int]:
    """{category: item count}, sorted by name."""
    counts: Dict[str, int] = {}
    for m in (list_items() if items is None else items):
        counts[m["category"]] = counts.get(m["category"], 0) + 1
    return dict(sorted(counts.items(), key=lambda kv: kv[0].lower()))


def get(item_id: str) -> Dict[str, Any]:
    p = _path(item_id)
    if not p.exists():
        raise LibraryError("no such item")
    return json.loads(p.read_text(encoding="utf-8"))


def update(item_id: str, title: str = "", category: str = "") -> Dict[str, Any]:
    """Rename and/or move to another category (blank = unchanged)."""
    with _locked():
        item = get(item_id)
        if (title or "").strip():
            item["title"] = title.strip()[:120]
        if (category or "").strip():
            item["category"] = _category(category)
        target = _path(item_id)
        _write(target, item)
        _invalidate_cache(target)
        return _meta(item)


def delete(item_id: str) -> None:
    p = _path(item_id)
    with _locked():
        with contextlib.suppress(FileNotFoundError):
            p.unlink()
        _invalidate_cache(p)
