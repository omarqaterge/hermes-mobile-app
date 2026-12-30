#!/usr/bin/env python3
"""App preferences persistence (`GET /prefs`, `PUT /prefs`), no phone needed: thread-pool plain defs,
round-trip order/folders, `at` conflict resolution, per-profile isolation, concurrent threaded write safety,
stat-keyed cache hit/invalidation on external edits, and fail-open on missing or corrupt files.
    python3 tools/test_prefs.py
"""
import importlib.util
import inspect
import json
import os
import sys
import tempfile
import threading
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
home = tempfile.mkdtemp(prefix="hm-prefs-")
os.environ["HOME"] = home
os.environ["HERMES_HOME"] = os.path.join(home, ".hermes")
fails = 0


def check(name, ok, detail=""):
    global fails
    print(("PASS  " if ok else "FAIL  ") + name + (f"  ({detail})" if not ok and detail != "" else ""))
    fails += 0 if ok else 1


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


try:
    import fastapi  # noqa: F401
except ImportError:
    class _Router:
        def __getattr__(self, _name):
            return lambda *a, **k: (lambda f: f)

    class _FieldDefault:
        def __init__(self, default_factory=None):
            self.default_factory = default_factory

    def _Field(*, default_factory=None):
        return _FieldDefault(default_factory=default_factory)

    class _BaseModel:
        def __init__(self, **kw):
            for k, v in getattr(self.__class__, "__annotations__", {}).items():
                if k in kw:
                    val = kw[k]
                elif hasattr(self.__class__, k):
                    default = getattr(self.__class__, k)
                    if isinstance(default, _FieldDefault) and default.default_factory is not None:
                        val = default.default_factory()
                    else:
                        val = list(default) if isinstance(default, list) else default
                else:
                    val = None
                setattr(self, k, val)

        def model_dump(self):
            out = {}
            for k in getattr(self.__class__, "__annotations__", {}):
                v = getattr(self, k)
                if isinstance(v, list):
                    out[k] = [x.model_dump() if hasattr(x, "model_dump") else x for x in v]
                elif isinstance(v, dict):
                    out[k] = {dk: list(dv) if isinstance(dv, list) else dv for dk, dv in v.items()}
                elif hasattr(v, "model_dump"):
                    out[k] = v.model_dump()
                else:
                    out[k] = v
            return out

    sys.modules["fastapi"] = types.SimpleNamespace(APIRouter=_Router, HTTPException=Exception, Request=object)
    sys.modules["pydantic"] = types.SimpleNamespace(BaseModel=_BaseModel, Field=_Field)

papi = load("plugin_api_prefs", ROOT / "hermes-plugin" / "hermes-mobile" / "dashboard" / "plugin_api.py")
papi._slow_all = lambda: None
prefs_path = Path(home) / ".hermes" / "mobile" / "prefs.json"
papi._PREFS = prefs_path

print("route shape and empty state")
check("get_prefs and put_prefs are plain functions so they run off the event loop",
      not inspect.iscoroutinefunction(papi.get_prefs) and not inspect.iscoroutinefunction(papi.put_prefs))
check("missing prefs file fails open to None order", papi.get_prefs() == {"order": None}, papi.get_prefs())

print("round-trip and at conflict resolution")
folder = papi.ChatFolderPrefs(id="f1", name="Work", chatIds=["c1", "c2"], collapsed=True, projectId="proj-1")
first = papi.OrderPrefs(pinned=["c1"], manual=["c1", "c2", "c3"], folders=[folder], projectChats={"proj-1": ["c1", "c3"]}, at=1000)
res = papi.put_prefs(first)
check("put_prefs stores and returns full order payload including projectChats",
      res["order"] == first.model_dump() and papi.get_prefs()["order"] == first.model_dump() and res["order"]["projectChats"] == {"proj-1": ["c1", "c3"]}, res)

stale = papi.OrderPrefs(pinned=["old"], manual=None, folders=[], at=999)
stale_res = papi.put_prefs(stale)
check("older at is ignored and existing order is returned",
      stale_res["order"]["at"] == 1000 and stale_res["order"]["pinned"] == ["c1"], stale_res)

same_at = papi.OrderPrefs(pinned=["c1", "c2"], manual=["c2", "c1"], folders=[], at=1000)
same_res = papi.put_prefs(same_at)
check("equal at replaces existing order",
      same_res["order"] == same_at.model_dump() and papi.get_prefs()["order"] == same_at.model_dump(), same_res)

newer = papi.OrderPrefs(pinned=["c9"], manual=["c9"], folders=[], at=2000)
newer_res = papi.put_prefs(newer)
check("newer at wins",
      newer_res["order"] == newer.model_dump() and papi.get_prefs()["order"] == newer.model_dump(), newer_res)

print("per-profile isolation")
work_prefs = papi.OrderPrefs(pinned=["w1"], manual=["w1", "w2"], folders=[], at=500)
res_work = papi.put_prefs(work_prefs, profile="work")
check("work profile stores independently from default",
      res_work["order"] == work_prefs.model_dump()
      and papi.get_prefs(profile="work")["order"] == work_prefs.model_dump()
      and papi.get_prefs()["order"] == newer.model_dump()
      and papi.get_prefs(profile="other") == {"order": None},
      (res_work, papi.get_prefs(), papi.get_prefs(profile="other")))

print("caller mutation isolation and stat cache")
got = papi.get_prefs()
got["order"]["pinned"].append("mutated")
check("mutating returned dict does not poison prefs cache",
      papi.get_prefs()["order"]["pinned"] == ["c9"], papi.get_prefs())

parse_count = [0]
real_loads = papi.json.loads


def _counting_loads(s, *a, **kw):
    parse_count[0] += 1
    return real_loads(s, *a, **kw)


papi.json.loads = _counting_loads
try:
    for _ in range(5):
        papi.get_prefs()
        papi.get_prefs(profile="work")
    check("unchanged prefs.json hits stat cache without re-parsing", parse_count[0] == 0, parse_count[0])

    # External edit via atomic rename (new inode + new content)
    ext_data = {
        "default": {"order": {"pinned": ["ext-1"], "manual": None, "folders": [], "at": 3000}},
        "work": {"order": work_prefs.model_dump()},
    }
    ext_tmp = prefs_path.with_name("external.tmp")
    ext_tmp.write_text(json.dumps(ext_data), encoding="utf-8")
    ext_tmp.replace(prefs_path)
    after_ext = papi.get_prefs()
    check("external atomic replace invalidates cache and reloads once",
          parse_count[0] == 1 and after_ext["order"]["pinned"] == ["ext-1"],
          (parse_count[0], after_ext))

    # External in-place edit (same inode, different size/mtime)
    ext_data["default"]["order"]["pinned"] = ["ext-1", "ext-2-longer"]
    ext_data["default"]["order"]["at"] = 3001
    prefs_path.write_text(json.dumps(ext_data), encoding="utf-8")
    after_inplace = papi.get_prefs()
    check("external in-place write invalidates cache",
          parse_count[0] == 2 and after_inplace["order"]["pinned"] == ["ext-1", "ext-2-longer"],
          (parse_count[0], after_inplace))
    # Subsequent read hits cache again
    papi.get_prefs()
    check("subsequent read after external reload hits cache again", parse_count[0] == 2, parse_count[0])
finally:
    papi.json.loads = real_loads

print("corrupt and removed file fail-open")
prefs_path.write_text("{corrupt json", encoding="utf-8")
check("corrupt JSON fails open and does not serve stale cached data",
      papi.get_prefs() == {"order": None} and papi._read_prefs() == {}, papi.get_prefs())
prefs_path.write_text("[1, 2, 3]", encoding="utf-8")
check("non-object JSON fails open",
      papi.get_prefs() == {"order": None} and papi._read_prefs() == {}, papi.get_prefs())
recovered = papi.OrderPrefs(pinned=["ok"], manual=None, folders=[], at=4000)
papi.put_prefs(recovered)
check("put_prefs recovers cleanly from a corrupt file",
      papi.get_prefs()["order"] == recovered.model_dump(), papi.get_prefs())
prefs_path.unlink()
check("deleted prefs file fails open without serving stale cache",
      papi.get_prefs() == {"order": None}, papi.get_prefs())

print("concurrent threaded put_prefs safety")
workers = 12
rounds = 5
barrier = threading.Barrier(workers)
errors = []


def _worker(idx: int):
    try:
        barrier.wait(timeout=5)
        for r in range(1, rounds + 1):
            papi.put_prefs(papi.OrderPrefs(pinned=[f"p-{idx}-{r}"], manual=None, folders=[], at=r * 10), profile=f"p-{idx}")
            papi.put_prefs(papi.OrderPrefs(pinned=[f"shared-{idx}-{r}"], manual=None, folders=[], at=r * 100 + idx), profile="shared")
    except Exception as exc:
        errors.append(exc)


threads = [threading.Thread(target=_worker, args=(i,)) for i in range(workers)]
for t in threads:
    t.start()
for t in threads:
    t.join(timeout=15)

on_disk = json.loads(prefs_path.read_text(encoding="utf-8"))
leftover_tmp = [p.name for p in prefs_path.parent.iterdir() if p.name.endswith(".tmp")]
all_profiles_ok = all(
    papi.get_prefs(profile=f"p-{i}")["order"] == {"pinned": [f"p-{i}-{rounds}"], "manual": None, "folders": [], "projectChats": {}, "at": rounds * 10}
    for i in range(workers)
)
shared_top = papi.get_prefs(profile="shared")["order"]
expected_shared_at = rounds * 100 + (workers - 1)
check("concurrent threaded writes succeed with zero errors and no lost profiles",
      not errors and all_profiles_ok and len(on_disk) == workers + 1,
      (errors, len(on_disk), all_profiles_ok))
check("concurrent writes on the same profile keep highest at",
      shared_top is not None and shared_top["at"] == expected_shared_at, shared_top)
check("no leftover .tmp files remain after concurrent writes", not leftover_tmp, leftover_tmp)

print("FAILED" if fails else "ALL PASSED")
sys.exit(1 if fails else 0)
