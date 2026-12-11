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
