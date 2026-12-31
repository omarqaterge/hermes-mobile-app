"""Hermux companion plugin (runs inside Hermes on the phone).

Sends Hermes's activity to the Hermux app, which posts every notification with its own
icon and keeps a pinned status line ("Running `ls /sdcard`", "Thinking…", "Ready"):

  status    what Hermes is doing now (throttled; "Ready" when every turn has finished)
  reply     a turn finished (preview; tap opens that chat)
  approval  a command needs approval          ask   Hermes asks a question (clarify tool)
  learning  a skill or memory was changed (incl. the background self-improvement review)
  cron      a scheduled job finished          error a turn failed

Transport: HTTP POST to the app's loopback listener (127.0.0.1:9121) after local authentication (local_auth.py): the
listener first proves it holds the shared key the app writes to Termux's ~/.hermes-mobile/key, then the request is
signed with it; the key itself is never sent, and a listener that doesn't prove it gets nothing. If the app isn't
running, urgent events (approval, ask) fall back to a plain Termux:API notification so they are never missed; if
something answers without the proof, the fallback says so in plain words (at most once an hour) and holds none of the
event's text.
"""

import contextlib
import errno
import json
import math
import os
import queue
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

KEY_FILE = Path("/data/data/com.termux/files/home/.hermes-mobile/key")
APP_COMPONENT = "com.omarqaterge.hermesmobile/.MainActivity"
NOTIFY_BIN = shutil.which("termux-notification") or "/data/data/com.termux/files/usr/bin/termux-notification"
STATUS_MIN_INTERVAL = 1.0  # seconds between status updates sent to the app
HEARTBEAT = 15  # seconds; the app expires a "working" status after ~3 missed beats
STALE_AFTER = 180  # a session with no activity for this long is considered finished
TOOL_STALE_AFTER = 1800  # ... unless it is inside a tool call (a long command fires no hooks until it ends)
FAIL_GRACE = 6.0  # seconds after a final API error before "failed" is notified (Hermes may still fall back to another provider)

_lock = threading.Lock()
_last_text: dict = {}  # session_id -> legacy fallback text (tests may assign directly)
_last_text_owner: dict = {}  # session_id -> (turn_key, text) written by _remember_reply (so turns never steal or wipe each other)
_turn_replies: dict = {}  # (session_id, turn_key) -> (source, text); post_llm_call beats stream_end
_ended_turns: dict = {}  # (session_id, turn_key) -> True; bounded to 256 so late workers/streams can't write or wipe
_subagents: dict = {}  # sub-agent session id -> the session that started it ("" unknown), newest last; see _note_subagent
_nested: dict = {}  # running sub-agent's session id -> (its top chat, profile, until); see _nested_begin
_waiting: dict = {}  # (chat id, kind, who) -> an open request of that chat, for GET /activity's `waiting`; see _wait_begin
_active: dict = {}  # session_id -> {"text", "ts", "profile"}
_last_end: dict = {}  # session_id -> when its last real turn ended (session_end); bounded by _note_end
_turn_started: dict = {}  # session id -> when its turn began (diagnostic log); bounded by _note_start
MAX_SUBAGENTS = 1024  # sub-agent ids remembered; a sub-agent finishes long before this many newer ones start
MAX_WAITING = 64  # open requests remembered; the oldest go
WAIT_LONGEST = 86400  # a request with no time limit (Hermes's timeout set to 0) stops being listed after this long
NESTED_LONGEST = 6 * 3600  # s a running sub-agent is counted when its end is never reported
WAIT_KINDS = ("approval", "phone_data", "question")  # all a `waiting` entry can say it is
WAIT_WHO = ("", "A sub-agent")  # and who can be asking: anything else in the file was not written by this plugin
PHONE_DATA_COMMAND = "<phone_data> (plugin approval rule)"  # the label Hermes gives the phone data tool's approval
MAX_LAST_END = 256  # chats whose last turn end is remembered (only the next FAIL_GRACE seconds matter)
MAX_TURN_STARTS = 256  # turns whose start is remembered; a chat with a status entry is never dropped to make room
_review_turns: set = set()  # turn ids of Hermes's background self-review (memory / skills), not user turns
ACTIVITY_FILE = os.path.join(os.path.expanduser("~"), ".hermes", "mobile", "activity.json")
ACTIVITY_LOCK_TRIES = 5  # tries for the file's lock before writing without it
ACTIVITY_LOCK_WAIT = 0.02  # seconds between them: a hook waits 0.08 s at most
ACTIVITY_MAX_BYTES = 1 << 20  # far more than the plugin writes; a bigger file is not read
ACTIVITY_FUTURE_S = 60  # an entry dated further ahead than this was not written by a hook, and would never age out
ACTIVITY_MAX_PROCESSES = 64  # live process entries in the file, this one included: a real phone has a handful
ACTIVITY_MAX_LOOKUPS = 1024  # /proc lookups per write, so a file full of forged entries costs a hook little
PROC_DIR = "/proc"
ACTIVITY_REPLACE_ERRORS = (errno.ELOOP, errno.ENXIO, errno.EACCES, errno.EPERM)  # retrying won't help: replace the file
REVIEW_STALE = 60  # background work that stops reporting for this long is over (it fires no session_end)
_btw_turns: set = set()  # turn ids of /btw side questions (a fork on the same session, like the review)
_status_dirty = threading.Event()
_status_changed = False  # guarded by _lock so a hook between wait() and clear() is never lost
_activity_dirty = False  # coalesced activity.json writes inside _status_loop
_key_cache: dict = {}  # _key(): its local_auth.KeyFile reader
_PROC_ID = f"{os.getpid()}-{secrets.token_hex(4)}"  # unique per plugin process (survives pid reuse across restarts)
_turn_seq = 0  # monotonic per-process turn counter under _lock


def _active_turn_id(session_id: str) -> str:
    """The current turn id for a running chat in this process, or '' when none is active."""
    if not session_id:
        return ""
    with _lock:
        cur = _active.get(session_id)
        return str((cur.get("turn") or {}).get("id") or "") if cur else ""


def _register_turn_lookup(fn) -> None:
    """Register this plugin load's active-turn lookup in-process without clobbering other loads."""
    reg = sys.modules.setdefault("hm_plugin", types.SimpleNamespace())
    reg_lock = reg.__dict__.setdefault("_turn_lookups_lock", threading.Lock())
    with reg_lock:
        lookups = reg.__dict__.setdefault("_turn_lookups", [])
        if fn not in lookups:
            lookups.append(fn)
            if len(lookups) > 64:
                del lookups[:-64]


_register_turn_lookup(_active_turn_id)


def _profile() -> str:
    home = os.environ.get("HERMES_HOME", "")
    return Path(home).name if "/profiles/" in home else "default"


def _chat_title(session_id: str) -> str:
    """The chat's title from this profile's state.db (read-only), '' when unknown."""
    if not session_id:
        return ""
    try:
        import sqlite3

        home = os.environ.get("HERMES_HOME") or os.path.join(os.path.expanduser("~"), ".hermes")
        db = sqlite3.connect(f"file:{os.path.join(home, 'state.db')}?mode=ro", uri=True, timeout=1.5)
        try:
            row = db.execute("SELECT title FROM sessions WHERE id = ?", (session_id,)).fetchone()
        finally:
            db.close()
        # A branched chat is titled with a leading branch mark (U+2387) then the name; notifications show the plain name.
        return _short(((row[0] if row else "") or "").lstrip("\u2387 ").strip(), 60)
    except Exception:
        return ""


def _key() -> str:
    """The shared key, read again only when the file changes (local_auth.KeyFile: by inode, modification time in ns
    and size, so a key replaced within the same second or by a rename is read again; an empty file is never kept)."""
    reader = _key_cache.get("reader")
    if reader is None:
        try:
            reader = _load("hm_local_auth", "local_auth.py").KeyFile(lambda: KEY_FILE)
        except Exception:
            try:
                return KEY_FILE.read_text().strip()
            except OSError:
                return ""
        _key_cache["reader"] = reader
    return reader.read()


_dbg_marker_checked: float = 0.0
_dbg_marker_on: bool = False
_DBG_MARKER_TTL = 30.0


def _dbg_enabled() -> bool:
    global _dbg_marker_checked, _dbg_marker_on
    if os.environ.get("HERMES_MOBILE_DEBUG") == "1":
        return True
    now = time.monotonic()
    if now - _dbg_marker_checked >= _DBG_MARKER_TTL:
        _dbg_marker_checked = now
        try:
            _dbg_marker_on = os.path.exists(os.path.join(os.path.expanduser("~"), ".hermes", "mobile", "debug"))
        except OSError:
            _dbg_marker_on = False
    return _dbg_marker_on


def _dbg(msg: str) -> None:
    """Status-chip trace, for diagnosing a chip stuck on "Thinking": ~/.hermes/logs/mobile-status.log."""
    if not _dbg_enabled():
        return
    try:
        path = os.path.join(os.path.expanduser("~"), ".hermes", "logs", "mobile-status.log")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if os.path.exists(path) and os.path.getsize(path) > 200_000:
            os.replace(path, path + ".1")
        with open(path, "a") as f:
            f.write(f"{time.strftime('%H:%M:%S')} pid={os.getpid()} {msg}\n")
    except Exception:
        pass


def _event(area: str, name: str, **fields) -> None:
    """One line in the diagnostic log (diag.py checks every part: no free text). Never raises."""
    try:
        _diag().event(area, name, **fields)
    except Exception:
        pass


def _alias(session_id) -> str:
    """The chat's short name in the diagnostic log, not its ID."""
    try:
        return _diag().alias(session_id)
    except Exception:
        return "none"


def _reason(text):
    """Only the name of a reason, for the diagnostic log."""
    try:
        return _diag().reason_name(text)
    except Exception:
        return None


def _local_auth():
    """local_auth.py (local authentication), or None when it can't be loaded: then nothing is sent to the app."""
    try:
        return _load("hm_local_auth", "local_auth.py")
    except Exception:
        return None


# Local authentication for the events port: every POST /event first verifies the app's listener (its proof under the
# shared key, on the same connection) and is then signed; the key itself never goes on the wire, and nothing is sent to
# a listener that doesn't verify. `_events` holds the per-port state: the back-off after a failed verification, the
# reason of the last failure (its fallback wording), and when the fallback notification was last shown.
EVENTS_PORT = 9121
FALLBACK_EVERY = 3600.0  # the "didn't answer correctly" notification, at most once an hour
FALLBACK_UNVERIFIED = ("Hermux didn't answer correctly",
                       "Hermes sent nothing to it. Open Hermux; if this stays, restart the phone.")
FALLBACK_OLD_APP = ("Update the Hermux app",
                    "This Hermes plugin needs a newer Hermux app, so Hermes sent it nothing. If Hermux is up to date, "
                    "restart the phone.")
_events: dict = {"backoff": None, "why": "", "fallback_at": None, "lock": threading.Lock()}


def _unverified(port: str, why: str) -> None:
    """The fixed-shape diagnostic event for a failed verification (never a key, key id, nonce or proof)."""
    _event("local", "unverified", port=port, why=why, side="plugin")


def _post_status(event: dict) -> str:
    """Sends one event to the app after a verified hello: "ok", "refused" (the app answered, not 2xx), "none" (nothing
    listens: the app isn't running) or "unverified" (something answered but didn't prove the key; nothing was sent)."""
    key = _key()
    la = _local_auth()
    if not key or la is None:
        return "none" if la is not None else "unverified"
    st = _events
    with st["lock"]:
        if st["backoff"] is None:
            st["backoff"] = la.Backoff()
        backoff = st["backoff"]
    if not backoff.ready():
        return "unverified"  # still waiting after a failed verification: nothing is tried, nothing sent
    body = json.dumps(event).encode()
    for attempt in (0, 1):
        try:
            answer = la.session("events", EVENTS_PORT, key, timeout=2).request("POST", "/event", body)
        except la.Unverified as e:
            if e.why in ("unknown_kid", "refused") and attempt == 0:
                again = _key()  # the key file may have just changed (a new key): read it again, and try once more
                if again and again != key:
                    key = again
                    continue
            if e.why == "no_answer":
                with st["lock"]:
                    first = st["why"] != "no_answer"
                    st["why"] = "no_answer"
                if first:
                    _unverified("events", "no_answer")
                return "none"
            backoff.failed()
            with st["lock"]:
                st["why"] = e.why
            _unverified("events", e.why)
            return "unverified"
        except (OSError, ValueError):
            return "refused"  # verified, but its answer broke: the app is ours, so no back-off
        backoff.ok()
        with st["lock"]:
            st["why"] = ""
        return "ok" if 200 <= answer.status < 300 else "refused"
    return "unverified"


_last_post = threading.local()  # this thread's last _post_status result, for _send's choice of fallback


def _post(event: dict) -> bool:
    result = _post_status(event)
    _last_post.result = result
    return result == "ok"


def _fallback_text(event: dict) -> tuple:
    """Title and body for a Termux:API fallback notification. When the event is from a phone-data chat or is a
    phone-data approval, returns plain generic text with no command, description, hex or chat content."""
    kind = str(event.get("kind") or "")
    phone_data = bool(event.get("phone_data")) or (
        kind == "approval" and (
            event.get("command") == PHONE_DATA_COMMAND
            or str(event.get("what") or "").startswith("phone_data:")
            or str(event.get("body") or "").startswith("phone_data:")
        )
    )
    if phone_data:
        if kind == "approval":
            return "Approval needed", "Open Hermux to review an approval request"
        if kind == "ask":
            return "Hermux asks", "Hermes has a question, open Hermux to answer"
        if kind == "error":
            return "Hermux", "Open Hermux to check a failed turn"
        if kind == "cron":
            return "Hermux", "Open Hermux to check a scheduled job"
        if kind == "learning":
            return "Hermux", "Learned something new"
        return "Hermux", "Open Hermux to view this message"
    return event.get("title", "Hermux"), event.get("body", "")


def _termux_fallback(event: dict) -> None:
    session = event.get("session") or ""
    action = f"am start -n {APP_COMPONENT}" + (f" --es session {session}" if session else "")
    title, content = _fallback_text(event)
    try:
        subprocess.Popen([NOTIFY_BIN, "--id", f"hm-{event.get('kind')}-{session}", "--title", title,
                          "--content", content, "--action", action, "--priority", "high"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
    except Exception:
        pass


def _unverified_fallback() -> None:
    """An urgent event found the app's port answering without a valid proof: one Termux:API notification in plain
    words, at most once an hour, with none of the event's own text (nothing about the request goes anywhere). An app
    that doesn't speak the hello yet (no_hello) is asked to be updated."""
    st = _events
    now = time.monotonic()
    with st["lock"]:
        if st["fallback_at"] is not None and now - st["fallback_at"] < FALLBACK_EVERY:
            return
        st["fallback_at"] = now
        why = st["why"]
    title, body = FALLBACK_OLD_APP if why == "no_hello" else FALLBACK_UNVERIFIED
    _termux_fallback({"kind": "local", "title": title, "body": body, "session": ""})


_send_q: queue.Queue = queue.Queue(maxsize=256)
_send_worker_started = False
_send_worker_lock = threading.Lock()


def _send_loop() -> None:
    while True:
        event, urgent = _send_q.get()  # blocks with timeout=None (0 idle wakeups)
        try:
            _last_post.result = "none"
            if _post(event) or not urgent:
                continue
            if getattr(_last_post, "result", "none") == "unverified":
                _unverified_fallback()  # something answered without the proof: plain words only, at most once an hour
            else:
                _termux_fallback(event)  # the app isn't running (or turned it down): the request as a Termux notification
        except Exception:
            pass


def _ensure_send_worker() -> None:
    global _send_worker_started
    if _send_worker_started:
        return
    with _send_worker_lock:
        if not _send_worker_started:
            threading.Thread(target=_send_loop, daemon=True, name="hermes-mobile-send").start()
            _send_worker_started = True


def _send(kind: str, title: str = "Hermux", body: str = "", session: str = "", urgent: bool = False, **extra) -> None:
    """Fire-and-forget: never block a turn on notification delivery."""
    event = {"kind": kind, "title": title, "body": " ".join((body or "").split())[:500], "session": session or "",
             "profile": _profile(), **extra}
    _ensure_send_worker()
    try:
        _send_q.put_nowait((event, bool(urgent)))
    except queue.Full:
        if urgent:
            with contextlib.suppress(queue.Empty):
                _send_q.get_nowait()
            with contextlib.suppress(queue.Full):
                _send_q.put_nowait((event, True))


# ── pinned status line ──────────────────────────────────────

@contextlib.contextmanager
def _activity_lock():
    """Holds the activity file's lock, so one process's read, change and replace can't lose another's. It never hangs a
    hook: a few short tries, then on without it, as also when this system has no working file locks."""
    fd = None
    try:
        import fcntl

        fd = os.open(ACTIVITY_FILE + ".lock", os.O_CREAT | os.O_RDWR | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0), 0o600)
        for attempt in range(ACTIVITY_LOCK_TRIES):
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if attempt + 1 < ACTIVITY_LOCK_TRIES:
                    time.sleep(ACTIVITY_LOCK_WAIT)
    except (ImportError, OSError):
        pass
    try:
        yield
    finally:
        if fd is not None:
            os.close(fd)  # closing lets go of the lock


def _read_activity():
    """The file's entries, or None after a temporary failure (too many open files, an I/O error): the caller then leaves
    the file alone, so a brief failure wipes nobody's open requests. No file means no entries, and so does one that isn't
    what this plugin writes (not a regular file, too big, not a JSON object, one this user may not read): it is replaced, and nothing from an older read comes back, because
    that could revive a request already answered. It never blocks, even on a named pipe put in the file's place."""
    try:
        fd = os.open(ACTIVITY_FILE, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0))
    except FileNotFoundError:
        return {}
    except OSError as e:
        return {} if e.errno in ACTIVITY_REPLACE_ERRORS else None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > ACTIVITY_MAX_BYTES:
            return {}
        raw = b""
        while len(raw) <= ACTIVITY_MAX_BYTES:
            part = os.read(fd, 65536)
            if not part:
                break
            raw += part
    except OSError as e:
        return {} if e.errno in ACTIVITY_REPLACE_ERRORS else None
    finally:
        os.close(fd)
    if len(raw) > ACTIVITY_MAX_BYTES:
        return {}
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def _is_number(v) -> bool:
    try:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    except OverflowError:  # an integer too big for a float
        return False


def _is_text(v) -> bool:
    """A string that can be sent: one holding a lone surrogate passes `str` but can't be encoded, and would break the answer."""
    if not isinstance(v, str):
        return False
    try:
        v.encode("utf-8")
        return True
    except UnicodeError:
        return False


def _item_ok(it) -> bool:
    return isinstance(it, dict) and _is_number(it.get("ts")) and bool(it.get("session")) and all(_is_text(it.get(k)) for k in ("session", "text", "short", "profile"))


def _wait_entry_ok(pid, w, now: float) -> bool:
    """The file can be edited by anything running as this user (an agent's command too), so an entry counts only if it
    is what _wait_begin writes: a process id, a known kind and who, and a time limit no further off than ours."""
    try:
        return (str(pid).isdigit() and isinstance(w, dict) and _is_text(w.get("session")) and bool(w["session"])
                and (not isinstance(w.get("profile"), str) or _is_text(w["profile"]))
                and isinstance(w.get("kind"), str) and w["kind"] in WAIT_KINDS
                and isinstance(w.get("who"), str) and w["who"] in WAIT_WHO
                and _is_number(w.get("since")) and _is_number(w.get("until")) and now < w["until"] <= now + WAIT_LONGEST)
    except Exception:
        return False


def _kept_wait(w: dict, now: float) -> dict:
    count, last, profile = w.get("open"), w.get("last"), w.get("profile")
    max_t = now + ACTIVITY_FUTURE_S
    since_c = min(max(w["since"], 0.0), max_t)
    last_c = min(max(last, 0.0), max_t) if _is_number(last) else since_c
    return {"session": w["session"], "kind": w["kind"], "who": w["who"], "profile": profile if isinstance(profile, str) else "",
            "since": since_c, "until": w["until"], "open": count if type(count) is int and 1 <= count <= MAX_WAITING else 1,
            "last": last_c}


def _pid_alive(pid) -> bool:
    """Whether a process entry's owner still runs. Without /proc (not on a phone) nothing can be said, so it counts as alive."""
    return not os.path.isdir(PROC_DIR) or os.path.exists(os.path.join(PROC_DIR, str(pid)))


def _others_kept(current: dict, me: str, now: float) -> dict:
    """The other processes' entries worth keeping: well formed and alive, in the file's order, leaving room for this one.
    Entries of dead processes go, so forged ones can't fill the places; age is no test, as a process that only waits
    doesn't refresh its entry."""
    kept, lookups = {}, 0
    for pid, entry in current.items():
        if len(kept) >= ACTIVITY_MAX_PROCESSES - 1 or lookups >= ACTIVITY_MAX_LOOKUPS:
            break
        if pid == me:
            continue
        clean = _kept_entry(pid, entry, now)
        if clean is None:
            continue
        lookups += 1
        if _pid_alive(pid):
            kept[pid] = clean
    return kept


def _nested_entry_ok(n, now: float) -> bool:
    return (isinstance(n, dict) and isinstance(n.get("session"), str) and bool(n["session"]) and len(n["session"]) <= 200
            and isinstance(n.get("running"), int) and not isinstance(n.get("running"), bool) and 0 < n["running"] <= MAX_SUBAGENTS
            and _is_number(n.get("until")) and now < n["until"] <= now + NESTED_LONGEST
            and (n.get("profile") is None or isinstance(n.get("profile"), str)))


def _kept_nested(n) -> dict:
    return {"session": n["session"], "running": n["running"], "profile": n.get("profile") or "", "until": n["until"]}


def _kept_entry(pid, v, now: float):
    """What stays of another process's entry, or None. Anything malformed is left out, so it can't stop this write."""
    try:
        if not isinstance(v, dict) or not str(pid).isdigit():
            return None
        at = v.get("at")
        if _is_number(at) and at > now + ACTIVITY_FUTURE_S:
            return None
        # Only the fields the hooks write are copied, so nothing else in the file (deep nesting too) can break the write.
        items = [{"session": it["session"], "text": it["text"], "short": it["short"], "profile": it["profile"],
                  "review": bool(it.get("review")), "ts": it["ts"],
                  **({"turn_id": it["turn_id"]} if _is_text(it.get("turn_id")) and 0 < len(it["turn_id"]) <= 128 else {})}
                 for it in v["items"] if _item_ok(it)] if isinstance(v.get("items"), list) else []
        working = bool(items) and _is_number(at) and now - at < 300
        raw = v.get("waiting")
        # An open request outlives the 300 s limit on working entries: Hermes waits up to an hour for an answer.
        waits = [_kept_wait(w, now) for w in raw if _wait_entry_ok(pid, w, now)] if isinstance(raw, list) else []
        raw = v.get("nested")
        nested = [_kept_nested(n) for n in raw[:MAX_SUBAGENTS] if _nested_entry_ok(n, now)] if isinstance(raw, list) else []
        if not working and not waits and not nested:
            return None
        return {"at": at if _is_number(at) else 0, "items": items if working else [],
                **({"waiting": waits} if waits else {}), **({"nested": nested} if nested else {})}
    except Exception:
        return None


def _publish_activity() -> None:
    """Write what this process is doing to a shared file so the app's banner (GET /activity) can show it.
    One entry per Hermes process (pid); readers drop entries that stopped updating."""
    tmp = None
    try:
        os.makedirs(os.path.dirname(ACTIVITY_FILE), exist_ok=True)
        with _activity_lock():
            now = time.time()
            with _lock:
                mine = [{"session": sid, "text": v["text"], "short": v.get("short", ""), "profile": v["profile"],
                         "review": bool(v.get("review")), "ts": v["ts"],
                         **({"turn_id": (v.get("turn") or {}).get("id", "")} if (v.get("turn") or {}).get("id") else {})}
                        for sid, v in _active.items()]
                for key in [k for k, v in _waiting.items() if v["until"] <= now]:
                    del _waiting[key]
                waits = [{f: v[f] for f in ("session", "kind", "who", "profile", "since", "until", "open", "last")}
                         for v in _waiting.values()]
                nested = _nested_counts(now)
            current = _read_activity()
            if current is None:
                return  # the next write (the status loop's beat, the next hook) tries again
            me = str(os.getpid())
            others = _others_kept(current, me, now)
            # This process's entry goes first, so no number of others can push it out.
            data = {me: {"at": now, "items": mine, **({"waiting": waits} if waits else {}),
                         **({"nested": nested} if nested else {})}} if mine or waits or nested else {}
            data.update(others)
            fd, tmp = tempfile.mkstemp(prefix=".activity-", dir=os.path.dirname(ACTIVITY_FILE))  # never shared between writers
            with os.fdopen(fd, "w") as f:
                json.dump(data, f)
            os.replace(tmp, ACTIVITY_FILE)
            tmp = None
    except Exception:
        pass
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def _asker(session_id: str) -> tuple:
    """The chat a request belongs to and who in it asks: a sub-agent's request is its top chat's, with `who` saying so
    in fixed words (never its goal or anything else the model wrote). Call with _lock held."""
    chat, who = session_id, ""
    for _ in range(16):  # sub-agents can nest; the bound only guards against a damaged chain
        parent = _subagents.get(chat)
        if parent is None:
            break
        who = "A sub-agent"
        if not parent:
            break
        chat = parent
    return chat, who


def _wait_begin(session_id, kind: str, timeout) -> None:
    """A request is open: GET /activity lists it under `waiting` until _wait_end, the chat's turn ends or `timeout` (s)
    passes, however long that is. Only the chat, the kind and who: no text of the request, and nothing that can answer
    it. Several open requests of one kind in a chat are counted (`open`), and `last` says when the newest began."""
    if not session_id:
        return
    now = time.time()
    limit = min(timeout, WAIT_LONGEST) if _is_number(timeout) and timeout > 0 else WAIT_LONGEST
    with _lock:
        chat, who = _asker(session_id)
        cur = _waiting.pop((chat, kind, who), None)
        _waiting[(chat, kind, who)] = {"session": chat, "kind": kind, "who": who, "profile": _profile(),
                                       "since": cur["since"] if cur else now,
                                       "until": max(now + limit, cur["until"] if cur else 0),
                                       "open": (cur["open"] if cur else 0) + 1, "last": now}
        while len(_waiting) > MAX_WAITING:
            _waiting.pop(next(iter(_waiting)))
    _publish_activity()


def _wait_end(session_id, kind: str) -> None:
    if not session_id:
        return
    with _lock:
        chat, who = _asker(session_id)
        cur = _waiting.get((chat, kind, who))
        if cur is None:
            return
        cur["open"] -= 1
        if cur["open"] <= 0:
            del _waiting[(chat, kind, who)]
    _publish_activity()


def _wait_clear(chat: str) -> None:
    """The chat's turn ended: nothing of it is waiting any more."""
    with _lock:
        keys = [k for k in _waiting if k[0] == chat]
        for k in keys:
            del _waiting[k]
    if keys:
        _publish_activity()


def _nested_begin(child: str) -> None:
    """A sub-agent started: GET /activity counts it under its top chat until it stops. Only the number goes out, never
    its goal. If its stop is never reported (the process survives a lost worker), NESTED_LONGEST ends the count."""
    with _lock:
        chat, _who = _asker(child)
        _nested.pop(child, None)
        _nested[child] = (chat, _profile(), time.time() + NESTED_LONGEST)
        while len(_nested) > MAX_SUBAGENTS:
            _nested.pop(next(iter(_nested)))
    _publish_activity()


def _nested_end(child) -> None:
    """A sub-agent ended. A context compression may have given it a new stored id since it started: then it is counted under
    one of the ids it had before, so those are looked up, off the lock."""
    with _lock:
        gone = _nested.pop(child, None)
    if gone is None and child:
        try:
            older = _phone_data().compression_ancestors(child, budget=1.0)
        except Exception:
            older = []
        with _lock:
            for sid in older:
                gone = _nested.pop(sid, None) or gone
    if gone:
        _publish_activity()


def _nested_counts(now: float) -> list:
    """Call with _lock held. One entry per chat: how many of its sub-agents run."""
    for key in [k for k, v in _nested.items() if v[2] <= now]:
        del _nested[key]
    out: dict = {}
    for chat, profile, until in _nested.values():
        cur = out.setdefault(chat, {"session": chat, "running": 0, "profile": profile, "until": until})
        cur["running"] += 1
        cur["until"] = max(cur["until"], until)
    return list(out.values())


def _clarify_timeout():
    try:
        from tools.clarify_gateway import get_clarify_timeout
        return get_clarify_timeout()
    except Exception:
        return 3600


def _note_subagent(session_id, parent="") -> None:
    """Remember a sub-agent's session id and who started it (its hooks are ignored; a request it makes belongs to the
    chat above it), keeping only the newest MAX_SUBAGENTS."""
    with _lock:
        _subagents.pop(session_id, None)
        _subagents[session_id] = parent or ""
        while len(_subagents) > MAX_SUBAGENTS:
            _subagents.pop(next(iter(_subagents)))


def _note_end(session_id) -> None:
    """Record that a chat's real turn just ended, keeping only the newest MAX_LAST_END chats."""
    with _lock:
        _last_end.pop(session_id, None)
        _last_end[session_id] = time.time()
        while len(_last_end) > MAX_LAST_END:
            _last_end.pop(next(iter(_last_end)))


def _note_start(session_id) -> bool:
    """Record a turn's start unless the chat already has one. Over MAX_TURN_STARTS the oldest records go, but
    never one whose chat still has a status entry (a running turn). True when a start was recorded."""
    with _lock:
        if session_id in _turn_started:
            return False
        _turn_started[session_id] = time.time()
        if len(_turn_started) > MAX_TURN_STARTS:
            for sid in [s for s in _turn_started if s not in _active and s != session_id]:
                if len(_turn_started) <= MAX_TURN_STARTS:
                    break
                del _turn_started[sid]
        return True


def _pop_start(session_id):
    """Forget and return a chat's turn start time (None when unknown)."""
    with _lock:
        return _turn_started.pop(session_id, None)


def _set_status(session_id: str, text: str, short: str = "Working", review: bool = False, tool: bool = False,
                step: bool = False, unless_live: bool = False, turn_id=None) -> None:
    """unless_live: do nothing when a real (non-review) turn of this chat has a status; the check and the change
    happen under one hold of the lock, so a real turn that starts meanwhile is never replaced."""
    global _turn_seq, _status_changed, _activity_dirty
    if not session_id or session_id in _subagents:
        return
    if not review and short not in ("Approve?", "Asking"):
        short = _phone_app_short(session_id) or short  # an app open in the background: the chip says "Using <app>"
    hook_tid = str(turn_id) if turn_id else ""
    now = time.time()
    with _lock:
        prev = _active.get(session_id)
        if unless_live and prev and not prev.get("review"):
            return
        # Per-turn progress (id, start time, steps taken, task list) survives each status change of the same turn;
        # a new turn starts when the session isn't active, a review flips, or Hermes passes a different turn_id.
        prev_turn = prev["turn"] if prev else None
        same_turn = (prev_turn is not None and bool(prev.get("review")) == review
                     and (not hook_tid or not prev_turn.get("hook_id") or prev_turn["hook_id"] == hook_tid))
        if same_turn:
            turn = prev_turn
            if hook_tid and not turn.get("hook_id"):
                turn["hook_id"] = hook_tid
        else:
            _turn_seq += 1
            turn = {"id": f"{_PROC_ID}:{_turn_seq}", "hook_id": hook_tid, "since": now, "steps": 0, "todo": None}
        if step:
            turn["steps"] += 1
        _active[session_id] = {"text": text, "short": short, "ts": now, "profile": _profile(), "review": review,
                               "tool": tool, "turn": turn}
        _status_changed = True
        _activity_dirty = True
        _status_dirty.set()


def _phone_app_short(session_id: str) -> str:
    """ "Using <app>" while this chat has an app open on the hidden screen (only if the tool was loaded)."""
    import sys
    m = sys.modules.get("hm_phone_app")
    st = getattr(m, "_state", None) if m else None
    if st and st.get("session") == session_id and st.get("label"):
        return f"Using {st['label']}"
    return ""


def _clear_status(session_id: str, only_review: bool = False) -> None:
    """only_review: clear only a background-work label; a real turn's status stays (checked under the lock)."""
    global _status_changed, _activity_dirty
    _dbg(f"clear {session_id}")
    with _lock:
        cur = _active.get(session_id)
        if only_review and not (cur and cur.get("review")):
            return
        _active.pop(session_id, None)
        _status_changed = True
        _activity_dirty = False
        _status_dirty.set()
    _publish_activity()


def _stale_after(v: dict) -> float:
    return REVIEW_STALE if v.get("review") else TOOL_STALE_AFTER if v.get("tool") else STALE_AFTER


def _todo_summary(result) -> dict | None:
    """The todo tool's list after the call, for the chip's progress bar: tasks done / total, the one in progress
    and one letter per task (d done, a active, p pending, x cancelled). Subtasks are left out when there are
    top-level tasks. None when the result isn't a task list."""
    try:
        data = json.loads(result) if isinstance(result, str) else result
        items = data.get("todos") if isinstance(data, dict) else None
    except Exception:
        return None
    if not isinstance(items, list):
        return None
    items = [t for t in items if isinstance(t, dict)]
    top = [t for t in items if not t.get("parent")]
    items = top or items
    if not items:
        return {"done": 0, "total": 0, "current": "", "states": ""}
    code = {"completed": "d", "in_progress": "a", "cancelled": "x"}
    states = "".join(code.get(str(t.get("status", "")).lower(), "p") for t in items)
    cur = next((t for t in items if t.get("status") == "in_progress"), None) or \
        next((t for t in items if t.get("status") == "pending"), None)
    return {"done": states.count("d"), "total": len(states) - states.count("x"),
            "current": _short((cur or {}).get("content", ""), 80), "states": states[:40]}


_titles: dict = {}  # session_id -> (title, looked up at)


def _title_for(session_id: str) -> str:
    """The chat title for the status chip, cached; an untitled (new) chat is looked up again every 20 s,
    because Hermes names it after its first reply."""
    hit = _titles.get(session_id)
    if hit and (hit[0] or time.time() - hit[1] < 20):
        return hit[0]
    title = _chat_title(session_id)
    _titles[session_id] = (title, time.time())
    if len(_titles) > 100:
        _titles.pop(next(iter(_titles)))
    return title


def _status_loop() -> None:
    global _status_changed, _activity_dirty
    last_sent = 0.0
    while True:
        # Battery: beat only while something is active; an idle process sleeps until a hook marks a change.
        with _lock:
            idle = not _active and not _status_changed and not _activity_dirty
        changed = _status_dirty.wait(timeout=None if idle else HEARTBEAT)
        now = time.time()
        with _lock:
            changed = changed or _status_changed
            pub_needed = _activity_dirty
            _status_changed = False
            _activity_dirty = False
            _status_dirty.clear()
            stale = [s for s, v in _active.items() if now - v["ts"] > _stale_after(v)]
            for sid in stale:
                _active.pop(sid, None)
                _dbg(f"stale-expired {sid}")
                _event("turn", "stale", chat=_alias(sid))
            # Only report changes: several Hermes processes load this plugin, and an idle one
            # must never overwrite another process's "working" status with a periodic "Ready".
            beat = bool(_active)
        if not changed and not stale and not beat and not pub_needed:
            continue  # heartbeat: while working, re-send so the app can tell we are alive
        wait = STATUS_MIN_INTERVAL - (time.time() - last_sent)
        if wait > 0:
            time.sleep(wait)
        if stale or beat or pub_needed:
            _publish_activity()  # coalesced to at most once per STATUS_MIN_INTERVAL
        with _lock:
            # Oldest turn first, so the chip doesn't hop between chats that run at the same time.
            items = sorted(_active.items(), key=lambda kv: (kv[1].get("turn") or {}).get("since", kv[1]["ts"]))
        if items:
            sid, cur = items[0]
            turn = cur.get("turn") or {}
            pd = _chat_has_read_phone_data(sid)
            todo = turn.get("todo")
            if pd and isinstance(todo, dict):
                todo = {**todo, "current": ""}
            others = []
            for s, v in items[1:4]:
                opd = _chat_has_read_phone_data(s)
                entry = {"session": s, "title": _title_for(s), "text": "Working" if opd else v["text"],
                         "since": (v.get("turn") or {}).get("since", 0),
                         "turn_id": (v.get("turn") or {}).get("id", "")}
                if opd:
                    entry["phone_data"] = True
                others.append(entry)
            payload = {"kind": "status", "working": True,
                       "body": "Working" if pd else cur["text"],
                       "short": "Working" if pd else cur.get("short", "Working"),
                       "session": sid, "profile": cur["profile"], "title": _title_for(sid),
                       "review": bool(cur.get("review")),
                       "proc": _PROC_ID, "turn_id": turn.get("id", ""),
                       "since": turn.get("since", 0), "steps": turn.get("steps", 0), "todo": todo,
                       "others": others, "more": len(items) - 1}
            if pd:
                payload["phone_data"] = True
            _post(payload)
        else:
            _post({"kind": "status", "working": False, "body": "Ready", "profile": _profile(), "proc": _PROC_ID})
        last_sent = time.time()


threading.Thread(target=_status_loop, daemon=True, name="hermes-mobile-status").start()


def _short(v, n=70) -> str:
    s = " ".join(str(v or "").split())
    return s if len(s) <= n else s[: n - 1] + "…"


def _short_md(v, n=2400) -> str:
    """Trim Markdown to at most n chars while preserving line breaks, formatting, and closing any open code fence."""
    s = str(v or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(s) <= n:
        return s

    def _open_fence(text: str) -> str:
        fence = ""
        for line in text.split("\n"):
            stripped = line.lstrip(" ")
            if len(line) - len(stripped) > 3:
                continue
            if not fence:
                if stripped.startswith("```"):
                    ticks = 0
                    while ticks < len(stripped) and stripped[ticks] == "`":
                        ticks += 1
                    if "`" not in stripped[ticks:]:
                        fence = "`" * ticks
            else:
                if stripped.startswith(fence) and stripped.strip("`").strip() == "":
                    fence = ""
        return fence

    def _trim(limit: int) -> str:
        if limit <= 0:
            return ""
        if len(s) <= limit:
            return s
        floor = max(1, (limit * 3) // 4)
        nl = s.rfind("\n", floor, limit + 1)
        if nl >= floor:
            return s[:nl].rstrip()
        sp = s.rfind(" ", floor, limit + 1)
        if sp >= floor:
            return s[:sp].rstrip()
        return s[:limit].rstrip()

    part = _trim(n - 1)
    fence = _open_fence(part)
    if fence:
        suffix = "\n" + fence + "\n…"
        part = _trim(n - len(suffix))
        fence = _open_fence(part)
        if fence:
            return (part + "\n" + fence + "\n…").lstrip("\n")
    return part + "…"


def _peel_bridge(tool_name, args):
    """Hermes's Tool Search bridge: the model calls deferred tools through ``tool_call`` (and looks them up with
    ``tool_search`` / ``tool_describe``). The status shows the tool underneath, like Hermes's own hooks do."""
    if tool_name == "tool_call":
        try:
            calls = _phone_taint().tool_call_entries(args) or []
        except Exception:
            calls = []
        if len(calls) == 1:
            return calls[0]
        if calls:
            return "tool_call", {"name": f"{len(calls)} tools"}
    return tool_name, args


def _tool_label(tool_name: str, args) -> str:
    tool_name, args = _peel_bridge(tool_name, args)
    a = args if isinstance(args, dict) else {}
    first = a.get("command") or a.get("path") or a.get("query") or a.get("text") or a.get("url") or a.get("name") or a.get("goal") or ""
    labels = {
        "terminal": "Running `{}`", "execute_code": "Running code", "read_file": "Reading {}",
        "write_file": "Writing {}", "patch": "Editing {}", "search_files": "Searching files: {}",
        "web_search": "Searching the web: {}", "web_extract": "Reading {}", "browser_navigate": "Browsing {}",
        "skill_view": "Loading skill {}", "skill_manage": "Updating skill {}", "memory": "Updating memory",
        "delegate_task": "Delegating: {}", "clarify": "Waiting for your answer", "todo": "Updating tasks",
        "todo_list": "Updating tasks", "vision_analyze": "Looking at an image", "image_generate": "Generating an image",
        "send_message": "Preparing a message", "tool_search": "Looking up tools", "tool_describe": "Looking up tools",
        "tool_call": "Using {}",
    }
    if tool_name == "phone_app":
        try:
            return _phone_app().action_label(a)
        except Exception:
            return "Using an app in the background"
    if tool_name == "phone_data":
        k = a.get("kind")  # only a word from a fixed list: never the arguments
        return f"Reading phone data: {k}" if k in ("contacts", "calendar", "calls", "sms", "location", "photos") else "Reading phone data"
    if tool_name == "canvas":
        verb = {"create": "Writing to the canvas", "write": "Updating the canvas", "patch": "Editing the canvas",
                "read": "Reading the canvas", "open_file": "Opening a file on the canvas"}.get(str(a.get("action", "")), "Using the canvas")
        title = a.get("title") or a.get("path") or ""
        return f"{verb}: {_short(title, 50)}" if title and a.get("action") in ("create", "open_file") else verb
    tmpl = labels.get(tool_name)
    if tmpl:
        return tmpl.format(_short(first, 60)) if "{}" in tmpl else tmpl
    return f"{tool_name}: {_short(first, 60)}" if first else f"Using {tool_name}"


_SHORT = {
    "terminal": "Shell", "execute_code": "Code", "read_file": "Files", "write_file": "Files", "patch": "Files",
    "search_files": "Files", "web_search": "Web", "web_extract": "Web", "browser_navigate": "Browser",
    "skill_view": "Skill", "skill_manage": "Skill", "memory": "Memory", "delegate_task": "Agents",
    "clarify": "Asking", "todo": "Tasks", "todo_list": "Tasks", "vision_analyze": "Vision", "image_generate": "Image",
    "send_message": "Message", "canvas": "Canvas", "phone_data": "Phone", "tool_search": "Tools", "tool_describe": "Tools", "tool_call": "Tools",
}


def _tool_short(tool_name: str, args) -> str:
    tool_name, args = _peel_bridge(tool_name, args)
    a = args if isinstance(args, dict) else {}
    if tool_name == "phone_app":
        try:
            return _phone_app().chip_label(a)
        except Exception:
            return "Phone"
    if tool_name == "terminal" and "rish" in str(a.get("command", "")):
        return "Phone"  # Shizuku screen/app control
    if tool_name.startswith("browser"):
        return "Browser"
    return _SHORT.get(tool_name, (tool_name or "Tool")[:8].capitalize())


# ── hooks ───────────────────────────────────────────────────

REVIEW_PREFIX = "Review the conversation above"


_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def _write_origin() -> str:
    """Which agent fired this hook. Hermes binds a ContextVar at every turn start ("background_review" for the
    memory/skills review, "side_question" for /btw, else the normal origin) and runs plugin hooks in a copy of
    the turn's context, so this is exact, with no timing guesses."""
    try:
        from tools.skill_provenance import get_current_write_origin
        return get_current_write_origin() or ""
    except Exception:
        return ""


def _remember(turns: set, turn_id) -> None:
    turns.add(turn_id)
    if len(turns) > 100:
        turns.pop()


def _is_review(turn_id, session_id=None) -> bool:
    """True for Hermes's background work on a chat: the self-review after a reply and /btw side questions.
    Both are forks on the SAME session id that skip pre_llm_call and never send session_end. Known by the
    turn's write origin (checked even when turn_id is absent); on a Hermes without it, by the task id being
    a UUID (app turns use the session id)."""
    if turn_id and (turn_id in _review_turns or turn_id in _btw_turns):
        return True
    origin = _write_origin()
    if origin == "side_question":
        if turn_id:
            _remember(_btw_turns, turn_id)
        _dbg(f"background-detected {session_id} {turn_id} origin={origin}")
        return True
    if origin == "background_review":
        if turn_id:
            _remember(_review_turns, turn_id)
        _dbg(f"background-detected {session_id} {turn_id} origin={origin}")
        return True
    if origin or not turn_id or not session_id:
        return False
    parts = str(turn_id).split(":")
    if not (len(parts) == 3 and parts[1] != session_id and _UUID_RE.match(parts[1])):
        return False
    _remember(_review_turns, turn_id)
    _dbg(f"background-detected {session_id} {turn_id} origin=?")
    return True


def _bg_status(session_id, turn_id, tool_label: str = "") -> None:
    """Show background work (review or /btw) for a chat, unless a real turn of that chat is running: a /btw
    asked mid-turn must not replace or later clear the main turn's status."""
    if turn_id in _btw_turns:
        text, short = "Answering a side question (/btw)", "Side question"
    else:
        text, short = "Learning from this chat (memory & skills)", "Learning"
    if tool_label:
        text = f"{short} · {tool_label}"
    _set_status(session_id, text, short, review=True, unless_live=True, turn_id=turn_id)


def _bg_clear(session_id) -> None:
    _clear_status(session_id, only_review=True)


MAX_REPLY_TEXT = 65536
_TEXT_BLOCK_TYPES = (None, "", "text", "output_text")


def _reply_text(val) -> str:
    """Plain reply text from a hook value (string or list of text content parts), trimmed and capped at
    MAX_REPLY_TEXT. Skips non-text blocks such as thinking or reasoning."""
    if isinstance(val, str):
        return val[:MAX_REPLY_TEXT].strip()
    if isinstance(val, list):
        parts = []
        total = 0
        for item in val:
            if total >= MAX_REPLY_TEXT:
                break
            chunk = None
            if isinstance(item, str):
                chunk = item
            elif isinstance(item, dict) and item.get("type") in _TEXT_BLOCK_TYPES and isinstance(item.get("text"), str):
                chunk = item["text"]
            if chunk:
                take = chunk[: MAX_REPLY_TEXT - total]
                parts.append(take)
                total += len(take)
        return "".join(parts).strip()
    return ""


def _last_owner(session_id: str):
    """The turn key that wrote _last_text[session_id], or None if absent or overwritten directly by a legacy caller/test.
    Call with _lock held."""
    rec = _last_text_owner.get(session_id)
    if rec is None or _last_text.get(session_id) != rec[1]:
        return None
    return rec[0]


def _remember_reply(session_id, text, *, turn_id=None, source: str = "post_llm_call") -> None:
    """Remember a turn's reply text keyed by (session_id, turn_id) and source.
    `post_llm_call` always wins; `stream_end` only fills an empty slot and never overwrites or writes after end."""
    s = _reply_text(text)
    if not session_id or not s:
        return
    tkey = str(turn_id) if turn_id is not None else ""
    with _lock:
        if tkey and (session_id, tkey) in _ended_turns:
            return
        cur = _turn_replies.get((session_id, tkey))
        if source == "stream_end" and (cur is not None or (not tkey and any(s == session_id for s, _ in _turn_replies))):
            return
        _turn_replies[(session_id, tkey)] = (source, s)
        while len(_turn_replies) > 200:
            _turn_replies.pop(next(iter(_turn_replies)))
        if source == "post_llm_call" or session_id not in _last_text:
            _last_text[session_id] = s
            _last_text_owner[session_id] = (tkey, s)
            while len(_last_text) > 200:
                gone = next(iter(_last_text))
                _last_text.pop(gone, None)
                _last_text_owner.pop(gone, None)
            while len(_last_text_owner) > 200:
                _last_text_owner.pop(next(iter(_last_text_owner)), None)


def _clear_reply(session_id, turn_id=None, *, from_tool: bool = False) -> None:
    """Clear stored reply text for this turn without wiping another keyed turn's reply.
    When `from_tool` is True (pre_tool_call), also ignores already-ended turns and inactive untagged turns
    (guards against late timed-out parallel tool workers)."""
    if not session_id:
        return
    tkey = str(turn_id) if turn_id is not None else ""
    with _lock:
        if from_tool:
            if tkey and (session_id, tkey) in _ended_turns:
                return
            if tkey:
                _turn_replies.pop((session_id, tkey), None)
                if _last_owner(session_id) in (None, "", tkey) or not any(s == session_id for s, _ in _turn_replies):
                    _last_text.pop(session_id, None)
                    _last_text_owner.pop(session_id, None)
                return
            if session_id not in _active:
                return
            if any(s == session_id and k for s, k in _turn_replies):
                return
            _turn_replies.pop((session_id, ""), None)
            if _last_owner(session_id) in (None, ""):
                _last_text.pop(session_id, None)
                _last_text_owner.pop(session_id, None)
            return
        if tkey:
            _turn_replies.pop((session_id, tkey), None)
            _turn_replies.pop((session_id, ""), None)
            if _last_owner(session_id) in (None, "", tkey):
                _last_text.pop(session_id, None)
                _last_text_owner.pop(session_id, None)
        else:
            # A turn with no turn_id clears only the untagged slot (and unowned/untagged _last_text),
            # never wiping a keyed turn's reply text.
            _turn_replies.pop((session_id, ""), None)
            if _last_owner(session_id) in (None, ""):
                _last_text.pop(session_id, None)
                _last_text_owner.pop(session_id, None)


def _take_reply(session_id, turn_id=None) -> str:
    """Pop and return the reply text for a finishing turn, marking its turn_id ended so late workers/streams are ignored.
    A turn with no turn_id (or a different turn_id) never steals another keyed turn's reply text."""
    if not session_id:
        return ""
    tkey = str(turn_id) if turn_id is not None else ""
    with _lock:
        if tkey:
            _ended_turns[(session_id, tkey)] = True
            while len(_ended_turns) > 256:
                _ended_turns.pop(next(iter(_ended_turns)))
            entry = _turn_replies.pop((session_id, tkey), None)
            if entry is None:
                entry = _turn_replies.pop((session_id, ""), None)
            fallback = ""
            if _last_owner(session_id) in (None, "", tkey):
                fallback = _last_text.pop(session_id, "")
                _last_text_owner.pop(session_id, None)
            return entry[1] if entry is not None else fallback
        entry = _turn_replies.pop((session_id, ""), None)
        fallback = ""
        if _last_owner(session_id) in (None, ""):
            fallback = _last_text.pop(session_id, "")
            _last_text_owner.pop(session_id, None)
        return entry[1] if entry is not None else fallback


_EXIT_REASON_WORDS = (
    ("max_iterations_reached", "Reached the step limit"),
    ("budget_exhausted", "Reached the step limit"),
    ("review_input_budget_exhausted", "Reached the step limit"),
    ("empty_response_exhausted", "No reply from the model"),
    ("all_retries_exhausted_no_response", "The model didn't answer"),
    ("session_persistence_failed", "Couldn't save the chat"),
    ("guardrail_halt", "Stopped by a safety limit"),
    ("context_compression_timeout", "Couldn't compact the chat"),
    ("context_compression_exhausted", "Couldn't compact the chat"),
    ("compaction_handoff_not_actionable", "Couldn't compact the chat"),
    ("ollama_runtime_context_too_small", "The model's context window is too small"),
    ("pending_tool_result", "Stopped before finishing a tool step"),
    ("interpreter_shutdown", "Hermes was shutting down"),
    ("redirect_restart_limit_exceeded", "Stopped after too many retries"),
    ("rebuilt_restart_limit_exceeded", "Stopped after too many retries"),
    ("local_processing_error", "Something went wrong while running the turn"),
    ("repeated_outer_errors", "Something went wrong while running the turn"),
    ("error_near_max_iterations", "Something went wrong while running the turn"),
)


def _plain_exit_reason(reason, *, failed: bool = False, cron: bool = False) -> str:
    """Turn Hermes's internal turn_exit_reason into plain words for a person; never return raw code or reprs."""
    raw = str(reason or "").strip()
    for prefix, words in _EXIT_REASON_WORDS:
        if raw == prefix or raw.startswith(prefix + "(") or raw.startswith(prefix + ":"):
            return words
    if failed:
        return "The scheduled job failed" if cron else "The turn failed"
    return "Finished" if cron else ""


def _on_pre_llm_call(session_id=None, turn_id=None, user_message=None, **_):
    # Hermes runs a background self-review (memory / skills) or /btw side question on the same session id.
    # Never wipe a running turn's reply text or start record for background work.
    if _is_review(turn_id, session_id):
        _dbg(f"review-start {session_id} {turn_id}")
        _bg_status(session_id, turn_id)
        return None
    if isinstance(user_message, str) and user_message.lstrip().startswith(REVIEW_PREFIX):
        if turn_id:
            _remember(_review_turns, turn_id)
        _dbg(f"review-start {session_id} {turn_id}")
        _bg_status(session_id, turn_id)
        return None
    if session_id and session_id not in _subagents:
        _clear_reply(session_id, turn_id)  # a new turn starts clean without wiping another keyed turn's reply
        if _note_start(session_id):
            _event("turn", "start", chat=_alias(session_id))
    return None


def _on_post_llm_call(session_id=None, turn_id=None, assistant_response=None, **_):
    if _is_review(turn_id, session_id):
        _dbg(f"review-end {session_id} {turn_id}")
        _bg_clear(session_id)
        return None
    # Hermes fires post_llm_call synchronously right before on_session_end with the finalized reply for every
    # provider (including Codex Responses and non-streaming calls, where on_stream_end has empty text or never runs).
    if session_id and session_id not in _subagents:
        _remember_reply(session_id, assistant_response, turn_id=turn_id, source="post_llm_call")
    return None


def _on_stream_start(session_id=None, turn_id=None, **_):
    rev = _is_review(turn_id, session_id)
    _dbg(f"stream_start {session_id} turn={turn_id} review={rev}")
    if rev:
        _bg_status(session_id, turn_id)
        return
    _set_status(session_id, "Thinking…", "Thinking", turn_id=turn_id)


def _on_stream_end(final_text=None, session_id=None, turn_id=None, finished=None, **_):
    if _is_review(turn_id, session_id):
        _dbg(f"review stream_end finished={finished} text={bool(final_text)}")
        if finished and final_text:  # its last model call: it is over (it sends no session_end)
            _bg_clear(session_id)
        return
    # Runs on a worker thread in Hermes: only fill in for the final model call (finished) when post_llm_call hasn't.
    if finished and session_id and session_id not in _subagents:
        _remember_reply(session_id, final_text, turn_id=turn_id, source="stream_end")


def _on_pre_tool_call(tool_name=None, args=None, session_id=None, turn_id=None, task_id=None, tool_call_id=None, **_):
    # Clear pre-tool commentary before auto_mode / _taint_directive can return early (still skipping reviews and sub-agents).
    if session_id and session_id not in _subagents and not _is_review(turn_id, session_id):
        _clear_reply(session_id, turn_id, from_tool=True)
    try:
        verdict = _auto_mode().check(tool_name, args, session_id)  # Auto access: Hermes's dangerous list never runs
    except Exception as e:
        verdict = None
        _dbg(f"auto mode check: {type(e).__name__}: {e}")
        _event("plugin", "hook_failed", what="auto_mode_check", error=type(e).__name__)
    if verdict is not None:
        _dbg(f"auto mode blocked {tool_name} in {session_id}")
        return verdict
    taint = _taint_directive(tool_name, args, session_id, task_id)
    if taint is not None:
        return taint
    tool_name, args = _peel_bridge(tool_name, args)
    if tool_name in ("write_file", "patch"):
        try:
            _checkpoints().pre_tool(tool_name, args, session_id, task_id, tool_call_id)
        except Exception as e:
            _dbg(f"checkpoint pre: {type(e).__name__}: {e}")
            _event("plugin", "hook_failed", what="checkpoint_pre", error=type(e).__name__)
    if _is_review(turn_id, session_id):
        _bg_status(session_id, turn_id, _tool_label(tool_name or "tool", args).removeprefix("Using "))
        return None
    _set_status(session_id, _tool_label(tool_name or "tool", args), _tool_short(tool_name or "tool", args),
                tool=tool_name != "clarify", step=True, turn_id=turn_id)  # a question waits on the user: no reason to keep the phone awake
    if tool_name == "clarify":
        if _chat_has_read_phone_data(session_id, task_id):
            _send("ask", "Hermux asks", "Hermes has a question, open Hermux to answer", session_id or "",
                  urgent=True, choices=[], single=False, phone_data=True)
            _wait_begin(session_id, "question", _clarify_timeout())
            return None
        q, choices, single = "", [], True
        if isinstance(args, dict):
            q = args.get("question") or ""
            if isinstance(args.get("choices"), list):
                choices = [str(c)[:400] for c in args["choices"][:5]]
            if not q and isinstance(args.get("questions"), list) and args["questions"]:
                # Models often send even one question as a one-item batch; only a real batch
                # can't be answered from one notification field.
                single = len(args["questions"]) == 1
                first = args["questions"][0]
                q = first.get("question", "") if isinstance(first, dict) else str(first)
                if single and isinstance(first, dict) and isinstance(first.get("choices"), list):
                    choices = [str(c)[:400] for c in first["choices"][:5]]
        # The app's notification answers a single question in place (choices become quick replies).
        _send("ask", "Hermux asks", q or "Hermux has a question", session_id or "", urgent=True,
              choices=choices, single=single)
        _wait_begin(session_id, "question", _clarify_timeout())
    return None  # observe only


_RESULT_SESSION = re.compile(r'\\*"session_id\\*"\s*:\s*\\*"([^"\\]{1,200})')
_RESULT_ID = re.compile(r'\\*"id\\*"\s*:\s*\\*"([^"\\]{1,200})')
# find_chats writes each chat as {"id": ..., "profile": ...}: the profile its database is in
_RESULT_ID_PROFILE = re.compile(r'\\*"id\\*"\s*:\s*\\*"([^"\\]{1,200})\\*"\s*,\s*\\*"profile\\*"\s*:\s*\\*"([^"\\]{1,100})')
# A result that holds no chat's messages: a failure, or session_search listing recent chats by title (mode "browse")
_RESULT_FAILED = re.compile(r'^\s*\{\s*"(?:error"\s*:|(?:success|ok)"\s*:\s*false\b)')
_RESULT_BROWSE = re.compile(r'^\s*\{\s*"success"\s*:\s*true\s*,\s*"mode"\s*:\s*"browse"')
_RESULT_SCAN = 2_000_000   # characters of a result looked through
_CHATS_NAMED = 50          # chats of one result whose origin is looked up in a database (every one is checked in the record)


def _chats_read_by(tool_name, args, result, status=None) -> dict:
    """The chats whose messages this tool call just returned, each with the profile it was found in ('' = this agent's):
    `session_search`'s results, `find_chats` when it searched for words (its snippets are their text). Read from the text,
    so a cut-off result still counts. Nothing for a call that failed, or for session_search's `browse` mode, which lists
    titles of recent chats and no messages; through the Tool Search bridge the result's shape can't be told, so it
    counts."""
    out: dict = {}
    if status in ("error", "blocked"):
        return out
    text = result if isinstance(result, str) else json.dumps(result, default=str)
    text = text[:_RESULT_SCAN]
    single = tool_name != "tool_call"
    if single and (_RESULT_FAILED.match(text) or (tool_name == "session_search" and _RESULT_BROWSE.match(text))):
        return out
    for name, a in _phone_taint()._calls(tool_name, args):
        if name == "session_search":
            prof = a.get("profile") if isinstance(a.get("profile"), str) else ""
            for c in _RESULT_SESSION.findall(text):
                out.setdefault(c, prof)
            if isinstance(a.get("session_id"), str):
                out.setdefault(a["session_id"], prof)
        elif name == "find_chats" and a.get("text"):
            for c, prof in _RESULT_ID_PROFILE.findall(text):
                out.setdefault(c, prof)
            for c in _RESULT_ID.findall(text):
                out.setdefault(c, "")
    return out


def _result_cut(tool_name, args, result, status=None) -> bool:
    """Whether a call that returns chats' messages returned more text than `_chats_read_by` looks through."""
    if status in ("error", "blocked") or not any(n == "session_search" or (n == "find_chats" and a.get("text"))
                                                  for n, a in _phone_taint()._calls(tool_name, args)):
        return False
    text = result if isinstance(result, str) else json.dumps(result, default=str)
    if tool_name != "tool_call" and (_RESULT_FAILED.match(text) or (tool_name == "session_search" and _RESULT_BROWSE.match(text))):
        return False   # as _chats_read_by: no chat's messages in it
    return len(text) > _RESULT_SCAN


def _taint_from_reading(tool_name, args, result, session_id, task_id, status=None) -> None:
    """A chat that reads the messages of one that has read phone data now holds them too, so it counts as having read: it
    is asked before sending anything out, and a background task is blocked. Every chat in the result is checked against
    the record. When in doubt the reader is marked: a result longer than what is looked through, more chats than are
    looked up in a database (`_CHATS_NAMED`, for chats made from another), or one whose origin can't be told yet
    (`_inherit_read`). Costs nothing while no chat has read. Never raises."""
    try:
        pt = _phone_taint()
        if not pt.any_read():
            return
        ids = list(pt.chat_ids(session_id, task_id))
        found = {c: p for c, p in _chats_read_by(tool_name, args, result, status).items() if c not in ids}
        cut = _result_cut(tool_name, args, result, status)
        if not ids or not (found or cut):
            return
        known = _inherit_read(list(found)[:_CHATS_NAMED], found)
        unsure = cut or len(found) > _CHATS_NAMED or not known
        if (unsure or pt.has_read(list(found))) and not pt.has_read(ids):
            pt.mark(ids)
            _report_taint(ids)
    except Exception:
        pass


def _on_post_tool_call(tool_name=None, args=None, result=None, status=None, session_id=None, turn_id=None,
                       tool_call_id=None, task_id=None, **_):
    _taint_from_reading(tool_name, args, result, session_id, task_id, status)
    tool_name, args = _peel_bridge(tool_name, args)
    if tool_name in ("write_file", "patch"):
        try:
            _checkpoints().post_tool(tool_name, args, session_id, turn_id, tool_call_id)
        except Exception as e:
            _dbg(f"checkpoint post: {type(e).__name__}: {e}")
            _event("plugin", "hook_failed", what="checkpoint_post", error=type(e).__name__)
    if session_id in _active:
        if tool_name in ("todo", "todo_list") and not _is_review(turn_id, session_id):  # todo_list = its registered name
            todo = _todo_summary(result)
            _dbg(f"todo {session_id} {(todo or {}).get('states')}")
            with _lock:
                if session_id in _active and todo is not None:
                    _active[session_id]["turn"]["todo"] = todo
        if _is_review(turn_id, session_id):
            _bg_status(session_id, turn_id)
        else:
            _set_status(session_id, "Thinking…", "Thinking", turn_id=turn_id)
    if tool_name == "clarify":
        _send("clear", session=session_id or "", what="ask")  # answered anywhere (app sheet, island, notification)
        _wait_end(session_id, "question")
    if tool_name == "memory" and status in (None, "success", "ok"):
        a = args if isinstance(args, dict) else {}
        action = a.get("action", "update")
        if action in ("add", "replace", "remove"):
            if _chat_has_read_phone_data(session_id, task_id):
                _send("learning", "Memory", "Learned something new", session_id or "",
                      id=f"mem-{time.time():.0f}", phone_data=True)
            else:
                target = "about you" if a.get("target") == "user" else "memory"
                verb = {"add": "Saved to", "replace": "Updated", "remove": "Removed from"}[action]
                _send("learning", f"Memory · {verb} {target}", _short(a.get("content") or a.get("old_text") or "", 200),
                      session_id or "", id=f"mem-{time.time():.0f}")


_SKILL_MUTATION = ("creat", "patch", "edit", "updat", "archiv", "delet", "restor", "install", "renam", "improv")


def _on_skill_lifecycle(action=None, skill_name=None, session_id=None, **_):
    act = str(action or "").lower()
    if not skill_name or not any(k in act for k in _SKILL_MUTATION):
        return
    if _chat_has_read_phone_data(session_id):
        _send("learning", "Skill", "Learned something new", session_id or "", id=f"skill-{session_id or 'pd'}", phone_data=True)
    else:
        _send("learning", f"Skill {act.replace('_', ' ')}", skill_name, session_id or "", id=f"skill-{skill_name}")


def _on_subagent_start(child_session_id=None, parent_session_id=None, child_goal=None, **_):
    try:
        _phone_taint().link_subagent(parent_session_id, child_session_id)   # a child that reads taints its parent
    except Exception:
        pass
    if child_session_id:
        _note_subagent(child_session_id, parent_session_id)
        _nested_begin(child_session_id)
    if parent_session_id:
        _set_status(parent_session_id, f"Sub-agent: {_short(child_goal, 60)}", "Agents")


def _on_subagent_stop(child_session_id=None, **_):
    _nested_end(child_session_id)


def _tidy_approval_text(s):
    """Hermes joins approval warnings with "; " and its security scan can repeat one finding many times
    ("Security scan — [HIGH] X; [HIGH] X; …", seen ×20): each warning once, with a count, so the
    notification's text stays short enough to show its buttons. Same rule as tidyApprovalText in web/src/text.ts."""
    seen = {}
    for part in (s or "").split("; "):
        k = re.sub(r"^Security scan [—-] ", "", part).strip()
        if k in seen:
            seen[k][1] += 1
        else:
            seen[k] = [part, 1]
    return "; ".join(t if n == 1 else f"{t} (×{n})" for t, n in seen.values())


def _on_pre_approval_request(command=None, description=None, session_key=None, session_id=None, **kw):
    sid = session_id or session_key or ""
    description = _tidy_approval_text(description) if description else description
    _set_status(sid, "Waiting for your approval", "Approve?")
    body = description or command or "a command"
    if command and description:
        body = f"{description}\n{command}"
    # The app's notification answers through /approve, which needs these to find the request.
    try:
        from tools.approval_context import _get_approval_timeout
        timeout = int(_get_approval_timeout())
    except Exception:
        timeout = 60
    extra = {}
    task_id = kw.get("task_id", "")
    extra_ids = (session_key,) if session_key and session_key != session_id else ()
    if command == PHONE_DATA_COMMAND or _chat_has_read_phone_data(session_id or session_key, task_id, extra_ids=extra_ids):
        extra["phone_data"] = True  # only tightens privacy (hides approval details on the lock screen)
    _send("approval", "Approval needed", body, sid, urgent=True, key=session_key or "", timeout=timeout,
          what=description or "", command=command or "",
          request_id=_approval_request_id(session_key, command, kw.get("request_id")),
          allow_session=kw.get("allow_session") is not False, **extra)
    # A coalesced request waits on one already listed, and its end isn't always reported: only the first one counts.
    if not kw.get("coalesced"):
        _wait_begin(sid, _approval_kind(command), timeout)


def _approval_request_id(session_key, command, given=None) -> str:
    """The id of the approval this hook is about. Hermes doesn't pass it to the hook, but the request is
    already queued when the hook fires: the newest one for this command (or, coalesced, the one it waits on).
    Without an id, /approve would answer the session's OLDEST waiting approval, which may not be the
    command the notification shows, so /approve refuses answers that have none."""
    if given:
        return str(given)
    try:
        from tools.approval import list_gateway_approvals
        pending = list_gateway_approvals(session_key or "")
    except Exception:
        return ""
    ids = [str(p.get("request_id") or "") for p in pending if p.get("command") == (command or "")]
    return ids[-1] if ids else ""


def _approval_kind(command) -> str:
    return "phone_data" if command == PHONE_DATA_COMMAND else "approval"


def _on_post_approval_response(session_key=None, session_id=None, command=None, coalesced=None, **_):
    # Answered anywhere (app sheet, notification, timeout): drop the notification.
    _send("clear", session=session_id or session_key or "", what="approval")
    if not coalesced:
        _wait_end(session_id or session_key or "", _approval_kind(command))


def _on_api_request_error(session_id=None, turn_id=None, status_code=None, retryable=None, retry_count=None,
                          max_retries=None, reason=None, error=None, provider=None, model=None, **_):
    # A turn whose model call fails for good (bad key, quota, unknown model…) ends with this hook and NO
    # session_end / post_llm_call, so the chip, the activity banner and the app's wake lock used to stay on
    # "Thinking" until STALE_AFTER. Retryable errors are retried by Hermes (a new stream_start follows).
    final = retryable is False or (retry_count is not None and max_retries is not None and retry_count >= max_retries)
    _dbg(f"api_error {session_id} turn={turn_id} status={status_code} retryable={retryable} final={final}")
    # The error's type, not its words: a provider's error can quote the request.
    _event("turn", "api_error", chat=_alias(session_id), status=status_code, retryable=retryable, final=final,
           retries=retry_count, reason=_reason(reason), provider=provider, model=str(model or "").rsplit("/", 1)[-1] or None,
           error=type(error).__name__ if isinstance(error, BaseException) else None)
    if final:
        _pop_start(session_id)  # no session_end follows this: the next turn is a new start
    if not final or not session_id or session_id in _subagents:
        return
    if _is_review(turn_id, session_id):  # background work failed: drop its label, never the chat's own turn
        _bg_clear(session_id)
        return
    _clear_status(session_id)
    _clear_reply(session_id, turn_id)
    _end_phone_app(session_id)
    msg = str((error.get("message") if isinstance(error, dict) else error) or reason or "")
    inner = re.search(r"""['"]message['"]\s*:\s*['"]([^'"]+)""", msg)  # "Error code: 401 - {'error': {'message': '…'}}"
    msg = inner.group(1) if inner else msg
    head = f"HTTP {status_code}" if status_code else ""
    body = _short(" · ".join(x for x in (head, msg) if x) or "The model call failed", 200)
    failed_at = time.time()

    def notify():
        with _lock:
            again = session_id in _active  # a fallback provider / new attempt took over
        with _lock:
            ended = _last_end.get(session_id, 0)
        if again or ended >= failed_at:  # or a session_end already reported it
            return
        name = _profile()
        title = _chat_title(session_id) or ("Hermux" if name == "default" else name)
        if _chat_has_read_phone_data(session_id):
            _send("error", f"{title} · failed", "Turn failed", session_id, phone_data=True)
        else:
            _send("error", f"{title} · failed", body, session_id)

    t = threading.Timer(FAIL_GRACE, notify)
    t.daemon = True
    t.start()


def _end_phone_app(session_id):
    """An app Hermes had open in this chat ends with the turn (off the hook's thread: closing talks to the host)."""
    import sys
    pa = sys.modules.get("hm_phone_app")
    if pa is None or not getattr(pa, "_state", None):
        return
    t = threading.Thread(target=lambda: pa.end_session(session_id), name="hm-bgapp-end", daemon=True)
    t.start()
    _bgapp_enders.append(t)
    del _bgapp_enders[:-8]


_bgapp_enders: list = []


_reclaim_lock = threading.Lock()
_last_reclaim_mono = 0.0
_RECLAIM_MIN_INTERVAL_S = 15.0
_malloc_trim_fn = None
_malloc_trim_init = False


def _reclaim_memory_now() -> None:
    global _malloc_trim_fn, _malloc_trim_init
    import gc
    import sys

    try:
        gc.collect()
    except Exception:
        pass
    if not _malloc_trim_init:
        _malloc_trim_init = True
        if sys.platform.startswith("linux"):
            try:
                import ctypes

                libc = ctypes.CDLL("libc.so.6")
                fn = getattr(libc, "malloc_trim", None)
                if fn is not None:
                    fn.argtypes = [ctypes.c_size_t]
                    fn.restype = ctypes.c_int
                    _malloc_trim_fn = fn
            except Exception:
                _malloc_trim_fn = None
    if _malloc_trim_fn is not None:
        try:
            _malloc_trim_fn(0)
        except Exception:
            pass


def _maybe_reclaim_memory_async() -> None:
    global _last_reclaim_mono
    now = time.monotonic()
    with _reclaim_lock:
        if _last_reclaim_mono and (now - _last_reclaim_mono) < _RECLAIM_MIN_INTERVAL_S:
            return
        _last_reclaim_mono = now
    threading.Thread(target=_reclaim_memory_now, name="hm-mem-reclaim", daemon=True).start()


def _on_session_end(session_id=None, turn_id=None, completed=None, failed=None, interrupted=None,
                    turn_exit_reason=None, platform=None, **_):
    _dbg(f"session_end {session_id} turn={turn_id} completed={completed} interrupted={interrupted}")
    _taint_sync(session_id)
    t0 = _pop_start(session_id)
    if t0 is not None:
        _event("turn", "end", chat=_alias(session_id), secs=int(time.time() - t0), completed=completed,
               failed=failed, interrupted=interrupted, reason=_reason(turn_exit_reason))
    if not session_id or session_id in _subagents:
        return
    _note_end(session_id)
    _wait_clear(session_id)
    _end_phone_app(session_id)
    with _lock:
        turn = (_active.get(session_id) or {}).get("turn") or {}
    text = _take_reply(session_id, turn_id)
    _clear_status(session_id)  # always, even without a turn id, or the chip sticks on "Thinking"
    if turn_id is None:
        return
    try:
        _checkpoints().maybe_maintain_async()  # daily gc of the checkpoint store, in a thread
    except Exception:
        pass
    try:
        _maybe_reclaim_memory_async()
    except Exception:
        pass
    text = text[:MAX_REPLY_TEXT]
    try:
        text = _openui().strip_ui(text)  # notifications and read-aloud say [card], not openui-lang code
    except Exception:
        pass
    if interrupted:
        return
    phone_data = _chat_has_read_phone_data(session_id)
    name = _profile()
    title = _chat_title(session_id) or ("Hermux" if name == "default" else name)
    if platform == "cron":
        if phone_data:
            _send("cron", "Scheduled job finished" if not failed else "Scheduled job failed",
                  "Job failed" if failed else "Job finished", session_id, id=session_id,
                  failed=bool(failed), phone_data=True)
        else:
            body = _plain_exit_reason(turn_exit_reason, failed=True, cron=True) if failed else (text or _plain_exit_reason(turn_exit_reason, failed=False, cron=True))
            _send("cron", "Scheduled job finished" if not failed else "Scheduled job failed",
                  body, session_id, id=session_id, failed=bool(failed))
    elif failed:
        if phone_data:
            _send("error", f"{title} · failed", "Turn failed", session_id, phone_data=True)
        else:
            _send("error", f"{title} · failed", _plain_exit_reason(turn_exit_reason, failed=True), session_id)
    elif completed or text:
        if phone_data:
            _send("reply", title, "Reply ready", session_id, platform=platform or "", speak_text="", phone_data=True)
            _send("flash", title, "Done · Reply ready", session_id, short="Done", color="#2E9E5B", done=True,
                  reply="Reply ready", steps=turn.get("steps", 0),
                  secs=round(time.time() - turn["since"]) if turn.get("since") else 0,
                  turn_id=turn.get("id", ""), proc=_PROC_ID, phone_data=True)
        else:
            # speak_text: the full reply for read-aloud mode in the app's service (notification bodies are trimmed)
            _send("reply", title, text or "Done", session_id, platform=platform or "", speak_text=(text or "")[:20000])
            _send("flash", title, "Done · " + _short(text or "", 120), session_id, short="Done", color="#2E9E5B", done=True,
                  reply=_short(text or "", 300), reply_md=_short_md(text or "", 2400), steps=turn.get("steps", 0),
                  secs=round(time.time() - turn["since"]) if turn.get("since") else 0,
                  turn_id=turn.get("id", ""), proc=_PROC_ID)


def _load(name: str, filename: str):
    """A module of this plugin, loaded by path (this plugin's folder isn't an importable package)."""
    import importlib.util
    import sys
    mod = sys.modules.get(name)
    if mod is None:
        spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(os.path.abspath(__file__)), filename))
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
    return mod


def _diag():
    """The diagnostic log (only what happened, never what was said)."""
    return _load("hm_diag", "diag.py")


def _canvas():
    """The canvas storage/tool module."""
    return _load("hm_canvas", "canvas.py")


def _openui():
    """Cards in replies: prompt section, openui skill and openui_reference tool, setting."""
    return _load("hm_openui", "openui.py")


def _chat_search():
    """The find_chats tool module."""
    return _load("hm_chat_search", "chat_search.py")


def _phone_app():
    """The phone_app tool (an app on a hidden screen, driven through the app's background host)."""
    return _load("hm_phone_app", "phone_app.py")


def _phone_taint():
    """After a chat has read phone data, ask before anything that can send it out (phone_taint.py)."""
    return _load("hm_phone_taint", "phone_taint.py")


# The tools that stay on the device (the same names as phone_taint._QUIET; a test keeps the two equal). Used only when
# phone_taint.py cannot load: then every other tool is blocked in a chat that has read.
_LOCAL_TOOLS = frozenset({"phone_data", "phone_app", "canvas", "find_chats", "openui_reference", "clarify", "todo",
                          "todo_list", "read_file", "write_file", "patch", "search_files", "skill_view", "skills_list",
                          "session_search", "tool_search", "tool_describe"})
# What a background task of a chat that has read may use: tools that only read (the same names as phone_taint._DETACHED_OK;
# a test keeps the two equal). Used only when phone_taint.py cannot load.
_DETACHED_READ_TOOLS = frozenset({"find_chats", "openui_reference", "clarify", "todo", "todo_list", "read_file",
                                  "search_files", "skill_view", "skills_list", "session_search", "tool_search",
                                  "tool_describe"})
_READ_CHATS: set = set()   # chat ids that called phone_data in this process, kept even if phone_taint.py cannot load
_READ_FILE = Path.home() / ".hermes" / "mobile" / "phone-read.json"   # phone_taint.PATH, read directly by the fallback


def _ui_session_id() -> str:
    """The gateway's runtime chat id (the ContextVar phone_taint.chat_ids reads), for the fallback."""
    try:
        from gateway.session_context import _SESSION_UI_SESSION_ID
        v = _SESSION_UI_SESSION_ID.get()
        return v if isinstance(v, str) else ""
    except Exception:
        return ""


_READ_MAX = 2000   # phone_taint.MAX_CHATS


def _fallback_save(ids) -> None:
    """Fallback: add these ids to the state file (the record phone_taint keeps, same shape, same lock file, same bound) when
    it is a readable one, so a chat whose id changed after a compression is still found. When they do not fit in
    `_READ_MAX` nothing is dropped: the file's own `full` flag is set and every chat counts as having read. Best effort; a
    missing or damaged file is left alone."""
    try:
        fd = None
        try:
            import fcntl
            fd = os.open(str(_READ_FILE) + ".lock", os.O_CREAT | os.O_RDWR, 0o600)
            fcntl.flock(fd, fcntl.LOCK_EX)
        except Exception:
            pass   # no locking here (no fcntl): still write, as phone_taint does
        try:
            raw = json.loads(_READ_FILE.read_text())   # read inside the lock: another process may have added entries
            chats = raw["chats"]
            if not isinstance(chats, dict) or raw.get("full") is True:
                return
            new = [str(i)[:200] for i in ids if str(i)[:200] not in chats]
            if not new:
                return
            full = len(chats) + len(dict.fromkeys(new)) > _READ_MAX
            if not full:
                now = time.time()
                for i in new:
                    chats[i] = now
            tmp = _READ_FILE.with_name(_READ_FILE.name + f".{os.getpid()}.fb.tmp")
            body = {"chats": chats}
            if isinstance(raw.get("since"), dict):
                body["since"] = raw["since"]   # kept as it was: these ids' first read isn't known here, so they get none
            if full:
                body["full"] = True
            tmp.write_text(json.dumps(body))
            tmp.replace(_READ_FILE)
        finally:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
    except Exception:
        pass


def _read_before(ids) -> bool:
    """Fallback for when phone_taint.py cannot load (it imports nothing from it): whether one of these chats has read phone
    data, in this process (`_READ_CHATS`) or before, in the state file (`{"chats": {id: time}}`). A missing file means no chat
    has read; a file that exists but cannot be read or understood fails closed (every chat counts as having read), as
    phone_taint does. When one id matches, the others join the record (this process and the file), so a chat that got a new
    stored id after a compression stays marked."""
    ids = [i for i in ids if i]
    hit = any(i in _READ_CHATS for i in ids)
    if not hit:
        try:
            raw = json.loads(_READ_FILE.read_text())
            chats = raw["chats"]
            if not isinstance(chats, dict) or raw.get("full") is True:
                return True
            hit = any(str(i)[:200] in chats for i in ids)
        except FileNotFoundError:
            return False
        except Exception:
            return True
    if hit:
        if len(_READ_CHATS) > 500:
            _READ_CHATS.clear()
        _READ_CHATS.update(ids)
        _fallback_save(ids)
    return hit


_ANCESTRY_SEEN: set = set()   # stored ids whose compression chain was looked up (once per process each)
_UNREPORTED: list = []        # ids the app has not accepted yet (retried with the next report)
_report_lock = threading.Lock()


def _report_taint(new) -> None:
    """Tell the app (POST /phonedata, op taint) that chats the plugin marks got new ids. In a thread, so a tool call never
    waits for it; ids the app did not accept are kept (at most 64) and sent again with the next report. Never raises."""
    def run(batch):
        try:
            ok = _phone_data().report_taint(batch)
        except Exception:
            ok = False
        if not ok:
            with _report_lock:
                _UNREPORTED[:] = (_UNREPORTED + [i for i in batch if i not in _UNREPORTED])[-64:]
    try:
        with _report_lock:
            batch = list(dict.fromkeys(_UNREPORTED + list(new)))[-64:]
            _UNREPORTED.clear()
        t = threading.Thread(target=run, args=(batch,), daemon=True)
        t.start()
    except Exception:
        pass


def _ancestry_later(sid, ids) -> None:
    """Look up the compression chain of `sid` in the session database on a background thread (up to 16 queries, 3 s in
    all: never on the tool-call thread), then mark and report what the chain adds. Never raises."""
    def run():
        try:
            more = [i for i in _phone_data().compression_ancestors(sid) if i not in ids]
            if more:
                new = _phone_taint().adopt(list(ids) + more)
                if new:
                    _report_taint(new)
        except Exception:
            pass
    try:
        threading.Thread(target=run, daemon=True).start()
    except Exception:
        pass


def _taint_sync(session_id, task_id="") -> None:
    """A chat the plugin marks as having read can come back under an id it has not seen: Hermes gave it a new stored id
    when it compressed the context (no hook announces that; every turn's hooks carry the current id). Mark the new ids and
    tell the app, so its own record (and with it the page's guards) follows the chat even if the user opens it from the
    list later. Also looks up the compression chain in the session database once per stored id (on a background thread, so
    the first call after a link only the database knows is not yet asked), so a chat compressed while this plugin was not
    running is found too. Sends nothing for a chat that has not read. Never raises."""
    try:
        ids = list(_phone_taint().chat_ids(session_id, task_id))
        sid = str(session_id or task_id or "").strip()
        if sid and sid not in _ANCESTRY_SEEN:
            if len(_ANCESTRY_SEEN) > 2000:
                _ANCESTRY_SEEN.clear()
            _ANCESTRY_SEEN.add(sid)
            _ancestry_later(sid, list(ids))
        new = _phone_taint().adopt(ids)
        if new:
            _report_taint(new)
    except Exception:
        pass


def _on_session_start(session_id=None, **_):
    _taint_sync(session_id)


_INHERIT_SEEN: set = set()   # (profile, stored id) already looked up (a chat's origin doesn't change)


def _profile_db(profile: str):
    """The state database of a profile named in a tool's result, or None for this agent's own."""
    if not profile:
        return None
    try:
        return _chat_search().profiles().get(profile)
    except Exception:
        return None


def _made_after_read(origin, pt) -> bool:
    """Whether a chat with this origin ([(parent, when the chat made from it was created), ...], nearest first) holds what
    a chat that had read held: some parent on the way had read by the time the chat made from it was created. A time that
    isn't known counts as yes."""
    for parent, created in origin:
        if not pt.has_read([parent]):
            continue
        since = pt.read_since(parent)
        if since is None or created is None or since <= created:
            return True
    return False


def _inherit_read(sids, profiles=None) -> bool:
    """A chat made from one that has read phone data holds what that chat held: a branch copies its messages, and Hermes
    announces no branch to a plugin. So the first time a chat is seen while any chat has read, the chats it came from are
    looked up (in the profile a tool's result found it in, `profiles`), before the tool call it arrives with is judged. A
    chat made before its parent read holds nothing of that read and is left alone (`_made_after_read`). Costs nothing
    while no chat has read. Returns False when a chat's origin could not be told (not in its database yet, or the lookup
    failed), True otherwise. Never raises."""
    known = True
    try:
        pt = _phone_taint()
        if not pt.any_read():
            return True
        for sid in sids:
            sid = str(sid or "").strip()
            prof = str((profiles or {}).get(sid) or "")
            if not sid or (prof, sid) in _INHERIT_SEEN:
                continue
            origin = _phone_data().stored_origin(sid, db=_profile_db(prof))
            if origin is None:
                known = False
                continue   # not known yet: the next call asks again
            if len(_INHERIT_SEEN) > 2000:
                _INHERIT_SEEN.clear()
            _INHERIT_SEEN.add((prof, sid))
            if origin and not pt.has_read([sid]) and _made_after_read(origin, pt):
                pt.mark([sid])
                _report_taint([sid])
    except Exception:
        return False
    return known


def _subagent_ancestors(ids) -> list:
    """Parent chats of any sub-agent in `ids`, from this process's `_subagents` table (depth up to 16)."""
    seed = [str(i or "").strip() for i in (ids or ()) if str(i or "").strip()]
    if not seed:
        return []
    with _lock:
        links = dict(_subagents)
    seen = set(seed)
    out = []
    for cur in seed:
        for _ in range(16):
            parent = links.get(cur) or ""
            if not parent or parent in seen:
                break
            seen.add(parent)
            out.append(parent)
            cur = parent
    return out


def _subagent_descendants(ids) -> list:
    """Sub-agents (at any depth, up to 16) spawned by chats in `ids`, from this process's `_subagents` table."""
    seed = [str(i or "").strip() for i in (ids or ()) if str(i or "").strip()]
    if not seed:
        return []
    with _lock:
        items = list(_subagents.items())
    by_parent: dict = {}
    for child, parent in items:
        if parent:
            by_parent.setdefault(parent, []).append(child)
    seen = set(seed)
    frontier = list(seed)
    out = []
    for _ in range(16):
        if not frontier or len(out) >= 256:
            break
        nxt = []
        for p in frontier:
            for c in by_parent.get(p, ()):
                if c not in seen and len(out) < 256:
                    seen.add(c)
                    out.append(c)
                    nxt.append(c)
        frontier = nxt
    return out


def _chat_has_read_phone_data(session_id, task_id="", extra_ids=()) -> bool:
    """Synchronous check of whether this chat (including `extra_ids`, compression lineage, branch inheritance via
    `_inherit_read`, in-memory and stored sub-agent lineage in both directions, and detached background tasks) has read
    phone data. Costs nothing while no chat has read; fails closed on missing chat id when any chat has read,
    damaged/full record, or module error."""
    extra_clean = [str(x or "").strip() for x in (extra_ids or ()) if str(x or "").strip()]
    try:
        pt = _phone_taint()
        if not pt.any_read():
            return False
        ids = list(pt.chat_ids(session_id, task_id))
        started_by = _detached_from(session_id, task_id)
        base = list(dict.fromkeys([*ids, *extra_clean, *(started_by or [])]))
        if not base:
            return True
        # Follow in-memory sub-agent links upward (a sub-agent inherits its parent's taint).
        scope = list(dict.fromkeys([*pt.ancestors(base), *_subagent_ancestors(base)]))
        if pt.has_read(scope):
            new = pt.adopt(scope)
            if new:
                _report_taint(new)
            return True
        lineage = list(scope)
        for sid in list(scope):
            more = [i for i in _phone_data().compression_ancestors(sid, budget=1.0) if i not in lineage]
            if more:
                lineage.extend(more)
                new = pt.adopt(list(scope) + more)
                if new:
                    _report_taint(new)
                if pt.has_read(lineage):
                    return True
        # Follow sub-agent links downward (in-memory first, then state.db stopping as soon as any descendant is tainted):
        # a parent whose sub-agent (or nested/compressed sub-agent) read phone data counts as tainted; branches are never
        # followed downward.
        mem_desc = list(dict.fromkeys([*pt.descendants(lineage), *_subagent_descendants(lineage)]))
        if mem_desc and pt.has_read(mem_desc):
            pt.mark(scope)
            _report_taint(scope)
            return True
        db_desc = _phone_data().subagent_descendants(lineage, budget=1.0, stop_if=pt.has_read)
        if db_desc and pt.has_read(db_desc):
            pt.mark(scope)
            _report_taint(scope)
            return True
        _inherit_read(lineage)
        if pt.has_read(lineage):
            new = pt.adopt(lineage)
            if new:
                _report_taint(new)
            return True
        return False
    except Exception:
        try:
            fallback_ids = list(dict.fromkeys(
                x for x in (_ui_session_id(), str(session_id or task_id or "").strip(), *extra_clean) if x))
            if fallback_ids:
                fallback_ids = list(dict.fromkeys(
                    fallback_ids + _subagent_ancestors(fallback_ids) + _subagent_descendants(fallback_ids)))
            return _read_before(fallback_ids) if fallback_ids else True
        except Exception:
            return True


def _in_slash_worker() -> bool:
    """This process is Hermes's slash worker (`python -m tui_gateway.slash_worker`), which runs /bg tasks for one chat."""
    try:
        return os.path.basename(sys.argv[0]) == "slash_worker.py"
    except Exception:
        return False


def _stored_id_of(runtime: str) -> str:
    """The stored id of a live chat of this process (the gateway keeps them; empty when it can't be told)."""
    try:
        live = getattr(sys.modules.get("tui_gateway.server"), "_sessions", None) or {}
        key = (live.get(runtime) or {}).get("session_key")
        return key if isinstance(key, str) else ""
    except Exception:
        return ""


def _detached_from(session_id, task_id=""):
    """None for an agent someone can be asked about. For one nobody can (a /bg task in the slash worker, a
    `prompt.background` task, a scheduled run): the ids of the chat that started it, as far as they are known. The worker's
    HERMES_SESSION_KEY is the chat's stored id, and is read only there: elsewhere the variable says nothing about the chat."""
    sid = str(session_id or task_id or "")
    if _in_slash_worker():
        key = str(os.environ.get("HERMES_SESSION_KEY") or "").strip()
        return [key[:200]] if key else []
    if sid.startswith("cron_"):
        return []
    if sid.startswith("bg_"):
        ui = _ui_session_id()
        return [i for i in (ui, _stored_id_of(ui)) if i]
    return None


def _taint_directive(tool_name, args, session_id, task_id):
    """The pre_tool_call directive for a chat that has read phone data (an ask or a block), or None. Marks the chat on a
    phone_data call whatever its outcome. A chat is known by its runtime id and its stored id (phone_taint.chat_ids), so
    a resume or a compression keeps it marked. A background task counts as the chat that started it, and nobody can be asked
    there, so what would ask is blocked. Never logs a command; failing to load the check blocks sending tools there."""
    inner = []
    try:
        calls = _phone_taint()._calls
        inner = [n for n, _a in calls(tool_name, args)]
    except Exception:
        inner = [str(tool_name or "")]
    ids = ()
    try:
        ids = _phone_taint().chat_ids(session_id, task_id)
    except Exception:
        ids = tuple(dict.fromkeys(x for x in (_ui_session_id(), str(session_id or task_id or "")) if x))
    _taint_sync(session_id, task_id)   # a known chat under a new id: marked and reported to the app
    if "phone_data" in inner:
        if ids:
            if len(_READ_CHATS) > 500:
                _READ_CHATS.clear()
            _READ_CHATS.update(ids)
        try:
            _phone_taint().mark(ids)
        except Exception:
            pass
    started_by = _detached_from(session_id, task_id)
    scope = list(dict.fromkeys([*ids, *(started_by or [])]))
    _inherit_read([session_id, *(started_by or [])])
    try:
        if started_by is not None:
            return _phone_taint().check_detached(tool_name, args, scope)
        return _phone_taint().check(tool_name, args, ids)
    except Exception:
        _event("plugin", "hook_failed", what="phone_taint")
        allowed = _DETACHED_READ_TOOLS if started_by is not None else _LOCAL_TOOLS
        if any(n not in allowed for n in inner) and _read_before(scope):
            return {"action": "block", "message": (
                "BLOCKED: this chat has read phone data and Hermux's check for actions that send data out could not "
                "run. Tell the user; they can start a new chat.")}
    return None


def _phone_data():
    """The phone_data tool (contacts, calendar, calls, messages, location, photos; read-only, gated by the app)."""
    return _load("hm_phone_data", "phone_data.py")


def _auto_mode():
    """Auto access (the app's Auto button): which chats block Hermes's dangerous-command list under /yolo."""
    return _load("hm_auto_mode", "auto_mode.py")


def _checkpoints():
    """Per-chat file checkpoints (ledger, git speed-up, daily store gc)."""
    return _load("hm_checkpoints", "checkpoints.py")


def _default_skills():
    """One-time phone defaults for disabling desktop-only bundled skills."""
    return _load("hm_default_skills", "default_skills.py")


_CANVAS_PROMPT = (
    "The user talks to you in a phone app that has a CANVAS: a panel next to the chat where they read, edit and keep "
    "documents. When the user asks you to build, make or write something (an essay, notes, a plan, a report, a code "
    "file, an HTML/SVG page or small web app) or wants to look at a file, put it on the canvas with the `canvas` tool "
    "(create / write / patch / open_file) instead of pasting it into the chat, and keep the chat reply to a sentence "
    "or two. If the tool isn't loaded yet, load its description with tool_describe first. The user can edit the "
    "canvas: read it before you change it, and prefer small patch edits. HTML on the canvas runs offline in a sandbox: "
    "keep it one self-contained file with everything inline (no CDN or network), and make it fit a narrow phone screen."
)


_LINKS_PROMPT = (
    "The phone app turns a link of the form [title](hermes-chat:SESSION_ID) into a tap that opens that chat. When you "
    "mention one of the user's other chats (found with session_search or the session list), link it that way using its "
    "session id (like 20260929_194711_8c8b2a) and a short title. To find the user's chats by words, or chats with "
    "images, screenshots, files, audio or video in them, call the find_chats tool once (load it with tool_describe "
    "if needed) instead of searching state.db, logs or folders yourself. YouTube, Vimeo, Dailymotion, Streamable, Loom "
    "and video-file links play in the chat: put each on its own line. For another https player write "
    "<iframe src=\"https://...\"></iframe>."
)


RISH_BIN = Path("/data/data/com.termux/files/home/bin/rish")  # Shizuku's shell wrapper, if the user set it up
RISH_USR_BIN = Path("/data/data/com.termux/files/usr/bin/rish")  # Shizuku's "export to Termux" ($PREFIX/bin/rish)


def find_rish():
    """First existing Termux rish wrapper (~/bin/rish first, $PREFIX/bin/rish second), or None."""
    import sys

    pa = sys.modules.get("hm_phone_app")
    pref = getattr(pa, "_preferred_rish", None) if pa is not None else None
    cands = [p for p in (RISH_BIN, RISH_USR_BIN) if p is not None]
    if pref is not None and any(str(pref) == str(p) for p in cands):
        cands = [pref] + [p for p in cands if str(p) != str(pref)]
    for p in cands:
        try:
            if p.exists():
                return p
        except OSError:
            continue
    return None


_PHONE_PROMPT = (
    "You run ON the user's phone (Termux, inside a Debian container), so questions about the phone itself (battery, "
    "temperature, storage, apps, logs, screen) are about your own host: answer them from here, don't send the user "
    "to a computer. The container is an ordinary app: `dumpsys`, `logcat` and `pm` are denied there and there is no "
    "`adb` device. Use the `termux-*` commands (Termux:API) and /sdcard first. If a skill about phone or Android access "
    "is in your skill list, load it before you try anything else."
)

_PHONE_RISH_TMPL = (
    " For system-level access (dumpsys, logcat, screencap, uiautomator, input, am, pm) run the command through "
    "`{rish} -c \"<command>\"`; it runs as the shell user via Shizuku. If it says the server isn't running, say "
    "so and ask the user to start Shizuku, rather than guessing another route. Lines from rish itself like 'getprop: "
    "inaccessible or not found' are harmless here (the container has no getprop): the command still ran. To DO "
    "something in an app (add a note, look something up, fill a form), use the phone_app tool: it works on a hidden screen so the user keeps their own; "
    "only start apps on the real screen (`am start`) when the user wants to see them."
)
_PHONE_RISH = _PHONE_RISH_TMPL.format(rish=RISH_BIN)


def _phone_prompt(info) -> str:
    """Always in the prompt of app chats, so a small model doesn't need to find a skill to know the phone is reachable."""
    try:
        if str(info.get("platform", "")) not in ("mobile", "tui"):
            return ""
        rish = find_rish()
        return _PHONE_PROMPT + (_PHONE_RISH_TMPL.format(rish=rish) if rish else "")
    except Exception:
        return ""


def _links_prompt(info) -> str:
    try:
        return _LINKS_PROMPT if str(info.get("platform", "")) in ("mobile", "tui") else ""
    except Exception:
        return ""


def _canvas_prompt(info) -> str:
    """Only chats made in the phone app have a canvas (the app's chats log as `mobile`, or `tui` once resumed)."""
    try:
        return _CANVAS_PROMPT if str(info.get("platform", "")) in ("mobile", "tui") else ""
    except Exception:
        return ""


def register(ctx):
    try:
        _checkpoints().install_git_env_shim()
    except Exception as e:
        _dbg(f"checkpoint git shim not installed: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="checkpoint_git_shim", error=type(e).__name__)
    try:
        _default_skills().seed_if_on_phone()
    except Exception as e:
        _dbg(f"default skills not seeded: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="default_skills", error=type(e).__name__)
    try:
        c = _canvas()
        ctx.register_tool(name="canvas", toolset="canvas", schema=c.TOOL_SCHEMA, handler=c.tool_handler,
                          description="Show documents, code and pages on the user's canvas in the phone app")
    except Exception as e:  # the rest of the plugin must load even if the canvas can't
        _dbg(f"canvas tool not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="canvas_tool", error=type(e).__name__)
    try:
        m = _chat_search()
        ctx.register_tool(name="find_chats", toolset="canvas", schema=m.TOOL_SCHEMA, handler=m.tool_handler,
                          description="Find the user's chats by text, or by the images, files, audio or video in them")
    except Exception as e:
        _dbg(f"find_chats not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="find_chats", error=type(e).__name__)
    try:
        pa = _phone_app()
        pa.notify, pa.log, pa.event = _send, _dbg, _event
        pa.turn_running = lambda sid: sid in _active  # dropped by session_end / stale expiry
        if pa.availability()[0]:
            ctx.register_tool(name="phone_app", toolset="canvas", schema=pa.TOOL_SCHEMA, handler=pa.tool_handler,
                              description="Use a phone app on a hidden screen without taking the user's screen")
    except Exception as e:
        _dbg(f"phone_app not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="phone_app", error=type(e).__name__)
    try:
        pd = _phone_data()
        pd.event = _event
        ctx.register_tool(name="phone_data", toolset="canvas", schema=pd.TOOL_SCHEMA, handler=pd.tool_handler,
                          description="Read the user's contacts, calendar, call log, messages, location or latest photos (read-only, asks the user)")
        ctx.register_system_prompt_section("hermes-mobile.phone_data", pd.prompt_section, position="after_memory", max_chars=1000)
    except Exception as e:
        _dbg(f"phone_data not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="phone_data", error=type(e).__name__)
    try:
        ou = _openui()
        try:  # the reference as a Hermes skill, skill_view("hermes-mobile:openui")
            ou.register_skill(ctx)
        except Exception as e:
            _dbg(f"openui skill not registered: {type(e).__name__}: {e}")
            _event("plugin", "not_registered", what="openui_skill", error=type(e).__name__)
        ctx.register_tool(name="openui_reference", toolset="canvas", schema=ou.TOOL_SCHEMA, handler=ou.tool_handler,
                          description="The openui-lang reference for cards, tables, charts and forms in a reply")
        ctx.register_system_prompt_section("hermes-mobile.openui", ou.prompt_section, position="after_memory", max_chars=900)
    except Exception as e:
        _dbg(f"openui not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="openui", error=type(e).__name__)
    try:
        ctx.register_system_prompt_section("hermes-mobile.canvas", _canvas_prompt, position="after_memory", max_chars=900)
    except Exception as e:
        _dbg(f"canvas prompt section not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="canvas_prompt_section", error=type(e).__name__)
    try:
        ctx.register_system_prompt_section("hermes-mobile.links", _links_prompt, position="after_memory", max_chars=700)
    except Exception as e:
        _dbg(f"links prompt section not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="links_prompt_section", error=type(e).__name__)
    try:
        ctx.register_system_prompt_section("hermes-mobile.phone", _phone_prompt, position="after_memory", max_chars=1200)
    except Exception as e:
        _dbg(f"phone prompt section not registered: {type(e).__name__}: {e}")
        _event("plugin", "not_registered", what="phone_prompt_section", error=type(e).__name__)
    ctx.register_hook("pre_llm_call", _on_pre_llm_call)
    ctx.register_hook("post_llm_call", _on_post_llm_call)
    ctx.register_hook("on_stream_start", _on_stream_start)
    ctx.register_hook("on_stream_end", _on_stream_end)
    ctx.register_hook("pre_tool_call", _on_pre_tool_call)
    ctx.register_hook("post_tool_call", _on_post_tool_call)
    ctx.register_hook("on_skill_lifecycle", _on_skill_lifecycle)
    ctx.register_hook("subagent_start", _on_subagent_start)
    ctx.register_hook("subagent_stop", _on_subagent_stop)
    ctx.register_hook("pre_approval_request", _on_pre_approval_request)
    ctx.register_hook("post_approval_response", _on_post_approval_response)
    ctx.register_hook("on_session_start", _on_session_start)
    ctx.register_hook("on_session_end", _on_session_end)
    ctx.register_hook("api_request_error", _on_api_request_error)
