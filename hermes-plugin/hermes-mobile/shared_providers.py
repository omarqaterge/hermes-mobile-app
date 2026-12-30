"""Share model providers, subscriptions, API keys and custom endpoints across all Hermes profiles.

Hermes isolates each profile under ``<root>/profiles/<name>/`` with its own ``config.yaml``,
``.env`` and ``auth.json``.  Users expect any provider they connect — a subscription/OAuth login,
a built-in provider API key or setting, a credential-pool entry, or a custom OpenAI-compatible
endpoint and its key — to work in every profile (default, existing named profiles, and profiles
created later, blank or cloned).

How each store is shared:
- ``auth.json``, ``auth.lock`` and ``.anthropic_oauth.json`` (all OAuth/subscription logins and
  credential pools): symlinked from each named profile to ``<root>/...`` after merging any
  profile-local entries into ``<root>``.  Hermes itself supports symlinked auth stores
  (``utils.atomic_replace`` preserves symlinks and ``_is_same_auth_store`` recognizes them), so
  rotating single-use OAuth refresh tokens never fork across profiles.
- ``config.yaml`` shared sections (``providers``, legacy ``custom_providers``, and
  ``credential_pool_strategies``): merged on startup/link and propagated on writes/deletes while
  leaving per-profile settings (``model``, ``fallback_providers``, ``agent``, ``memory``,
  ``mcp_servers``, etc.) untouched.
- Provider ``.env`` variables (every built-in provider key/setting from Hermes's provider catalog,
  ``CUSTOM_ENDPOINT_*``, and every ``key_env``/``api_key_env``/``${VAR}`` referenced by a custom
  provider): merged on startup/link and propagated on writes/deletes while leaving messaging
  tokens and unrelated per-profile variables untouched.

Secrets are never logged or returned.
"""

from __future__ import annotations

import contextlib
import copy
import json
import logging
import os
import re
import stat
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX
    fcntl = None  # type: ignore[assignment]

_log = logging.getLogger(__name__)

# Matches Hermes's hermes_constants.PROFILE_ID_RE.
_PROFILE_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
_PROFILE_IDENTITY_MARKERS = ("config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db")
_ENV_REF_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
_ENV_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")

# Auth files shared by symlink to <root>/<name> so OAuth token rotations and credential pools
# share a single store and lock across every profile.
_AUTH_LINKS = ("auth.json", "auth.lock", ".anthropic_oauth.json")

# Non-secret/non-API-key auth vars Hermes's provider cards expose (Bedrock, Vertex).
_AUTH_TYPE_EXTRA_VARS = frozenset({
    "AWS_REGION", "AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK",
    "VERTEX_CREDENTIALS_PATH", "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT", "VERTEX_PROJECT", "GOOGLE_CLOUD_LOCATION",
    "VERTEX_LOCATION", "VERTEX_API_KEY",
})

# Fallback provider env vars when running outside a full Hermes environment (e.g. standalone tests).
_FALLBACK_PROVIDER_ENV_VARS = frozenset({
    "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
    "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL",
    "GEMINI_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY", "XAI_BASE_URL",
    "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "NOUS_API_KEY", "NOUS_BASE_URL",
    "MINIMAX_API_KEY", "MINIMAX_BASE_URL", "DASHSCOPE_API_KEY", "GLM_API_KEY", "ZAI_API_KEY",
    "KIMI_API_KEY", "MOONSHOT_API_KEY", "HUGGINGFACE_API_KEY", "HF_TOKEN",
    "LMSTUDIO_BASE_URL", "OLLAMA_BASE_URL", "CUSTOM_BASE_URL", "CUSTOM_API_KEY",
    "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN",
}) | _AUTH_TYPE_EXTRA_VARS

# Messaging/channel credentials and runtime vars must never be treated as model provider keys.
_NEVER_SHARE_PREFIXES = (
    "TELEGRAM_", "DISCORD_", "SLACK_", "WHATSAPP_", "SIGNAL_", "MATRIX_", "MATTERMOST_",
    "EMAIL_", "HOME_ASSISTANT_", "HERMES_",
)

_SYNC_LOCK = threading.RLock()
# Root (config.yaml, .env) file signatures after our last sync, per resolved root path, so
# ensure_synced() detects external CLI edits cheaply without rewriting unchanged profiles.
_LAST_ROOT_SIG: Dict[str, Tuple[Optional[tuple], Optional[tuple]]] = {}
# Fast TTL + dir/file stamp cache for ensure_synced(): root_key -> (checked_mono, stamp)
_ENSURE_CACHE: Dict[str, Tuple[float, tuple]] = {}
_ENSURE_TTL_S = 10.0


def _ensure_stamp(root: Path) -> tuple:
    def _st(p: Path):
        try:
            s = os.stat(p)
            return (s.st_ino, s.st_mtime_ns, s.st_size)
        except OSError:
            return None
    return (_st(root / "profiles"), _st(root / "config.yaml"), _st(root / ".env"))


def invalidate_sync_cache(root: Optional[Path] = None) -> None:
    if root is None:
        _ENSURE_CACHE.clear()
    else:
        _ENSURE_CACHE.pop(str(root.resolve(strict=False)), None)


def ensure_synced_cached(root: Path) -> bool:
    """True when ensure_synced(root) is definitely a no-op (within 10 s TTL and profiles/config/.env stamps unchanged)."""
    key = str(root.resolve(strict=False))
    hit = _ENSURE_CACHE.get(key)
    if hit is None:
        return False
    checked_at, prev_stamp = hit
    if time.monotonic() - checked_at >= _ENSURE_TTL_S:
        return False
    return _ensure_stamp(root) == prev_stamp


# ── profile discovery ────────────────────────────────────────────────────────

def _profile_deleted(p: Path) -> bool:
    return (p.parent / ".deleted" / p.name).exists()


def _profile_has_identity(p: Path) -> bool:
    return any((p / m).is_file() or (p / m).is_symlink() for m in _PROFILE_IDENTITY_MARKERS)


def profile_dirs(root: Path) -> List[Path]:
    """Every live named profile directory under ``<root>/profiles/``."""
    base = root / "profiles"
    if not base.is_dir():
        return []
    out: List[Path] = []
    try:
        entries = sorted(base.iterdir(), key=lambda p: p.name)
    except OSError:
        return []
    for p in entries:
        if not p.is_dir() or p.is_symlink():
            continue
        if not _PROFILE_NAME.fullmatch(p.name):
            continue
        if _profile_deleted(p) or not _profile_has_identity(p):
            continue
        out.append(p)
    return out


def profile_home(root: Path, profile: Optional[str]) -> Optional[Path]:
    """Resolve ``profile`` (None/""/"default"/"current" -> root; valid named -> profiles/<name>)."""
    name = (profile or "").strip()
    if not name or name.lower() in ("default", "current"):
        return root
    if not _PROFILE_NAME.fullmatch(name):
        return None
    p = root / "profiles" / name
    if not p.is_dir() or p.is_symlink() or _profile_deleted(p):
        return None
    return p


def _file_sig(path: Path) -> Optional[tuple]:
    try:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size, st.st_ino)
    except OSError:
        return None


def _same_link_target(link: Path, target: Path) -> bool:
    if not link.is_symlink():
        return False
    try:
        return link.resolve(strict=False) == target.resolve(strict=False)
    except OSError:
        return False


def _record_root_sig(root: Path) -> None:
    key = str(root.resolve(strict=False))
    _LAST_ROOT_SIG[key] = (_file_sig(root / "config.yaml"), _file_sig(root / ".env"))


# ── atomic file I/O & locks ──────────────────────────────────────────────────

@contextlib.contextmanager
def _flock(lock_path: Path):
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    f = None
    try:
        f = lock_path.open("a+", encoding="utf-8")
        if fcntl is not None:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        if f is not None:
            try:
                if fcntl is not None:
                    fcntl.flock(f.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                f.close()
            except OSError:
                pass


@contextlib.contextmanager
def _config_mutation_lock():
    """Hold Hermes's in-process _CONFIG_MUTATION_LOCK when running inside the dashboard."""
    srv = sys.modules.get("hermes_cli.web_server")
    lock = getattr(srv, "_CONFIG_MUTATION_LOCK", None)
    if lock is not None:
        with lock:
            yield
    else:
        yield


def _atomic_write_text(path: Path, text: str, mode: int = 0o600, preserve_mode: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    real = Path(os.path.realpath(str(path))) if path.is_symlink() else path
    real.parent.mkdir(parents=True, exist_ok=True)
    final_mode = mode
    if preserve_mode:
        try:
            final_mode = stat.S_IMODE(real.stat().st_mode)
        except OSError:
            pass
    fd, tmp = tempfile.mkstemp(dir=str(real.parent), prefix=f".{real.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            try:
                os.fchmod(f.fileno(), final_mode)
            except OSError:
                pass
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, str(real))
        try:
            os.chmod(real, final_mode)
        except OSError:
            pass
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def _atomic_write_json(path: Path, data: Any) -> None:
    _atomic_write_text(path, json.dumps(data, indent=2) + "\n", mode=0o600, preserve_mode=False)


# ── YAML config helpers ──────────────────────────────────────────────────────

def _yaml_mod():
    for name in ("hermes_yaml", "yaml"):
        mod = sys.modules.get(name)
        if mod is not None:
            return mod
        try:
            return __import__(name)
        except ImportError:
            continue
    return None


def _read_config(path: Path) -> Optional[Dict[str, Any]]:
    """Read a config.yaml without env expansion. Returns {} if missing, None if unreadable/corrupt."""
    if not path.exists():
        return {}
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError:
        return None
    if not text.strip():
        return {}
    ymod = _yaml_mod()
    if ymod is not None:
        try:
            data = ymod.safe_load(text)
        except Exception:
            return None
    else:
        try:
            data = json.loads(text)
        except Exception:
            return None
    if data is None:
        return {}
    return data if isinstance(data, dict) else None


def _write_config(path: Path, data: Dict[str, Any]) -> None:
    """Write config.yaml atomically (preserving comments via Hermes's writer when available)."""
    try:
        from hermes_cli.config import atomic_config_write
    except Exception:
        atomic_config_write = None
    if atomic_config_write is not None:
        try:
            atomic_config_write(path, data)
            return
        except Exception:
            pass
    ymod = _yaml_mod()
    if ymod is not None:
        text = ymod.safe_dump(data, default_flow_style=False, sort_keys=False)
    else:
        text = json.dumps(data, indent=2) + "\n"
    _atomic_write_text(path, text, mode=0o600, preserve_mode=True)


# ── .env parsing and comment-preserving update ───────────────────────────────

def _strip_inline_comment(value: str) -> str:
    value = value.strip()
    if not value:
        return value
    q = value[0]
    if q in ("'", '"'):
        i = 1
        while i < len(value):
            ch = value[i]
            if q == '"' and ch == "\\":
                i += 2
                continue
            if ch == q:
                return value[: i + 1] if value[i + 1:].lstrip().startswith("#") else value
            i += 1
        return value
    return re.split(r"\s+#", value, maxsplit=1)[0].strip()


def _parse_env_value(raw: str) -> str:
    v = raw.strip()
    if len(v) >= 2 and v[0] == v[-1] == '"':
        inner = v[1:-1]
        out: List[str] = []
        i = 0
        while i < len(inner):
            if inner[i] == "\\" and inner[i + 1:i + 2] in ('"', "\\"):
                out.append(inner[i + 1])
                i += 2
            else:
                out.append(inner[i])
                i += 1
        return "".join(out)
    if len(v) >= 2 and v[0] == v[-1] == "'":
        return v[1:-1]
    return v


def _quote_env_value(value: str) -> str:
    v = value.replace("\n", "").replace("\r", "")
    if not v or any(c in v for c in (' ', '\t', '#', '"', "'", '$', '`', '\\')):
        escaped = v.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{escaped}"'
    return v


def _env_line_key(line: str) -> Optional[str]:
    s = line.strip()
    if not s or s.startswith("#"):
        return None
    if s.startswith("export "):
        s = s[len("export "):].lstrip()
    k, sep, _ = s.partition("=")
    k = k.strip()
    return k if sep and k else None


def read_env_map(path: Path) -> Dict[str, str]:
    if not path.exists():
        return {}
    try:
        raw = path.read_bytes()
    except OSError:
        return {}
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    out: Dict[str, str] = {}
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("export "):
            s = s[len("export "):].lstrip()
        k, sep, v = s.partition("=")
        k = k.strip()
        if sep and k:
            out[k] = _parse_env_value(_strip_inline_comment(v))
    return out


def update_env_keys(path: Path, updates: Dict[str, Optional[str]]) -> bool:
    """Apply ``{key: value_or_None}`` to ``path`` while preserving comments and unrelated keys.

    ``None`` removes the key. Returns True iff the file was changed.
    """
    if not updates:
        return False
    current = read_env_map(path)
    effective: Dict[str, Optional[str]] = {}
    for k, v in updates.items():
        if v is None:
            if k in current:
                effective[k] = None
        else:
            clean = v.replace("\n", "").replace("\r", "")
            if current.get(k) != clean:
                effective[k] = clean
    if not effective:
        return False

    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines(keepends=True) if path.exists() else []
    except OSError:
        return False

    seen: Set[str] = set()
    new_lines: List[str] = []
    for line in lines:
        k = _env_line_key(line)
        if k is not None and k in effective:
            if k in seen:
                continue  # drop duplicate definitions of the same key
            seen.add(k)
            val = effective[k]
            if val is not None:
                new_lines.append(f"{k}={_quote_env_value(val)}\n")
            continue
        new_lines.append(line)

    for k, val in effective.items():
        if val is not None and k not in seen:
            if new_lines and not new_lines[-1].endswith("\n"):
                new_lines[-1] += "\n"
            new_lines.append(f"{k}={_quote_env_value(val)}\n")

    _atomic_write_text(path, "".join(new_lines), mode=0o600, preserve_mode=path.exists())
    return True


def _invalidate_hermes_env_caches(changed_paths: Iterable[Path], root: Path, updated_keys: Optional[Dict[str, Optional[str]]] = None) -> None:
    """Ensure Hermes's in-process .env memo and launch env reflect writes immediately."""
    paths = list(changed_paths)
    if not paths:
        return
    try:
        from agent.secret_scope import invalidate_env_file_cache
        for p in paths:
            invalidate_env_file_cache(p)
    except Exception:
        pass
    try:
        from hermes_cli.config import invalidate_env_cache
        invalidate_env_cache()
    except Exception:
        pass
    # Keep os.environ aligned when the process's own profile home (.env) changed via another profile.
    if updated_keys:
        try:
            from hermes_constants import get_routing_process_hermes_home
            proc_home = Path(get_routing_process_hermes_home()).resolve(strict=False)
        except Exception:
            proc_home = root.resolve(strict=False)
        if any(p.parent.resolve(strict=False) == proc_home for p in paths):
            for k, v in updated_keys.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v


# ── provider env-var identification ──────────────────────────────────────────

def _custom_endpoint_key_env(endpoint_id: str) -> str:
    try:
        from hermes_cli.config import custom_endpoint_key_env
        return custom_endpoint_key_env(endpoint_id)
    except Exception:
        slug = re.sub(r"[^A-Za-z0-9]+", "_", str(endpoint_id or "").strip()).strip("_").upper() or "CUSTOM"
        return f"CUSTOM_ENDPOINT_{slug}_API_KEY"


def extract_custom_env_vars(cfg: Optional[Dict[str, Any]]) -> Set[str]:
    """Every env-var name referenced by custom providers in ``cfg``."""
    out: Set[str] = set()
    if not isinstance(cfg, dict):
        return out

    def _scan_entry(entry: Any, endpoint_id: str = "") -> None:
        if not isinstance(entry, dict):
            return
        if endpoint_id:
            out.add(_custom_endpoint_key_env(endpoint_id))
        for field in ("key_env", "api_key_env", "keyEnv", "apiKeyEnv"):
            v = entry.get(field)
            if isinstance(v, str) and v.strip():
                out.add(v.strip())
        for field in ("api_key", "apiKey"):
            v = entry.get(field)
            if isinstance(v, str):
                out.update(_ENV_REF_RE.findall(v))
        hdrs = entry.get("extra_headers")
        if isinstance(hdrs, dict):
            for hv in hdrs.values():
                if isinstance(hv, str):
                    out.update(_ENV_REF_RE.findall(hv))

    providers = cfg.get("providers")
    if isinstance(providers, dict):
        for pid, entry in providers.items():
            _scan_entry(entry, str(pid))
    legacy = cfg.get("custom_providers")
    for entry in legacy if isinstance(legacy, list) else ():
        if isinstance(entry, dict):
            _scan_entry(entry, str(entry.get("name") or ""))
    return {k for k in out if _ENV_NAME_RE.fullmatch(k) and not k.startswith(_NEVER_SHARE_PREFIXES)}


def catalog_provider_env_vars() -> Set[str]:
    """Every env var belonging to any built-in model provider in Hermes's catalog."""
    out: Set[str] = set(_AUTH_TYPE_EXTRA_VARS)
    loaded = False
    try:
        from hermes_cli.provider_catalog import provider_catalog
        for d in provider_catalog():
            for v in (getattr(d, "api_key_env_vars", ()) or ()):
                if isinstance(v, str) and v.strip():
                    out.add(v.strip())
            b = getattr(d, "base_url_env_var", None)
            if isinstance(b, str) and b.strip():
                out.add(b.strip())
        loaded = True
    except Exception:
        pass
    try:
        from hermes_cli.config import OPTIONAL_ENV_VARS
        for k, info in (OPTIONAL_ENV_VARS or {}).items():
            if isinstance(info, dict) and info.get("category") == "provider":
                out.add(k)
        loaded = True
    except Exception:
        pass
    if not loaded:
        out.update(_FALLBACK_PROVIDER_ENV_VARS)
    out.update({"OPENAI_BASE_URL", "CUSTOM_BASE_URL", "CUSTOM_API_KEY"})
    return {k for k in out if not k.startswith(_NEVER_SHARE_PREFIXES)}


def provider_env_vars_for_provider(provider_id: str) -> Set[str]:
    """Env vars associated with one provider slug (used when a pool entry is removed)."""
    slug = (provider_id or "").strip().lower()
    if not slug:
        return set()
    if slug.startswith("custom:"):
        return {_custom_endpoint_key_env(slug[len("custom:"):])}
    out: Set[str] = set()
    try:
        from hermes_cli.provider_catalog import provider_catalog
        for d in provider_catalog():
            if (getattr(d, "slug", "") or "").strip().lower() == slug:
                for v in (getattr(d, "api_key_env_vars", ()) or ()):
                    if isinstance(v, str) and v.strip():
                        out.add(v.strip())
                b = getattr(d, "base_url_env_var", None)
                if isinstance(b, str) and b.strip():
                    out.add(b.strip())
    except Exception:
        pass
    try:
        from hermes_cli.auth import PROVIDER_REGISTRY
        p = PROVIDER_REGISTRY.get(slug)
        if p is not None:
            for v in (getattr(p, "api_key_env_vars", ()) or ()):
                if isinstance(v, str) and v.strip():
                    out.add(v.strip())
    except Exception:
        pass
    if not out:
        # Fallback for standalone tests without Hermes imported.
        upper = re.sub(r"[^A-Za-z0-9]+", "_", slug).strip("_").upper()
        if upper:
            out.add(f"{upper}_API_KEY")
    return {k for k in out if not k.startswith(_NEVER_SHARE_PREFIXES)}


def is_provider_env_var(key: str, cfgs: Iterable[Optional[Dict[str, Any]]] = ()) -> bool:
    """True when ``key`` belongs to a built-in model provider or any custom provider."""
    if not key or not _ENV_NAME_RE.fullmatch(key):
        return False
    if key.startswith(_NEVER_SHARE_PREFIXES):
        return False
    if key.startswith("CUSTOM_ENDPOINT_"):
        return True
    for cfg in cfgs:
        if key in extract_custom_env_vars(cfg):
            return True
    return key in catalog_provider_env_vars()


# ── auth.json / .anthropic_oauth.json sharing ────────────────────────────────

def _read_json_dict(path: Path) -> Optional[Dict[str, Any]]:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _pool_entry_sig(entry: Dict[str, Any]) -> Tuple[str, str, str]:
    src = str(entry.get("source") or "")
    tok = str(entry.get("access_token") or "")
    lbl = str(entry.get("label") or "")
    # Secret-free env:* entries match by source; token entries match by (source, access_token).
    return (src, tok if tok else lbl, str(entry.get("auth_type") or ""))


def _provider_has_tokens(state: Any) -> bool:
    if not isinstance(state, dict):
        return False
    if state.get("access_token") or state.get("agent_key") or state.get("refresh_token"):
        return True
    toks = state.get("tokens")
    return isinstance(toks, dict) and bool(toks.get("access_token") or toks.get("refresh_token"))


def _merge_auth_stores(root_store: Dict[str, Any], other_store: Dict[str, Any]) -> bool:
    """Merge ``other_store`` into ``root_store`` in place. Root entries win; missing providers
    and distinct pool entries from ``other_store`` are preserved. Returns True if modified."""
    changed = False
    if "version" not in root_store and "version" in other_store:
        root_store["version"] = other_store["version"]
        changed = True
    root_providers = root_store.setdefault("providers", {})
    if not isinstance(root_providers, dict):
        root_providers = root_store["providers"] = {}
    other_providers = other_store.get("providers")
    if isinstance(other_providers, dict):
        for pid, state in other_providers.items():
            if not isinstance(state, dict):
                continue
            existing = root_providers.get(pid)
            if existing is None or (not _provider_has_tokens(existing) and _provider_has_tokens(state)):
                root_providers[pid] = copy.deepcopy(state)
                changed = True

    other_pool = other_store.get("credential_pool")
    if isinstance(other_pool, dict) and other_pool:
        root_pool = root_store.setdefault("credential_pool", {})
        if not isinstance(root_pool, dict):
            root_pool = root_store["credential_pool"] = {}
        for pid, entries in other_pool.items():
            if not isinstance(entries, list) or not entries:
                continue
            target_list = root_pool.get(pid)
            if not isinstance(target_list, list):
                target_list = root_pool[pid] = []
            seen_ids = {e.get("id") for e in target_list if isinstance(e, dict) and e.get("id")}
            seen_sigs = {_pool_entry_sig(e) for e in target_list if isinstance(e, dict)}
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                eid = entry.get("id")
                sig = _pool_entry_sig(entry)
                if (eid and eid in seen_ids) or sig in seen_sigs:
                    continue
                target_list.append(copy.deepcopy(entry))
                if eid:
                    seen_ids.add(eid)
                seen_sigs.add(sig)
                changed = True

    if not root_store.get("active_provider") and other_store.get("active_provider"):
        root_store["active_provider"] = other_store["active_provider"]
        changed = True
    return changed


def _ensure_symlink(link: Path, target: Path) -> bool:
    if _same_link_target(link, target):
        return False
    if link.is_symlink() or link.is_file():
        link.unlink()
    elif link.is_dir():
        return False
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(target)
    return True


def sync_auth_files(root: Path) -> List[str]:
    """Merge any profile-local auth files into ``root`` and symlink every named profile's
    ``auth.json``, ``auth.lock`` and ``.anthropic_oauth.json`` to ``root``."""
    profiles = profile_dirs(root)
    if not profiles:
        return []
    root_auth = root / "auth.json"
    root_lock = root / "auth.lock"
    root_anth = root / ".anthropic_oauth.json"
    changed_profiles: List[str] = []

    with _flock(root_lock):
        root_store = _read_json_dict(root_auth)
        store_dirty = False
        root_anth_data = _read_json_dict(root_anth)
        anth_dirty = False

        for p in profiles:
            p_changed = False

            # 1. auth.json: merge any local regular file before replacing with a symlink.
            p_auth = p / "auth.json"
            if not _same_link_target(p_auth, root_auth):
                if p_auth.is_file() and not p_auth.is_symlink():
                    other = _read_json_dict(p_auth)
                    if other:
                        if root_store is None:
                            root_store = {"version": other.get("version", 1), "providers": {}}
                        if _merge_auth_stores(root_store, other):
                            store_dirty = True
                if store_dirty and root_store is not None:
                    _atomic_write_json(root_auth, root_store)
                    store_dirty = False
                if _ensure_symlink(p_auth, root_auth):
                    p_changed = True

            # 2. auth.lock: share the same lockfile inode across all profiles.
            if _ensure_symlink(p / "auth.lock", root_lock):
                p_changed = True

            # 3. .anthropic_oauth.json: keep the freshest token in root, symlink from profiles.
            p_anth = p / ".anthropic_oauth.json"
            if not _same_link_target(p_anth, root_anth):
                if p_anth.is_file() and not p_anth.is_symlink():
                    other_anth = _read_json_dict(p_anth)
                    if other_anth and other_anth.get("accessToken"):
                        cur_exp = int((root_anth_data or {}).get("expiresAt") or 0)
                        new_exp = int(other_anth.get("expiresAt") or 0)
                        if root_anth_data is None or not root_anth_data.get("accessToken") or new_exp > cur_exp:
                            root_anth_data = other_anth
                            anth_dirty = True
                if anth_dirty and root_anth_data is not None:
                    _atomic_write_json(root_anth, root_anth_data)
                    anth_dirty = False
                if _ensure_symlink(p_anth, root_anth):
                    p_changed = True

            if p_changed:
                changed_profiles.append(p.name)

        if store_dirty and root_store is not None:
            _atomic_write_json(root_auth, root_store)
        if anth_dirty and root_anth_data is not None:
            _atomic_write_json(root_anth, root_anth_data)

    return changed_profiles


def clear_shared_anthropic_oauth(root: Path) -> None:
    """After ``DELETE /api/providers/oauth/anthropic``, ensure ``<root>/.anthropic_oauth.json`` is
    removed (unlinking a symlink on a named profile only removes the link) and re-link profiles."""
    with _SYNC_LOCK:
        root_anth = root / ".anthropic_oauth.json"
        if root_anth.is_file() or root_anth.is_symlink():
            with contextlib.suppress(OSError):
                root_anth.unlink()
        sync_auth_files(root)


# ── config.yaml + .env merging & propagation ─────────────────────────────────

def _clean_providers_dict(cfg: Dict[str, Any]) -> Dict[str, Any]:
    raw = cfg.get("providers")
    return copy.deepcopy(raw) if isinstance(raw, dict) and raw else {}


def _clean_legacy_custom(cfg: Dict[str, Any]) -> List[Dict[str, Any]]:
    raw = cfg.get("custom_providers")
    if not isinstance(raw, list):
        return []
    return [copy.deepcopy(x) for x in raw if isinstance(x, dict)]


def _clean_pool_strategies(cfg: Dict[str, Any]) -> Dict[str, Any]:
    raw = cfg.get("credential_pool_strategies")
    return copy.deepcopy(raw) if isinstance(raw, dict) and raw else {}


def _apply_shared_config_fields(
    cfg_path: Path,
    *,
    providers: Optional[Dict[str, Any]] = None,
    legacy_custom: Optional[List[Dict[str, Any]]] = None,
    pool_strategies: Optional[Dict[str, Any]] = None,
) -> bool:
    """Update only the specified shared sections of ``cfg_path``. Returns True iff written."""
    cfg = _read_config(cfg_path)
    if cfg is None:
        return False
    changed = False

    if providers is not None:
        cur = _clean_providers_dict(cfg)
        if cur != providers:
            if providers:
                cfg["providers"] = copy.deepcopy(providers)
            else:
                cfg.pop("providers", None)
            changed = True

    if legacy_custom is not None:
        cur_leg = _clean_legacy_custom(cfg)
        if cur_leg != legacy_custom:
            if legacy_custom:
                cfg["custom_providers"] = copy.deepcopy(legacy_custom)
            else:
                cfg.pop("custom_providers", None)
            changed = True

    if pool_strategies is not None:
        cur_strat = _clean_pool_strategies(cfg)
        if cur_strat != pool_strategies:
            if pool_strategies:
                cfg["credential_pool_strategies"] = copy.deepcopy(pool_strategies)
            else:
                cfg.pop("credential_pool_strategies", None)
            changed = True

    if not changed:
        return False
    _write_config(cfg_path, cfg)
    return True


def sync_all(root: Path) -> Dict[str, List[str]]:
    """Merge and mirror all shared provider state across ``root`` and every named profile.

    Safe to call repeatedly (idempotent: leaves unchanged files untouched).
    """
    with _SYNC_LOCK:
        auth_changed = sync_auth_files(root)
        profiles = profile_dirs(root)
        homes = [root, *profiles]
        if len(homes) <= 1:
            _record_root_sig(root)
            return {"auth": auth_changed, "config": [], "env": []}

        config_changed: List[str] = []
        env_changed: List[str] = []

        with _config_mutation_lock():
            cfgs: Dict[Path, Optional[Dict[str, Any]]] = {h: _read_config(h / "config.yaml") for h in homes}

            # 1. Union-merge providers, legacy custom_providers, and credential_pool_strategies (root wins).
            merged_providers: Dict[str, Any] = {}
            merged_legacy: List[Dict[str, Any]] = []
            seen_legacy: Set[Tuple[str, str]] = set()
            merged_strategies: Dict[str, Any] = {}

            for h in homes:
                cfg = cfgs.get(h)
                if not cfg:
                    continue
                for pid, entry in _clean_providers_dict(cfg).items():
                    if pid not in merged_providers:
                        merged_providers[pid] = copy.deepcopy(entry)
                for entry in _clean_legacy_custom(cfg):
                    sig = (
                        str(entry.get("name") or "").strip().lower(),
                        str(entry.get("base_url") or entry.get("api") or "").strip().rstrip("/").lower(),
                    )
                    if sig not in seen_legacy:
                        seen_legacy.add(sig)
                        merged_legacy.append(copy.deepcopy(entry))
                for pid, strat in _clean_pool_strategies(cfg).items():
                    if pid not in merged_strategies:
                        merged_strategies[pid] = copy.deepcopy(strat)

            for h in homes:
                if _apply_shared_config_fields(
                    h / "config.yaml",
                    providers=merged_providers,
                    legacy_custom=merged_legacy,
                    pool_strategies=merged_strategies,
                ):
                    config_changed.append("default" if h == root else h.name)

            # 2. Union-merge all provider .env vars (root wins).
            all_cfgs = list(cfgs.values())
            all_cfgs.append({"providers": merged_providers, "custom_providers": merged_legacy})
            custom_vars: Set[str] = set()
            for c in all_cfgs:
                custom_vars.update(extract_custom_env_vars(c))
            provider_vars = catalog_provider_env_vars() | custom_vars

            envs: Dict[Path, Dict[str, str]] = {h: read_env_map(h / ".env") for h in homes}
            merged_env: Dict[str, str] = {}
            for h in homes:
                for k, v in envs[h].items():
                    if not v:
                        continue
                    if k in provider_vars or k.startswith("CUSTOM_ENDPOINT_"):
                        if k not in merged_env:
                            merged_env[k] = v

            changed_env_paths: List[Path] = []
            if merged_env:
                updates: Dict[str, Optional[str]] = dict(merged_env)
                for h in homes:
                    ep = h / ".env"
                    if update_env_keys(ep, updates):
                        changed_env_paths.append(ep)
                        env_changed.append("default" if h == root else h.name)
                _invalidate_hermes_env_caches(changed_env_paths, root, updates)

        _record_root_sig(root)
        return {"auth": auth_changed, "config": config_changed, "env": env_changed}


def propagate_from_root(root: Path) -> Dict[str, List[str]]:
    """Authoritatively mirror ``root``'s shared provider state to all named profiles (for CLI edits to root)."""
    with _SYNC_LOCK:
        auth_changed = sync_auth_files(root)
        profiles = profile_dirs(root)
        if not profiles:
            _record_root_sig(root)
            return {"auth": auth_changed, "config": [], "env": []}

        config_changed: List[str] = []
        env_changed: List[str] = []

        with _config_mutation_lock():
            root_cfg = _read_config(root / "config.yaml")
            if root_cfg is None:
                _record_root_sig(root)
                return {"auth": auth_changed, "config": [], "env": []}

            root_providers = _clean_providers_dict(root_cfg)
            root_legacy = _clean_legacy_custom(root_cfg)
            root_strategies = _clean_pool_strategies(root_cfg)

            prev_custom_vars: Set[str] = set(extract_custom_env_vars(root_cfg))
            for p in profiles:
                prev_custom_vars.update(extract_custom_env_vars(_read_config(p / "config.yaml")))
                if _apply_shared_config_fields(
                    p / "config.yaml",
                    providers=root_providers,
                    legacy_custom=root_legacy,
                    pool_strategies=root_strategies,
                ):
                    config_changed.append(p.name)

            root_env = read_env_map(root / ".env")
            known_vars = catalog_provider_env_vars() | prev_custom_vars
            for k in root_env:
                if k.startswith("CUSTOM_ENDPOINT_"):
                    known_vars.add(k)

            changed_env_paths: List[Path] = []
            for p in profiles:
                ep = p / ".env"
                p_env = read_env_map(ep)
                keys_to_sync = set(known_vars)
                for k in p_env:
                    if k.startswith("CUSTOM_ENDPOINT_"):
                        keys_to_sync.add(k)
                updates: Dict[str, Optional[str]] = {
                    k: (root_env[k] if k in root_env and root_env[k] != "" else None)
                    for k in keys_to_sync
                }
                if update_env_keys(ep, updates):
                    changed_env_paths.append(ep)
                    env_changed.append(p.name)
            _invalidate_hermes_env_caches(changed_env_paths, root)

        _record_root_sig(root)
        return {"auth": auth_changed, "config": config_changed, "env": env_changed}


def ensure_synced(root: Path) -> bool:
    """Fast check run before provider/model reads: syncs if a new profile appeared or root changed on disk."""
    key = str(root.resolve(strict=False))
    now = time.monotonic()
    stamp = _ensure_stamp(root)
    hit = _ENSURE_CACHE.get(key)
    if hit is not None and now - hit[0] < _ENSURE_TTL_S and hit[1] == stamp:
        return False
    profiles = profile_dirs(root)
    if not profiles:
        _ENSURE_CACHE[key] = (now, stamp)
        return False
    root_auth = root / "auth.json"
    if any(not _same_link_target(p / "auth.json", root_auth) for p in profiles):
        sync_all(root)
        _ENSURE_CACHE[key] = (time.monotonic(), _ensure_stamp(root))
        return True
    cur_sig = (_file_sig(root / "config.yaml"), _file_sig(root / ".env"))
    prev_sig = _LAST_ROOT_SIG.get(key)
    if prev_sig is None:
        sync_all(root)
        _ENSURE_CACHE[key] = (time.monotonic(), _ensure_stamp(root))
        return True
    if cur_sig != prev_sig:
        propagate_from_root(root)
        _ENSURE_CACHE[key] = (time.monotonic(), _ensure_stamp(root))
        return True
    _ENSURE_CACHE[key] = (now, stamp)
    return False


def propagate_custom_providers(
    root: Path, source_profile: Optional[str], *, deleted_id: Optional[str] = None
) -> List[str]:
    """Mirror ``source_profile``'s custom providers (and their .env keys) to all other profiles."""
    with _SYNC_LOCK:
        src = profile_home(root, source_profile)
        if src is None:
            return []
        others = [h for h in [root, *profile_dirs(root)] if h != src]
        if not others:
            _record_root_sig(root)
            return []

        changed: List[str] = []
        with _config_mutation_lock():
            src_cfg = _read_config(src / "config.yaml")
            if src_cfg is None:
                return []
            src_providers = _clean_providers_dict(src_cfg)
            src_legacy = _clean_legacy_custom(src_cfg)

            env_keys: Set[str] = extract_custom_env_vars(src_cfg)
            if deleted_id:
                env_keys.add(_custom_endpoint_key_env(deleted_id))
            for h in others:
                other_cfg = _read_config(h / "config.yaml")
                env_keys.update(extract_custom_env_vars(other_cfg))
                if _apply_shared_config_fields(
                    h / "config.yaml", providers=src_providers, legacy_custom=src_legacy
                ):
                    changed.append("default" if h == root else h.name)

            src_env = read_env_map(src / ".env")
            for k in src_env:
                if k.startswith("CUSTOM_ENDPOINT_"):
                    env_keys.add(k)
            updates: Dict[str, Optional[str]] = {
                k: (src_env[k] if k in src_env and src_env[k] != "" else None)
                for k in env_keys
            }
            changed_env_paths: List[Path] = []
            for h in others:
                ep = h / ".env"
                if update_env_keys(ep, updates):
                    changed_env_paths.append(ep)
                    name = "default" if h == root else h.name
                    if name not in changed:
                        changed.append(name)
            _invalidate_hermes_env_caches(changed_env_paths, root, updates)

        _record_root_sig(root)
        return changed


def propagate_env_key(root: Path, source_profile: Optional[str], key: str) -> List[str]:
    """Mirror a single provider ``.env`` key from ``source_profile`` to all other profiles."""
    key = (key or "").strip()
    if not key:
        return []
    with _SYNC_LOCK:
        src = profile_home(root, source_profile)
        if src is None:
            return []
        homes = [root, *profile_dirs(root)]
        others = [h for h in homes if h != src]
        if not others:
            _record_root_sig(root)
            return []

        cfgs = [_read_config(h / "config.yaml") for h in homes]
        if not is_provider_env_var(key, cfgs):
            return []

        src_env = read_env_map(src / ".env")
        val = src_env.get(key)
        updates: Dict[str, Optional[str]] = {key: val if val else None}
        changed_paths: List[Path] = []
        changed: List[str] = []
        for h in others:
            ep = h / ".env"
            if update_env_keys(ep, updates):
                changed_paths.append(ep)
                changed.append("default" if h == root else h.name)
        _invalidate_hermes_env_caches(changed_paths, root, updates)
        _record_root_sig(root)
        return changed


def propagate_provider_env_vars(root: Path, source_profile: Optional[str], provider_id: str) -> List[str]:
    """Mirror all ``.env`` vars of ``provider_id`` from ``source_profile`` to all other profiles
    (e.g. after ``DELETE /api/credentials/pool/{provider}/{index}`` removes an ``env:*`` key)."""
    keys = provider_env_vars_for_provider(provider_id)
    if not keys:
        return []
    with _SYNC_LOCK:
        src = profile_home(root, source_profile)
        if src is None:
            return []
        others = [h for h in [root, *profile_dirs(root)] if h != src]
        if not others:
            _record_root_sig(root)
            return []
        src_env = read_env_map(src / ".env")
        updates: Dict[str, Optional[str]] = {k: (src_env[k] if src_env.get(k) else None) for k in keys}
        changed_paths: List[Path] = []
        changed: List[str] = []
        for h in others:
            ep = h / ".env"
            if update_env_keys(ep, updates):
                changed_paths.append(ep)
                changed.append("default" if h == root else h.name)
        _invalidate_hermes_env_caches(changed_paths, root, updates)
        _record_root_sig(root)
        return changed


def propagate_pool_strategies(root: Path, source_profile: Optional[str]) -> List[str]:
    """Mirror ``credential_pool_strategies`` from ``source_profile`` to all other profiles."""
    with _SYNC_LOCK:
        src = profile_home(root, source_profile)
        if src is None:
            return []
        others = [h for h in [root, *profile_dirs(root)] if h != src]
        if not others:
            _record_root_sig(root)
            return []
        changed: List[str] = []
        with _config_mutation_lock():
            src_cfg = _read_config(src / "config.yaml")
            if src_cfg is None:
                return []
            strategies = _clean_pool_strategies(src_cfg)
            for h in others:
                if _apply_shared_config_fields(h / "config.yaml", pool_strategies=strategies):
                    changed.append("default" if h == root else h.name)
        _record_root_sig(root)
        return changed
