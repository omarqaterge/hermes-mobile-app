"""Setup check's phone-access probe (dashboard/plugin_api.py phone_access_now and the GET /phone-access cache).

On the phone the Termux:API row flipped to "Hermes can't reach it" for one check and back to ✓ on the next: a single
termux-battery-status call that didn't answer (the Termux:API app waking up) counted as "not set up". One retry.
Run: python3 tools/test_phone_access.py (needs fastapi, like the other REST tests; skipped without it)."""
import importlib.util
import os
import subprocess
import sys
import tempfile
import types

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
spec = importlib.util.spec_from_file_location("plugin_api_pa", os.path.join(PLUGIN, "dashboard", "plugin_api.py"))
api = importlib.util.module_from_spec(spec)
sys.modules["plugin_api_pa"] = api
spec.loader.exec_module(api)

fake_cmd = os.path.join(tempfile.mkdtemp(), "termux-battery-status")
open(fake_cmd, "w").close()
import shutil  # noqa: E402  (phone_access_now imports it inside: patch the module itself)

shutil_which = shutil.which
shutil.which = lambda name: fake_cmd if name == "termux-battery-status" else shutil_which(name)
api._RISH = types.SimpleNamespace(exists=lambda: False)

real_run = subprocess.run


def runner(answers):
    calls = []

    def run(cmd, **kw):
        if cmd and cmd[0] == fake_cmd:
            calls.append(cmd)
            a = answers[min(len(calls), len(answers)) - 1]
            if a == "timeout":
                raise subprocess.TimeoutExpired(cmd, kw.get("timeout", 0))
            return subprocess.CompletedProcess(cmd, 0, stdout=a, stderr="")
        return real_run(cmd, **kw)

    return run, calls


print("Termux:API probe")
run, calls = runner(['{"percentage": 80}'])
subprocess.run = run
check("answers at once → reachable, one call", api.phone_access_now()["termux_api"] is True and len(calls) == 1, str(len(calls)))

run, calls = runner(["timeout", '{"percentage": 80}'])
subprocess.run = run
check("first call doesn't answer, the retry does → reachable", api.phone_access_now()["termux_api"] is True and len(calls) == 2, str(len(calls)))

run, calls = runner(["", '{"percentage": 80}'])
subprocess.run = run
check("first call answers empty, the retry works → reachable", api.phone_access_now()["termux_api"] is True)

run, calls = runner(["timeout", "timeout", "timeout"])
subprocess.run = run
check("never answers → not reachable, gives up after 2 tries", api.phone_access_now()["termux_api"] is False and len(calls) == 2, str(len(calls)))
subprocess.run = real_run
shutil.which = shutil_which

print("Shizuku rish probe")
from pathlib import Path  # noqa: E402

tmp_rish = Path(tempfile.mkdtemp())
home_rish = tmp_rish / "home_rish"
usr_rish = tmp_rish / "usr_rish"
missing_rish = tmp_rish / "missing_rish"
home_rish.write_text("#!/bin/sh\n")
usr_rish.write_text("#!/bin/sh\n")

# Avoid real termux-battery-status calls during Shizuku probe tests
shutil.which = lambda name: None if name == "termux-battery-status" else shutil_which(name)


def rish_runner(by_path):
    """by_path: {str(path): list of (rc, stdout, stderr) | 'timeout' | 'oserror'}"""
    seen = []

    def run(cmd, **kw):
        exe = cmd[0] if cmd else ""
        if exe in by_path:
            seen.append((cmd, kw))
            items = by_path[exe]
            idx = sum(1 for c, _ in seen if c[0] == exe) - 1
            item = items[min(idx, len(items) - 1)]
            if item == "timeout":
                raise subprocess.TimeoutExpired(cmd, kw.get("timeout", 0))
            if item == "oserror":
                raise OSError("Exec format error")
            rc, out, err = item
            return subprocess.CompletedProcess(cmd, rc, stdout=out, stderr=err)
        return real_run(cmd, **kw)

    return run, seen


diag_mod = api._diag_mod()


def last_diag_lines():
    return diag_mod.read_lines([diag_mod.log_path()])


# 1. Missing both → "missing" + diag recorded
diag_mod.clear()
api._preferred_rish = None
api._RISH = missing_rish
api._RISH_USR = missing_rish
res = api.phone_access_now()
lines = last_diag_lines()
check("no rish in either path → missing", res["shizuku"] == "missing", res)
check("missing records privacy-safe diag event", any("shizuku check result=missing src=none why=missing" in l for l in lines), lines)

# 2. ~/bin/rish missing, $PREFIX/bin/rish works → ok, passes stdin=DEVNULL & RISH_APPLICATION_ID=com.termux
diag_mod.clear()
api._preferred_rish = None
api._RISH = missing_rish
api._RISH_USR = usr_rish
old_app_id = os.environ.pop("RISH_APPLICATION_ID", None)
run, seen = rish_runner({str(usr_rish): [(0, "uid=2000(shell) gid=2000(shell)\n", "")]})
subprocess.run = run
res = api.phone_access_now()
check("fallback to $PREFIX/bin/rish when ~/bin/rish is missing", res["shizuku"] == "ok" and len(seen) == 1 and seen[0][0][0] == str(usr_rish), (res, seen))
check("passes stdin=DEVNULL to rish", seen[0][1].get("stdin") is subprocess.DEVNULL, seen[0][1])
check("defaults RISH_APPLICATION_ID=com.termux in env", (seen[0][1].get("env") or {}).get("RISH_APPLICATION_ID") == "com.termux", seen[0][1].get("env"))
check("no failure diag event when ok", not any("shizuku check" in l for l in last_diag_lines()), last_diag_lines())

# 2b. Existing RISH_APPLICATION_ID is preserved (not overwritten)
os.environ["RISH_APPLICATION_ID"] = "com.custom.termux"
run, seen = rish_runner({str(usr_rish): [(0, "uid=2000(shell)\n", "")]})
subprocess.run = run
api.phone_access_now()
check("preserves existing RISH_APPLICATION_ID", (seen[0][1].get("env") or {}).get("RISH_APPLICATION_ID") == "com.custom.termux")
if old_app_id is None:
    os.environ.pop("RISH_APPLICATION_ID", None)
else:
    os.environ["RISH_APPLICATION_ID"] = old_app_id

# 3. Both exist: ~/bin/rish succeeds → stops immediately, doesn't call $PREFIX/bin/rish
api._preferred_rish = None
api._RISH = home_rish
api._RISH_USR = usr_rish
run, seen = rish_runner({
    str(home_rish): [(0, "uid=2000(shell)\n", "getprop: inaccessible or not found\n")],
    str(usr_rish): [(0, "uid=2000(shell)\n", "")],
})
subprocess.run = run
res = api.phone_access_now()
check("when ~/bin/rish succeeds, stops without trying $PREFIX/bin/rish", res["shizuku"] == "ok" and len(seen) == 1 and seen[0][0][0] == str(home_rish), (res, seen))

# 4. Both exist: ~/bin/rish fails (writable dex), $PREFIX/bin/rish succeeds → ok, and remembers working candidate
api._preferred_rish = None
api._RISH = home_rish
api._RISH_USR = usr_rish
run, seen = rish_runner({
    str(home_rish): [(1, "", "java.lang.SecurityException: Writable dex file '/data/data/com.termux/files/home/bin/rish_shizuku.dex' is not allowed\n")],
    str(usr_rish): [(0, "uid=2000(shell)\n", "")],
})
subprocess.run = run
res = api.phone_access_now()
check("fallback to $PREFIX/bin/rish when ~/bin/rish fails", res["shizuku"] == "ok" and [c[0] for c, _ in seen] == [str(home_rish), str(usr_rish)], (res, seen))
# Next call prefers the working candidate first
run, seen2 = rish_runner({
    str(home_rish): [(1, "", "writable")],
    str(usr_rish): [(0, "uid=2000(shell)\n", "")],
})
subprocess.run = run
res2 = api.phone_access_now()
check("subsequent check prefers the previously working candidate", res2["shizuku"] == "ok" and [c[0] for c, _ in seen2] == [str(usr_rish)], (res2, seen2))

# 5. Root Shizuku mode (uid=0(root)) accepted as ok
api._preferred_rish = None
api._RISH = home_rish
api._RISH_USR = missing_rish
run, seen = rish_runner({str(home_rish): [(0, "uid=0(root) gid=0(root)\n", "")]})
subprocess.run = run
check("uid=0(root) accepted as ok", api.phone_access_now()["shizuku"] == "ok")

# 6. Writable dex → error (NOT off/denied) + privacy-safe diag (no canary leak)
diag_mod.clear()
api._preferred_rish = None
api._RISH = home_rish
api._RISH_USR = missing_rish
run, _ = rish_runner({str(home_rish): [(1, "", "Writable dex file /data/CANARY_SECRET_USER/rish_shizuku.dex is not allowed\n")]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("writable dex classified as error", res["shizuku"] == "error", res)
check("writable dex records diag with closed fields and no canary",
      any("shizuku check result=error rc=1 src=home_bin why=dex_writable" in l for l in lines) and not any("CANARY_SECRET_USER" in l for l in lines), lines)

# 7. OSError executing rish → error
diag_mod.clear()
api._preferred_rish = None
run, _ = rish_runner({str(home_rish): ["oserror"]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("OSError executing rish classified as error", res["shizuku"] == "error", res)
check("OSError records diag why=exec_error", any("shizuku check result=error src=home_bin why=exec_error" in l for l in lines), lines)

# 8. ClassNotFoundException / No such file → error
diag_mod.clear()
api._preferred_rish = None
run, _ = rish_runner({str(home_rish): [(1, "", "java.lang.ClassNotFoundException: rikka.shizuku.shell.ShizukuShellLoader\n")]})
subprocess.run = run
check("ClassNotFoundException classified as error", api.phone_access_now()["shizuku"] == "error")

# 9. Permission denied / TimeoutExpired → denied
diag_mod.clear()
api._preferred_rish = None
run, _ = rish_runner({str(home_rish): [(1, "", "Permission denied\n")]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("Permission denied classified as denied", res["shizuku"] == "denied", res)
check("Permission denied diag why=permission", any("shizuku check result=denied rc=1 src=home_bin why=permission" in l for l in lines), lines)

diag_mod.clear()
api._preferred_rish = None
run, _ = rish_runner({str(home_rish): ["timeout"]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("TimeoutExpired classified as denied", res["shizuku"] == "denied", res)
check("TimeoutExpired diag why=timeout", any("shizuku check result=denied src=home_bin why=timeout" in l for l in lines), lines)

# 10. Request timeout → retries once, then blocked
diag_mod.clear()
api._preferred_rish = None
run, seen = rish_runner({str(home_rish): [(1, "", "Request timeout\n"), (1, "", "Request timeout\n")]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("Request timeout retries once then blocked", res["shizuku"] == "blocked" and len(seen) == 2, (res, len(seen)))
check("Request timeout diag why=request_timeout", any("shizuku check result=blocked rc=1 src=home_bin why=request_timeout" in l for l in lines), lines)

# 11. Harmless getprop: not found + Server is not running → off (NOT error)
diag_mod.clear()
api._preferred_rish = None
run, _ = rish_runner({str(home_rish): [(1, "", "getprop: inaccessible or not found\nServer is not running\n")]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("harmless getprop warning with Server is not running → off, not error", res["shizuku"] == "off", res)
check("not running diag why=not_running", any("shizuku check result=off rc=1 src=home_bin why=not_running" in l for l in lines), lines)

# 12. Empty output → off with why=empty
diag_mod.clear()
api._preferred_rish = None
run, _ = rish_runner({str(home_rish): [(1, "", "")]})
subprocess.run = run
res = api.phone_access_now()
lines = last_diag_lines()
check("empty output → off", res["shizuku"] == "off", res)
check("empty output diag why=empty", any("shizuku check result=off rc=1 src=home_bin why=empty" in l for l in lines), lines)

subprocess.run = real_run
shutil.which = shutil_which

print("plugin __init__ find_rish and prompt")
init_spec = importlib.util.spec_from_file_location("hm_init_pa", os.path.join(PLUGIN, "__init__.py"))
init_mod = importlib.util.module_from_spec(init_spec)
sys.modules["hm_init_pa"] = init_mod
init_spec.loader.exec_module(init_mod)
init_mod.RISH_BIN = missing_rish
init_mod.RISH_USR_BIN = usr_rish
check("__init__.find_rish falls back to $PREFIX/bin/rish", init_mod.find_rish() == usr_rish, init_mod.find_rish())
prompt_usr = init_mod._phone_prompt({"platform": "mobile"})
check("__init__._phone_prompt names the found $PREFIX/bin/rish path", str(usr_rish) in prompt_usr, prompt_usr)
init_mod.RISH_USR_BIN = missing_rish
check("__init__.find_rish returns None when neither exists", init_mod.find_rish() is None)

print("GET /phone-access: cache and one check at a time")
import asyncio  # noqa: E402
import time  # noqa: E402

answers = {"shizuku": "off"}
checks = []


def fake_now():
    checks.append(1)
    time.sleep(0.2)  # rish waiting on Shizuku
    return {"files": True, "termux_api": True, "shizuku": answers["shizuku"]}


api.phone_access_now = fake_now


async def burst():
    return await asyncio.gather(*(api.phone_access() for _ in range(4)))


api._phone_cache.clear()
out = asyncio.run(burst())
check("overlapping requests share one check (no second rish, no second Shizuku prompt)", len(checks) == 1 and all(o["shizuku"] == "off" for o in out), str(len(checks)))
api._phone_cache["t"] -= 16
answers["shizuku"] = "ok"
check("a not-working answer is re-checked after 15 s (the fix shows soon)", asyncio.run(api.phone_access())["shizuku"] == "ok" and len(checks) == 2, str(len(checks)))
api._phone_cache["t"] -= 30
check("a working answer stays cached 60 s", asyncio.run(api.phone_access())["shizuku"] == "ok" and len(checks) == 2, str(len(checks)))
api._phone_cache["t"] -= 35
asyncio.run(api.phone_access())
check("…and is checked again after that", len(checks) == 3, str(len(checks)))
asyncio.run(api.phone_access(refresh=True))
check("refresh=True bypasses the cache", len(checks) == 4, str(len(checks)))

print("FAILED" if fails else "all passed")
sys.exit(1 if fails else 0)
