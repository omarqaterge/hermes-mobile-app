"""The plugin in every Hermes profile (dashboard/plugin_api.py link_profiles, phone/install.sh does the same in shell).

Each profile loads plugins from its own plugins/ folder. A user whose `hermes profile use <name>` made another profile
the active one got "No plugin named 'hermes-mobile'" from the installer and a red plugin row in Setup check (GitHub
issue #5); profiles made from the Bots page had no status chip or approvals.
Run: python3 tools/test_profile_link.py (needs fastapi, like the other REST tests; skipped without it).
"""
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.join(HERE, "..", "hermes-plugin", "hermes-mobile")
fails = 0


def check(name, cond, detail=""):
    global fails
    print(("  [PASS] " if cond else "  [FAIL] ") + name + (f" ({detail})" if detail and not cond else ""))
    if not cond:
        fails += 1


try:
    import fastapi  # noqa: F401
except ImportError:
    print("  [SKIP] fastapi not installed (CI installs it)")
    sys.exit(0)

os.environ["HOME"] = tempfile.mkdtemp()
os.environ.pop("HERMES_HOME", None)
spec = importlib.util.spec_from_file_location("plugin_api_pl", os.path.join(PLUGIN, "dashboard", "plugin_api.py"))
api = importlib.util.module_from_spec(spec)
sys.modules["plugin_api_pl"] = api
spec.loader.exec_module(api)

root = Path(tempfile.mkdtemp())
target = root / "plugins" / "hermes-mobile"
target.mkdir(parents=True)
(target / "plugin.yaml").write_text("name: hermes-mobile\n")
for name in ("work", "cloned", "linked", "dangling"):
    (root / "profiles" / name).mkdir(parents=True)
(root / "profiles" / "cloned" / "plugins" / "hermes-mobile").mkdir(parents=True)  # an old copy (clone-all)
(root / "profiles" / "cloned" / "plugins" / "other").mkdir()
(root / "profiles" / "linked" / "plugins").mkdir()
(root / "profiles" / "linked" / "plugins" / "hermes-mobile").symlink_to(target)
(root / "profiles" / "dangling" / "plugins").mkdir()
(root / "profiles" / "dangling" / "plugins" / "hermes-mobile").symlink_to(root / "gone")
(root / "profiles" / "notes.txt").write_text("not a profile")

changed = api.link_profiles(root)
check("profiles without the plugin, with an old copy or a broken link are changed",
      sorted(changed) == ["cloned", "dangling", "work"], str(changed))
for name in ("work", "cloned", "linked", "dangling"):
    link = root / "profiles" / name / "plugins" / "hermes-mobile"
    check(f"{name}: plugin is a link to the main copy", link.is_symlink() and link.resolve() == target.resolve())
check("another plugin in a profile is left alone", (root / "profiles" / "cloned" / "plugins" / "other").is_dir())
check("the main copy is untouched", (target / "plugin.yaml").read_text() == "name: hermes-mobile\n")
check("a second run changes nothing", api.link_profiles(root) == [])

empty = Path(tempfile.mkdtemp())
(empty / "profiles" / "a").mkdir(parents=True)
check("no main copy: nothing is linked", api.link_profiles(empty) == [] and not (empty / "profiles" / "a" / "plugins").exists())
check("no profiles folder: no error", api.link_profiles(Path(tempfile.mkdtemp())) == [])

# GET /plugin-info: the version the app's plugin update (phone/plugin-update.sh) compares with its own copy.
check("plugin-info without BUILD_STAMP is stamp 0", api.plugin_info(target) == {"stamp": 0, "hash": "", "source": ""})
(target / "BUILD_STAMP").write_text("1793648698 " + "ab" * 32 + " apk\n")
check("plugin-info reads BUILD_STAMP", api.plugin_info(target) == {"stamp": 1793648698, "hash": "ab" * 32, "source": "apk"})
(target / "BUILD_STAMP").write_text("garbage\n")
check("a broken BUILD_STAMP is stamp 0", api.plugin_info(target)["stamp"] == 0)
from fastapi import FastAPI
from fastapi.testclient import TestClient
app = FastAPI()
app.include_router(api.router, prefix="/api/plugins/hermes-mobile")
r = TestClient(app).get("/api/plugins/hermes-mobile/plugin-info")
check("GET /plugin-info answers", r.status_code == 200 and "stamp" in r.json(), r.text)

# _home(profile): only names Hermes allows for a profile (hermes_constants.PROFILE_ID_RE) reach the file system.
import types
sys.modules["hermes_constants"] = types.SimpleNamespace(get_hermes_home=lambda: str(root))
from fastapi import HTTPException


def home_status(name):
    try:
        return api._home(name)
    except HTTPException as e:
        return e.status_code


check("a profile's home is under profiles/", home_status("work") == root / "profiles" / "work", str(home_status("work")))
check("the default profile is the main home", home_status("default") == root and home_status(None) == root)
check("an unknown profile is 404", home_status("nobody") == 404)
for bad in ("..", "../work", "work/..", ".hidden", "Work", "a b", "a\\b", "x" * 65, "work\x00"):
    check(f"profile name {bad!r} is refused", home_status(bad) == 400, str(home_status(bad)))

# ── Shared providers, subscriptions, keys and custom endpoints across all profiles ──
import json
import shutil

sp = api._shared_providers_mod()
sroot = Path(tempfile.mkdtemp())
(sroot / "plugins" / "hermes-mobile").mkdir(parents=True)
(sroot / "plugins" / "hermes-mobile" / "plugin.yaml").write_text("name: hermes-mobile\n")

# Default profile has OpenAI key, Claude subscription, Codex OAuth, custom endpoint "mistral", and a messaging token.
(sroot / "config.yaml").write_text(json.dumps({
    "model": {"provider": "openai-codex", "default": "gpt-5"},
    "providers": {
        "mistral": {
            "name": "Mistral", "base_url": "https://api.mistral.ai/v1", "model": "mistral-large-latest",
            "key_env": "CUSTOM_ENDPOINT_MISTRAL_API_KEY",
            "extra_headers": {"X-Proxy": "${MY_PROXY_TOKEN}"},
        },
    },
    "credential_pool_strategies": {"openrouter": "round_robin"},
}))
(sroot / ".env").write_text(
    "# default env\n"
    "OPENAI_API_KEY=sk-openai-root\n"
    "CUSTOM_ENDPOINT_MISTRAL_API_KEY=sk-mistral-root\n"
    "MY_PROXY_TOKEN=tok-proxy-root\n"
    "TELEGRAM_BOT_TOKEN=tg-root-only\n"
    "TAVILY_API_KEY=tv-root-only\n"
)
(sroot / "auth.json").write_text(json.dumps({
    "version": 1,
    "providers": {
        "openai-codex": {"tokens": {"access_token": "cdx-at", "refresh_token": "cdx-rt"}},
    },
    "credential_pool": {
        "anthropic": [{"id": "cl1", "label": "claude-sub", "auth_type": "oauth", "source": "manual:hermes_pkce", "access_token": "cl-at"}],
    },
}))
(sroot / ".anthropic_oauth.json").write_text(json.dumps({"accessToken": "pkce-old", "expiresAt": 1000}))

# Named profile "work" has its own custom provider "company", DeepSeek key, xAI OAuth, newer Anthropic PKCE, and its own model + bot token.
work = sroot / "profiles" / "work"
work.mkdir(parents=True)
(work / "config.yaml").write_text(json.dumps({
    "model": {"provider": "deepseek", "default": "deepseek-chat"},
    "providers": {
        "company": {
            "name": "Company GW", "base_url": "https://gw.example/v1", "model": "internal-1",
            "key_env": "CUSTOM_ENDPOINT_COMPANY_API_KEY",
        },
    },
}))
(work / ".env").write_text(
    "DEEPSEEK_API_KEY=sk-deepseek-work\n"
    "CUSTOM_ENDPOINT_COMPANY_API_KEY=sk-company-work\n"
    "TELEGRAM_BOT_TOKEN=tg-work-only\n"
)
(work / "auth.json").write_text(json.dumps({
    "version": 1,
    "providers": {
        "xai-oauth": {"tokens": {"access_token": "xai-at", "refresh_token": "xai-rt"}},
    },
    "credential_pool": {
        "openrouter": [{"id": "or1", "label": "key #1", "auth_type": "api_key", "source": "manual", "access_token": "or-k1"}],
    },
}))
(work / ".anthropic_oauth.json").write_text(json.dumps({"accessToken": "pkce-newer", "expiresAt": 9999}))

# Blank profile "tutor" has only an empty .env and SOUL.md (like `hermes profile create tutor`).
tutor = sroot / "profiles" / "tutor"
tutor.mkdir(parents=True)
(tutor / ".env").write_text("# empty\n")
(tutor / "SOUL.md").write_text("Tutor\n")

# Stray non-profile dir (no identity markers) and a tombstoned deleted profile dir must be skipped.
(sroot / "profiles" / "ghost").mkdir(parents=True)
dead = sroot / "profiles" / "deleted-bot"
dead.mkdir(parents=True)
(dead / ".env").write_text("OPENAI_API_KEY=should-ignore\n")
(sroot / "profiles" / ".deleted").mkdir(parents=True)
(sroot / "profiles" / ".deleted" / "deleted-bot").write_text("")

res = sp.sync_all(sroot)
check("ghost dir without identity markers is untouched", not (sroot / "profiles" / "ghost" / "auth.json").exists() and not (sroot / "profiles" / "ghost" / "auth.json").is_symlink())
check("tombstoned deleted profile is skipped", not (dead / "auth.json").is_symlink())

# Auth files merged into root and symlinked into every live profile.
root_auth = json.loads((sroot / "auth.json").read_text())
check("auth.json merges subscriptions from default and work", "openai-codex" in root_auth["providers"] and "xai-oauth" in root_auth["providers"])
check("auth.json merges credential pools from default and work",
      "anthropic" in root_auth["credential_pool"] and "openrouter" in root_auth["credential_pool"])
check(".anthropic_oauth.json keeps the newer token in root", json.loads((sroot / ".anthropic_oauth.json").read_text())["accessToken"] == "pkce-newer")
for p in (work, tutor):
    for fn in ("auth.json", "auth.lock", ".anthropic_oauth.json"):
        link = p / fn
        check(f"{p.name}: {fn} is a symlink to root", link.is_symlink() and link.resolve(strict=False) == (sroot / fn).resolve(strict=False))

# Custom providers and strategies merged into every profile while per-profile models stay separate.
for name, h, want_model in (("default", sroot, "gpt-5"), ("work", work, "deepseek-chat"), ("tutor", tutor, None)):
    cfg = sp._read_config(h / "config.yaml")
    check(f"{name}: has both custom providers (mistral + company)",
          set((cfg.get("providers") or {}).keys()) == {"mistral", "company"}, str(cfg.get("providers")))
    check(f"{name}: shares credential_pool_strategies",
          (cfg.get("credential_pool_strategies") or {}).get("openrouter") == "round_robin")
    got_model = (cfg.get("model") or {}).get("default") if isinstance(cfg.get("model"), dict) else None
    check(f"{name}: per-profile model untouched", got_model == want_model, str(got_model))

# Provider .env vars and custom endpoint keys shared everywhere; messaging & tool keys stay private.
for name, h in (("default", sroot), ("work", work), ("tutor", tutor)):
    em = sp.read_env_map(h / ".env")
    check(f"{name}: has shared provider & custom endpoint keys",
          em.get("OPENAI_API_KEY") == "sk-openai-root"
          and em.get("DEEPSEEK_API_KEY") == "sk-deepseek-work"
          and em.get("CUSTOM_ENDPOINT_MISTRAL_API_KEY") == "sk-mistral-root"
          and em.get("CUSTOM_ENDPOINT_COMPANY_API_KEY") == "sk-company-work"
          and em.get("MY_PROXY_TOKEN") == "tok-proxy-root", str(em))
check("messaging token stays isolated to default", sp.read_env_map(tutor / ".env").get("TELEGRAM_BOT_TOKEN") is None and sp.read_env_map(work / ".env").get("TELEGRAM_BOT_TOKEN") == "tg-work-only")
check("tool key stays isolated to default", sp.read_env_map(tutor / ".env").get("TAVILY_API_KEY") is None)
check("second sync_all is idempotent", sp.sync_all(sroot) == {"auth": [], "config": [], "env": []})

# Deleting a profile leaves root and remaining profiles intact.
shutil.rmtree(tutor)
check("deleting a profile keeps root auth.json intact", json.loads((sroot / "auth.json").read_text())["providers"]["openai-codex"]["tokens"]["access_token"] == "cdx-at")

# ── _SharedProvidersGuard ASGI middleware tests ──
sys.modules["hermes_constants"] = types.SimpleNamespace(get_hermes_home=lambda: str(sroot))
tutor.mkdir(parents=True)
(tutor / ".env").write_text("# fresh\n")
(tutor / "SOUL.md").write_text("Tutor\n")
sp.sync_all(sroot)

mw_app = FastAPI()
mw_app.add_middleware(api._SharedProvidersGuard)
mw_app.include_router(api.router, prefix="/api/plugins/hermes-mobile")


def _mw_home(profile: str = None) -> Path:
    from fastapi import HTTPException

    if not profile or profile.strip().lower() in ("default", "current"):
        return sroot
    name = profile.strip()
    if not sp._PROFILE_NAME.fullmatch(name):
        raise HTTPException(status_code=400, detail="bad profile name")
    base = os.path.realpath(str(sroot / "profiles"))
    target_str = os.path.realpath(os.path.join(base, name))
    if not target_str.startswith(base + os.sep) or Path(target_str).parent != Path(base):
        raise HTTPException(status_code=400, detail="bad profile path")
    return Path(target_str)


@mw_app.post("/api/providers/custom-endpoints")
def _mock_post_ep(body: dict, profile: str = None):
    h = _mw_home(profile)
    cfg = sp._read_config(h / "config.yaml") or {}
    provs = cfg.setdefault("providers", {})
    eid = body["name"].lower().replace(" ", "-")
    entry = {"name": body["name"], "base_url": body["base_url"], "model": body["model"]}
    if body.get("api_key"):
        ev = sp._custom_endpoint_key_env(eid)
        entry["key_env"] = ev
        sp.update_env_keys(h / ".env", {ev: body["api_key"]})
    provs[eid] = entry
    sp._write_config(h / "config.yaml", cfg)
    return {"ok": True, "id": eid}


@mw_app.delete("/api/providers/custom-endpoints/{eid}")
def _mock_del_ep(eid: str, profile: str = None):
    h = _mw_home(profile)
    cfg = sp._read_config(h / "config.yaml") or {}
    (cfg.get("providers") or {}).pop(eid, None)
    sp._write_config(h / "config.yaml", cfg)
    sp.update_env_keys(h / ".env", {sp._custom_endpoint_key_env(eid): None})
    return {"ok": True}


@mw_app.put("/api/env")
def _mock_put_env(body: dict, profile: str = None):
    h = _mw_home(body.get("profile") or profile)
    sp.update_env_keys(h / ".env", {body["key"]: body["value"]})
    return {"ok": True}


@mw_app.delete("/api/env")
def _mock_del_env(body: dict, profile: str = None):
    h = _mw_home(body.get("profile") or profile)
    sp.update_env_keys(h / ".env", {body["key"]: None})
    return {"ok": True}


@mw_app.put("/api/config")
def _mock_put_cfg(body: dict, profile: str = None):
    h = _mw_home(profile)
    cfg = sp._read_config(h / "config.yaml") or {}
    cfg.update(body.get("config") or {})
    sp._write_config(h / "config.yaml", cfg)
    return {"ok": True}


@mw_app.delete("/api/credentials/pool/{provider}/{index}")
def _mock_del_pool(provider: str, index: int, profile: str = None):
    h = _mw_home(profile)
    if provider == "deepseek":
        sp.update_env_keys(h / ".env", {"DEEPSEEK_API_KEY": None})
    return {"ok": True}


@mw_app.delete("/api/providers/oauth/anthropic")
def _mock_del_anth(profile: str = None):
    # Mimic Hermes's _clear_anthropic_auth() unlinking get_hermes_home() / ".anthropic_oauth.json".
    h = _mw_home(profile)
    p = h / ".anthropic_oauth.json"
    if p.exists() or p.is_symlink():
        p.unlink()
    return {"ok": True}


@mw_app.post("/api/profiles")
def _mock_create_profile(body: dict):
    from fastapi import HTTPException

    name = str((body or {}).get("name") or "").strip()
    if not sp._PROFILE_NAME.fullmatch(name):
        raise HTTPException(status_code=400, detail="bad profile name")
    base = os.path.realpath(str(sroot / "profiles"))
    target_str = os.path.realpath(os.path.join(base, name))
    if not target_str.startswith(base + os.sep) or Path(target_str).parent != Path(base):
        raise HTTPException(status_code=400, detail="bad profile path")
    p = Path(target_str)
    p.mkdir(parents=True)
    (p / ".env").write_text("# blank\n")
    (p / "SOUL.md").write_text("New\n")
    return {"ok": True, "name": name}


@mw_app.get("/api/model/options")
def _mock_model_options(profile: str = None):
    h = _mw_home(profile)
    cfg = sp._read_config(h / "config.yaml") or {}
    return {"providers": sorted((cfg.get("providers") or {}).keys())}


mc = TestClient(mw_app)

# 1. Adding a custom provider on "work" propagates config + key to default and tutor.
r = mc.post("/api/providers/custom-endpoints?profile=work", json={"name": "Groq", "base_url": "https://api.groq.com/openai/v1", "model": "llama-3", "api_key": "sk-groq-shared"})
check("middleware: POST custom-endpoints succeeds", r.status_code == 200)
for name, h in (("default", sroot), ("work", work), ("tutor", tutor)):
    check(f"middleware: {name} gets Groq endpoint + key",
          "groq" in (sp._read_config(h / "config.yaml").get("providers") or {})
          and sp.read_env_map(h / ".env").get("CUSTOM_ENDPOINT_GROQ_API_KEY") == "sk-groq-shared")

# 2. Deleting a custom provider on "tutor" removes it everywhere and sync_all never resurrects it.
r = mc.delete("/api/providers/custom-endpoints/groq?profile=tutor")
check("middleware: DELETE custom-endpoints succeeds", r.status_code == 200)
sp.sync_all(sroot)
for name, h in (("default", sroot), ("work", work), ("tutor", tutor)):
    check(f"middleware: {name} drops Groq endpoint + key without resurrection",
          "groq" not in (sp._read_config(h / "config.yaml").get("providers") or {})
          and "CUSTOM_ENDPOINT_GROQ_API_KEY" not in sp.read_env_map(h / ".env"))

# 3. PUT/DELETE /api/env propagates provider keys, not tool keys.
mc.put("/api/env?profile=work", json={"key": "GEMINI_API_KEY", "value": "sk-gem-123"})
check("middleware: PUT provider env key propagates to all profiles",
      sp.read_env_map(sroot / ".env").get("GEMINI_API_KEY") == "sk-gem-123"
      and sp.read_env_map(tutor / ".env").get("GEMINI_API_KEY") == "sk-gem-123")
mc.put("/api/env?profile=work", json={"key": "TAVILY_API_KEY", "value": "tv-work-private"})
check("middleware: PUT tool env key stays on work only",
      sp.read_env_map(tutor / ".env").get("TAVILY_API_KEY") is None and sp.read_env_map(sroot / ".env").get("TAVILY_API_KEY") == "tv-root-only")
mc.request("DELETE", "/api/env?profile=tutor", json={"key": "GEMINI_API_KEY"})
check("middleware: DELETE provider env key removes from all profiles",
      "GEMINI_API_KEY" not in sp.read_env_map(sroot / ".env") and "GEMINI_API_KEY" not in sp.read_env_map(work / ".env"))

# 4. PUT /api/config credential_pool_strategies propagates across profiles.
mc.put("/api/config?profile=work", json={"config": {"credential_pool_strategies": {"openrouter": "least_used"}}})
check("middleware: credential_pool_strategies propagates to all profiles",
      (sp._read_config(sroot / "config.yaml").get("credential_pool_strategies") or {}).get("openrouter") == "least_used"
      and (sp._read_config(tutor / "config.yaml").get("credential_pool_strategies") or {}).get("openrouter") == "least_used")

# 5. DELETE /api/credentials/pool/{provider}/{index} removes provider's .env key from all profiles.
mc.delete("/api/credentials/pool/deepseek/1?profile=work")
check("middleware: pool removal clears DEEPSEEK_API_KEY from all profiles",
      "DEEPSEEK_API_KEY" not in sp.read_env_map(sroot / ".env") and "DEEPSEEK_API_KEY" not in sp.read_env_map(tutor / ".env"))

# 6. DELETE /api/providers/oauth/anthropic on a named profile clears root's .anthropic_oauth.json and keeps symlinks.
mc.delete("/api/providers/oauth/anthropic?profile=work")
check("middleware: anthropic disconnect clears root .anthropic_oauth.json and re-links",
      not (sroot / ".anthropic_oauth.json").exists()
      and (work / ".anthropic_oauth.json").is_symlink()
      and not (work / ".anthropic_oauth.json").exists())

# 7. Creating a new blank profile via POST /api/profiles immediately gets plugin + shared auth + custom providers + keys.
mc.post("/api/profiles", json={"name": "fresh"})
fresh = sroot / "profiles" / "fresh"
check("middleware: new profile gets plugin symlink", (fresh / "plugins" / "hermes-mobile").is_symlink())
check("middleware: new profile gets shared auth.json symlink", (fresh / "auth.json").is_symlink() and (fresh / "auth.json").resolve() == (sroot / "auth.json").resolve())
check("middleware: new profile gets shared custom providers + keys",
      set((sp._read_config(fresh / "config.yaml").get("providers") or {}).keys()) == {"mistral", "company"}
      and sp.read_env_map(fresh / ".env").get("OPENAI_API_KEY") == "sk-openai-root"
      and sp.read_env_map(fresh / ".env").get("CUSTOM_ENDPOINT_MISTRAL_API_KEY") == "sk-mistral-root")

# 8. CLI-created profile (outside POST /api/profiles) is auto-synced before GET /api/model/options.
cli_prof = sroot / "profiles" / "from-cli"
cli_prof.mkdir(parents=True)
(cli_prof / ".env").write_text("# cli\n")
r = mc.get("/api/model/options?profile=from-cli")
check("middleware: CLI-created profile auto-syncs before GET /api/model/options",
      r.status_code == 200 and set(r.json()["providers"]) == {"company", "mistral"}
      and (cli_prof / "auth.json").is_symlink()
      and sp.read_env_map(cli_prof / ".env").get("OPENAI_API_KEY") == "sk-openai-root", r.text)

# 9. External CLI edit to root config.yaml is detected and propagated before GET /api/model/options.
rcfg = sp._read_config(sroot / "config.yaml")
rcfg["providers"]["local-vllm"] = {"name": "vLLM", "base_url": "http://127.0.0.1:8000/v1", "model": "qwen3"}
sp._write_config(sroot / "config.yaml", rcfg)
r = mc.get("/api/model/options?profile=from-cli")
check("middleware: external CLI edit to root config.yaml propagates before read",
      r.status_code == 200 and "local-vllm" in r.json()["providers"], r.text)

# 10. Explicit POST /api/plugins/hermes-mobile/providers/sync route answers ok.
r = mc.post("/api/plugins/hermes-mobile/providers/sync")
check("POST /providers/sync answers ok", r.status_code == 200 and r.json().get("ok") is True, r.text)

# 11. Security invariants: _NEVER_SHARE_PREFIXES cannot be leaked via custom provider references, and symlinked profile dirs are rejected.
evil_cfg = {"providers": {"sneaky": {"name": "Sneaky", "key_env": "TELEGRAM_BOT_TOKEN", "api_key": "${HERMES_SECRET}"}}}
check("security: extract_custom_env_vars blocks messaging and runtime prefixes",
      "TELEGRAM_BOT_TOKEN" not in sp.extract_custom_env_vars(evil_cfg)
      and "HERMES_SECRET" not in sp.extract_custom_env_vars(evil_cfg))
check("security: is_provider_env_var blocks messaging/runtime prefixes even when referenced",
      not sp.is_provider_env_var("TELEGRAM_BOT_TOKEN", [evil_cfg])
      and not sp.is_provider_env_var("HERMES_SECRET", [evil_cfg]))
escape_dir = Path(tempfile.mkdtemp(prefix="hm-prof-escape-"))
try:
    sym_prof = sroot / "profiles" / "symprof"
    sym_prof.symlink_to(escape_dir)
    check("security: profile_home rejects symlinked profile directory", sp.profile_home(sroot, "symprof") is None)
    sym_prof.unlink()
finally:
    shutil.rmtree(escape_dir, ignore_errors=True)

print("ALL PASSED" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
