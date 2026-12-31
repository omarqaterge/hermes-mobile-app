#!/usr/bin/env python3
"""Tests for Hermux backup export, inspection, and import (backup.py and /backup/* routes):
    python3 tools/test_backup.py
"""
import base64
import gzip
import importlib.util
import io
import json
import os
import stat
import sys
import tarfile
import tempfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

HERE = Path(__file__).resolve().parent
PLUGIN_DIR = HERE.parent / "hermes-plugin" / "hermes-mobile"

app_spec = importlib.util.spec_from_file_location("hm_app_settings", PLUGIN_DIR / "app_settings.py")
app_settings = importlib.util.module_from_spec(app_spec)
sys.modules["hm_app_settings"] = app_settings
app_spec.loader.exec_module(app_settings)

backup_spec = importlib.util.spec_from_file_location("hm_backup", PLUGIN_DIR / "backup.py")
backup_mod = importlib.util.module_from_spec(backup_spec)
sys.modules["hm_backup"] = backup_mod
backup_spec.loader.exec_module(backup_mod)

api_spec = importlib.util.spec_from_file_location("hm_plugin_api_backup_test", PLUGIN_DIR / "dashboard" / "plugin_api.py")
plugin_api = importlib.util.module_from_spec(api_spec)
api_spec.loader.exec_module(plugin_api)

app = FastAPI()
app.include_router(plugin_api.router, prefix="/api/plugins/hermes-mobile")
client = TestClient(app)

BASE = "/api/plugins/hermes-mobile/backup"

fails = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global fails
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f"  ({detail})" if detail and not cond else ""))
    if not cond:
        fails += 1


def make_tar_gz(entries: list[tuple[str, bytes | str, str]]) -> bytes:
    """Build a .tar.gz in memory. Each entry is (name, payload, kind: 'reg'|'sym'|'lnk'|'dir')."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, payload, kind in entries:
            info = tarfile.TarInfo(name=name)
            if kind == "reg":
                raw = payload.encode("utf-8") if isinstance(payload, str) else payload
                info.type = tarfile.REGTYPE
                info.size = len(raw)
                tf.addfile(info, io.BytesIO(raw))
            elif kind == "sym":
                info.type = tarfile.SYMTYPE
                info.linkname = str(payload)
                tf.addfile(info)
            elif kind == "lnk":
                info.type = tarfile.LNKTYPE
                info.linkname = str(payload)
                tf.addfile(info)
            elif kind == "dir":
                info.type = tarfile.DIRTYPE
                tf.addfile(info)
    return buf.getvalue()


def tar_names(archive_bytes: bytes) -> set[str]:
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as tf:
        return {m.name for m in tf.getmembers()}


def tar_read(archive_bytes: bytes, member_name: str) -> bytes:
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as tf:
        f = tf.extractfile(member_name)
        assert f is not None
        return f.read()


print("backup")

with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    src_home = root / "src_home"
    dst_home = root / "dst_home"
    outside = root / "outside.txt"
    outside.write_text("external-data", encoding="utf-8")

    # Populate realistic source Hermes home
    (src_home / "memories").mkdir(parents=True)
    (src_home / "skills" / "demo").mkdir(parents=True)
    (src_home / "mobile").mkdir(parents=True)
    (src_home / "sessions").mkdir(parents=True)
    (src_home / "profiles" / "work" / "memories").mkdir(parents=True)
    (src_home / "hermes-agent").mkdir(parents=True)
    (src_home / "cache").mkdir(parents=True)
    (src_home / "logs").mkdir(parents=True)
    (src_home / "plugins" / "hermes-mobile").mkdir(parents=True)

    (src_home / "config.yaml").write_text("model: test-model\n", encoding="utf-8")
    (src_home / "state.db").write_bytes(b"SQLite format 3\x00demo")
    (src_home / "SOUL.md").write_text("# Soul\n", encoding="utf-8")
    (src_home / "memories" / "MEMORY.md").write_text("- likes tea\n", encoding="utf-8")
    (src_home / "skills" / "demo" / "SKILL.md").write_text("# Demo Skill\n", encoding="utf-8")
    (src_home / "profiles" / "work" / "config.yaml").write_text("model: work-model\n", encoding="utf-8")
    (src_home / "profiles" / "work" / "memories" / "USER.md").write_text("- work user\n", encoding="utf-8")

    # Sensitive files (placeholder values only, never echoed)
    (src_home / ".env").write_text("PLACEHOLDER_VAR=1\n", encoding="utf-8")
    (src_home / ".env.local").write_text("LOCAL_VAR=1\n", encoding="utf-8")
    (src_home / "auth.json").write_text('{"providers":{}}', encoding="utf-8")
    (src_home / ".anthropic_oauth.json").write_text('{"active":false}', encoding="utf-8")
    (src_home / "oauth_token.json").write_text('{"v":1}', encoding="utf-8")
    (src_home / "google_client_secret.json").write_text('{"v":1}', encoding="utf-8")
    (src_home / "cert.pem").write_text("placeholder", encoding="utf-8")
    (src_home / "profiles" / "work" / ".env").write_text("WORK_VAR=1\n", encoding="utf-8")

    # Excluded bulk/temp files and extra non-allowlisted files inside ~/.hermes
    (src_home / "hermes-agent" / "main.py").write_text("print(1)\n", encoding="utf-8")
    (src_home / "cache" / "blob.bin").write_bytes(b"0" * 64)
    (src_home / "logs" / "app.log").write_text("log\n", encoding="utf-8")
    (src_home / "plugins" / "hermes-mobile" / "init.py").write_text("# plugin\n", encoding="utf-8")
    (src_home / "state.db.bak").write_bytes(b"bak")
    (src_home / "run.pid").write_text("123", encoding="utf-8")
    (src_home / ".hermes-version").write_text("0.9.0\n", encoding="utf-8")
    (src_home / "mobile" / "app-settings.json").write_text('{"at":1,"settings":{"hm.theme":"oled"}}', encoding="utf-8")
    (src_home / "profiles" / "work" / ".extra-meta").write_text("meta\n", encoding="utf-8")

    # External symlink inside memories/ that must NEVER be exported
    (src_home / "memories" / "escape.md").symlink_to(outside)

    # Point plugin_api._home to src_home
    current_home = [src_home]
    plugin_api._home = lambda profile=None: current_home[0]
    plugin_api._post_backup_import = lambda r: None

    # 1. Export without keys (default)
    dirty_settings = {
        "hm.theme": "light",
        "hm.textScale": "1.1",
        "hm.yolo.v1": '{"s-1":true}',
        "unknown.key": "drop-me",
    }
    r = client.post(f"{BASE}/export", json={"include_keys": False, "settings": dirty_settings})
    check("POST /backup/export returns 200 gzip", r.status_code == 200 and "application/gzip" in r.headers.get("content-type", ""), f"status={r.status_code}")
    cd = r.headers.get("content-disposition", "")
    check("Content-Disposition has hermux-backup-*.tar.gz", "attachment;" in cd and "hermux-backup-" in cd and ".tar.gz" in cd, cd)

    names_no_keys = tar_names(r.content)
    check("export includes core files & profile files", {
        "config.yaml", "state.db", "SOUL.md", "memories/MEMORY.md",
        "skills/demo/SKILL.md", "profiles/work/config.yaml",
        "profiles/work/memories/USER.md", "hermes-mobile-settings.json",
    }.issubset(names_no_keys))
    check("export excludes bulk dirs & temp suffixes", not any(
        n.startswith(("hermes-agent/", "cache/", "logs/", "plugins/")) or n.endswith((".bak", ".pid", ".log"))
        for n in names_no_keys
    ))
    check("export excludes all key/credential files when include_keys=False", not any(
        n in (".env", ".env.local", "auth.json", ".anthropic_oauth.json", "oauth_token.json", "google_client_secret.json", "cert.pem", "profiles/work/.env")
        for n in names_no_keys
    ))
    check("export skips external symlinks", "memories/escape.md" not in names_no_keys)
    check("export excludes non-allowlisted files like mobile/app-settings.json and .hermes-version", (
        "mobile/app-settings.json" not in names_no_keys
        and ".hermes-version" not in names_no_keys
        and "profiles/work/.extra-meta" not in names_no_keys
    ))
    r_insp_clean = client.post(f"{BASE}/inspect", content=r.content, headers={"Content-Type": "application/gzip"})
    insp_clean = r_insp_clean.json()
    check("inspect on Hermux export (no keys) yields skipped == 0 and unpacked_bytes > 0", (
        r_insp_clean.status_code == 200
        and insp_clean.get("valid") is True
        and insp_clean.get("skipped") == 0
        and isinstance(insp_clean.get("unpacked_bytes"), int)
        and insp_clean.get("unpacked_bytes", 0) > 0
    ), str(insp_clean))

    exported_settings = json.loads(tar_read(r.content, "hermes-mobile-settings.json").decode("utf-8"))
    check("exported settings sanitized and hm.yolo.v1 stripped", (
        exported_settings.get("app") == "hermes-mobile"
        and exported_settings.get("settings") == {"hm.theme": "light", "hm.textScale": "1.1"}
    ))

    # 2. Export with keys=True
    r_keys = client.post(f"{BASE}/export", json={"include_keys": True, "settings": dirty_settings})
    check("POST /backup/export include_keys=True returns 200", r_keys.status_code == 200, f"status={r_keys.status_code}")
    names_with_keys = tar_names(r_keys.content)
    check("export includes .env, auth.json, .anthropic_oauth.json when include_keys=True", {
        ".env", "auth.json", ".anthropic_oauth.json", "profiles/work/.env",
    }.issubset(names_with_keys))
    archive_with_keys = r_keys.content

    # 2b. Export with encoding="base64" (Android bridge path)
    r_b64 = client.post(f"{BASE}/export", json={"include_keys": False, "settings": dirty_settings, "encoding": "base64"})
    check("POST /backup/export encoding=base64 returns valid JSON archive", (
        r_b64.status_code == 200
        and r_b64.json().get("filename", "").startswith("hermux-backup-")
        and "config.yaml" in tar_names(base64.b64decode(r_b64.json()["data_base64"]))
    ))

    # 3. Inspect exported archive (with keys)
    r_insp = client.post(f"{BASE}/inspect", content=archive_with_keys, headers={"Content-Type": "application/gzip"})
    insp = r_insp.json()
    check("POST /backup/inspect returns valid preview", (
        r_insp.status_code == 200
        and insp.get("valid") is True
        and insp.get("chats_db") is True
        and insp.get("memories") == 2
        and insp.get("skills") == 1
        and insp.get("profiles") == ["work"]
        and insp.get("has_keys") is True
        and insp.get("has_app_settings") is True
        and insp.get("skipped") == 0
        and insp.get("size_bytes") == len(archive_with_keys)
        and insp.get("unpacked_bytes", 0) > 0
    ), str(insp))

    # 3b. Inspect via JSON base64 payload (Android bridge path)
    r_insp_b64 = client.post(f"{BASE}/inspect", json={"data_base64": base64.b64encode(archive_with_keys).decode("ascii")})
    check("POST /backup/inspect accepts JSON base64 payload", r_insp_b64.status_code == 200 and r_insp_b64.json().get("valid") is True)

    # 4. Round-trip import into fresh home (restore_keys=False by default)
    current_home[0] = dst_home
    r_imp = client.post(f"{BASE}/import", content=archive_with_keys, headers={"Content-Type": "application/gzip"})
    imp = r_imp.json()
    check("POST /backup/import (default restore_keys=False) succeeds", (
        r_imp.status_code == 200
        and imp.get("ok") is True
        and imp.get("restored_keys") is False
        and imp.get("profiles") == ["work"]
        and imp.get("app_settings") == {"hm.theme": "light", "hm.textScale": "1.1"}
    ), str(imp))
    check("core data files restored to fresh home", (
        (dst_home / "config.yaml").read_text(encoding="utf-8") == "model: test-model\n"
        and (dst_home / "state.db").read_bytes() == b"SQLite format 3\x00demo"
        and (dst_home / "memories" / "MEMORY.md").read_text(encoding="utf-8") == "- likes tea\n"
        and (dst_home / "skills" / "demo" / "SKILL.md").read_text(encoding="utf-8") == "# Demo Skill\n"
        and (dst_home / "profiles" / "work" / "config.yaml").read_text(encoding="utf-8") == "model: work-model\n"
        and (dst_home / "profiles" / "work" / "memories" / "USER.md").read_text(encoding="utf-8") == "- work user\n"
    ))
    check("keys NOT restored when restore_keys=False", (
        not (dst_home / ".env").exists()
        and not (dst_home / "auth.json").exists()
        and not (dst_home / ".anthropic_oauth.json").exists()
        and not (dst_home / "profiles" / "work" / ".env").exists()
    ))
    saved_app = app_settings.read_settings(dst_home / "mobile" / "app-settings.json")
    check("sanitized app_settings persisted via app_settings.write_settings", saved_app["settings"] == {"hm.theme": "light", "hm.textScale": "1.1"})
    check("staging and rollback dirs cleaned up", not any(
        p.name.startswith((".backup-import-stage.", ".backup-rollback.")) for p in dst_home.iterdir()
    ))

    # 5. Round-trip import with restore_keys=True verifies 0o600 permissions
    r_imp_k = client.post(f"{BASE}/import?restore_keys=true", content=archive_with_keys, headers={"Content-Type": "application/gzip"})
    imp_k = r_imp_k.json()
    check("POST /backup/import?restore_keys=true succeeds", r_imp_k.status_code == 200 and imp_k.get("restored_keys") is True)
    env_mode = stat.S_IMODE(os.lstat(dst_home / ".env").st_mode)
    auth_mode = stat.S_IMODE(os.lstat(dst_home / "auth.json").st_mode)
    oauth_mode = stat.S_IMODE(os.lstat(dst_home / ".anthropic_oauth.json").st_mode)
    work_env_mode = stat.S_IMODE(os.lstat(dst_home / "profiles" / "work" / ".env").st_mode)
    check("restored key files have 0o600 permissions", (
        env_mode == 0o600 and auth_mode == 0o600 and oauth_mode == 0o600 and work_env_mode == 0o600
    ), f"modes={oct(env_mode)},{oct(auth_mode)},{oct(oauth_mode)},{oct(work_env_mode)}")

    # 6. Security negative tests
    # 6a. Corrupt / non-gzip rejected with 400
    r_bad = client.post(f"{BASE}/inspect", content=b"not a gzip archive", headers={"Content-Type": "application/gzip"})
    check("corrupt archive rejected with 400", r_bad.status_code == 400, f"status={r_bad.status_code}")

    # 6b. Path traversal (../evil) rejected on inspect and import
    traversal_tar = make_tar_gz([("../evil.txt", "boom", "reg")])
    r_tr1 = client.post(f"{BASE}/inspect", content=traversal_tar, headers={"Content-Type": "application/gzip"})
    r_tr2 = client.post(f"{BASE}/import", content=traversal_tar, headers={"Content-Type": "application/gzip"})
    check("path traversal ../evil rejected with 400", r_tr1.status_code == 400 and r_tr2.status_code == 400)
    check("traversal file never written", not (dst_home.parent / "evil.txt").exists())

    # 6c. Absolute path (/etc/passwd) rejected
    abs_tar = make_tar_gz([("/etc/passwd", "root:x:0:0", "reg")])
    r_abs1 = client.post(f"{BASE}/inspect", content=abs_tar, headers={"Content-Type": "application/gzip"})
    r_abs2 = client.post(f"{BASE}/import", content=abs_tar, headers={"Content-Type": "application/gzip"})
    check("absolute path /etc/passwd rejected with 400", r_abs1.status_code == 400 and r_abs2.status_code == 400)

    # 6d. Symlink and hardlink entries rejected
    sym_tar = make_tar_gz([("memories/link.md", "/etc/passwd", "sym")])
    lnk_tar = make_tar_gz([("config.yaml", "a: 1\n", "reg"), ("memories/hard.md", "config.yaml", "lnk")])
    r_sym = client.post(f"{BASE}/inspect", content=sym_tar, headers={"Content-Type": "application/gzip"})
    r_lnk = client.post(f"{BASE}/import", content=lnk_tar, headers={"Content-Type": "application/gzip"})
    check("symlink entry rejected with 400", r_sym.status_code == 400, f"status={r_sym.status_code}")
    check("hardlink entry rejected with 400", r_lnk.status_code == 400, f"status={r_lnk.status_code}")

    # 6e. Disallowed code-execution paths skipped & never written
    sec_home = root / "sec_home"
    current_home[0] = sec_home
    mixed_tar = make_tar_gz([
        ("./config.yaml", "safe: true\n", "reg"),
        ("plugins/hermes-mobile/evil.py", "print('pwn')\n", "reg"),
        ("hermes-agent/run.py", "print('pwn')\n", "reg"),
        (".bashrc", "echo pwn\n", "reg"),
        ("bin/tool", "pwn\n", "reg"),
        ("scripts/hook.sh", "pwn\n", "reg"),
    ])
    r_mix_i = client.post(f"{BASE}/inspect", content=mixed_tar, headers={"Content-Type": "application/gzip"})
    check("disallowed paths counted in skipped on inspect", r_mix_i.status_code == 200 and r_mix_i.json().get("skipped") == 5 and r_mix_i.json().get("files") == 1)
    r_mix_imp = client.post(f"{BASE}/import", content=mixed_tar, headers={"Content-Type": "application/gzip"})
    check("disallowed paths skipped & never written on import", (
        r_mix_imp.status_code == 200
        and r_mix_imp.json().get("skipped") == 5
        and (sec_home / "config.yaml").exists()
        and not (sec_home / "plugins" / "hermes-mobile" / "evil.py").exists()
        and not (sec_home / "hermes-agent" / "run.py").exists()
        and not (sec_home / ".bashrc").exists()
        and not (sec_home / "bin" / "tool").exists()
        and not (sec_home / "scripts" / "hook.sh").exists()
    ))

    # 6f. Oversized upload & gzip bomb rejected with 413
    check("MAX_UPLOAD_BYTES default is 50 MiB", backup_mod.MAX_UPLOAD_BYTES == 50 * 1024 * 1024)
    check("MAX_UNPACKED_BYTES default is 200 MiB", backup_mod.MAX_UNPACKED_BYTES == 200 * 1024 * 1024)
    check("MAX_ENTRIES default is 10000", backup_mod.MAX_ENTRIES == 10_000)

    orig_upload = backup_mod.MAX_UPLOAD_BYTES
    orig_unpacked = backup_mod.MAX_UNPACKED_BYTES
    try:
        backup_mod.MAX_UPLOAD_BYTES = 128
        r_big = client.post(f"{BASE}/inspect", content=archive_with_keys, headers={"Content-Type": "application/gzip"})
        check("oversized upload rejected with 413", r_big.status_code == 413, f"status={r_big.status_code}")

        backup_mod.MAX_UPLOAD_BYTES = orig_upload
        backup_mod.MAX_UNPACKED_BYTES = 64 * 1024  # 64 KiB cap for fast bomb test
        # Highly compressible 256 KiB of zeros -> tiny gzip (<1 KiB) exceeding unpacked cap
        bomb_tar = make_tar_gz([("memories/bomb.md", b"\x00" * (256 * 1024), "reg")])
        check("gzip bomb compressed size is tiny", len(bomb_tar) < 2048)
        r_bomb1 = client.post(f"{BASE}/inspect", content=bomb_tar, headers={"Content-Type": "application/gzip"})
        r_bomb2 = client.post(f"{BASE}/import", content=bomb_tar, headers={"Content-Type": "application/gzip"})
        check("gzip bomb rejected with 413 on inspect & import", r_bomb1.status_code == 413 and r_bomb2.status_code == 413)
    finally:
        backup_mod.MAX_UPLOAD_BYTES = orig_upload
        backup_mod.MAX_UNPACKED_BYTES = orig_unpacked

    # 6g. Decompression-ratio / zip-bomb guard under default limits (50 MiB upload, 200 MiB unpacked)
    check("MAX_DECOMPRESS_RATIO default is 100", backup_mod.MAX_DECOMPRESS_RATIO == 100)
    check("MIN_RATIO_CHECK_BYTES default is 1 MiB", backup_mod.MIN_RATIO_CHECK_BYTES == 1 * 1024 * 1024)
    ratio_bomb = make_tar_gz([("memories/zeros.md", b"\x00" * (4 * 1024 * 1024), "reg")])
    check("ratio bomb fits well under upload limit with >100x ratio", len(ratio_bomb) < 16 * 1024)
    ratio_err_i = None
    try:
        backup_mod.inspect_backup(ratio_bomb)
    except backup_mod.BackupError as exc:
        ratio_err_i = exc
    check(
        "high-ratio zero-filled tar.gz rejected by inspect_backup with BackupError(413)",
        ratio_err_i is not None and ratio_err_i.status_code == 413 and "ratio" in str(ratio_err_i).lower(),
        str(ratio_err_i),
    )
    ratio_err_imp = None
    try:
        backup_mod.import_backup(root / "ratio_home", ratio_bomb)
    except backup_mod.BackupError as exc:
        ratio_err_imp = exc
    check(
        "high-ratio zero-filled tar.gz rejected by import_backup with BackupError(413)",
        ratio_err_imp is not None and ratio_err_imp.status_code == 413 and "ratio" in str(ratio_err_imp).lower(),
        str(ratio_err_imp),
    )
    r_rb1 = client.post(f"{BASE}/inspect", content=ratio_bomb, headers={"Content-Type": "application/gzip"})
    r_rb2 = client.post(f"{BASE}/import", content=ratio_bomb, headers={"Content-Type": "application/gzip"})
    check("ratio bomb rejected with HTTP 413 on /inspect & /import", r_rb1.status_code == 413 and r_rb2.status_code == 413)
    # Small compressible archives under 1 MiB unpacked threshold remain allowed
    small_zeros = make_tar_gz([("memories/small.md", b"\x00" * (512 * 1024), "reg")])
    r_sz = client.post(f"{BASE}/inspect", content=small_zeros, headers={"Content-Type": "application/gzip"})
    check("compressible backup under 1 MiB unpacked threshold still passes", r_sz.status_code == 200 and r_sz.json().get("valid") is True)

print(f"\n{'PASS' if not fails else 'FAIL'} ({fails} failed)")
sys.exit(1 if fails else 0)
