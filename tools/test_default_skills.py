#!/usr/bin/env python3
"""Tests for one-time phone default disabled skills (default_skills.py and __init__.py wiring):
    python3 tools/test_default_skills.py
Runs part 1 with stdlib only; runs part 2 with real PyYAML when importable (e.g. Hermes's venv).
"""
import atexit
import importlib.util
import json
import os
import shutil
import stat
import sys
import tempfile
import types
from pathlib import Path

_home = Path(tempfile.mkdtemp(prefix="hm-test-default-skills-"))
atexit.register(shutil.rmtree, _home, True)
os.environ["HOME"] = str(_home)
os.environ["HERMES_HOME"] = str(_home / ".hermes")

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent / "hermes-plugin" / "hermes-mobile"


def load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


ds = load("hm_default_skills_test", PLUGIN / "default_skills.py")

fails = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global fails
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f"  ({detail})" if detail and not cond else ""))
    fails += 0 if cond else 1


print("default_skills.py (stdlib)")
expected = sorted(ds.DESKTOP_ONLY_SKILLS)
check(
    "desktop-only list contains the 6 macOS/desktop skills",
    expected == [
        "apple-notes",
        "apple-reminders",
        "computer-use",
        "findmy",
        "imessage",
        "inspecting-hermes-desktop-dom",
    ],
    str(expected),
)
check("essential/phone skills are not disabled", "hermes-agent" not in expected and "openui" not in expected)

# 1. Fresh home (no config.yaml, no PyYAML needed)
h1 = _home / "fresh"
res = ds.seed_default_disabled(h1)
cfg1 = (h1 / "config.yaml").read_text(encoding="utf-8") if (h1 / "config.yaml").exists() else ""
check("fresh home creates config.yaml and returns True", res is True and "skills:\n  disabled:\n" in cfg1, cfg1)
for sk in expected:
    check(f"fresh config.yaml lists {sk}", f"    - {sk}\n" in cfg1)
check("fresh home writes marker file", (h1 / "mobile" / ds.MARKER_NAME).is_file())

# 2. Idempotency: user re-enables a skill and edits config.yaml; second run respects it
(h1 / "config.yaml").write_text("skills:\n  disabled:\n    - apple-notes\n", encoding="utf-8")
check("second run returns False after marker exists", ds.seed_default_disabled(h1) is False)
check("user edit is never overwritten after marker exists",
      (h1 / "config.yaml").read_text(encoding="utf-8") == "skills:\n  disabled:\n    - apple-notes\n")

# 3. Empty config.yaml preserves permissions
h2 = _home / "empty-cfg"
h2.mkdir(parents=True)
(h2 / "config.yaml").write_text("   \n\n", encoding="utf-8")
os.chmod(h2 / "config.yaml", 0o600)
check("empty config.yaml is seeded", ds.seed_default_disabled(h2) is True)
check("empty config.yaml keeps mode 0600", stat.S_IMODE((h2 / "config.yaml").stat().st_mode) == 0o600)

# 4. Existing config.yaml via mock yaml_mod (JSON-backed for stdlib-only testing)
fake_yaml = types.SimpleNamespace(
    safe_load=lambda s: json.loads(s),
    safe_dump=lambda d, sort_keys=False, allow_unicode=True: json.dumps(d, indent=2),
)

h3 = _home / "existing"
h3.mkdir(parents=True)
(h3 / "config.yaml").write_text(json.dumps({
    "model": {"default": "claude-sonnet-4"},
    "skills": {"disabled": ["custom-disabled", "apple-notes"]},
}), encoding="utf-8")
os.chmod(h3 / "config.yaml", 0o640)
check("existing config.yaml merges and returns True", ds.seed_default_disabled(h3, yaml_mod=fake_yaml) is True)
merged = json.loads((h3 / "config.yaml").read_text(encoding="utf-8"))
check("other keys preserved", merged["model"] == {"default": "claude-sonnet-4"})
check("skills.disabled unions existing and desktop-only sorted",
      merged["skills"]["disabled"] == sorted(["custom-disabled"] + expected),
      str(merged["skills"]["disabled"]))
check("existing config.yaml keeps mode 0640", stat.S_IMODE((h3 / "config.yaml").stat().st_mode) == 0o640)
check("marker written after merge", (h3 / "mobile" / ds.MARKER_NAME).is_file())

# 5. Bare string skills.disabled
h4 = _home / "bare-str"
h4.mkdir(parents=True)
(h4 / "config.yaml").write_text(json.dumps({"skills": {"disabled": "my-skill"}}), encoding="utf-8")
check("bare string skills.disabled normalized and merged", ds.seed_default_disabled(h4, yaml_mod=fake_yaml) is True)
m4 = json.loads((h4 / "config.yaml").read_text(encoding="utf-8"))
check("bare string value kept alongside defaults",
      m4["skills"]["disabled"] == sorted(["my-skill"] + expected))

# 6. Already all disabled -> writes marker, skips rewriting config.yaml
h5 = _home / "already"
h5.mkdir(parents=True)
orig5 = json.dumps({"skills": {"disabled": list(reversed(expected))}})
(h5 / "config.yaml").write_text(orig5, encoding="utf-8")
check("already disabled returns False", ds.seed_default_disabled(h5, yaml_mod=fake_yaml) is False)
check("already disabled leaves config.yaml untouched", (h5 / "config.yaml").read_text(encoding="utf-8") == orig5)
check("already disabled writes marker", (h5 / "mobile" / ds.MARKER_NAME).is_file())

# 7. Corrupt / unexpected config.yaml shapes leave file untouched and write no marker
for label, content in [
    ("syntax error", "{broken"),
    ("non-dict root", json.dumps(["not", "a", "dict"])),
    ("non-dict skills", json.dumps({"skills": "bad"})),
    ("dict skills.disabled", json.dumps({"skills": {"disabled": {"a": 1}}})),
    ("bool item in skills.disabled", json.dumps({"skills": {"disabled": [True]}})),
]:
    hb = _home / f"bad-{label.replace(' ', '-')}"
    hb.mkdir(parents=True)
    (hb / "config.yaml").write_text(content, encoding="utf-8")
    r = ds.seed_default_disabled(hb, yaml_mod=fake_yaml)
    check(f"bad config ({label}) returns False", r is False)
    check(f"bad config ({label}) leaves file untouched", (hb / "config.yaml").read_text(encoding="utf-8") == content)
    check(f"bad config ({label}) writes no marker", not (hb / "mobile" / ds.MARKER_NAME).exists())

# 8. Directory, symlink, or oversized file where config.yaml should be is refused
hd = _home / "dir-cfg"
(hd / "config.yaml").mkdir(parents=True)
check("directory config.yaml returns False without marker",
      ds.seed_default_disabled(hd, yaml_mod=fake_yaml) is False and not (hd / "mobile" / ds.MARKER_NAME).exists())

hs = _home / "symlink-cfg"
hs.mkdir(parents=True)
target_cfg = _home / "external-target.yaml"
target_cfg.write_text("model: keep\n", encoding="utf-8")
os.symlink(target_cfg, hs / "config.yaml")
check("symlink config.yaml returns False without touching target or writing marker",
      ds.seed_default_disabled(hs, yaml_mod=fake_yaml) is False
      and target_cfg.read_text(encoding="utf-8") == "model: keep\n"
      and not (hs / "mobile" / ds.MARKER_NAME).exists())

hb_big = _home / "oversized-cfg"
hb_big.mkdir(parents=True)
(hb_big / "config.yaml").write_bytes(b"a" * (ds.MAX_CONFIG_BYTES + 16))
check("oversized config.yaml returns False without marker",
      ds.seed_default_disabled(hb_big, yaml_mod=fake_yaml) is False
      and not (hb_big / "mobile" / ds.MARKER_NAME).exists())
check("lock file created with 0600 permissions",
      stat.S_IMODE((h1 / "mobile" / ds.LOCK_NAME).stat().st_mode) == 0o600)

# 9. on_phone / seed_if_on_phone gate
orig_termux = ds.TERMUX_HOME
try:
    h_off = _home / "off-phone"
    ds.TERMUX_HOME = _home / "no-such-termux-home"
    check("off phone: on_phone() is False", ds.on_phone() is False)
    check("off phone: seed_if_on_phone does nothing",
          ds.seed_if_on_phone(h_off) is False and not (h_off / "config.yaml").exists())

    fake_termux = _home / "fake-termux-home"
    fake_termux.mkdir()
    ds.TERMUX_HOME = fake_termux
    h_on = _home / "on-phone"
    check("on phone: on_phone() is True", ds.on_phone() is True)
    check("on phone: seed_if_on_phone seeds target",
          ds.seed_if_on_phone(h_on) is True and (h_on / "mobile" / ds.MARKER_NAME).is_file())
finally:
    ds.TERMUX_HOME = orig_termux

# 10. __init__.py register(ctx) wiring
print("__init__.py wiring")
plugin = load("hm_init_default_skills_test", PLUGIN / "__init__.py")


class FakeCtx:
    def __init__(self):
        self.tools = []
        self.hooks = []
        self.prompts = []
        self.skills = []

    def register_tool(self, **kw):
        self.tools.append(kw["name"])

    def register_hook(self, name, fn):
        self.hooks.append(name)

    def register_system_prompt_section(self, name, fn, **kw):
        self.prompts.append(name)

    def register_skill(self, *a, **kw):
        self.skills.append(a[0] if a else kw.get("name"))


reg_home = _home / "reg-phone-home"
os.environ["HERMES_HOME"] = str(reg_home)
ds_mod = plugin._default_skills()
saved_termux = ds_mod.TERMUX_HOME
try:
    fake_t = _home / "reg-termux"
    fake_t.mkdir()
    ds_mod.TERMUX_HOME = fake_t
    ctx = FakeCtx()
    plugin.register(ctx)
    check("register(ctx) on phone seeds HERMES_HOME config.yaml",
          (reg_home / "config.yaml").is_file() and (reg_home / "mobile" / ds.MARKER_NAME).is_file())
    check("register(ctx) still registers tools and hooks",
          "canvas" in ctx.tools and "pre_tool_call" in ctx.hooks)

    # Error resilience: a raising seed_if_on_phone never breaks registration
    orig_fn = ds_mod.seed_if_on_phone
    ds_mod.seed_if_on_phone = lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("boom"))
    try:
        ctx2 = FakeCtx()
        plugin.register(ctx2)
        check("register(ctx) survives default_skills exception",
              "canvas" in ctx2.tools and "pre_tool_call" in ctx2.hooks)
    finally:
        ds_mod.seed_if_on_phone = orig_fn
finally:
    ds_mod.TERMUX_HOME = saved_termux

# Part 2: Real PyYAML round-trip when installed
try:
    import yaml as real_yaml  # type: ignore[import-untyped]
except ImportError:
    real_yaml = None

if real_yaml is not None:
    print("default_skills.py (real PyYAML)")
    hy1 = _home / "pyyaml-fresh"
    check("PyYAML: fresh config parses cleanly",
          ds.seed_default_disabled(hy1) is True
          and real_yaml.safe_load((hy1 / "config.yaml").read_text(encoding="utf-8")) == {"skills": {"disabled": expected}})

    hy2 = _home / "pyyaml-existing"
    hy2.mkdir(parents=True)
    (hy2 / "config.yaml").write_text(
        "model:\n  default: gpt-5\napprovals:\n  mode: manual\nskills:\n  disabled:\n    - my-custom-skill\n",
        encoding="utf-8",
    )
    check("PyYAML: existing config updated", ds.seed_default_disabled(hy2) is True)
    parsed2 = real_yaml.safe_load((hy2 / "config.yaml").read_text(encoding="utf-8"))
    check("PyYAML: existing keys preserved", parsed2["model"] == {"default": "gpt-5"} and parsed2["approvals"] == {"mode": "manual"})
    check("PyYAML: skills.disabled merged", parsed2["skills"]["disabled"] == sorted(["my-custom-skill"] + expected))

    hy3 = _home / "pyyaml-broken"
    hy3.mkdir(parents=True)
    bad_yaml = "skills:\n  disabled: [unterminated\n"
    (hy3 / "config.yaml").write_text(bad_yaml, encoding="utf-8")
    check("PyYAML: broken YAML untouched",
          ds.seed_default_disabled(hy3) is False
          and (hy3 / "config.yaml").read_text(encoding="utf-8") == bad_yaml
          and not (hy3 / "mobile" / ds.MARKER_NAME).exists())
else:
    print("default_skills.py (real PyYAML skipped: PyYAML not installed in this python)")

print(f"\n{'ALL PASSED' if fails == 0 else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
