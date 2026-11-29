"""Default disabled skills on Android phones.

Hermes ships a few bundled skills that only work on macOS or inside Hermes Desktop
(Apple Notes/Reminders/Find My/iMessage, desktop GUI automation, Electron DOM inspection).
On a phone install those skills add prompt tokens and clutter Settings -> Skills without
being usable. `seed_default_disabled` adds them to `skills.disabled` in the profile's
`config.yaml` once (guarded by `<HERMES_HOME>/mobile/.default-skills-v1`), so a user who
later re-enables any skill keeps their choice.
"""

from __future__ import annotations

import contextlib
import os
import stat
import tempfile
from pathlib import Path
from typing import Optional

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX
    fcntl = None  # type: ignore[assignment]


TERMUX_HOME = Path("/data/data/com.termux/files/home")
MARKER_NAME = ".default-skills-v1"
LOCK_NAME = ".default-skills-v1.lock"
MAX_CONFIG_BYTES = 1 << 20  # 1 MiB cap; larger files are left untouched
_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_O_NONBLOCK = getattr(os, "O_NONBLOCK", 0)

# Bundled Hermes skills that cannot run on Android (macOS AppleScript / Hermes Desktop / desktop GUI).
DESKTOP_ONLY_SKILLS: tuple[str, ...] = (
    "apple-notes",
    "apple-reminders",
    "computer-use",
    "findmy",
    "imessage",
    "inspecting-hermes-desktop-dom",
)


def on_phone() -> bool:
    """True when running inside Termux / Debian on an Android phone."""
    return TERMUX_HOME.is_dir()


def _normalize_disabled(raw) -> Optional[list[str]]:
    """Mirror Hermes's skills.disabled normalization; None means unexpected shape (leave untouched)."""
    if raw is None:
        return []
    if isinstance(raw, str):
        s = raw.strip()
        return [s] if s else []
    if isinstance(raw, list):
        out: list[str] = []
        for item in raw:
            if not isinstance(item, (str, int, float)) or isinstance(item, bool):
                return None
            s = str(item).strip()
            if s:
                out.append(s)
        return out
    return None


def _render_fresh_yaml(skills: list[str]) -> str:
    lines = ["skills:", "  disabled:"]
    for name in skills:
        lines.append(f"    - {name}")
    return "\n".join(lines) + "\n"


def _atomic_write_text(path: Path, text: str, mode: Optional[int] = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        if mode is not None:
            with contextlib.suppress(OSError):
                os.chmod(tmp, mode)
        os.replace(tmp, path)
    except Exception:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise


@contextlib.contextmanager
def _lock_file(lock_path: Path):
    if fcntl is None:
        yield
        return
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fh = None
    try:
        fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR | _O_NONBLOCK | _O_NOFOLLOW, 0o600)
        fh = os.fdopen(fd, "r+", encoding="utf-8")
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        except OSError:
            pass
        yield
    except OSError:
        yield
    finally:
        if fh is not None:
            with contextlib.suppress(OSError):
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            with contextlib.suppress(OSError):
                fh.close()


def _read_regular_bounded(path: Path) -> Optional[tuple[str, int]]:
    """Open `path` without following symlinks, verify it is a regular file within MAX_CONFIG_BYTES, return (text, mode)."""
    try:
        fd = os.open(str(path), os.O_RDONLY | _O_NONBLOCK | _O_NOFOLLOW)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_CONFIG_BYTES:
            return None
        chunks: list[bytes] = []
        total = 0
        while True:
            part = os.read(fd, 65536)
            if not part:
                break
            total += len(part)
            if total > MAX_CONFIG_BYTES:
                return None
            chunks.append(part)
        return b"".join(chunks).decode("utf-8"), stat.S_IMODE(st.st_mode)
    except (OSError, UnicodeDecodeError):
        return None
    finally:
        with contextlib.suppress(OSError):
            os.close(fd)


def _import_yaml(yaml_mod=None):
    if yaml_mod is not None:
        return yaml_mod
    try:
        import yaml  # type: ignore[import-untyped]
        return yaml
    except ImportError:
        return None


def seed_default_disabled(home: Path, *, yaml_mod=None) -> bool:
    """Disable desktop-only bundled skills once for this Hermes profile directory.

    Returns True when `config.yaml` was created or updated, False when already seeded,
    when all desktop-only skills were already disabled, or when `config.yaml` could not
    be safely parsed/updated.
    """
    home = Path(home)
    mobile_dir = home / "mobile"
    marker = mobile_dir / MARKER_NAME
    if marker.exists():
        return False

    with _lock_file(mobile_dir / LOCK_NAME):
        if marker.exists():
            return False

        cfg_path = home / "config.yaml"
        defaults = sorted(DESKTOP_ONLY_SKILLS)

        if not os.path.lexists(cfg_path):
            _atomic_write_text(cfg_path, _render_fresh_yaml(defaults))
            _atomic_write_text(marker, "v1\n")
            return True

        loaded = _read_regular_bounded(cfg_path)
        if loaded is None:
            return False
        raw, mode = loaded

        if not raw.strip():
            _atomic_write_text(cfg_path, _render_fresh_yaml(defaults), mode=mode)
            _atomic_write_text(marker, "v1\n")
            return True

        ym = _import_yaml(yaml_mod)
        if ym is None:
            return False

        try:
            data = ym.safe_load(raw)
        except Exception:
            return False

        if data is None:
            data = {}
        if not isinstance(data, dict):
            return False

        skills_cfg = data.get("skills")
        if skills_cfg is None:
            skills_cfg = {}
            data["skills"] = skills_cfg
        if not isinstance(skills_cfg, dict):
            return False

        existing = _normalize_disabled(skills_cfg.get("disabled"))
        if existing is None:
            return False

        merged = sorted(set(existing) | set(defaults))
        if set(existing) == set(merged):
            _atomic_write_text(marker, "v1\n")
            return False

        skills_cfg["disabled"] = merged
        dumped = ym.safe_dump(data, sort_keys=False, allow_unicode=True)
        _atomic_write_text(cfg_path, dumped, mode=mode)
        _atomic_write_text(marker, "v1\n")
        return True


def seed_if_on_phone(home: Optional[Path] = None, *, yaml_mod=None) -> bool:
    """Seed default disabled skills when running on an Android phone."""
    if not on_phone():
        return False
    target = home if home is not None else Path(
        os.environ.get("HERMES_HOME") or os.path.join(os.path.expanduser("~"), ".hermes")
    )
    return seed_default_disabled(target, yaml_mod=yaml_mod)
