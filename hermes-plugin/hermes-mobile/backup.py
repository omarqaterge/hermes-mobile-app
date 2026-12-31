"""Security-hardened backup export, inspection, and import for Hermux (~/.hermes).

Creates and restores .tar.gz archives matching phone/uninstall.sh's hm_backup layout
plus sanitized non-secret app UI settings (hermes-mobile-settings.json).

Security invariants:
- Export never follows symlinks outside ~/.hermes (only regular files inside home) and
  excludes API keys/credentials by default unless include_keys=True.
- Inspect and import enforce strict upload size (50 MiB), decompressed size (200 MiB),
  decompression ratio (100x once > 1 MiB unpacked), and entry count (10,000) limits to
  prevent gzip bombs and resource exhaustion.
- Inspect and import reject path traversal, absolute paths, control characters, symlinks,
  hardlinks, devices, and FIFOs.
- Import extracts ONLY an explicit allowlist of Hermes data files/directories and never
  extracts executable/code paths (plugins/, hermes-agent/, scripts/, bin/, tools/, etc.).
- Credential files (.env, auth.json, .anthropic_oauth.json) are never restored unless
  restore_keys=True, and are always written with 0o600 permissions and O_NOFOLLOW.
"""

from __future__ import annotations

import fnmatch
import gzip
import io
import json
import os
import re
import secrets
import shutil
import stat
import sys
import tarfile
import time
import zlib
from pathlib import Path
from typing import Any, Callable, Optional

MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MiB compressed upload cap
MAX_UNPACKED_BYTES = 200 * 1024 * 1024  # 200 MiB total decompressed cap
MAX_ENTRIES = 10_000
MAX_DECOMPRESS_RATIO = 100  # reject archives expanding > 100x once unpacked > MIN_RATIO_CHECK_BYTES
MIN_RATIO_CHECK_BYTES = 1 * 1024 * 1024  # 1 MiB threshold before decompression ratio guard triggers
MAX_EXPORT_BYTES = MAX_UPLOAD_BYTES
_CHUNK_SIZE = 64 * 1024
_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)

# Bulk / runtime / cache / code directories excluded during export (matches phone/uninstall.sh + plugins).
BULK_DIRS = frozenset({
    "hermes-agent",
    "installs",
    "tools",
    "node",
    "vendor",
    "cache",
    "audio_cache",
    "image_cache",
    "checkpoints",
    "state-snapshots",
    "logs",
    "lsp",
    "bin",
    "desktop",
    "desktop-plugins",
    ".backups",
    "backups",
    ".curator_backups",
    ".plugin-backup-repo",
    "hermes-mobile-patches",
    "sandboxes",
    "plugins",
    "__pycache__",
    "node_modules",
})

EXCLUDED_SUFFIXES = (".bak", ".lock", ".sock", ".pid", ".log")

# Strict allowlist for restore (top-level and per-profile).
ALLOWED_ROOT_FILES = frozenset({
    "config.yaml",
    "state.db",
    "profile.yaml",
    "SOUL.md",
    "hermes-mobile-settings.json",
})
ALLOWED_PROFILE_FILES = frozenset({
    "config.yaml",
    "state.db",
    "profile.yaml",
    "SOUL.md",
})
ALLOWED_KEY_FILES = frozenset({
    ".env",
    "auth.json",
    ".anthropic_oauth.json",
})
ALLOWED_DATA_DIRS = frozenset({
    "memories",
    "skills",
    "mobile",
    "sessions",
})

PROFILE_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:")


class BackupError(ValueError):
    """Raised when backup export, inspection, or import fails validation."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _app_settings_mod():
    """Load sibling app_settings.py without assuming sys.path layout."""
    import importlib.util

    mod = sys.modules.get("hm_app_settings")
    if mod is not None:
        return mod
    path = Path(__file__).resolve().parent / "app_settings.py"
    spec = importlib.util.spec_from_file_location("hm_app_settings", path)
    if spec is None or spec.loader is None:
        raise BackupError("app_settings module unavailable", status_code=500)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    sys.modules["hm_app_settings"] = mod
    return mod


def _is_key_filename(name: str) -> bool:
    """Return True if a filename matches a secret/credential pattern excluded when include_keys=False."""
    low = name.lower()
    if low in (".env", "auth.json", "auth.lock", ".anthropic_oauth.json"):
        return True
    if low.startswith(".env."):
        return True
    if fnmatch.fnmatch(low, "*token*.json"):
        return True
    if fnmatch.fnmatch(low, "*client_secret*.json"):
        return True
    if low.endswith(".pem"):
        return True
    return False


def _is_excluded_name(name: str) -> bool:
    if name in BULK_DIRS:
        return True
    if name.startswith(".backup-import-stage.") or name.startswith(".backup-rollback."):
        return True
    if any(name.endswith(sfx) for sfx in EXCLUDED_SUFFIXES):
        return True
    return False


def _is_contained(base_real: str, candidate_real: str) -> bool:
    try:
        return os.path.commonpath([base_real, candidate_real]) == base_real
    except ValueError:
        return False


def _is_symlink_path(path: Path) -> bool:
    try:
        return stat.S_ISLNK(os.lstat(path).st_mode)
    except OSError:
        return False


def _normalize_member_path(raw_name: str, is_dir: bool) -> Optional[str]:
    """Validate and normalize a tar member path to a clean POSIX relative path.

    Returns None only for the benign root directory entry ('.' or './').
    Raises BackupError on any absolute path, traversal, backslash, drive prefix, NUL, or control char.
    """
    if not isinstance(raw_name, str) or not raw_name:
        raise BackupError("empty member path in backup archive")
    if "\x00" in raw_name or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw_name):
        raise BackupError("unsafe control character in backup path")
    if "\\" in raw_name:
        raise BackupError("unsafe path separator in backup archive")
    if raw_name.startswith("/") or _DRIVE_PREFIX_RE.match(raw_name):
        raise BackupError("absolute path not allowed in backup archive")

    norm = raw_name
    while norm.startswith("./"):
        norm = norm[2:]
    if is_dir:
        norm = norm.rstrip("/")
    if norm in ("", "."):
        if is_dir:
            return None
        raise BackupError("invalid file path in backup archive")

    parts = norm.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise BackupError("unsafe path traversal in backup archive")
    return "/".join(parts)


def _classify_path(norm_path: str) -> tuple[str, Optional[str]]:
    """Classify a normalized relative path.

    Returns (kind, profile_name) where kind is one of:
    - 'file': allowed data file
    - 'key': allowed credential/key file (restored only when restore_keys=True)
    - 'app_settings': hermes-mobile-settings.json (sanitized via app_settings)
    - 'skip': disallowed path (never extracted)
    """
    parts = norm_path.split("/")
    if len(parts) == 1:
        name = parts[0]
        if name == "hermes-mobile-settings.json":
            return "app_settings", None
        if name in ALLOWED_ROOT_FILES:
            return "file", None
        if name in ALLOWED_KEY_FILES:
            return "key", None
        return "skip", None

    top = parts[0]
    if top in ALLOWED_DATA_DIRS:
        # Never raw-copy mobile/app-settings.json without going through sanitization.
        if top == "mobile" and len(parts) == 2 and parts[1] == "app-settings.json":
            return "skip", None
        return "file", None

    if top == "profiles" and len(parts) >= 3:
        prof = parts[1]
        if prof == "default" or not PROFILE_NAME_RE.fullmatch(prof):
            return "skip", None
        sub = parts[2:]
        if len(sub) == 1:
            fname = sub[0]
            if fname in ALLOWED_PROFILE_FILES:
                return "file", prof
            if fname in ALLOWED_KEY_FILES:
                return "key", prof
            return "skip", None
        if sub[0] in ALLOWED_DATA_DIRS:
            if sub[0] == "mobile" and len(sub) == 2 and sub[1] == "app-settings.json":
                return "skip", None
            return "file", prof
        return "skip", None

    return "skip", None


def _parse_app_settings_bytes(raw: bytes) -> Optional[dict[str, str]]:
    """Parse and sanitize hermes-mobile-settings.json bytes via app_settings.sanitize_settings."""
    app_mod = _app_settings_mod()
    if len(raw) > app_mod.MAX_FILE_BYTES:
        return None
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(parsed, dict):
        return None
    candidate = parsed.get("settings") if "settings" in parsed and isinstance(parsed.get("settings"), dict) else parsed
    if not isinstance(candidate, dict):
        return None
    # Filter to string values for allowed keys, then sanitize through app_settings.sanitize_settings.
    filtered = {k: v for k, v in candidate.items() if isinstance(k, str) and isinstance(v, str)}
    try:
        return app_mod.sanitize_settings(filtered)
    except Exception:
        return None


def _max_ratio_unpacked_bytes(compressed_bytes: int) -> int:
    """Maximum unpacked bytes allowed for an archive of `compressed_bytes` compressed bytes."""
    return max(MIN_RATIO_CHECK_BYTES, compressed_bytes * MAX_DECOMPRESS_RATIO)


def _check_unpacked_budget(next_unpacked: int, max_ratio_bytes: int) -> None:
    if next_unpacked > MAX_UNPACKED_BYTES:
        raise BackupError("backup archive exceeds 200 MiB unpacked limit", status_code=413)
    if next_unpacked > max_ratio_bytes:
        raise BackupError(
            f"backup archive exceeds maximum decompression ratio ({MAX_DECOMPRESS_RATIO}x)",
            status_code=413,
        )


def _read_bounded_member(
    tf: tarfile.TarFile,
    member: tarfile.TarInfo,
    unpacked_so_far: int,
    max_ratio_bytes: int,
) -> bytes:
    """Read a regular tar member while enforcing unpacked size and decompression-ratio budgets."""
    fobj = tf.extractfile(member)
    if fobj is None:
        raise BackupError("unreadable entry in backup archive")
    chunks: list[bytes] = []
    read_total = 0
    try:
        while True:
            chunk = fobj.read(_CHUNK_SIZE)
            if not chunk:
                break
            read_total += len(chunk)
            _check_unpacked_budget(unpacked_so_far + read_total, max_ratio_bytes)
            chunks.append(chunk)
    finally:
        fobj.close()
    return b"".join(chunks)


def _walk_export_files(home: Path, include_keys: bool) -> list[tuple[Path, str]]:
    """Collect regular files inside home matching phone/uninstall.sh's hm_backup rules."""
    home_real = os.path.realpath(home)
    collected: list[tuple[Path, str]] = []

    def _walk(cur_dir: Path, rel_prefix: str, is_root_or_profile: bool) -> None:
        try:
            entries = sorted(os.scandir(cur_dir), key=lambda e: e.name)
        except OSError:
            return
        for entry in entries:
            name = entry.name
            if _is_excluded_name(name):
                continue
            if not include_keys and _is_key_filename(name):
                continue
            if not rel_prefix and name == "hermes-mobile-settings.json":
                continue

            try:
                lst = os.lstat(entry.path)
            except OSError:
                continue
            # Never follow symlinks (prevents escaping ~/.hermes and avoids symlink entries in archive).
            if stat.S_ISLNK(lst.st_mode):
                continue

            entry_real = os.path.realpath(entry.path)
            if not _is_contained(home_real, entry_real):
                continue

            rel_path = f"{rel_prefix}/{name}" if rel_prefix else name

            if stat.S_ISDIR(lst.st_mode):
                if not rel_prefix and name == "profiles":
                    # Mirror phone/uninstall.sh: walk each non-symlink profile directory.
                    try:
                        profs = sorted(os.scandir(entry.path), key=lambda p: p.name)
                    except OSError:
                        continue
                    for prof in profs:
                        if not PROFILE_NAME_RE.fullmatch(prof.name) or prof.name == "default":
                            continue
                        try:
                            pst = os.lstat(prof.path)
                        except OSError:
                            continue
                        if stat.S_ISLNK(pst.st_mode) or not stat.S_ISDIR(pst.st_mode):
                            continue
                        if not _is_contained(home_real, os.path.realpath(prof.path)):
                            continue
                        _walk(Path(prof.path), f"profiles/{prof.name}", True)
                    continue
                _walk(Path(entry.path), rel_path, False)
            elif stat.S_ISREG(lst.st_mode):
                kind, _ = _classify_path(rel_path)
                if kind == "skip":
                    continue
                if kind == "key" and not include_keys:
                    continue
                collected.append((Path(entry.path), rel_path))

    _walk(home, "", True)
    return collected


def export_backup(
    home: Path,
    include_keys: bool = False,
    settings: Optional[dict[str, Any]] = None,
) -> tuple[bytes, str]:
    """Build a .tar.gz backup of `home` plus sanitized `hermes-mobile-settings.json`.

    Returns (gzip_bytes, filename).
    """
    if not home.is_dir():
        raise BackupError("Hermux home directory not found", status_code=404)

    app_mod = _app_settings_mod()
    if settings is not None:
        try:
            clean_settings = app_mod.sanitize_settings(settings)
        except app_mod.AppSettingsError as e:
            raise BackupError(str(e), status_code=400) from e
    else:
        clean_settings = app_mod.read_settings(home / "mobile" / "app-settings.json").get("settings", {})

    files = _walk_export_files(home, include_keys=bool(include_keys))
    buf = io.BytesIO()
    total_raw = 0

    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
        for src_path, arcname in files:
            try:
                fd = os.open(str(src_path), os.O_RDONLY | _O_NOFOLLOW)
            except OSError:
                continue
            try:
                st = os.fstat(fd)
                if not stat.S_ISREG(st.st_mode):
                    continue
                total_raw += st.st_size
                if total_raw > MAX_UNPACKED_BYTES:
                    raise BackupError("backup exceeds maximum unpacked size", status_code=413)
                info = tarfile.TarInfo(name=arcname)
                info.size = st.st_size
                info.mtime = int(st.st_mtime)
                info.mode = stat.S_IMODE(st.st_mode) or 0o644
                with os.fdopen(fd, "rb") as fobj:
                    fd = -1
                    tf.addfile(info, fobj)
            finally:
                if fd >= 0:
                    try:
                        os.close(fd)
                    except OSError:
                        pass

        settings_payload = json.dumps(
            {"app": "hermes-mobile", "settings": clean_settings},
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")
        sinfo = tarfile.TarInfo(name="hermes-mobile-settings.json")
        sinfo.size = len(settings_payload)
        sinfo.mtime = int(time.time())
        sinfo.mode = 0o644
        tf.addfile(sinfo, io.BytesIO(settings_payload))

    archive_bytes = buf.getvalue()
    if len(archive_bytes) > MAX_EXPORT_BYTES:
        raise BackupError("backup archive exceeds maximum size limit", status_code=413)

    stamp = time.strftime("%Y%m%d-%H%M%S")
    filename = f"hermux-backup-{stamp}.tar.gz"
    return archive_bytes, filename


def inspect_backup(raw_bytes: bytes) -> dict[str, Any]:
    """Validate and preview a .tar.gz backup archive without writing anything to disk."""
    if not raw_bytes:
        raise BackupError("empty backup archive", status_code=400)
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise BackupError("backup archive exceeds 50 MiB limit", status_code=413)

    files = 0
    chats_db = False
    memories = 0
    skills = 0
    profiles: set[str] = set()
    has_keys = False
    has_app_settings = False
    skipped = 0
    entry_count = 0
    unpacked_bytes = 0
    max_ratio_bytes = _max_ratio_unpacked_bytes(len(raw_bytes))

    try:
        with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tf:
            for member in tf:
                entry_count += 1
                if entry_count > MAX_ENTRIES:
                    raise BackupError("backup archive has too many entries", status_code=400)

                if member.issym() or member.islnk() or member.isdev() or member.isfifo():
                    raise BackupError("backup archive contains forbidden link or special file", status_code=400)

                if member.isdir():
                    _normalize_member_path(member.name, is_dir=True)
                    continue

                if not member.isreg():
                    raise BackupError("backup archive contains unsupported entry type", status_code=400)

                norm_path = _normalize_member_path(member.name, is_dir=False)
                assert norm_path is not None

                if member.size < 0:
                    raise BackupError("invalid entry size in backup archive", status_code=400)
                _check_unpacked_budget(unpacked_bytes + member.size, max_ratio_bytes)

                # Stream-read to verify actual decompressed size (catches spoofed sizes / gzip bombs).
                data = _read_bounded_member(tf, member, unpacked_bytes, max_ratio_bytes)
                unpacked_bytes += len(data)

                kind, prof = _classify_path(norm_path)
                if kind == "skip":
                    skipped += 1
                    continue
                if kind == "key":
                    has_keys = True
                    if prof:
                        profiles.add(prof)
                    continue
                if kind == "app_settings":
                    parsed = _parse_app_settings_bytes(data)
                    if parsed is not None:
                        has_app_settings = True
                    files += 1
                    continue

                # Regular allowed data file
                files += 1
                if prof:
                    profiles.add(prof)
                parts = norm_path.split("/")
                sub = parts[2:] if parts[0] == "profiles" else parts
                if sub == ["state.db"]:
                    chats_db = True
                elif sub[0] == "memories":
                    memories += 1
                elif sub[0] == "skills":
                    skills += 1
    except BackupError:
        raise
    except (tarfile.TarError, gzip.BadGzipFile, EOFError, OSError, zlib.error) as e:
        raise BackupError("invalid or corrupt backup archive", status_code=400) from e

    return {
        "valid": True,
        "files": files,
        "chats_db": chats_db,
        "memories": memories,
        "skills": skills,
        "profiles": sorted(profiles),
        "has_keys": has_keys,
        "has_app_settings": has_app_settings,
        "skipped": skipped,
        "size_bytes": len(raw_bytes),
        "unpacked_bytes": unpacked_bytes,
    }


def _write_file_secure(dest: Path, base_real: str, data: bytes, mode: int) -> None:
    """Write `data` to `dest` with containment check, O_NOFOLLOW, and explicit mode."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    parent_real = os.path.realpath(dest.parent)
    if not _is_contained(base_real, parent_real):
        raise BackupError("refusing write outside staging directory", status_code=400)
    candidate_real = os.path.realpath(dest)
    if not _is_contained(base_real, candidate_real):
        raise BackupError("refusing write outside staging directory", status_code=400)

    fd = os.open(str(dest), os.O_WRONLY | os.O_CREAT | os.O_EXCL | _O_NOFOLLOW, mode)
    try:
        os.fchmod(fd, mode)
        view = memoryview(data)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
        os.fsync(fd)
    finally:
        os.close(fd)


def import_backup(
    home: Path,
    raw_bytes: bytes,
    restore_keys: bool = False,
    on_post_import: Optional[Callable[[Path], None]] = None,
) -> dict[str, Any]:
    """Validate and atomically restore a .tar.gz backup into `home`.

    Sensitive key files (.env, auth.json, .anthropic_oauth.json) are skipped unless
    restore_keys=True, and when restored always receive 0o600 permissions.
    """
    if not raw_bytes:
        raise BackupError("empty backup archive", status_code=400)
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise BackupError("backup archive exceeds 50 MiB limit", status_code=413)

    home.mkdir(parents=True, exist_ok=True)
    home_real = os.path.realpath(home)

    token = secrets.token_hex(6)
    stage_dir = home / f".backup-import-stage.{token}"
    rollback_dir = home / f".backup-rollback.{token}"
    os.mkdir(stage_dir, 0o700)
    stage_real = os.path.realpath(stage_dir)

    staged_files: list[tuple[str, Path, bool]] = []  # (norm_path, staged_path, is_key)
    seen_paths: set[str] = set()
    profiles: set[str] = set()
    skipped = 0
    keys_restored = 0
    parsed_app_settings: Optional[dict[str, str]] = None
    entry_count = 0
    unpacked_bytes = 0
    max_ratio_bytes = _max_ratio_unpacked_bytes(len(raw_bytes))

    try:
        try:
            with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as tf:
                for member in tf:
                    entry_count += 1
                    if entry_count > MAX_ENTRIES:
                        raise BackupError("backup archive has too many entries", status_code=400)

                    if member.issym() or member.islnk() or member.isdev() or member.isfifo():
                        raise BackupError("backup archive contains forbidden link or special file", status_code=400)

                    if member.isdir():
                        _normalize_member_path(member.name, is_dir=True)
                        continue

                    if not member.isreg():
                        raise BackupError("backup archive contains unsupported entry type", status_code=400)

                    norm_path = _normalize_member_path(member.name, is_dir=False)
                    assert norm_path is not None

                    if member.size < 0:
                        raise BackupError("invalid entry size in backup archive", status_code=400)
                    _check_unpacked_budget(unpacked_bytes + member.size, max_ratio_bytes)

                    data = _read_bounded_member(tf, member, unpacked_bytes, max_ratio_bytes)
                    unpacked_bytes += len(data)

                    kind, prof = _classify_path(norm_path)
                    if kind == "skip":
                        skipped += 1
                        continue
                    if kind == "app_settings":
                        parsed = _parse_app_settings_bytes(data)
                        if parsed is not None:
                            parsed_app_settings = parsed
                        continue
                    if kind == "key":
                        if not restore_keys:
                            skipped += 1
                            continue
                        if norm_path in seen_paths:
                            continue
                        seen_paths.add(norm_path)
                        dest = stage_dir / norm_path
                        _write_file_secure(dest, stage_real, data, 0o600)
                        staged_files.append((norm_path, dest, True))
                        keys_restored += 1
                        if prof:
                            profiles.add(prof)
                        continue

                    # Allowed data file
                    if norm_path in seen_paths:
                        continue
                    seen_paths.add(norm_path)
                    dest = stage_dir / norm_path
                    _write_file_secure(dest, stage_real, data, 0o644)
                    staged_files.append((norm_path, dest, False))
                    if prof:
                        profiles.add(prof)
        except BackupError:
            raise
        except (tarfile.TarError, gzip.BadGzipFile, EOFError, OSError, zlib.error) as e:
            raise BackupError("invalid or corrupt backup archive", status_code=400) from e

        # Snapshot overwritten files and move staged files into place atomically.
        os.mkdir(rollback_dir, 0o700)
        moved: list[tuple[Path, Optional[Path]]] = []
        try:
            for norm_path, staged_path, is_key in staged_files:
                target = home / norm_path
                target.parent.mkdir(parents=True, exist_ok=True)
                parent_real = os.path.realpath(target.parent)
                if not _is_contained(home_real, parent_real):
                    raise BackupError("refusing restore outside Hermux home", status_code=400)
                if _is_symlink_path(target):
                    raise BackupError("refusing to overwrite symlink target", status_code=400)
                target_real = os.path.realpath(target)
                if not _is_contained(home_real, target_real):
                    raise BackupError("refusing restore outside Hermux home", status_code=400)

                backup_copy: Optional[Path] = None
                if target.exists():
                    backup_copy = rollback_dir / norm_path
                    backup_copy.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(target, backup_copy)

                os.replace(str(staged_path), str(target))
                if is_key:
                    os.chmod(str(target), 0o600)
                moved.append((target, backup_copy))
        except Exception as e:
            # Roll back any replaced files best-effort.
            for target, backup_copy in reversed(moved):
                try:
                    if backup_copy is not None and backup_copy.exists():
                        os.replace(str(backup_copy), str(target))
                    elif target.exists():
                        target.unlink()
                except OSError:
                    pass
            if isinstance(e, BackupError):
                raise
            raise BackupError("failed to apply backup files", status_code=500) from e

        # Persist sanitized app settings via app_settings.write_settings() if present.
        if parsed_app_settings is not None:
            app_mod = _app_settings_mod()
            settings_path = home / "mobile" / "app-settings.json"
            existing = app_mod.read_settings(settings_path)
            at_ms = max(int(time.time() * 1000), int(existing.get("at", 0)) + 1)
            app_mod.write_settings(at_ms, parsed_app_settings, path=settings_path)

        if on_post_import is not None:
            try:
                on_post_import(home)
            except Exception:
                pass

        return {
            "ok": True,
            "restored_files": len(staged_files) + (1 if parsed_app_settings is not None else 0),
            "skipped": skipped,
            "profiles": sorted(profiles),
            "restored_keys": bool(restore_keys and keys_restored > 0),
            "app_settings": parsed_app_settings,
        }
    finally:
        shutil.rmtree(stage_dir, ignore_errors=True)
        shutil.rmtree(rollback_dir, ignore_errors=True)
