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
import json
import logging
import math
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, NamedTuple, Optional

_log = logging.getLogger(__name__)

CACHE_TTL_S = 60.0
MAX_CACHE_ENTRIES = 32
MAX_WORKERS = 4
OVERALL_TIMEOUT_S = 10.0
PER_FETCH_TIMEOUT_S = 8.0
BALANCE_FETCH_TIMEOUT_S = 6.0
MAX_ACCOUNTS_PER_PROVIDER = 8
MAX_BALANCE_RESPONSE_BYTES = 65536

BUILTIN_PROVIDERS = (
    "openai-codex",
    "anthropic",
    "openrouter",
    "nous",
    "deepseek",
    "kimi-coding",
    "kimi-coding-cn",
)
_DIRECT_BALANCE_PROVIDERS = frozenset({"deepseek", "kimi-coding", "kimi-coding-cn"})

PROVIDER_LABELS: dict[str, str] = {
    "openai-codex": "ChatGPT",
    "anthropic": "Claude",
    "openrouter": "OpenRouter",
    "nous": "Nous Portal",
    "deepseek": "DeepSeek",
    "kimi-coding": "Kimi",
    "kimi-coding-cn": "Kimi (China)",
}

_DEEPSEEK_DEFAULT_BASE_URL = "https://api.deepseek.com"
_KIMI_GLOBAL_DEFAULT_BASE_URL = "https://api.moonshot.ai/v1"
_KIMI_CN_DEFAULT_BASE_URL = "https://api.moonshot.cn/v1"
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_CURRENCY_SYMBOLS: dict[str, str] = {
    "USD": "$",
    "CNY": "\u00a5",
    "RMB": "\u00a5",
    "EUR": "\u20ac",
    "GBP": "\u00a3",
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


class _BalanceWindow(NamedTuple):
    label: str
    used_percent: Optional[float] = None
    reset_at: Any = None
    detail: Optional[str] = None


class _BalanceSnapshot(NamedTuple):
    provider: str
    source: str
    fetched_at: datetime
    title: str = "Account balance"
    plan: Optional[str] = None
    windows: tuple[_BalanceWindow, ...] = ()
    details: tuple[str, ...] = ()
    unavailable_reason: Optional[str] = None


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse HTTP redirects so Bearer tokens are never forwarded across origins."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _resolve_env_value(names: tuple[str, ...], home: Optional[Path]) -> str:
    """Resolve the first non-empty env/secret value for ``names`` without network I/O."""
    for name in names:
        try:
            from agent.secret_scope import get_secret_str

            val = get_secret_str(name, "").strip()
            if val:
                return val
        except Exception:
            pass
        val = os.environ.get(name, "").strip()
        if val:
            return val
    if home is not None:
        env_file = home / ".env"
        try:
            if env_file.is_file():
                parsed: dict[str, str] = {}
                for raw_line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
                    line = raw_line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    k = k.strip()
                    if k.startswith("export "):
                        k = k[7:].strip()
                    v = v.strip()
                    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
                        v = v[1:-1].strip()
                    if k and v:
                        parsed[k] = v
                for name in names:
                    if parsed.get(name):
                        return parsed[name]
        except OSError:
            pass
    return ""


def _safe_balance_url(
    base_url: Optional[str],
    default_base: str,
    suffix: str,
    *,
    strip_v1: bool = False,
) -> Optional[str]:
    """Build a safe balance endpoint URL, enforcing HTTPS for all non-loopback hosts."""
    raw = str(base_url or "").strip() or default_base
    try:
        parsed = urllib.parse.urlparse(raw)
    except ValueError:
        return None
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if not host or parsed.username is not None or parsed.password is not None:
        return None
    if parsed.query or parsed.fragment:
        return None
    if scheme == "http":
        if host not in _LOOPBACK_HOSTS:
            return None
    elif scheme != "https":
        return None
    path = (parsed.path or "").rstrip("/")
    if strip_v1 and path.lower().endswith("/v1"):
        path = path[:-3].rstrip("/")
    if not path.lower().endswith(suffix.lower()):
        path = f"{path}{suffix}"
    return urllib.parse.urlunparse((scheme, parsed.netloc, path, "", "", ""))


def _http_get_json(url: str, headers: dict[str, str], *, timeout: float) -> Optional[dict[str, Any]]:
    """Perform a bounded GET JSON request with Bearer auth in headers (never in URL query)."""
    eff_timeout = max(0.2, min(float(timeout), BALANCE_FETCH_TIMEOUT_S))
    req = urllib.request.Request(url, headers=headers, method="GET")
    opener = None
    try:
        from hermes_cli.urllib_security import open_credentialed_url

        opener = open_credentialed_url
    except Exception:
        opener = None
    try:
        if opener is not None:
            ctx = opener(req, timeout=eff_timeout)
        else:
            ctx = urllib.request.build_opener(_NoRedirectHandler()).open(req, timeout=eff_timeout)
        with ctx as resp:
            raw = resp.read(MAX_BALANCE_RESPONSE_BYTES + 1)
            if len(raw) > MAX_BALANCE_RESPONSE_BYTES:
                return None
            data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _parse_amount(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _format_currency_amount(amount: float, currency: str) -> str:
    curr = str(currency or "").strip().upper()
    sym = _CURRENCY_SYMBOLS.get(curr, "")
    if sym and curr:
        return f"{sym}{amount:.2f} {curr}"
    if curr:
        return f"{amount:.2f} {curr}"
    return f"${amount:.2f}"


def _parse_deepseek_balance(payload: dict[str, Any]) -> Optional[_BalanceSnapshot]:
    """Parse DeepSeek GET /user/balance JSON into a normalized balance snapshot."""
    if not isinstance(payload, dict):
        return None
    is_available = payload.get("is_available")
    raw_infos = payload.get("balance_infos")
    if is_available is None and not isinstance(raw_infos, list):
        return None
    infos = raw_infos if isinstance(raw_infos, list) else []

    parsed_rows: list[tuple[str, float, Optional[float], Optional[float]]] = []
    for item in infos:
        if not isinstance(item, dict):
            continue
        total = _parse_amount(item.get("total_balance"))
        if total is None:
            continue
        curr = str(item.get("currency") or "").strip().upper()
        granted = _parse_amount(item.get("granted_balance"))
        topped_up = _parse_amount(item.get("topped_up_balance"))
        parsed_rows.append((curr, total, granted, topped_up))

    exhausted = (is_available is False) or (bool(parsed_rows) and all(row[1] <= 0.0 for row in parsed_rows))
    if not parsed_rows and is_available is not False:
        return None

    now = datetime.now(timezone.utc)
    if exhausted:
        return _BalanceSnapshot(
            provider="deepseek",
            source="balance_api",
            fetched_at=now,
            windows=(_BalanceWindow(label="Account balance", used_percent=100.0, detail="Balance exhausted"),),
        )

    positive = [row for row in parsed_rows if row[1] > 0.0] or parsed_rows[:1]
    details: list[str] = []
    for curr, total, granted, topped_up in positive:
        sym = _CURRENCY_SYMBOLS.get(curr, "")
        line = f"Balance: {_format_currency_amount(total, curr)}"
        if topped_up is not None and topped_up > 0.0 and granted is not None and granted > 0.0:
            line += f" ({sym}{topped_up:.2f} topped up, {sym}{granted:.2f} granted)"
        details.append(line)

    return _BalanceSnapshot(
        provider="deepseek",
        source="balance_api",
        fetched_at=now,
        details=tuple(details),
    )


def _fetch_deepseek_snapshot(
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout: float = BALANCE_FETCH_TIMEOUT_S,
    home: Optional[Path] = None,
) -> Optional[_BalanceSnapshot]:
    """Fetch DeepSeek account balance (0 network I/O when no credential is configured)."""
    key = str(api_key or "").strip() or _resolve_env_value(("DEEPSEEK_API_KEY",), home)
    if not key:
        return None
    eff_base = str(base_url or "").strip() or _resolve_env_value(("DEEPSEEK_BASE_URL",), home) or _DEEPSEEK_DEFAULT_BASE_URL
    url = _safe_balance_url(eff_base, _DEEPSEEK_DEFAULT_BASE_URL, "/user/balance", strip_v1=True)
    if not url:
        return None
    payload = _http_get_json(
        url,
        {"Authorization": f"Bearer {key}", "Accept": "application/json"},
        timeout=min(timeout, BALANCE_FETCH_TIMEOUT_S),
    )
    if payload is None:
        return None
    return _parse_deepseek_balance(payload)


def _parse_kimi_balance(provider: str, payload: dict[str, Any]) -> Optional[_BalanceSnapshot]:
    """Parse Moonshot / Kimi GET /v1/users/me/balance JSON into a normalized balance snapshot."""
    if not isinstance(payload, dict):
        return None
    data = payload.get("data")
    if not isinstance(data, dict):
        data = payload
    available = _parse_amount(data.get("available_balance"))
    if available is None:
        return None
    cash = _parse_amount(data.get("cash_balance"))
    voucher = _parse_amount(data.get("voucher_balance"))
    sym = "\u00a5" if provider == "kimi-coding-cn" else "$"

    now = datetime.now(timezone.utc)
    if available <= 0.0:
        return _BalanceSnapshot(
            provider=provider,
            source="balance_api",
            fetched_at=now,
            windows=(_BalanceWindow(label="Account balance", used_percent=100.0, detail="Balance exhausted"),),
        )

    line = f"Balance: {sym}{available:.2f}"
    if cash is not None and cash > 0.0 and voucher is not None and voucher > 0.0:
        line += f" ({sym}{cash:.2f} cash, {sym}{voucher:.2f} voucher)"
    return _BalanceSnapshot(
        provider=provider,
        source="balance_api",
        fetched_at=now,
        details=(line,),
    )


def _fetch_kimi_snapshot(
    provider: str,
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout: float = BALANCE_FETCH_TIMEOUT_S,
    home: Optional[Path] = None,
) -> Optional[_BalanceSnapshot]:
    """Fetch Moonshot / Kimi account balance (0 network I/O when no credential is configured)."""
    if provider == "kimi-coding-cn":
        key_vars = ("KIMI_CN_API_KEY",)
        base_vars = ("KIMI_CN_BASE_URL",)
        default_base = _KIMI_CN_DEFAULT_BASE_URL
    else:
        key_vars = ("KIMI_API_KEY", "KIMI_CODING_API_KEY", "MOONSHOT_API_KEY")
        base_vars = ("KIMI_BASE_URL", "MOONSHOT_BASE_URL")
        default_base = _KIMI_GLOBAL_DEFAULT_BASE_URL

    key = str(api_key or "").strip() or _resolve_env_value(key_vars, home)
    if not key:
        return None
    eff_base = str(base_url or "").strip() or _resolve_env_value(base_vars, home) or default_base
    url = _safe_balance_url(eff_base, default_base, "/users/me/balance", strip_v1=False)
    if not url:
        return None
    payload = _http_get_json(
        url,
        {"Authorization": f"Bearer {key}", "Accept": "application/json"},
        timeout=min(timeout, BALANCE_FETCH_TIMEOUT_S),
    )
    if payload is None:
        return None
    return _parse_kimi_balance(provider, payload)


def _fetch_single_snapshot(
    provider: str,
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout: float = PER_FETCH_TIMEOUT_S,
    home: Optional[Path] = None,
) -> Any:
    """Fetch one AccountUsageSnapshot for ``provider`` (fail-open -> None)."""
    if provider == "deepseek":
        return _fetch_deepseek_snapshot(base_url=base_url, api_key=api_key, timeout=timeout, home=home)
    if provider in ("kimi-coding", "kimi-coding-cn"):
        return _fetch_kimi_snapshot(provider, base_url=base_url, api_key=api_key, timeout=timeout, home=home)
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
        return bool(_resolve_env_value(("OPENROUTER_API_KEY",), home))
    if provider == "deepseek":
        return bool(_resolve_env_value(("DEEPSEEK_API_KEY",), home))
    if provider == "kimi-coding":
        return bool(_resolve_env_value(("KIMI_API_KEY", "KIMI_CODING_API_KEY", "MOONSHOT_API_KEY"), home))
    if provider == "kimi-coding-cn":
        return bool(_resolve_env_value(("KIMI_CN_API_KEY",), home))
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


def _fetch_provider_record(
    provider: str,
    deadline: float,
    home: Optional[Path] = None,
) -> Optional[dict[str, Any]]:
    """Fetch one provider (plus per-account breakdown when pooled with >1 entry)."""
    entries = _load_pool_entries(provider)
    remaining = max(0.1, deadline - time.monotonic())

    if len(entries) > 1:
        capped = entries[:MAX_ACCOUNTS_PER_PROVIDER]
        # Nous portal fetch does not accept per-entry tokens; fetch once for the primary entry.
        if provider == "nous":
            snap = _fetch_single_snapshot(provider, timeout=min(remaining, PER_FETCH_TIMEOUT_S), home=home)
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
                        lambda p=provider, u=base_url, k=token, t=t_budget, h=home: _fetch_single_snapshot(
                            p, base_url=u, api_key=k, timeout=t, home=h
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

    single_key = None
    single_base = None
    if len(entries) == 1 and provider in _DIRECT_BALANCE_PROVIDERS:
        if _entry_status(entries[0]) == "dead":
            return None
        single_key = _entry_token(entries[0]) or None
        single_base = _entry_base_url(entries[0])

    snap = _fetch_single_snapshot(
        provider,
        base_url=single_base,
        api_key=single_key,
        timeout=min(remaining, PER_FETCH_TIMEOUT_S),
        home=home,
    )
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
        if prov_filter:
            if prov_filter in _DIRECT_BALANCE_PROVIDERS and not _is_provider_configured(prov_filter, home):
                targets: list[str] = []
            else:
                targets = [prov_filter]
        else:
            targets = _discover_providers(home)
        if len(targets) == 1:
            rec = _fetch_provider_record(targets[0], deadline, home)
            if rec is not None:
                providers_out.append(rec)
        elif len(targets) > 1:
            tasks = [(p, lambda p=p: _fetch_provider_record(p, deadline, home)) for p in targets]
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
