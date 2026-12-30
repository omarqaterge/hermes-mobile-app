"""Canvas gallery: every canvas document of every chat (all profiles) in one list, grouped by type (HTML, Markdown,
Code…), searchable by title and content, each with the chat it was made in. Nothing is copied: the gallery reads
the canvas store (canvas.py) and the chats' state.db files read-only.

Older app versions kept saved copies in a separate Library (library.py); those items are listed too
(`saved: true`) so nobody loses them.

Pure stdlib on purpose: the plugin must load anywhere Hermes does.
"""

from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import json
import os
import re
import sqlite3
import sys
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent

# The gallery's categories: what a document is.
KIND = {"html": "HTML", "markdown": "Markdown", "code": "Code", "text": "Text", "json": "JSON", "csv": "CSV",
        "svg": "SVG", "mermaid": "Mermaid"}

_DIR_MTIME_GUARD_NS = 2_000_000_000  # 2s coarse filesystem mtime-granularity guard
_CACHE_LOCK = threading.Lock()
_SESSION_COLS_CACHE: Dict[Tuple[str, int], frozenset] = {}
_ITEM_CACHE: OrderedDict[str, Tuple[Tuple[int, int, int], Dict[str, Any]]] = OrderedDict()
_ITEM_CACHE_MAX = 512
_CHATS_CACHE: Optional[Tuple[Tuple, Dict[str, Dict[str, Any]]]] = None
_DEFAULT_LIST_CACHE: Optional[Tuple[Tuple, Dict[str, Any], bytes, str]] = None
_WANT_SESSION_COLS = ("id", "title", "last_activity_at", "started_at", "archived", "hidden")


def _mod(name: str, file: str):
    """A sibling module loaded by path (the plugin isn't an importable package), shared with the other loaders."""
    mod = sys.modules.get(name)
    if mod is None:
        spec = importlib.util.spec_from_file_location(name, HERE / file)
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
    return mod


def canvas():
    return _mod("hm_canvas", "canvas.py")


def _library():
    return _mod("hm_library", "library.py")


def _session_cols(con: sqlite3.Connection, db_path: str) -> frozenset:
    try:
        ino = os.stat(db_path).st_ino
    except OSError:
        ino = 0
    key = (db_path, ino)
    with _CACHE_LOCK:
        cols = _SESSION_COLS_CACHE.get(key)
    if cols is not None:
        return cols
    cols = frozenset(r[1] for r in con.execute("PRAGMA table_info(sessions)").fetchall())
    with _CACHE_LOCK:
        if len(_SESSION_COLS_CACHE) >= 32:
            _SESSION_COLS_CACHE.clear()
        _SESSION_COLS_CACHE[key] = cols
    return cols


def _path_stamp(p: Path):
    try:
        st = os.stat(p)
        return (st.st_ino, st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _chats_stamp_and_dbs():
    profs = _mod("hm_chat_search", "chat_search.py").profiles()
    dbs = sorted(profs.items())
    stamps = tuple((prof, str(db), _path_stamp(Path(db)), _path_stamp(Path(f"{db}-wal"))) for prof, db in dbs)
    return stamps, dbs


def _chats() -> Dict[str, Dict[str, Any]]:
    """{chat id: {profile, title, last_active, archived}} over every profile's state.db (stamp-cached)."""
    global _CHATS_CACHE
    stamps, dbs = _chats_stamp_and_dbs()
    with _CACHE_LOCK:
        hit = _CHATS_CACHE
        if hit is not None and hit[0] == stamps:
            return hit[1]
    out: Dict[str, Dict[str, Any]] = {}
    for prof, db in dbs:
        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
        except sqlite3.Error:
            continue
        try:
            cols = _session_cols(con, str(db))
            select_cols = [c for c in _WANT_SESSION_COLS if c in cols]
            if "id" not in select_cols:
                continue
            idx = {c: i for i, c in enumerate(select_cols)}
            i_id = idx["id"]
            i_title = idx.get("title")
            i_last = idx.get("last_activity_at")
            i_start = idx.get("started_at")
            i_arch = idx.get("archived")
            i_hid = idx.get("hidden")
            for r in con.execute(f"SELECT {', '.join(select_cols)} FROM sessions"):
                hidden = (bool(r[i_arch]) if i_arch is not None else False) or (
                    bool(r[i_hid]) if i_hid is not None else False
                )
                last_active = (r[i_last] if i_last is not None else None) or (r[i_start] if i_start is not None else None)
                out[r[i_id]] = {
                    "profile": prof,
                    "title": (r[i_title] if i_title is not None else "") or "",
                    "last_active": last_active,
                    "archived": hidden,
                }
        except sqlite3.Error:
            pass
        finally:
            con.close()
    with _CACHE_LOCK:
        _CHATS_CACHE = (stamps, out)
    return out


# markup characters; "-" and "_" only when not inside a word (so "zebra-probe" and "snake_case" stay searchable)
_MD = re.compile(r"[#>*`~|\[\]()!]+|(?<!\w)[-_]+|[-_]+(?!\w)")
_TAG = re.compile(r"<(script|style)[^>]*>.*?</\1>|<[^>]+>", re.S | re.I)


def plain_text(doc_type: str, content: str) -> str:
    """The document's words without markup: what search looks in (none for images and diagrams)."""
    text = content or ""
    if doc_type in ("svg", "mermaid"):
        return ""
    if doc_type == "html":
        m = re.search(r"<title[^>]*>(.*?)</title>", text, re.S | re.I)
        body = re.search(r"<body[^>]*>(.*)", text, re.S | re.I)
        text = _TAG.sub(" ", body.group(1) if body else text)
        if m and not text.strip():
            text = m.group(1)
    elif doc_type in ("markdown", "text"):
        text = _MD.sub(" ", text)
    return re.sub(r"\s+", " ", text).strip()


def snippet(doc_type: str, content: str, title: str = "", n: int = 140, words: List[str] = ()) -> str:
    """A line or two of plain text to recognise the document by: around the first search word when searching,
    else its start without the title repeated (a markdown note usually opens with it as a heading)."""
    if doc_type in ("markdown", "text"):
        content = re.sub(r"\A\s*#{1,6} [^\n]*\n", "", content or "")
    text = plain_text(doc_type, content)
    if words:
        at = min((i for i in (text.lower().find(w) for w in words) if i >= 0), default=-1)
        if at > 40:
            text = "…" + text[at - 30:].lstrip()
    elif title and text.lower().startswith(title.strip().lower()):
        text = text[len(title.strip()):].lstrip(" :-–")
    return text[:n] + ("…" if len(text) > n else "")


def _snippet_from_plain(text: str, title: str = "", n: int = 140, words: List[str] = ()) -> str:
    if words:
        low = text.lower()
        at = min((i for i in (low.find(w) for w in words) if i >= 0), default=-1)
        if at > 40:
            text = "…" + text[at - 30:].lstrip()
    elif title and text.lower().startswith(title.strip().lower()):
        text = text[len(title.strip()):].lstrip(" :-–")
    return text[:n] + ("…" if len(text) > n else "")


def _cached_entry(cache_key: str, stamp: Tuple[int, int, int], loader) -> Dict[str, Any] | None:
    with _CACHE_LOCK:
        hit = _ITEM_CACHE.get(cache_key)
        if hit is not None and hit[0] == stamp:
            _ITEM_CACHE.move_to_end(cache_key)
            return hit[1]
    val = loader()
    if val is None:
        return None
    with _CACHE_LOCK:
        _ITEM_CACHE[cache_key] = (stamp, val)
        _ITEM_CACHE.move_to_end(cache_key)
        while len(_ITEM_CACHE) > _ITEM_CACHE_MAX:
            _ITEM_CACHE.popitem(last=False)
    return val


def _build_search_fields(t: str, title: str, content: str) -> Tuple[str, str, str]:
    pt = plain_text(t, content)
    hay = f"{title} {pt}".lower()
    snip_src = plain_text(t, re.sub(r"\A\s*#{1,6} [^\n]*\n", "", content or "")) if t in ("markdown", "text") else pt
    return hay, snip_src, _snippet_from_plain(snip_src, title)


def list_all(q: str = "") -> Dict[str, Any]:
    """{items, categories}: newest first; categories = {type label: count}, in KIND order. `q`: every word must be in
    the title or the text (case-insensitive)."""
    cv = canvas()
    chats = _chats()
    words = [w for w in (q or "").lower().split() if w]
    items: List[Dict[str, Any]] = []
    root = cv.ROOT
    if root.exists():
        try:
            chat_dirs = list(os.scandir(root))
        except OSError:
            chat_dirs = []
        for cd in chat_dirs:
            if not cd.is_dir():
                continue
            sid = cd.name
            try:
                files = list(os.scandir(cd.path))
            except OSError:
                continue
            for fe in files:
                if not fe.name.endswith(".json"):
                    continue
                try:
                    st = fe.stat()
                    stamp = (st.st_ino, st.st_mtime_ns, st.st_size)
                except OSError:
                    continue
                p_str = fe.path

                def _load_canvas(path=p_str, session_id=sid):
                    try:
                        d = json.loads(Path(path).read_text(encoding="utf-8"))
                    except Exception:
                        return None
                    t = d.get("type") or "markdown"
                    title = d.get("title") or "Untitled"
                    content = d.get("content") or ""
                    versions = d.get("versions") or []
                    hay, snip_src, def_snip = _build_search_fields(t, title, content)
                    return {
                        "meta": {
                            "key": f"{session_id}/{d.get('id')}", "session": session_id, "doc": d.get("id"),
                            "title": title, "type": t, "lang": d.get("lang", ""),
                            "category": KIND.get(t, "Text"), "created": d.get("created", 0),
                            "updated": d.get("updated", 0), "by": versions[-1].get("by", "") if versions else "",
                            "chars": len(content),
                        },
                        "hay": hay, "snip_src": snip_src, "def_snip": def_snip,
                    }

                rec = _cached_entry(f"c:{p_str}", stamp, _load_canvas)
                if rec is None:
                    continue
                if words and not all(w in rec["hay"] for w in words):
                    continue
                snip = _snippet_from_plain(rec["snip_src"], rec["meta"]["title"], words=words) if words else rec["def_snip"]
                items.append({**rec["meta"], "snippet": snip, "chat": chats.get(sid)})
    with contextlib.suppress(Exception):
        lib = _library()
        lib_root = lib.ROOT
        if lib_root.exists():
            for fe in os.scandir(lib_root):
                if not fe.name.endswith(".json"):
                    continue
                try:
                    st = fe.stat()
                    stamp = (st.st_ino, st.st_mtime_ns, st.st_size)
                except OSError:
                    continue
                p_str = fe.path

                def _load_lib(path=p_str):
                    try:
                        item = json.loads(Path(path).read_text(encoding="utf-8"))
                    except Exception:
                        return None
                    iid = item.get("id")
                    if not iid:
                        return None
                    t = item.get("type") or "markdown"
                    title = item.get("title") or "Untitled"
                    body = item.get("content") or ""
                    sid = (item.get("source") or {}).get("session") or ""
                    hay, snip_src, def_snip = _build_search_fields(t, title, body)
                    return {
                        "meta": {
                            "key": f"lib:{iid}", "session": sid, "doc": "", "lib": iid, "saved": True,
                            "title": title, "type": t, "lang": item.get("lang", ""),
                            "category": KIND.get(t, "Text"), "created": item.get("saved", 0),
                            "updated": item.get("saved", 0), "by": "", "chars": item.get("chars", len(body)),
                        },
                        "hay": hay, "snip_src": snip_src, "def_snip": def_snip,
                    }

                rec = _cached_entry(f"l:{p_str}", stamp, _load_lib)
                if rec is None:
                    continue
                if words and not all(w in rec["hay"] for w in words):
                    continue
                sid = rec["meta"]["session"]
                snip = _snippet_from_plain(rec["snip_src"], rec["meta"]["title"], words=words) if words else rec["def_snip"]
                items.append({**rec["meta"], "snippet": snip, "chat": chats.get(sid) if sid else None})
    items.sort(key=lambda i: i.get("updated") or 0, reverse=True)
    counts = {label: 0 for label in dict.fromkeys(KIND.values())}
    for i in items:
        counts[i["category"]] = counts.get(i["category"], 0) + 1
    return {"items": items, "categories": {k: v for k, v in counts.items() if v}}


def _dir_fast_stamp(d: Path, now_ns: int):
    """Dir-mtime fast stamp (with 2 s granularity guard that includes .json file stamps on recent writes)."""
    dst = _path_stamp(d)
    if dst is None:
        return None
    if (now_ns - dst[1]) >= _DIR_MTIME_GUARD_NS:
        return (dst, None)
    entries = []
    try:
        with os.scandir(d) as it:
            for fe in it:
                if not fe.name.endswith(".json"):
                    continue
                try:
                    st = fe.stat()
                    entries.append((fe.name, st.st_ino, st.st_mtime_ns, st.st_size))
                except OSError:
                    continue
    except OSError:
        return (dst, ())
    entries.sort(key=lambda x: x[0])
    return (dst, tuple(entries))


def _gallery_stamp() -> Tuple:
    now_ns = time.time_ns()
    cv = canvas()
    cv_root = cv.ROOT
    cv_root_stamp = _path_stamp(cv_root)
    chat_stamps = []
    if cv_root_stamp is not None:
        try:
            with os.scandir(cv_root) as it:
                for cd in it:
                    if cd.is_dir():
                        chat_stamps.append((cd.name, _dir_fast_stamp(Path(cd.path), now_ns)))
        except OSError:
            pass
    chat_stamps.sort(key=lambda x: x[0])
    lib_root_str = ""
    lib_stamp = None
    with contextlib.suppress(Exception):
        lib = _library()
        lib_root_str = str(lib.ROOT)
        lib_stamp = _dir_fast_stamp(lib.ROOT, now_ns)
    db_stamps, _ = _chats_stamp_and_dbs()
    return (str(cv_root), cv_root_stamp, tuple(chat_stamps), lib_root_str, lib_stamp, db_stamps)


def _bytes_etag(raw: bytes) -> str:
    return f'"{hashlib.blake2b(raw, digest_size=12).hexdigest()}"'


def peek_list_all_bytes(q: str = "") -> Optional[Tuple[bytes, str]]:
    """Fast dir-mtime stamp check for default GET /gallery (q=='') -> (utf8_json_bytes, etag) or None."""
    if (q or "").strip():
        return None
    stamp = _gallery_stamp()
    with _CACHE_LOCK:
        hit = _DEFAULT_LIST_CACHE
        if hit is not None and hit[0] == stamp:
            return hit[2], hit[3]
    return None


def list_all_bytes(q: str = "") -> Tuple[bytes, str]:
    """Return pre-serialized (utf8_json_bytes, etag) for GET /gallery."""
    global _DEFAULT_LIST_CACHE
    q_clean = (q or "").strip()
    if not q_clean:
        stamp = _gallery_stamp()
        with _CACHE_LOCK:
            hit = _DEFAULT_LIST_CACHE
            if hit is not None and hit[0] == stamp:
                return hit[2], hit[3]
        data = list_all("")
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = _bytes_etag(raw)
        with _CACHE_LOCK:
            _DEFAULT_LIST_CACHE = (stamp, data, raw, etag)
        return raw, etag
    data = list_all(q)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return raw, _bytes_etag(raw)
