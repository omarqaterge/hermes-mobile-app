"""Normalized provider quota and usage windows for Hermux.

Fetches account usage snapshots from Hermes's own ``agent.account_usage`` and
``agent.credential_pool`` modules, scoped to the requested profile, with:
- strict sanitization (never returns ``snapshot.raw``, keys, tokens, headers,
  emails, or credential/portal URLs),
- bounded concurrency (``MAX_WORKERS = 4``) and hard wall-clock deadline
  (``OVERALL_TIMEOUT_S = 10.0``),
- bounded in-memory TTL cache (``CACHE_TTL_S = 60.0``, ``MAX_CACHE_ENTRIES = 32``)
  bypassed when ``refresh=True``, and zero background threads or polling timers.
"""

from __future__ import annotations

import concurrent.futures
import contextlib
import contextvars
import copy
import logging
import math
import os
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

_log = logging.getLogger(__name__)

CACHE_TTL_S = 60.0
MAX_CACHE_ENTRIES = 32
MAX_WORKERS = 4
OVERALL_TIMEOUT_S = 10.0
PER_FETCH_TIMEOUT_S = 8.0
MAX_ACCOUNTS_PER_PROVIDER = 8

BUILTIN_PROVIDERS = ("openai-codex", "anthropic", "openrouter", "nous")

PROVIDER_LABELS: dict[str, str] = {
    "openai-codex": "ChatGPT",
    "anthropic": "Claude",
    "openrouter": "OpenRouter",
    "nous": "Nous Portal",
}

_VALID_SLUG = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_VALID_STATUS = frozenset({"ok", "exhausted", "dead"})
_CTRL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
_SECRET_RE = re.compile(
    r"(?:"
    r"Bearer\s+[A-Za-z0-9._\-~+/]+=*"
    r"|eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}(?:\.[A-Za-z0-9_\-]*)?"
    r"|sk-[A-Za-z0-9_\-]{8,}"
    r"|gh[pousr]_[A-Za-z0-9]{12,}"
    r"|AIza[0-9A-Za-z_\-]{16,}"
    r"|xox[baprs]-[A-Za-z0-9\-]{10,}"
    r"|rt-[A-Za-z0-9_\-]{8,}"
    r")",
    re.IGNORECASE,
)
# Strip emoji and pictograph blocks so plugin text never emits icons/emoji.
_EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0000FE00-\U0000FE0F"
    "\U0000200D"
    "]+"
)
_DROP_DETAIL_PREFIXES = ("top up:", "(or run")

_cache: OrderedDict[tuple[str, str], tuple[float, dict[str, Any]]] = OrderedDict()
_cache_lock = threading.Lock()


def clear_cache() -> None:
    """Clear the in-memory usage cache (used by tests)."""
    with _cache_lock:
        _cache.clear()


def _iso_utc(dt: Optional[datetime] = None) -> str:
    val = dt or datetime.now(timezone.utc)
    if val.tzinfo is None:
        val = val.replace(tzinfo=timezone.utc)
    else:
        val = val.astimezone(timezone.utc)
    return val.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _normalize_iso(value: Any) -> Optional[str]:
    """Convert datetime, ISO string, or finite epoch seconds to UTC ISO-8601 Z string."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        return _iso_utc(value)
    if isinstance(value, (int, float)):
        if not math.isfinite(value):
            return None
        try:
            return _iso_utc(datetime.fromtimestamp(float(value), tz=timezone.utc))
        except (OSError, OverflowError, ValueError):
            return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(text)
            return _iso_utc(dt)
        except ValueError:
            return None
    return None


def _clamp_percent(value: Any) -> Optional[float]:
    """Clamp numeric used_percent to finite [0.0, 100.0]; return None for bool/NaN/Inf/invalid."""
    if value is None or isinstance(value, bool):
        return None
    if not isinstance(value, (int, float)):
        try:
            value = float(value)
        except (TypeError, ValueError):
            return None
    val = float(value)
    if not math.isfinite(val):
        return None
    clamped = max(0.0, min(100.0, val))
    return round(clamped, 1)


def _clean_text(value: Any, *, max_len: int = 200) -> Optional[str]:
    """Sanitize display text: strip control chars, secrets, URLs, emails, and emoji."""
    if value is None:
        return None
    text = str(value)
    text = _CTRL_CHARS.sub(" ", text)
    text = _EMOJI_RE.sub("", text)
    text = _SECRET_RE.sub("[redacted]", text)
    text = _URL_RE.sub("", text)
    text = _EMAIL_RE.sub("[redacted]", text)
    text = " ".join(text.split()).strip()
    if not text:
        return None
    if len(text) > max_len:
        text = text[: max_len - 3].rstrip() + "..."
    return text


def _clean_details(items: Any) -> list[str]:
    """Sanitize snapshot detail lines, dropping portal URLs and CLI top-up hints."""
    out: list[str] = []
    if not items:
        return out
    for raw in items:
        if raw is None:
            continue
        raw_str = str(raw).strip()
        if not raw_str:
            continue
        low = raw_str.lower()
        if any(low.startswith(prefix) for prefix in _DROP_DETAIL_PREFIXES):
            continue
        cleaned = _clean_text(raw_str, max_len=200)
        if cleaned and cleaned not in out:
            out.append(cleaned)
    return out


def _clean_account_label(label: Any, index: int, auth_type: str) -> str:
    """Return a privacy-safe account label (never leaking emails, URLs, or tokens)."""
    fallback = f"Account {index}" if auth_type == "oauth" else f"Key {index}"
    if label is None:
        return fallback
    raw = str(label).strip()
    if not raw or _EMAIL_RE.search(raw) or _URL_RE.search(raw) or _SECRET_RE.search(raw):
        return fallback
    cleaned = _clean_text(raw, max_len=64)
    return cleaned or fallback


def _provider_label(slug: str, snapshot: Any = None) -> str:
    if slug in PROVIDER_LABELS:
        return PROVIDER_LABELS[slug]
    try:
        from providers import get_provider_profile

        prof = get_provider_profile(slug)
        if prof is not None:
            for attr in ("display_name", "label", "name"):
                val = _clean_text(getattr(prof, attr, None), max_len=64)
                if val:
                    return val
    except Exception:
        pass
    if snapshot is not None:
        title = _clean_text(getattr(snapshot, "title", None), max_len=64)
        if title and title.lower() not in ("account limits", "account usage"):
            return title
    return slug.replace("-", " ").replace("_", " ").title()


def normalize_snapshot(provider: str, snapshot: Any) -> dict[str, Any]:
    """Convert an AccountUsageSnapshot (or duck-typed object) to a sanitized dict.

    Never reads or includes ``snapshot.raw``.
    """
    now_iso = _iso_utc()
    if snapshot is None:
        return {
            "provider": provider,
            "label": _provider_label(provider),
            "plan": None,
            "available": False,
            "fetched_at": now_iso,
            "windows": [],
            "details": [],
            "unavailable_reason": None,
        }

    raw_windows = getattr(snapshot, "windows", None) or ()
    windows: list[dict[str, Any]] = []
    for w in raw_windows:
        w_label = _clean_text(getattr(w, "label", None), max_len=80)
        if not w_label:
            continue
        windows.append(
            {
                "label": w_label,
                "used_percent": _clamp_percent(getattr(w, "used_percent", None)),
                "reset_at": _normalize_iso(getattr(w, "reset_at", None)),
                "detail": _clean_text(getattr(w, "detail", None), max_len=160),
            }
        )

    details = _clean_details(getattr(snapshot, "details", None))
    plan = _clean_text(getattr(snapshot, "plan", None), max_len=64)
    reason = _clean_text(getattr(snapshot, "unavailable_reason", None), max_len=180)
    fetched_at = _normalize_iso(getattr(snapshot, "fetched_at", None)) or now_iso
    available = bool((windows or details) and not reason)

    return {
        "provider": provider,
        "label": _provider_label(provider, snapshot),
        "plan": plan,
        "available": available,
        "fetched_at": fetched_at,
        "windows": windows,
        "details": details,
        "unavailable_reason": reason,
    }


@contextlib.contextmanager
def _profile_scope(home: Optional[Path], profile: Optional[str]):
    """Run inside Hermes's profile home + secret scope when available."""
    try:
        from hermes_cli.web_server_profiles import _config_profile_scope

        with _config_profile_scope(profile):
            yield
        return
    except Exception:
        pass

    if home is not None:
        try:
            from hermes_constants import reset_hermes_home_override, set_hermes_home_override

            tok = set_hermes_home_override(str(home))
            try:
                yield
            finally:
                reset_hermes_home_override(tok)
            return
        except Exception:
            pass

    yield


def _load_pool_entries(provider: str) -> list[Any]:
    """Read credential pool entries for ``provider`` without failing if Hermes is absent."""
    try:
        from agent.credential_pool import load_pool

        pool = load_pool(provider)
        entries = pool.entries() if pool is not None else []
        return list(entries or [])
    except Exception:
        return []


def _entry_status(entry: Any) -> str:
    raw = str(getattr(entry, "last_status", None) or "").strip().lower()
    return raw if raw in _VALID_STATUS else "ok"


def _entry_request_count(entry: Any) -> int:
    val = getattr(entry, "request_count", 0)
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return 0
    return max(0, int(val))


def _entry_auth_type(entry: Any) -> str:
    raw = str(getattr(entry, "auth_type", None) or "api_key").strip().lower()
    return "oauth" if raw == "oauth" else "api_key"


def _entry_token(entry: Any) -> str:
    try:
        tok = getattr(entry, "runtime_api_key", None)
        if tok:
            return str(tok).strip()
    except Exception:
        pass
    tok = getattr(entry, "access_token", None)
    return str(tok or "").strip()


def _entry_base_url(entry: Any) -> Optional[str]:
    try:
        url = getattr(entry, "runtime_base_url", None)
        if url:
            return str(url).strip()
    except Exception:
        pass
    url = getattr(entry, "base_url", None)
    return str(url).strip() if url else None


def _is_anthropic_oauth(token: str) -> bool:
    try:
        from agent.anthropic_credentials import _is_oauth_token

        return bool(_is_oauth_token(token))
    except Exception:
        if not token or token.startswith("sk-ant-api"):
            return False
        return token.startswith(("sk-ant-", "eyJ", "cc-"))


def _fetch_anthropic_token_usage(token: str, timeout: float) -> Any:
    """Fetch Anthropic OAuth usage for one specific pool token without mutating pool state."""
    from agent import account_usage as au

    if not token:
        return None
    if not _is_anthropic_oauth(token):
        return au.AccountUsageSnapshot(
            provider="anthropic",
            source="oauth_usage_api",
            fetched_at=datetime.now(timezone.utc),
            unavailable_reason="Anthropic account limits are only available for OAuth-backed Claude accounts.",
        )

    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "Content-Type": "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1.0",
    }
    payload = au._get_json("https://api.anthropic.com/api/oauth/usage", headers, timeout=min(timeout, PER_FETCH_TIMEOUT_S))
    windows = au._usage_windows(
        payload,
        (
            ("five_hour", "Current session"),
            ("seven_day", "Current week"),
            ("seven_day_opus", "Opus week"),
            ("seven_day_sonnet", "Sonnet week"),
        ),
        "utilization",
        "resets_at",
        fraction=True,
    )
    details: list[str] = []
    extra = payload.get("extra_usage") or {}
    used_credits, monthly_limit = extra.get("used_credits"), extra.get("monthly_limit")
    if extra.get("is_enabled") and au._is_num(used_credits) and au._is_num(monthly_limit):
        details.append(f"Extra usage: {used_credits:.2f} / {monthly_limit:.2f} {extra.get('currency') or 'USD'}")
    return au.AccountUsageSnapshot(
        provider="anthropic",
        source="oauth_usage_api",
        fetched_at=datetime.now(timezone.utc),
        windows=tuple(windows),
        details=tuple(details),
    )


def _fetch_nous_snapshot(timeout: float) -> Any:
    """Fetch Nous Portal credits snapshot via Hermes's account_usage helpers (fail-open)."""
    try:
        from agent import account_usage as au
    except Exception:
        return None

    try:
        from agent.credits_tracker import dev_fixture_credits_state

        fixture = dev_fixture_credits_state()
    except Exception:
        fixture = None
    if fixture is not None and hasattr(au, "_snapshot_from_credits_state"):
        return au._snapshot_from_credits_state(fixture)

    logged_in_fn = getattr(au, "_nous_logged_in", None)
    if callable(logged_in_fn) and not logged_in_fn():
        return None

    fetch_portal = getattr(au, "_fetch_portal_account", None)
    build_snap = getattr(au, "build_nous_credits_snapshot", None)
    if callable(fetch_portal) and callable(build_snap):
        try:
            account = fetch_portal(min(timeout, PER_FETCH_TIMEOUT_S))
            return build_snap(account)
        except Exception:
            return None

    build_view = getattr(au, "build_credits_view", None)
    if callable(build_view):
        try:
            view = build_view(markdown=False, timeout=min(timeout, PER_FETCH_TIMEOUT_S))
            if not getattr(view, "logged_in", False):
                return None
            lines = [
                ln
                for ln in (getattr(view, "balance_lines", None) or ())
                if not str(ln).lstrip().startswith(("Provider:", "Account limits", "Nous credits"))
            ]
            return au.AccountUsageSnapshot(
                provider="nous",
                source="portal-account",
                fetched_at=datetime.now(timezone.utc),
                title="Nous credits",
                details=tuple(lines),
            )
        except Exception:
            return None
    return None


def _fetch_single_snapshot(
    provider: str,
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout: float = PER_FETCH_TIMEOUT_S,
) -> Any:
    """Fetch one AccountUsageSnapshot for ``provider`` (fail-open -> None)."""
    if provider == "nous":
        return _fetch_nous_snapshot(timeout)
    try:
        from agent import account_usage as au
    except Exception:
        return None

    if provider == "anthropic" and api_key is not None:
        try:
            return _fetch_anthropic_token_usage(api_key, timeout)
        except Exception:
            return None

    try:
        return au.fetch_account_usage(provider, base_url=base_url, api_key=api_key)
    except Exception:
        return None


def _is_provider_configured(provider: str, home: Optional[Path]) -> bool:
    """Cheap local check: is ``provider`` configured in this profile?"""
    if _load_pool_entries(provider):
        return True
    if provider == "openai-codex":
        try:
            from hermes_cli.auth import _read_codex_tokens

            tokens = (_read_codex_tokens() or {}).get("tokens") or {}
            if str(tokens.get("access_token") or "").strip():
                return True
        except Exception:
            pass
        return False
    if provider == "anthropic":
        try:
            from agent.anthropic_credentials import resolve_anthropic_token

            return bool((resolve_anthropic_token() or "").strip())
        except Exception:
            return False
    if provider == "openrouter":
        try:
            from agent.secret_scope import get_secret_str

            if get_secret_str("OPENROUTER_API_KEY", "").strip():
                return True
        except Exception:
            pass
        if os.environ.get("OPENROUTER_API_KEY", "").strip():
            return True
        if home is not None:
            env_file = home / ".env"
            try:
                if env_file.is_file():
                    for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
                        if line.strip().startswith("OPENROUTER_API_KEY=") and line.split("=", 1)[1].strip():
                            return True
            except OSError:
                pass
        return False
    if provider == "nous":
        try:
            from agent import account_usage as au

            if callable(getattr(au, "_nous_logged_in", None)) and au._nous_logged_in():
                return True
        except Exception:
            pass
        return False
    return False


def _discover_plugin_providers() -> list[str]:
    """Find configured plugin providers that override ``fetch_account_usage``."""
    found: list[str] = []
    try:
        from providers import list_provider_profiles
        from providers.base import ProviderProfile

        profiles = list_provider_profiles()
    except Exception:
        return found

    for prof in profiles or ():
        try:
            if type(prof).fetch_account_usage is ProviderProfile.fetch_account_usage:
                continue
            slug = str(getattr(prof, "id", None) or getattr(prof, "slug", None) or "").strip().lower()
            if not slug or slug in BUILTIN_PROVIDERS or not _VALID_SLUG.fullmatch(slug):
                continue
            if slug not in found:
                found.append(slug)
        except Exception:
            continue
    return found


def _discover_providers(home: Optional[Path]) -> list[str]:
    targets = [p for p in BUILTIN_PROVIDERS if _is_provider_configured(p, home)]
    for slug in _discover_plugin_providers():
        if slug not in targets:
            targets.append(slug)
    return targets


def _run_bounded(
    tasks: list[tuple[Any, Callable[[], Any]]],
    deadline: float,
) -> dict[Any, Any]:
    """Run ``(key, fn)`` callables concurrently under ``MAX_WORKERS`` and a hard wall-clock deadline.

    Never blocks in ``shutdown(wait=True)`` if a worker hangs past ``deadline``.
    """
    if not tasks:
        return {}
    remaining = max(0.05, deadline - time.monotonic())
    workers = min(MAX_WORKERS, len(tasks))
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=workers)
    future_to_key: dict[concurrent.futures.Future, Any] = {}
    results: dict[Any, Any] = {}
    try:
        for key, fn in tasks:
            ctx = contextvars.copy_context()
            fut = pool.submit(ctx.run, fn)
            future_to_key[fut] = key
        done, not_done = concurrent.futures.wait(future_to_key.keys(), timeout=remaining)
        for fut in done:
            key = future_to_key[fut]
            try:
                results[key] = fut.result()
            except Exception:
                results[key] = None
        for fut in not_done:
            fut.cancel()
            fut.add_done_callback(lambda f: f.exception() if not f.cancelled() else None)
    finally:
        pool.shutdown(wait=False)
    return results


def _fetch_provider_record(provider: str, deadline: float) -> Optional[dict[str, Any]]:
    """Fetch one provider (plus per-account breakdown when pooled with >1 entry)."""
    entries = _load_pool_entries(provider)
    remaining = max(0.1, deadline - time.monotonic())

    if len(entries) > 1:
        capped = entries[:MAX_ACCOUNTS_PER_PROVIDER]
        # Nous portal fetch does not accept per-entry tokens; fetch once for the primary entry.
        if provider == "nous":
            snap = _fetch_single_snapshot(provider, timeout=min(remaining, PER_FETCH_TIMEOUT_S))
            norm = normalize_snapshot(provider, snap)
            accounts: list[dict[str, Any]] = []
            for idx, entry in enumerate(capped, start=1):
                auth_type = _entry_auth_type(entry)
                status = _entry_status(entry)
                is_first_ok = idx == 1 and status != "dead"
                entry_norm = copy.deepcopy(norm) if is_first_ok else normalize_snapshot(provider, None)
                if status == "dead":
                    entry_norm["available"] = False
                    entry_norm["unavailable_reason"] = "Credential stopped working"
                accounts.append(
                    {
                        "id": str(getattr(entry, "id", "") or f"{provider}-{idx}"),
                        "label": _clean_account_label(getattr(entry, "label", None), idx, auth_type),
                        "auth_type": auth_type,
                        "status": status,
                        "request_count": _entry_request_count(entry),
                        "plan": entry_norm["plan"],
                        "available": entry_norm["available"],
                        "fetched_at": entry_norm["fetched_at"],
                        "windows": entry_norm["windows"],
                        "details": entry_norm["details"],
                        "unavailable_reason": entry_norm["unavailable_reason"],
                    }
                )
            norm["accounts"] = accounts
            return norm

        fetch_tasks: list[tuple[int, Callable[[], Any]]] = []
        precomputed: dict[int, dict[str, Any]] = {}
        for idx, entry in enumerate(capped, start=1):
            status = _entry_status(entry)
            token = _entry_token(entry)
            base_url = _entry_base_url(entry)
            if status == "dead":
                rec = normalize_snapshot(provider, None)
                rec["unavailable_reason"] = "Credential stopped working"
                precomputed[idx] = rec
            elif not token:
                rec = normalize_snapshot(provider, None)
                rec["unavailable_reason"] = "No active token"
                precomputed[idx] = rec
            elif provider == "anthropic" and not _is_anthropic_oauth(token):
                rec = normalize_snapshot(provider, None)
                rec["unavailable_reason"] = "Anthropic account limits are only available for OAuth-backed Claude accounts."
                precomputed[idx] = rec
            else:
                t_budget = min(remaining, PER_FETCH_TIMEOUT_S)
                fetch_tasks.append(
                    (
                        idx,
                        lambda p=provider, u=base_url, k=token, t=t_budget: _fetch_single_snapshot(
                            p, base_url=u, api_key=k, timeout=t
                        ),
                    )
                )

        fetched = _run_bounded(fetch_tasks, deadline)
        accounts = []
        for idx, entry in enumerate(capped, start=1):
            auth_type = _entry_auth_type(entry)
            status = _entry_status(entry)
            if idx in precomputed:
                entry_norm = precomputed[idx]
            else:
                entry_norm = normalize_snapshot(provider, fetched.get(idx))
            accounts.append(
                {
                    "id": str(getattr(entry, "id", "") or f"{provider}-{idx}"),
                    "label": _clean_account_label(getattr(entry, "label", None), idx, auth_type),
                    "auth_type": auth_type,
                    "status": status,
                    "request_count": _entry_request_count(entry),
                    "plan": entry_norm["plan"],
                    "available": entry_norm["available"],
                    "fetched_at": entry_norm["fetched_at"],
                    "windows": entry_norm["windows"],
                    "details": entry_norm["details"],
                    "unavailable_reason": entry_norm["unavailable_reason"],
                }
            )

        primary = (
            next((a for a in accounts if a["status"] == "ok" and a["available"]), None)
            or next((a for a in accounts if a["available"]), None)
            or accounts[0]
        )
        return {
            "provider": provider,
            "label": _provider_label(provider),
            "plan": primary["plan"],
            "available": primary["available"],
            "fetched_at": primary["fetched_at"],
            "windows": copy.deepcopy(primary["windows"]),
            "details": copy.deepcopy(primary["details"]),
            "unavailable_reason": primary["unavailable_reason"],
            "accounts": accounts,
        }

    snap = _fetch_single_snapshot(provider, timeout=min(remaining, PER_FETCH_TIMEOUT_S))
    if snap is None:
        return None
    return normalize_snapshot(provider, snap)


def fetch_provider_usage(
    *,
    home: Optional[Path] = None,
    profile: Optional[str] = None,
    provider: Optional[str] = None,
    refresh: bool = False,
) -> dict[str, Any]:
    """Fetch normalized quota/usage for all configured providers (or one ``provider``)."""
    prov_filter = str(provider or "").strip().lower()
    if prov_filter and not _VALID_SLUG.fullmatch(prov_filter):
        return {"fetched_at": _iso_utc(), "cached": False, "providers": []}

    cache_key = (str(home) if home is not None else (profile or "default"), prov_filter)
    now = time.monotonic()

    if not refresh:
        with _cache_lock:
            hit = _cache.get(cache_key)
            if hit is not None:
                ts, payload = hit
                if (now - ts) < CACHE_TTL_S:
                    _cache.move_to_end(cache_key)
                    out = copy.deepcopy(payload)
                    out["cached"] = True
                    return out
                _cache.pop(cache_key, None)

    deadline = time.monotonic() + OVERALL_TIMEOUT_S
    providers_out: list[dict[str, Any]] = []

    with _profile_scope(home, profile):
        targets = [prov_filter] if prov_filter else _discover_providers(home)
        if len(targets) == 1:
            rec = _fetch_provider_record(targets[0], deadline)
            if rec is not None:
                providers_out.append(rec)
        elif len(targets) > 1:
            tasks = [(p, lambda p=p: _fetch_provider_record(p, deadline)) for p in targets]
            fetched = _run_bounded(tasks, deadline)
            for p in targets:
                rec = fetched.get(p)
                if rec is not None:
                    providers_out.append(rec)

    result = {
        "fetched_at": _iso_utc(),
        "cached": False,
        "providers": providers_out,
    }

    with _cache_lock:
        _cache[cache_key] = (time.monotonic(), copy.deepcopy(result))
        _cache.move_to_end(cache_key)
        while len(_cache) > MAX_CACHE_ENTRIES:
            _cache.popitem(last=False)

    return result
