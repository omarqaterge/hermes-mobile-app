"""The diagnostic log on Hermes's side of the phone: what happened in the agent, never what was said or done.

The rule is the same as the app's (android/.../DiagLog.java, web/src/diaglog.ts): an event is an area, a name and short
fields, each checked against a fixed shape when it is written AND when it is read back, so free text can't get in or
out. Nothing here sends anything: the app reads GET /diag only while the user prepares a problem report.

What the app gets from the raw service logs (~/logs/<loop>.log, which can hold anything a program printed) is only the
shape of a Python traceback: the exception's type and the frames in Hermes, the plugin or an installed package. Never
the exception's words, a code line or a frame in any other file.
"""
import hashlib
import os
import re
import secrets
import sys
import threading
import time
from pathlib import Path

MAX_BYTES = 128 * 1024  # each of the two files
MAX_AGE_SEC = 7 * 86_400
RATE_MAX = 60  # events a minute, per process
MAX_FIELDS = 8
MAX_READ_LINES = 400  # what one read answers with
TRACE_TAIL_BYTES = 256 * 1024  # of each service log
MAX_TRACES = 10
MAX_FRAMES = 8
LOOPS = ("dashboard", "memory-sync", "cron-ticker", "app-keeper")

_NAME = re.compile(r"[a-z][a-z0-9_]{0,23}\Z")
_VALUE = re.compile(r"[A-Za-z0-9_.:+-]{1,32}\Z")  # holds a model's name, not a sentence, a path or the common keys (40 and more)
_LINE = re.compile(r"(\d{9,11}) ([a-z][a-z0-9_]{0,23}) ([a-z][a-z0-9_]{0,23})((?: [a-z][a-z0-9_]{0,23}=(?:\?|[A-Za-z0-9_.:+-]{1,32}))*)\Z")
_FRAME = re.compile(r'\s+File "([^"]+)", line (\d+), in ([\w<>.]+)\s*\Z')
# Python 3.11+ ExceptionGroup box-drawing header before a nested Traceback line ("  + Exception Group Traceback…", "    | Traceback…").
_GROUP_TB = re.compile(r"^([ \t|+]*[|+][ ])((?:Exception Group )?Traceback \(most recent call last\):)")
# An exception's type at the start of the line ending a traceback, by how Python names them. Anything else in that place
# (another program's line, printed between) isn't one: "Alice: hello" must not be kept as a type.
_ERROR_TYPE = re.compile(r"((?:[A-Za-z_]\w*\.)*(?:ExceptionGroup|[A-Z]\w*(?:Error|ExceptionGroup|Exception|Warning|Interrupt|Exit|Timeout|Cancelled|Disconnect|Iteration)))(?::|\s*\Z)")
_CODE_ROOTS = ("/site-packages/", "/hermes-agent/", "/hermes-mobile/")
_INSTALL_ROOTS = ("/root/.hermes/", "/root/.local/", "/usr/lib/", "/usr/local/lib/")  # where those folders really are

# Area `local` (local authentication) has a closed list: these names, these fields, these values. A name not here is
# not written; a field not listed for its name is left out; a value not in its list is written as "?". A line read back
# in that area that doesn't fit (from any file, the supervisor's included) is dropped whole.
LOCAL_PORTS = ("dashboard", "events", "ticker", "bghost")
LOCAL_WHY = ("no_answer", "no_hello", "old_version", "bad_addr", "unknown_kid", "bad_proof", "refused")
LOCAL_SIDES = ("app", "plugin", "ticker", "termux")
LOCAL_ROTATED = ("update", "enforce", "legacy_seen", "user")
LOCAL_ENFORCED = ("ready", "cap")  # the app's listener refuses the raw key: the conditions held, or the 14-day cap
LOCAL_EVENTS = {
    "unverified": {"port": LOCAL_PORTS, "why": LOCAL_WHY, "side": LOCAL_SIDES},
    "port_taken": {"port": LOCAL_PORTS, "why": LOCAL_WHY + ("self",), "side": LOCAL_SIDES},
    "port_ok": {"port": LOCAL_PORTS, "side": LOCAL_SIDES},
    "legacy_key": {"port": LOCAL_PORTS, "side": LOCAL_SIDES},
    "key_rotated": {"why": LOCAL_ROTATED, "side": LOCAL_SIDES},
    "enforced": {"why": LOCAL_ENFORCED, "side": LOCAL_SIDES},
    "legacy_paused": {"side": LOCAL_SIDES},  # the app stopped legacy_seen rotations that can't help (a lasting old sender)
    "refused": {"port": LOCAL_PORTS, "side": LOCAL_SIDES},
}

_salt = secrets.token_hex(8)  # chat aliases mean nothing outside this process
_rate = {"minute": 0, "count": 0, "dropped": 0}
_pruned_at = [0.0]
_write_lock = threading.Lock()


def termux_home() -> Path:
    """Termux's home as Hermes's Debian sees it (the same path under proot and chroot)."""
    return Path(os.environ.get("HM_TERMUX_HOME") or "/data/data/com.termux/files/home")


def _dir() -> Path:
    return Path.home() / ".hermes" / "mobile"


def log_path() -> Path:
    return _dir() / "diag.log"


def off_path() -> Path:
    """Off is a file in Termux's home: hermes-services, which runs there, respects it too."""
    return termux_home() / ".hermes-mobile" / "diag-off"


_enabled_cache: tuple = (None, 0.0, True)  # (off_path_str, checked_mono, is_enabled)
_ENABLED_TTL_S = 5.0


def enabled() -> bool:
    global _enabled_cache
    p_str = str(off_path())
    now = time.monotonic()
    c_path, c_at, c_val = _enabled_cache
    if c_path == p_str and now - c_at < _ENABLED_TTL_S:
        return c_val
    val = not os.path.exists(p_str)
    _enabled_cache = (p_str, now, val)
    return val


def alias(session_id) -> str:
    """A short name for a chat, so one chat's events can be followed: not its ID."""
    return hashlib.sha256(f"{_salt}|{session_id}".encode()).hexdigest()[:8] if session_id else "none"


def reason_name(text):
    """The name at the start of a reason: "text_response(finish_reason=stop)" is text_response. What follows can be an
    error's words ("local_processing_error(...)"), so it never goes along."""
    m = re.match(r"[a-z][a-z0-9_]{0,31}", text) if isinstance(text, str) else None
    return m.group(0) if m else None


def format_line(at: int, area: str, name: str, fields: dict) -> str:
    """One checked line; anything the wrong shape is written as "?" (a name as "unknown")."""
    def good_name(s):
        return s if isinstance(s, str) and _NAME.match(s) else "unknown"

    parts = [str(int(at)), good_name(area), good_name(name)]
    for k, v in list(fields.items())[:MAX_FIELDS]:
        if v is None:
            continue
        v = "true" if v is True else "false" if v is False else str(v)
        parts.append(f"{good_name(k)}={v if _VALUE.match(v) else '?'}")
    return " ".join(parts)


def local_fields(name, fields: dict):
    """An event of area `local` as it may be written: None for a name not in LOCAL_EVENTS, else only its own fields,
    each value from its list or "?"."""
    allowed = LOCAL_EVENTS.get(name) if isinstance(name, str) else None
    if allowed is None:
        return None
    out = {}
    for k, v in fields.items():
        if k in allowed and v is not None:
            out[k] = v if isinstance(v, str) and v in allowed[k] else "?"
    return out


def local_line_ok(rest: str) -> bool:
    """A read-back line's text after its time: True unless it is of area `local` and doesn't fit LOCAL_EVENTS."""
    parts = rest.split(" ")
    if len(parts) < 2 or parts[0] != "local":
        return True
    allowed = LOCAL_EVENTS.get(parts[1])
    if allowed is None:
        return False
    seen = set()
    for f in parts[2:]:
        k, _, v = f.partition("=")
        if k not in allowed or k in seen or (v != "?" and v not in allowed[k]):
            return False
        seen.add(k)
    return True


def event(area: str, name: str, **fields) -> None:
    """Adds one event. Never raises: logging must not take a turn down."""
    try:
        if not enabled():
            return
        if area == "local":
            fields = local_fields(name, fields)
            if fields is None:
                return
        with _write_lock:
            now = int(time.time())
            minute = now // 60
            if minute != _rate["minute"]:
                _rate.update(minute=minute, count=0)
            _rate["count"] += 1
            if _rate["count"] > RATE_MAX:
                _rate["dropped"] += 1
                return
            text = format_line(now, area, name, fields) + "\n"
            if _rate["dropped"]:
                text = format_line(now, "log", "dropped", {"count": _rate["dropped"]}) + "\n" + text
                _rate["dropped"] = 0
            if now - _pruned_at[0] >= 86_400:
                _pruned_at[0] = now
                prune(now)
            path = log_path()
            encoded = text.encode()
            # O_APPEND: several Hermes processes write here, each line whole.
            try:
                fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            except FileNotFoundError:
                path.parent.mkdir(parents=True, exist_ok=True)
                fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            try:
                if os.fstat(fd).st_size + len(encoded) > MAX_BYTES:
                    os.close(fd)
                    fd = -1
                    os.replace(path, f"{path}.1")
                    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
                os.write(fd, encoded)
            finally:
                if fd >= 0:
                    os.close(fd)
    except Exception:
        pass


def prune(now=None) -> None:
    """Takes lines older than MAX_AGE_SEC out of the files, once a day at most: a quiet phone must not keep them on disk
    until a file happens to fill up."""
    now = now or time.time()
    path = log_path()
    loop_events = termux_home() / "logs" / "loop-events.log"
    for p in (Path(f"{path}.1"), path, loop_events):
        try:
            lines = p.read_text(errors="replace").splitlines()
        except OSError:
            continue
        keep = [l for l in lines if (m := _LINE.match(l)) and now - int(m.group(1)) <= MAX_AGE_SEC]
        if len(keep) == len(lines):
            continue
        data = "".join(f"{l}\n" for l in keep).encode()
        try:
            if p == loop_events:
                # Rewritten in place: under chroot this runs as root while Termux's supervisor owns loop-events.log;
                # os.replace would steal ownership and break Termux's appends.
                fd = os.open(p, os.O_WRONLY | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0))
                try:
                    os.write(fd, data)
                finally:
                    os.close(fd)
            else:
                tmp = Path(f"{p}.{os.getpid()}.tmp")
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                try:
                    os.write(fd, data)
                finally:
                    os.close(fd)
                os.replace(tmp, p)
        except OSError:
            pass


def _pretty(at: int) -> str:
    return time.strftime("%m-%d %H:%M:%S", time.gmtime(at))  # UTC, no year and no time zone


def read_lines(paths, now=None) -> list:
    """The checked lines of these files, oldest first, without any line that isn't one of ours or is too old."""
    now = now or time.time()
    out = []
    for p in paths:
        try:
            text = Path(p).read_text(errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            m = _LINE.match(line)
            if not m or now - int(m.group(1)) > MAX_AGE_SEC or not local_line_ok(line[m.end(1) + 1:]):
                continue
            out.append((int(m.group(1)), f"{_pretty(int(m.group(1)))} {line[m.end(1) + 1:]}"))
    out.sort(key=lambda x: x[0])
    return [text for _, text in out][-MAX_READ_LINES:]


def _clean_frame(path: str, line: str, func: str):
    home = str(Path.home())
    if not path.startswith(_INSTALL_ROOTS) and not path.startswith((f"{home}/.hermes/", f"{home}/.local/")):
        return None  # a folder of the user's can be called hermes-agent too
    for root in _CODE_ROOTS:
        at = path.find(root)
        if at >= 0:
            rel = path[at + len(root):]
            if re.fullmatch(r"[A-Za-z0-9_./-]{1,80}\.py", rel):
                return f"{rel}:{line}"
    return None  # any other file: its name can be the user's own


def traceback_shapes(text: str) -> list:
    """[{type, at: [frames], count}], latest last: the shape of each Python traceback in the text, nothing else."""
    found = {}
    frames = None
    group_cut = 0  # prefix width of an ExceptionGroup box ("  | ", "    | "), 0 for ordinary tracebacks
    for raw in text.splitlines():
        if raw.startswith("Traceback (most recent call last):"):
            frames, group_cut = [], 0
            continue
        gm = _GROUP_TB.match(raw)
        if gm:
            frames, group_cut = [], len(gm.group(1))
            continue
        if frames is None:
            continue
        line = raw
        if group_cut:
            if len(raw) >= group_cut and raw[group_cut - 2] in ("|", "+") and raw[group_cut - 1] == " ":
                line = raw[group_cut:]
            else:
                # Reached the end border ("  +---") or left the group box without an exception line.
                frames, group_cut = None, 0
                continue
        if line[:1] in (" ", "\t"):
            m = _FRAME.match(line)
            if m:
                frame = _clean_frame(m.group(1), m.group(2), m.group(3))
                if frame:
                    frames.append(frame)
            continue  # a code line, or an indented part of the error: never kept
        m = _ERROR_TYPE.match(line)
        kind = m.group(1) if m else "unknown"
        if not _VALUE.match(kind):
            kind = kind.rsplit(".", 1)[-1]  # a long module path: the class's own name says enough
            kind = kind if _VALUE.match(kind) else "unknown"
        at = tuple(frames[-MAX_FRAMES:])
        item = found.pop((kind, at), {"type": kind, "at": list(at), "count": 0})
        item["count"] += 1
        found[(kind, at)] = item  # re-added: the order is by the latest time it happened
        frames, group_cut = None, 0
    return list(found.values())


def _tail(path: Path, n: int) -> str:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - n))
            return f.read().decode(errors="replace")
    except OSError:
        return ""


def _alive(pid_file: Path) -> bool:
    try:
        os.kill(int(pid_file.read_text().strip()), 0)
        return True
    except PermissionError:
        return True  # it exists, and belongs to someone else
    except (OSError, ValueError):
        return False


def services() -> list:
    logs = termux_home() / "logs"
    out = []
    for name in LOOPS:
        pid = logs / f"{name}.pid"
        if not pid.exists():
            continue
        try:
            kb = (logs / f"{name}.log").stat().st_size // 1024
        except OSError:
            kb = 0
        out.append({"name": name, "alive": _alive(pid), "log_kb": kb})
    return out


def crashes() -> list:
    """The traceback shapes of the service logs, with the service's name. Keeps up to MAX_TRACES in all without letting
    later loops (cron-ticker, memory-sync) evict dashboard crashes."""
    logs = termux_home() / "logs"
    by_service = []
    for name in LOOPS:
        items = [{"service": name, **t} for t in traceback_shapes(_tail(logs / f"{name}.log", TRACE_TAIL_BYTES))]
        if items:
            by_service.append(items)
    if sum(len(x) for x in by_service) <= MAX_TRACES:
        return [item for group in by_service for item in group]
    # Round-robin from the newest end of each service so every failing service stays visible (dashboard first).
    take = [0] * len(by_service)
    left = MAX_TRACES
    while left > 0:
        progressed = False
        for i, group in enumerate(by_service):
            if take[i] < len(group) and left > 0:
                take[i] += 1
                left -= 1
                progressed = True
        if not progressed:
            break
    out = []
    for group, n in zip(by_service, take):
        out.extend(group[-n:])
    return out


def _ws_lib() -> str:
    """Which WebSocket library uvicorn can load: websockets, wsproto, or none."""
    import importlib.util

    for name in ("websockets", "wsproto"):
        try:
            if importlib.util.find_spec(name) is not None:
                return name
        except (ImportError, ValueError):
            pass
    return "none"


def _hermes_commit() -> str:
    """Short commit hash of ~/.hermes/hermes-agent read directly from .git (no subprocess, never a branch name)."""
    git_dir = Path.home() / ".hermes" / "hermes-agent" / ".git"
    try:
        head = (git_dir / "HEAD").read_text(encoding="utf-8", errors="ignore").strip()
        sha = ""
        if head.startswith("ref:"):
            ref = head[4:].strip()
            if ref.startswith("refs/") and ".." not in ref:
                ref_file = git_dir / ref
                if ref_file.is_file():
                    sha = ref_file.read_text(encoding="utf-8", errors="ignore").strip()
                else:
                    packed = git_dir / "packed-refs"
                    if packed.is_file():
                        for line in packed.read_text(encoding="utf-8", errors="ignore").splitlines():
                            if line.startswith("#") or line.startswith("^"):
                                continue
                            parts = line.split(" ", 1)
                            if len(parts) == 2 and parts[1].strip() == ref:
                                sha = parts[0].strip()
                                break
        else:
            sha = head
        if re.fullmatch(r"[0-9a-fA-F]{7,40}", sha):
            return sha[:12].lower()
    except OSError:
        pass
    return "unknown"


def facts(plugin_stamp: int = 0) -> dict:
    distro = ""
    try:
        d = (termux_home() / ".hermes-mobile" / "distro").read_text().strip()
        distro = d if d in ("proot", "chroot") else ""
    except OSError:
        pass
    return {
        "plugin_stamp": plugin_stamp,
        "python": ".".join(str(n) for n in sys.version_info[:3]),
        "debian": distro or "proot",
        "ws_lib": _ws_lib(),
        "hermes": _hermes_commit(),
    }


def snapshot(plugin_stamp: int = 0) -> dict:
    """What GET /diag answers. While the log is off: nothing but that it is off."""
    if not enabled():
        return {"enabled": False, "facts": {}, "events": [], "services": [], "crashes": []}
    path = log_path()
    return {
        "enabled": True,
        "facts": facts(plugin_stamp),
        "events": read_lines([f"{path}.1", path, termux_home() / "logs" / "loop-events.log"]),
        "services": services(),
        "crashes": crashes(),
    }


def clear() -> None:
    """Deletes the log, and empties the service logs and loop-events log in place. Keeping the files preserves ownership
    under chroot and lets running services (and cron_ticker, which opens loop-events.log without O_CREAT) keep appending."""
    with _write_lock:
        _rate["count"] = 0
        _rate["dropped"] = 0
        path = log_path()
        for p in (path, Path(f"{path}.1")):
            try:
                p.unlink()
            except OSError:
                pass
        for p in [termux_home() / "logs" / "loop-events.log", *(termux_home() / "logs" / f"{name}.log" for name in LOOPS)]:
            try:
                os.truncate(p, 0)
            except OSError:
                pass


def set_enabled(on: bool) -> None:
    """Off also deletes what was kept."""
    global _enabled_cache
    off = off_path()
    if on:
        try:
            off.unlink()
        except OSError:
            pass
        _enabled_cache = (str(off), time.monotonic(), True)
        return
    off.parent.mkdir(parents=True, exist_ok=True)
    off.write_text("")
    _enabled_cache = (str(off), time.monotonic(), False)
    clear()
