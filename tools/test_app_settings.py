#!/usr/bin/env python3
"""Tests for mirrored app settings (app_settings.py and /app-settings routes):
    python3 tools/test_app_settings.py
"""
import importlib.util
import json
import os
import stat
import sys
import tempfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

HERE = Path(__file__).resolve().parent
PLUGIN_DIR = HERE.parent / "hermes-plugin" / "hermes-mobile"

spec = importlib.util.spec_from_file_location("hm_app_settings", PLUGIN_DIR / "app_settings.py")
app_settings = importlib.util.module_from_spec(spec)
sys.modules["hm_app_settings"] = app_settings
spec.loader.exec_module(app_settings)

api_spec = importlib.util.spec_from_file_location("hm_plugin_api_test", PLUGIN_DIR / "dashboard" / "plugin_api.py")
plugin_api = importlib.util.module_from_spec(api_spec)
api_spec.loader.exec_module(plugin_api)

app = FastAPI()
app.include_router(plugin_api.router, prefix="/api/plugins/hermes-mobile")
client = TestClient(app)

BASE = "/api/plugins/hermes-mobile/app-settings"

fails = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global fails
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f"  ({detail})" if detail and not cond else ""))
    if not cond:
        fails += 1


print("app_settings")

with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    store_path = root / "app-settings.json"
    app_settings.PATH = store_path

    # 1. Empty read when file does not exist
    r = client.get(BASE)
    check("GET missing file returns 200 empty", r.status_code == 200 and r.json() == {"at": 0, "settings": {}}, str(r.text))

    # 2. Write + read round-trip (including redesign appearance keys) and 0o600 permissions
    sample = {
        "hm.theme": "oled",
        "hm.textScale": "1.2",
        "hm.glass": "0",
        "hm.motion": "reduced",
        "hm.modelBar": "open",
        "hm.favModels.v1": json.dumps([{"p": "anthropic", "m": "claude-sonnet-4-5"}]),
        "hm.profile": "work",
        "hm.reasoningSlider": json.dumps({"style": "block-quad", "charset": 0, "palette": "spectrum", "speed": "normal"}),
        "hm.profileAvatars.v1": json.dumps({"work": {"kind": "icon", "value": "rocket"}}),
        "hm.lang": "en",
    }
    r = client.put(BASE, json={"at": 1000, "settings": sample})
    check("PUT valid settings returns 200 + stored data", r.status_code == 200 and r.json() == {"at": 1000, "settings": sample}, str(r.text))
    r2 = client.get(BASE)
    check("GET returns stored settings", r2.status_code == 200 and r2.json() == {"at": 1000, "settings": sample}, str(r2.text))

    mode = stat.S_IMODE(os.lstat(store_path).st_mode)
    check("file permissions are 0o600", mode == 0o600, oct(mode))

    # 3. Stale `at` is rejected (existing data preserved)
    r = client.put(BASE, json={"at": 900, "settings": {"hm.theme": "light"}})
    check("PUT stale `at` keeps existing settings", r.status_code == 200 and r.json()["at"] == 1000 and r.json()["settings"]["hm.theme"] == "oled", str(r.text))

    # 4. Equal `at` overwrites (last-write-wins: body.at >= existing.at)
    r = client.put(BASE, json={"at": 1000, "settings": {"hm.theme": "light"}})
    check("PUT equal `at` overwrites", r.status_code == 200 and r.json() == {"at": 1000, "settings": {"hm.theme": "light"}}, str(r.text))

    # 5. Unknown & security keys are silently stripped and never written to disk
    dirty = {
        "hm.theme": "system",
        "hm.yolo.v1": '{"s-1":true}',
        "approval_lock": "0",
        "hm.drafts.v1": '{"s-1":"secret draft"}',
        "hm.outbox.v1": '{"text":"secret"}',
        "hm.devToken": "tok-123",
        "unknown.key": "abc",
    }
    r = client.put(BASE, json={"at": 2000, "settings": dirty})
    check("PUT strips unknown & security keys", r.status_code == 200 and r.json() == {"at": 2000, "settings": {"hm.theme": "system"}}, str(r.text))
    raw_disk = store_path.read_text(encoding="utf-8")
    check("hm.yolo.v1 never written to disk", "hm.yolo.v1" not in raw_disk and "approval_lock" not in raw_disk and "tok-123" not in raw_disk, raw_disk)

    # 6. Non-string value for allowlisted key rejected with 400
    r = client.put(BASE, json={"at": 3000, "settings": {"hm.theme": 123}})
    check("PUT non-string value returns 400", r.status_code == 400, f"status={r.status_code}")

    # 7. Negative `at` rejected with 400
    r = client.put(BASE, json={"at": -1, "settings": {"hm.theme": "oled"}})
    check("PUT negative `at` returns 400", r.status_code == 400, f"status={r.status_code}")

    # 8. Oversize single value (> 16 KiB) rejected with 400
    r = client.put(BASE, json={"at": 3000, "settings": {"hm.favModels.v1": "x" * (16 * 1024 + 1)}})
    check("PUT oversize single value (>16 KiB) returns 400", r.status_code == 400, f"status={r.status_code}")

    # 9. Oversize total payload (> 64 KiB) rejected with 400
    big_val = "a" * (15 * 1024)
    big_settings = {
        "hm.favModels.v1": big_val,
        "hm.customModels.v1": big_val,
        "hm.tts": big_val,
        "hm.autoread.chats": big_val,
        "hm.theme": big_val,
    }
    r = client.put(BASE, json={"at": 3000, "settings": big_settings})
    check("PUT oversize total payload (>64 KiB) returns 400", r.status_code == 400, f"status={r.status_code}")

    # 10. Corrupt file on disk fails open on GET
    store_path.write_text("{not valid json", encoding="utf-8")
    r = client.get(BASE)
    check("GET corrupt file returns 200 empty (fail-open)", r.status_code == 200 and r.json() == {"at": 0, "settings": {}}, str(r.text))

    # 11. File on disk with disallowed keys is sanitized on GET
    store_path.write_text(json.dumps({"at": 5000, "settings": {"hm.theme": "oled", "hm.yolo.v1": "{}"}}), encoding="utf-8")
    r = client.get(BASE)
    check("GET sanitizes disallowed keys from disk", r.status_code == 200 and r.json() == {"at": 5000, "settings": {"hm.theme": "oled"}}, str(r.text))

    # 12. Symlink refusal on read and write
    victim = root / "victim.json"
    victim.write_text('{"secret":"keep"}', encoding="utf-8")
    sym_path = root / "symlink-settings.json"
    os.symlink(str(victim), str(sym_path))
    app_settings.PATH = sym_path

    r = client.get(BASE)
    check("GET refuses symlink and returns empty", r.status_code == 200 and r.json() == {"at": 0, "settings": {}}, str(r.text))
    r = client.put(BASE, json={"at": 6000, "settings": {"hm.theme": "oled"}})
    check("PUT refuses symlink with 400", r.status_code == 400, f"status={r.status_code}")
    check("symlink target file untouched", victim.read_text(encoding="utf-8") == '{"secret":"keep"}')

print(f"\n{fails} failed" if fails else "\nall passed")
sys.exit(1 if fails else 0)
