"""Safe, non-secret app UI settings mirrored from the Hermux web UI.

Stored in ~/.hermes/mobile/app-settings.json (global across profiles) so a fresh APK
reinstall can restore theme, text size, voice, favourites and other safe UI preferences
automatically when it reconnects to an existing Hermes.

Security-sensitive keys (approvals, hm.yolo.v1, tokens, keys, caches, drafts) are NEVER
allowed here: only keys in ALLOWED_KEYS are persisted, and unknown keys are silently
stripped for forward/backward compatibility.
"""

import json
import os
import secrets
import stat
import threading
from pathlib import Path
from typing import Any, Optional

PATH = Path.home() / ".hermes" / "mobile" / "app-settings.json"

ALLOWED_KEYS = frozenset({
    "hm.theme",
    "hm.oled",
    "hm.textScale",
    "hm.tts",
    "hm.autoread",
    "hm.autoread.chats",
    "hm.favModels.v1",
    "hm.customModels.v1",
    "hm.live.pause",
    "hm.live.bargein",
    "hm.profile",
    "hm.glass",
    "hm.motion",
    "hm.modelBar",
    "hm.tray",
    "hm.agentMotion",
    "hm.lang",
    "hm.reasoningSlider",
    "hm.emptyBg",
    "hm.profileAvatars.v1",
})

MAX_VALUE_BYTES = 16 * 1024
MAX_FILE_BYTES = 64 * 1024

_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_lock = threading.Lock()


class AppSettingsError(ValueError):
    """Raised when an app-settings write is invalid or refused."""


def _empty() -> dict[str, Any]:
    return {"at": 0, "settings": {}}


def _is_symlink(target: Path) -> bool:
    try:
        st = os.lstat(target)
    except FileNotFoundError:
        return False
    except OSError:
        return False
    return stat.S_ISLNK(st.st_mode)


def _read_bytes_nofollow(target: Path) -> Optional[bytes]:
    flags = os.O_RDONLY | _O_NOFOLLOW
    try:
        fd = os.open(str(target), flags)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return None
        if st.st_size > MAX_FILE_BYTES:
            return None
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = os.read(fd, 8192)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_FILE_BYTES:
                return None
            chunks.append(chunk)
        return b"".join(chunks)
    except OSError:
        return None
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


def read_settings(path: Optional[Path] = None) -> dict[str, Any]:
    """Read mirrored settings fail-open. Missing, corrupt, oversized or symlink files return empty."""
    target = path or PATH
    raw = _read_bytes_nofollow(target)
    if not raw:
        return _empty()
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception:
        return _empty()
    if not isinstance(data, dict):
        return _empty()
    at = data.get("at", 0)
    if isinstance(at, bool) or not isinstance(at, int) or at < 0:
        at = 0
    raw_settings = data.get("settings")
    clean: dict[str, str] = {}
    if isinstance(raw_settings, dict):
        for k, v in raw_settings.items():
            if isinstance(k, str) and k in ALLOWED_KEYS and isinstance(v, str):
                if len(v.encode("utf-8")) <= MAX_VALUE_BYTES:
                    clean[k] = v
    return {"at": at, "settings": clean}


def sanitize_settings(raw: Any) -> dict[str, str]:
    """Filter to ALLOWED_KEYS and validate string values and per-value size."""
    if not isinstance(raw, dict):
        raise AppSettingsError("settings must be an object")
    clean: dict[str, str] = {}
    for k, v in raw.items():
        if not isinstance(k, str) or k not in ALLOWED_KEYS:
            continue
        if not isinstance(v, str):
            raise AppSettingsError(f"setting {k!r} must be a string")
        if len(v.encode("utf-8")) > MAX_VALUE_BYTES:
            raise AppSettingsError(f"setting {k!r} exceeds {MAX_VALUE_BYTES} bytes")
        clean[k] = v
    return clean


def write_settings(at: int, settings: Any, path: Optional[Path] = None) -> dict[str, Any]:
    """Atomically store mirrored settings using last-write-wins by `at` (ms)."""
    if isinstance(at, bool) or not isinstance(at, int) or at < 0:
        raise AppSettingsError("at must be a non-negative integer")
    clean = sanitize_settings(settings)
    payload = json.dumps({"at": at, "settings": clean}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if len(payload) > MAX_FILE_BYTES:
        raise AppSettingsError(f"payload exceeds {MAX_FILE_BYTES} bytes")

    target = path or PATH
    with _lock:
        if _is_symlink(target):
            raise AppSettingsError("refusing symlink target")
        existing = read_settings(target)
        if at < existing["at"]:
            return existing

        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.parent / f".{target.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp"
        fd = -1
        try:
            fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL | _O_NOFOLLOW, 0o600)
            os.fchmod(fd, 0o600)
            view = memoryview(payload)
            written = 0
            while written < len(view):
                written += os.write(fd, view[written:])
            os.fsync(fd)
            os.close(fd)
            fd = -1
            if _is_symlink(target):
                raise AppSettingsError("refusing symlink target")
            os.replace(str(tmp), str(target))
        except Exception:
            if fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass
            try:
                os.unlink(str(tmp))
            except OSError:
                pass
            raise
    return {"at": at, "settings": clean}
