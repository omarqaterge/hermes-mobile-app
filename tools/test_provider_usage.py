#!/usr/bin/env python3
"""Tests for provider usage and quota reporting (hermes-plugin/hermes-mobile/provider_usage.py):
    python3 tools/test_provider_usage.py
    ~/.hermes/hermes-agent/venv/bin/python3 tools/test_provider_usage.py

Tests normalization, percent clamping and NaN/Inf/bool safety, raw/secret/email/URL stripping,
TTL cache and refresh bypass, profile scoping, timeout/error fail-open, multi-account credential
pool breakdown, and the FastAPI GET /provider-usage route via TestClient when fastapi is available.
"""
from __future__ import annotations

import contextlib
import importlib.util
import json
import math
import os
import sys
import tempfile
import threading
import time
import types
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
MOD_PATH = HERE.parent / "hermes-plugin" / "hermes-mobile" / "provider_usage.py"
API_PATH = HERE.parent / "hermes-plugin" / "hermes-mobile" / "dashboard" / "plugin_api.py"

fails = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global fails
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f"  ({detail})" if detail and not cond else ""))
    if not cond:
        fails += 1


def load_mod():
    spec = importlib.util.spec_from_file_location("hm_provider_usage_test", MOD_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@dataclass(frozen=True)
class FakeWindow:
    label: str
    used_percent: Optional[float] = None
    reset_at: Any = None
    detail: Optional[str] = None


@dataclass(frozen=True)
class FakeSnapshot:
    provider: str
    source: str
    fetched_at: datetime
    title: str = "Account limits"
    plan: Optional[str] = None
    windows: tuple = ()
    details: tuple = ()
    unavailable_reason: Optional[str] = None
    raw: Optional[dict] = None


def install_fake_hermes():
    """Install lightweight fake Hermes modules into sys.modules for deterministic tests."""
    state: dict[str, Any] = {
        "pools": {},
        "snapshots": {},
        "anthropic_oauth_calls": [],
        "nous_account": None,
        "plugin_profiles": [],
        "scoped_profiles": [],
        "active_home": None,
        "fetch_calls": [],
        "slow_provider": None,
        "fail_provider": None,
    }

    agent_mod = types.ModuleType("agent")
    au_mod = types.ModuleType("agent.account_usage")
    au_mod.AccountUsageWindow = FakeWindow
    au_mod.AccountUsageSnapshot = FakeSnapshot
    au_mod._is_num = lambda v: isinstance(v, (int, float))

    def fake_fetch_account_usage(provider, *, base_url=None, api_key=None):
        state["fetch_calls"].append((provider, base_url, bool(api_key), state["active_home"]))
        if provider == state["slow_provider"]:
            # Simulate a hung upstream socket to verify OVERALL_TIMEOUT_S bounds execution.
            threading.Event().wait(2.5)
        if provider == state["fail_provider"]:
            raise RuntimeError("boom: sk-secret-should-not-leak")
        fn = state["snapshots"].get(provider)
        if callable(fn):
            return fn(base_url=base_url, api_key=api_key, home=state["active_home"])
        return fn

    au_mod.fetch_account_usage = fake_fetch_account_usage

    def fake_get_json(url, headers, *, timeout):
        tok = (headers.get("Authorization") or "").replace("Bearer ", "")
        state["anthropic_oauth_calls"].append((url, bool(tok)))
        if tok == "sk-ant-oat-acct-1":
            return {
                "five_hour": {"utilization": 0.42, "resets_at": "2026-12-06T22:00:00Z"},
                "seven_day": {"utilization": 0.61, "resets_at": "2026-12-10T00:00:00Z"},
                "extra_usage": {"is_enabled": True, "used_credits": 3.5, "monthly_limit": 20.0, "currency": "USD"},
            }
        if tok == "sk-ant-oat-acct-2":
            return {
                "five_hour": {"utilization": 0.88, "resets_at": "2026-12-06T23:00:00Z"},
            }
        raise RuntimeError("unexpected token")

    au_mod._get_json = fake_get_json

    def fake_usage_windows(source, mapping, used_key, reset_key, *, fraction=False):
        out = []
        for k, label in mapping:
            w = source.get(k) or {}
            u = w.get(used_key)
            if u is None:
                continue
            val = float(u)
            if fraction and val <= 1:
                val *= 100
            out.append(FakeWindow(label=label, used_percent=val, reset_at=w.get(reset_key)))
        return out

    au_mod._usage_windows = fake_usage_windows
    au_mod._nous_logged_in = lambda: bool(state["nous_account"] and getattr(state["nous_account"], "logged_in", False))
    au_mod._fetch_portal_account = lambda timeout: state["nous_account"]

    def fake_build_nous(acct):
        if acct is None or not getattr(acct, "logged_in", False):
            return None
        return FakeSnapshot(
            provider="nous",
            source="portal-account",
            fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
            title="Nous credits",
            plan="Pro",
            windows=(FakeWindow(label="Subscription", used_percent=35.0, detail="$65.00 of $100.00 left"),),
            details=(
                "Subscription credits: $65.00",
                "Top-up credits: $10.00",
                "Top up: https://portal.nousresearch.com/billing?token=secret123",
                "(or run /topup)",
            ),
            raw={"email": "owner@example.com", "secret_token": "tok_secret"},
        )

    au_mod.build_nous_credits_snapshot = fake_build_nous

    ac_mod = types.ModuleType("agent.anthropic_credentials")
    ac_mod._is_oauth_token = lambda key: bool(key) and not key.startswith("sk-ant-api") and key.startswith(("sk-ant-", "eyJ", "cc-"))
    ac_mod.resolve_anthropic_token = lambda: ""

    cp_mod = types.ModuleType("agent.credential_pool")

    class FakePool:
        def __init__(self, entries):
            self._entries = entries

        def entries(self):
            return list(self._entries)

    cp_mod.load_pool = lambda provider: FakePool(state["pools"].get((state["active_home"], provider), state["pools"].get(provider, [])))

    ss_mod = types.ModuleType("agent.secret_scope")
    ss_mod.get_secret_str = lambda name, default="": default

    agent_mod.account_usage = au_mod
    agent_mod.anthropic_credentials = ac_mod
    agent_mod.credential_pool = cp_mod
    agent_mod.secret_scope = ss_mod

    hc_mod = types.ModuleType("hermes_cli")
    auth_mod = types.ModuleType("hermes_cli.auth")
    auth_mod._read_codex_tokens = lambda: {}

    wsp_mod = types.ModuleType("hermes_cli.web_server_profiles")

    @contextlib.contextmanager
    def fake_config_profile_scope(profile):
        prev = state["active_home"]
        state["scoped_profiles"].append(profile)
        state["active_home"] = profile or "default"
        try:
            yield
        finally:
            state["active_home"] = prev

    wsp_mod._config_profile_scope = fake_config_profile_scope
    hc_mod.auth = auth_mod
    hc_mod.web_server_profiles = wsp_mod

    prov_mod = types.ModuleType("providers")
    prov_base = types.ModuleType("providers.base")

    class ProviderProfile:
        def fetch_account_usage(self, *, base_url=None, api_key=None):
            return None

    prov_base.ProviderProfile = ProviderProfile
    prov_mod.base = prov_base
    prov_mod.list_provider_profiles = lambda: list(state["plugin_profiles"])
    prov_mod.get_provider_profile = lambda slug: next((p for p in state["plugin_profiles"] if p.id == slug), None)

    sys.modules["agent"] = agent_mod
    sys.modules["agent.account_usage"] = au_mod
    sys.modules["agent.anthropic_credentials"] = ac_mod
    sys.modules["agent.credential_pool"] = cp_mod
    sys.modules["agent.secret_scope"] = ss_mod
    sys.modules["hermes_cli"] = hc_mod
    sys.modules["hermes_cli.auth"] = auth_mod
    sys.modules["hermes_cli.web_server_profiles"] = wsp_mod
    sys.modules["providers"] = prov_mod
    sys.modules["providers.base"] = prov_base

    return state, ProviderProfile


print("provider_usage unit tests")
state, ProviderProfile = install_fake_hermes()
m = load_mod()

# 1. Normalization, percent clamping, NaN/Inf/bool handling, raw & secret stripping
raw_snap = FakeSnapshot(
    provider="openai-codex",
    source="usage_api",
    fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
    plan="Plus",
    windows=(
        FakeWindow(label="5h session", used_percent=-12.5, reset_at=datetime(2026, 12, 6, 22, 0, tzinfo=timezone.utc)),
        FakeWindow(label="7-day weekly", used_percent=142.87, reset_at="2026-12-13T00:00:00+00:00"),
        FakeWindow(label="NaN window", used_percent=float("nan")),
        FakeWindow(label="Inf window", used_percent=float("inf")),
        FakeWindow(label="Bool window", used_percent=True),  # type: ignore[arg-type]
        FakeWindow(label="Decimal window", used_percent=42.36, detail="Note sk-live-secret123456 and user@example.com https://evil.example/tok"),
    ),
    details=(
        "Credits balance: $12.50",
        "Top up: https://portal.example.com/secret",
        "(or run /topup)",
        "Bearer supersecretTOKEN999 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig",
    ),
    raw={"access_token": "RAW_SHOULD_NEVER_APPEAR", "email": "raw@example.com"},
)
norm = m.normalize_snapshot("openai-codex", raw_snap)
dumped = json.dumps(norm)
check("normalize: raw payload never serialized", "RAW_SHOULD_NEVER_APPEAR" not in dumped and "raw" not in norm)
check("normalize: secrets, emails, URLs, top-up lines stripped",
      "sk-live-secret" not in dumped and "user@example.com" not in dumped and "evil.example" not in dumped
      and "portal.example.com" not in dumped and "supersecretTOKEN999" not in dumped and "eyJhbGciOi" not in dumped
      and "/topup" not in dumped)
win_by_label = {w["label"]: w for w in norm["windows"]}
check("clamp: negative clamped to 0.0", win_by_label["5h session"]["used_percent"] == 0.0)
check("clamp: >100 clamped to 100.0", win_by_label["7-day weekly"]["used_percent"] == 100.0)
check("clamp: NaN becomes None", win_by_label["NaN window"]["used_percent"] is None)
check("clamp: Inf becomes None", win_by_label["Inf window"]["used_percent"] is None)
check("clamp: bool becomes None", win_by_label["Bool window"]["used_percent"] is None)
check("clamp: finite rounded to 1 decimal", win_by_label["Decimal window"]["used_percent"] == 42.4)
check("iso: datetime normalized to UTC Z", win_by_label["5h session"]["reset_at"] == "2026-12-06T22:00:00Z")
check("iso: offset string normalized to UTC Z", win_by_label["7-day weekly"]["reset_at"] == "2026-12-13T00:00:00Z")
check("available: true when windows exist", norm["available"] is True and norm["plan"] == "Plus" and norm["label"] == "ChatGPT")

# 2. TTL cache + refresh bypass + profile isolation + bounded cache size
m.clear_cache()
state["snapshots"]["openai-codex"] = lambda **kw: FakeSnapshot(
    provider="openai-codex",
    source="usage_api",
    fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
    plan=f"Plan-{kw.get('home')}",
    windows=(FakeWindow(label="5h session", used_percent=25.0),),
)
state["fetch_calls"].clear()
r1 = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="openai-codex", refresh=False)
r2 = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="openai-codex", refresh=False)
r3 = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="openai-codex", refresh=True)
r_work = m.fetch_provider_usage(home=Path("/tmp/home-work"), profile="work", provider="openai-codex", refresh=False)

check("cache: first fetch is live (cached=False)", r1["cached"] is False and len(r1["providers"]) == 1)
check("cache: second fetch hits cache (cached=True, no new fetch)", r2["cached"] is True and r2["providers"][0]["plan"] == "Plan-default")
check("cache: refresh=True bypasses cache", r3["cached"] is False)
check("profile scoping: separate profile uses its own scope and cache key",
      r_work["cached"] is False and r_work["providers"][0]["plan"] == "Plan-work" and len(state["fetch_calls"]) == 3,
      f"calls={len(state['fetch_calls'])}")

# Bounded cache entries
m.clear_cache()
for i in range(m.MAX_CACHE_ENTRIES + 8):
    m.fetch_provider_usage(home=Path(f"/tmp/p-{i}"), profile="default", provider="openai-codex", refresh=False)
check("cache: bounded to MAX_CACHE_ENTRIES", len(m._cache) <= m.MAX_CACHE_ENTRIES, str(len(m._cache)))

# Invalid provider slug rejected cleanly
bad = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="../etc/passwd", refresh=True)
check("invalid provider slug returns empty providers", bad["providers"] == [])

# 3. Nous credits snapshot + plugin provider discovery
m.clear_cache()
state["nous_account"] = types.SimpleNamespace(logged_in=True)

class CustomPluginProvider(ProviderProfile):
    id = "acme-llm"
    display_name = "Acme LLM"

    def fetch_account_usage(self, *, base_url=None, api_key=None):
        return FakeSnapshot(
            provider="acme-llm",
            source="plugin",
            fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
            windows=(FakeWindow(label="Monthly", used_percent=55.0),),
        )

state["plugin_profiles"] = [CustomPluginProvider()]
state["snapshots"]["acme-llm"] = lambda **kw: CustomPluginProvider().fetch_account_usage()
r_all = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", refresh=True)
by_id = {p["provider"]: p for p in r_all["providers"]}
check("nous: fetched via build_nous_credits_snapshot with top-up URL stripped",
      "nous" in by_id and by_id["nous"]["available"] is True
      and by_id["nous"]["windows"][0]["used_percent"] == 35.0
      and "portal.nousresearch.com" not in json.dumps(by_id["nous"]),
      f"present={'nous' in by_id}")
check("plugin provider: discovered and normalized",
      "acme-llm" in by_id and by_id["acme-llm"]["label"] == "Acme LLM" and by_id["acme-llm"]["windows"][0]["used_percent"] == 55.0)
state["nous_account"] = None
state["plugin_profiles"] = []

# 4. Multi-account credential pool breakdown (Anthropic OAuth + API key + dead entry, email label sanitized)
m.clear_cache()
state["anthropic_oauth_calls"].clear()
state["pools"]["anthropic"] = [
    types.SimpleNamespace(id="a1", label="alice@example.com", auth_type="oauth", last_status="ok", request_count=14, runtime_api_key="sk-ant-oat-acct-1", runtime_base_url=None),
    types.SimpleNamespace(id="a2", label="Work Claude", auth_type="oauth", last_status="exhausted", request_count=40, runtime_api_key="sk-ant-oat-acct-2", runtime_base_url=None),
    types.SimpleNamespace(id="a3", label="Console key", auth_type="api_key", last_status="ok", request_count=3, runtime_api_key="sk-ant-api03-secret", runtime_base_url=None),
    types.SimpleNamespace(id="a4", label="Revoked", auth_type="oauth", last_status="dead", request_count=1, runtime_api_key="sk-ant-oat-dead", runtime_base_url=None),
]
r_anth = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="anthropic", refresh=True)
anth = r_anth["providers"][0] if r_anth["providers"] else {}
anth_json = json.dumps(anth)
check("pool anthropic: returns 4 per-account entries without leaking emails or tokens",
      len(anth.get("accounts", [])) == 4 and "alice@example.com" not in anth_json and "sk-ant-" not in anth_json,
      f"accounts={len(anth.get('accounts', []))}")
check("pool anthropic: email label sanitized to Account 1", anth["accounts"][0]["label"] == "Account 1")
check("pool anthropic: per-entry OAuth usage fetched for each live OAuth token",
      anth["accounts"][0]["windows"][0]["used_percent"] == 42.0
      and anth["accounts"][1]["windows"][0]["used_percent"] == 88.0
      and anth["accounts"][1]["status"] == "exhausted"
      and anth["accounts"][1]["request_count"] == 40)
check("pool anthropic: API key entry cleanly marked unavailable without HTTP call",
      anth["accounts"][2]["available"] is False and "OAuth" in (anth["accounts"][2]["unavailable_reason"] or ""))
check("pool anthropic: dead entry skipped without HTTP call",
      anth["accounts"][3]["status"] == "dead" and anth["accounts"][3]["available"] is False
      and len(state["anthropic_oauth_calls"]) == 2, f"oauth_calls={len(state['anthropic_oauth_calls'])}")

# Cap max accounts per provider at MAX_ACCOUNTS_PER_PROVIDER (8)
m.clear_cache()
state["pools"]["openrouter"] = [
    types.SimpleNamespace(id=f"or-{i}", label=f"Key #{i}", auth_type="api_key", last_status="ok", request_count=i, runtime_api_key=f"sk-or-v1-{i}", runtime_base_url="https://openrouter.ai/api/v1")
    for i in range(1, 13)
]
state["snapshots"]["openrouter"] = lambda **kw: FakeSnapshot(
    provider="openrouter",
    source="credits_api",
    fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
    windows=(FakeWindow(label="API key quota", used_percent=10.0),),
)
r_or = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="openrouter", refresh=True)
check("pool cap: at most MAX_ACCOUNTS_PER_PROVIDER fetched",
      len(r_or["providers"][0].get("accounts", [])) == m.MAX_ACCOUNTS_PER_PROVIDER)
state["pools"].clear()

# 5. Fail-open on error & bounded wall-clock timeout
m.clear_cache()
state["fail_provider"] = "openrouter"
r_err = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", provider="openrouter", refresh=True)
check("fail-open: raising provider returns empty list without leaking error secret",
      r_err["providers"] == [] and "sk-secret" not in json.dumps(r_err))
state["fail_provider"] = None

m.clear_cache()
old_timeout = m.OVERALL_TIMEOUT_S
m.OVERALL_TIMEOUT_S = 0.25
state["slow_provider"] = "openai-codex"
state["snapshots"]["openrouter"] = lambda **kw: FakeSnapshot(
    provider="openrouter",
    source="credits_api",
    fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
    windows=(FakeWindow(label="API key quota", used_percent=50.0),),
)
state["pools"]["openai-codex"] = [types.SimpleNamespace(id="c1", label="Main", auth_type="oauth", last_status="ok", request_count=1, runtime_api_key="tok", runtime_base_url=None)]
state["pools"]["openrouter"] = [types.SimpleNamespace(id="o1", label="Main", auth_type="api_key", last_status="ok", request_count=1, runtime_api_key="tok", runtime_base_url=None)]
t0 = time.monotonic()
r_to = m.fetch_provider_usage(home=Path("/tmp/home-default"), profile="default", refresh=True)
elapsed = time.monotonic() - t0
m.OVERALL_TIMEOUT_S = old_timeout
state["slow_provider"] = None
state["pools"].clear()
check("timeout: hung provider bounded by OVERALL_TIMEOUT_S while fast sibling succeeds",
      elapsed < 1.2 and [p["provider"] for p in r_to["providers"]] == ["openrouter"],
      f"elapsed={elapsed:.2f}s providers={[p['provider'] for p in r_to['providers']]}")

# 5b. DeepSeek & Moonshot/Kimi balance coverage, multi-key pool, HTTPS guard, and zero-HTTP unconfigured battery guard
http_calls: list[tuple[str, bool, float]] = []
http_responses: dict[tuple[str, str], dict[str, Any]] = {}


def fake_balance_http(url: str, headers: dict[str, str], *, timeout: float):
    auth = headers.get("Authorization", "")
    has_bearer = auth.startswith("Bearer ") and len(auth) > 7
    token = auth[7:] if has_bearer else ""
    http_calls.append((url, has_bearer, timeout))
    return http_responses.get((url, token))


orig_http_get_json = m._http_get_json
m._http_get_json = fake_balance_http
secrets_map: dict[str, str] = {}
sys.modules["agent.secret_scope"].get_secret_str = lambda name, default="": secrets_map.get(name, default)

# Unconfigured DeepSeek and Kimi make zero HTTP calls (both filtered and full discovery)
m.clear_cache()
http_calls.clear()
state["fetch_calls"].clear()
r_ds_none = m.fetch_provider_usage(home=Path("/tmp/home-empty"), profile="default", provider="deepseek", refresh=True)
r_km_none = m.fetch_provider_usage(home=Path("/tmp/home-empty"), profile="default", provider="kimi-coding", refresh=True)
r_kmcn_none = m.fetch_provider_usage(home=Path("/tmp/home-empty"), profile="default", provider="kimi-coding-cn", refresh=True)
r_all_none = m.fetch_provider_usage(home=Path("/tmp/home-empty"), profile="default", refresh=True)
check(
    "battery guard: unconfigured DeepSeek and Kimi make zero HTTP calls",
    len(http_calls) == 0
    and r_ds_none["providers"] == []
    and r_km_none["providers"] == []
    and r_kmcn_none["providers"] == []
    and r_all_none["providers"] == [],
    f"http_calls={len(http_calls)}",
)

# DeepSeek positive balance + topped-up/granted breakdown + custom /v1 base URL stripping
m.clear_cache()
http_calls.clear()
ds_key = "ds-demo-key-alpha"
secrets_map["DEEPSEEK_API_KEY"] = ds_key
secrets_map["DEEPSEEK_BASE_URL"] = "https://api.deepseek.com/v1"
http_responses[("https://api.deepseek.com/user/balance", ds_key)] = {
    "is_available": True,
    "balance_infos": [
        {
            "currency": "USD",
            "total_balance": "12.50",
            "granted_balance": "2.50",
            "topped_up_balance": "10.00",
        }
    ],
}
r_ds = m.fetch_provider_usage(home=Path("/tmp/home-ds"), profile="default", provider="deepseek", refresh=True)
ds_entry = r_ds["providers"][0] if r_ds["providers"] else {}
check(
    "deepseek: positive balance formats USD + topped up/granted breakdown and strips /v1",
    ds_entry.get("provider") == "deepseek"
    and ds_entry.get("label") == "DeepSeek"
    and ds_entry.get("available") is True
    and ds_entry.get("windows") == []
    and ds_entry.get("details") == ["Balance: $12.50 USD ($10.00 topped up, $2.50 granted)"]
    and len(http_calls) == 1
    and http_calls[0][0] == "https://api.deepseek.com/user/balance"
    and http_calls[0][1] is True
    and "?" not in http_calls[0][0]
    and http_calls[0][2] <= m.BALANCE_FETCH_TIMEOUT_S,
)

# DeepSeek rejects insecure remote HTTP custom base URL (allows loopback HTTP)
m.clear_cache()
http_calls.clear()
secrets_map["DEEPSEEK_BASE_URL"] = "http://remote.example.com/v1"
r_ds_http = m.fetch_provider_usage(home=Path("/tmp/home-ds"), profile="default", provider="deepseek", refresh=True)
check(
    "deepseek: insecure remote HTTP base URL rejected with zero network calls",
    len(http_calls) == 0 and r_ds_http["providers"] == [],
    f"http_calls={len(http_calls)}",
)
secrets_map.pop("DEEPSEEK_BASE_URL", None)

# DeepSeek exhausted balance emits critical 100% window
m.clear_cache()
http_calls.clear()
http_responses[("https://api.deepseek.com/user/balance", ds_key)] = {
    "is_available": False,
    "balance_infos": [
        {
            "currency": "USD",
            "total_balance": "0.00",
            "granted_balance": "0.00",
            "topped_up_balance": "0.00",
        }
    ],
}
r_ds_ex = m.fetch_provider_usage(home=Path("/tmp/home-ds"), profile="default", provider="deepseek", refresh=True)
ds_ex = r_ds_ex["providers"][0] if r_ds_ex["providers"] else {}
check(
    "deepseek: exhausted balance emits 100% Account balance window",
    ds_ex.get("available") is True
    and len(ds_ex.get("windows", [])) == 1
    and ds_ex["windows"][0]["label"] == "Account balance"
    and ds_ex["windows"][0]["used_percent"] == 100.0
    and ds_ex["windows"][0]["detail"] == "Balance exhausted",
)

# DeepSeek multi-account pool skips dead entry and strips secrets
m.clear_cache()
http_calls.clear()
secrets_map.pop("DEEPSEEK_API_KEY", None)
ds_k1 = "sk-deepseek-pool-one-0001"
ds_k2 = "sk-deepseek-pool-two-0002"
ds_k3 = "sk-deepseek-pool-dead-0003"
http_responses[("https://api.deepseek.com/user/balance", ds_k1)] = {
    "is_available": True,
    "balance_infos": [{"currency": "USD", "total_balance": "18.00", "granted_balance": "0.00", "topped_up_balance": "18.00"}],
}
http_responses[("https://api.deepseek.com/user/balance", ds_k2)] = {
    "is_available": False,
    "balance_infos": [{"currency": "USD", "total_balance": "0.00"}],
}
state["pools"]["deepseek"] = [
    types.SimpleNamespace(id="ds-1", label="Primary", auth_type="api_key", last_status="ok", request_count=5, runtime_api_key=ds_k1, runtime_base_url=None),
    types.SimpleNamespace(id="ds-2", label="owner@example.com", auth_type="api_key", last_status="exhausted", request_count=9, runtime_api_key=ds_k2, runtime_base_url=None),
    types.SimpleNamespace(id="ds-3", label="Old key", auth_type="api_key", last_status="dead", request_count=1, runtime_api_key=ds_k3, runtime_base_url=None),
]
r_ds_pool = m.fetch_provider_usage(home=Path("/tmp/home-ds"), profile="default", provider="deepseek", refresh=True)
ds_pool = r_ds_pool["providers"][0] if r_ds_pool["providers"] else {}
ds_pool_dump = json.dumps(ds_pool)
check(
    "deepseek pool: 3 accounts returned, dead skipped (2 HTTP calls), secrets and emails stripped",
    len(ds_pool.get("accounts", [])) == 3
    and len(http_calls) == 2
    and ds_pool["accounts"][0]["details"] == ["Balance: $18.00 USD"]
    and ds_pool["accounts"][1]["label"] == "Key 2"
    and ds_pool["accounts"][1]["windows"][0]["used_percent"] == 100.0
    and ds_pool["accounts"][2]["status"] == "dead"
    and ds_pool["accounts"][2]["available"] is False
    and ds_k1 not in ds_pool_dump
    and ds_k2 not in ds_pool_dump
    and ds_k3 not in ds_pool_dump
    and "owner@example.com" not in ds_pool_dump,
    f"accounts={len(ds_pool.get('accounts', []))} calls={len(http_calls)}",
)
state["pools"].pop("deepseek", None)

# Moonshot / Kimi global (kimi-coding) + CN (kimi-coding-cn): positive, cash/voucher breakdown, and exhausted
m.clear_cache()
http_calls.clear()
kimi_key = "kimi-demo-global-key"
kimi_cn_key = "kimi-demo-cn-key"
secrets_map["MOONSHOT_API_KEY"] = kimi_key
secrets_map["KIMI_CN_API_KEY"] = kimi_cn_key
http_responses[("https://api.moonshot.ai/v1/users/me/balance", kimi_key)] = {
    "code": 0,
    "status": True,
    "data": {"available_balance": 45.2, "cash_balance": 35.2, "voucher_balance": 10.0},
}
http_responses[("https://api.moonshot.cn/v1/users/me/balance", kimi_cn_key)] = {
    "code": 0,
    "status": True,
    "data": {"available_balance": 88.5, "cash_balance": 88.5, "voucher_balance": 0.0},
}
r_kimi_all = m.fetch_provider_usage(home=Path("/tmp/home-kimi"), profile="default", refresh=True)
kimi_by_id = {p["provider"]: p for p in r_kimi_all["providers"]}
check(
    "kimi-coding global: parses balance with cash/voucher breakdown via MOONSHOT_API_KEY",
    "kimi-coding" in kimi_by_id
    and kimi_by_id["kimi-coding"]["available"] is True
    and kimi_by_id["kimi-coding"]["details"] == ["Balance: $45.20 ($35.20 cash, $10.00 voucher)"],
)
check(
    "kimi-coding-cn: parses CNY balance with yen symbol",
    "kimi-coding-cn" in kimi_by_id
    and kimi_by_id["kimi-coding-cn"]["available"] is True
    and kimi_by_id["kimi-coding-cn"]["details"] == ["Balance: \u00a588.50"],
)
check(
    "discovery: only the 2 configured providers dispatched (unconfigured built-ins skipped)",
    set(kimi_by_id.keys()) == {"kimi-coding", "kimi-coding-cn"} and len(http_calls) == 2,
    f"providers={sorted(kimi_by_id.keys())} calls={len(http_calls)}",
)

# Kimi exhausted emits 100% Account balance window
m.clear_cache()
http_calls.clear()
http_responses[("https://api.moonshot.ai/v1/users/me/balance", kimi_key)] = {
    "code": 0,
    "status": True,
    "data": {"available_balance": 0.0, "cash_balance": 0.0, "voucher_balance": 0.0},
}
r_kimi_ex = m.fetch_provider_usage(home=Path("/tmp/home-kimi"), profile="default", provider="kimi-coding", refresh=True)
km_ex = r_kimi_ex["providers"][0] if r_kimi_ex["providers"] else {}
check(
    "kimi-coding: exhausted balance emits 100% Account balance window",
    km_ex.get("available") is True
    and len(km_ex.get("windows", [])) == 1
    and km_ex["windows"][0]["label"] == "Account balance"
    and km_ex["windows"][0]["used_percent"] == 100.0
    and km_ex["windows"][0]["detail"] == "Balance exhausted",
)

# Kimi multi-key credential pool + HTTPS guard + .env file lookup
m.clear_cache()
http_calls.clear()
secrets_map.clear()
km_k1 = "kimi-pool-live-1"
km_k2 = "kimi-pool-dead-2"
http_responses[("https://api.moonshot.ai/v1/users/me/balance", km_k1)] = {
    "code": 0,
    "status": True,
    "data": {"available_balance": 19.75, "cash_balance": 19.75, "voucher_balance": 0.0},
}
state["pools"]["kimi-coding"] = [
    types.SimpleNamespace(id="km-1", label="Team", auth_type="api_key", last_status="ok", request_count=2, runtime_api_key=km_k1, runtime_base_url=None),
    types.SimpleNamespace(id="km-2", label="Revoked", auth_type="api_key", last_status="dead", request_count=1, runtime_api_key=km_k2, runtime_base_url=None),
]
r_km_pool = m.fetch_provider_usage(home=Path("/tmp/home-kimi"), profile="default", provider="kimi-coding", refresh=True)
km_pool = r_km_pool["providers"][0] if r_km_pool["providers"] else {}
check(
    "kimi-coding pool: live key fetched and dead key skipped (1 HTTP call)",
    len(km_pool.get("accounts", [])) == 2
    and len(http_calls) == 1
    and km_pool["accounts"][0]["details"] == ["Balance: $19.75"]
    and km_pool["accounts"][1]["status"] == "dead"
    and km_pool["accounts"][1]["available"] is False,
    f"calls={len(http_calls)}",
)
state["pools"].pop("kimi-coding", None)

check(
    "safe URL: loopback HTTP allowed, remote HTTP rejected, query rejected",
    m._safe_balance_url("http://127.0.0.1:8080/v1", "https://api.deepseek.com", "/user/balance", strip_v1=True)
    == "http://127.0.0.1:8080/user/balance"
    and m._safe_balance_url("http://api.moonshot.ai/v1", "https://api.moonshot.ai/v1", "/users/me/balance") is None
    and m._safe_balance_url("https://api.deepseek.com?api_key=leak", "https://api.deepseek.com", "/user/balance") is None,
)

with tempfile.TemporaryDirectory() as env_tmp:
    env_home = Path(env_tmp)
    (env_home / ".env").write_text('DEEPSEEK_API_KEY="ds-from-dotenv"\n', encoding="utf-8")
    check("dotenv check: detects configured DeepSeek key locally", m._is_provider_configured("deepseek", env_home) is True)
    check("dotenv check: unconfigured Kimi remains False", m._is_provider_configured("kimi-coding", env_home) is False)

secrets_map.clear()
m._http_get_json = orig_http_get_json
sys.modules["agent.secret_scope"].get_secret_str = lambda name, default="": default

# 6. FastAPI route GET /api/plugins/hermes-mobile/provider-usage via TestClient
try:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
except Exception:
    print("  [SKIP] REST route TestClient (no fastapi/httpx)")
else:
    print("plugin_api GET /provider-usage route")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "profiles" / "work").mkdir(parents=True)
        hconst = types.ModuleType("hermes_constants")
        hconst.get_hermes_home = lambda: str(root)
        sys.modules["hermes_constants"] = hconst
        sys.modules["hm_provider_usage"] = m

        m.clear_cache()
        state["snapshots"]["openai-codex"] = lambda **kw: FakeSnapshot(
            provider="openai-codex",
            source="usage_api",
            fetched_at=datetime(2026, 12, 6, 19, 0, tzinfo=timezone.utc),
            plan="Plus",
            windows=(FakeWindow(label="5h session", used_percent=33.0),),
        )

        spec = importlib.util.spec_from_file_location("hm_plugin_api_usage_test", API_PATH)
        api_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(api_mod)

        app = FastAPI()
        app.include_router(api_mod.router, prefix="/api/plugins/hermes-mobile")
        client = TestClient(app)

        res1 = client.get("/api/plugins/hermes-mobile/provider-usage?profile=default&provider=openai-codex")
        body1 = res1.json()
        check("REST GET: 200 with normalized provider",
              res1.status_code == 200 and body1.get("cached") is False and len(body1.get("providers", [])) == 1
              and body1["providers"][0]["windows"][0]["used_percent"] == 33.0, f"status={res1.status_code}")

        res2 = client.get("/api/plugins/hermes-mobile/provider-usage?profile=default&provider=openai-codex")
        check("REST GET: second call hits cache", res2.status_code == 200 and res2.json().get("cached") is True)

        res3 = client.get("/api/plugins/hermes-mobile/provider-usage?profile=default&provider=openai-codex&refresh=1")
        check("REST GET: refresh=1 bypasses cache", res3.status_code == 200 and res3.json().get("cached") is False)

        res_work = client.get("/api/plugins/hermes-mobile/provider-usage?profile=work&provider=openai-codex")
        check("REST GET: existing named profile succeeds", res_work.status_code == 200 and res_work.json().get("cached") is False)

        res_bad = client.get("/api/plugins/hermes-mobile/provider-usage?profile=../bad")
        check("REST GET: bad profile name returns 400", res_bad.status_code == 400, str(res_bad.status_code))

        res_404 = client.get("/api/plugins/hermes-mobile/provider-usage?profile=missing")
        check("REST GET: missing profile returns 404", res_404.status_code == 404, str(res_404.status_code))

print(f"\n{'ALL PASSED' if fails == 0 else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
