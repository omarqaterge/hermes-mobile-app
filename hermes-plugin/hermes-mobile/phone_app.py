"""phone_app: Hermes uses a phone app on a hidden screen, so the user keeps using the real one.

The work is done by the app's background host (android/.../bg/BgHost.java), a small program that runs as the shell
user through Shizuku's rish. This module starts it on demand on a port the kernel picks, with a per-start token, and
talks to it over 127.0.0.1 with local authentication (local_auth.py, role bghost, the token as the key): every request
first verifies the host and is then signed, and the token itself is never sent. It asks the user once per app per chat (Hermes's approval gate; /yolo skips it), refuses banking/payment/password/2FA
apps unless the user allowed them in the app's Settings, and tells the phone app what is happening (event `bgapp`).

Made for few model round trips: actions take an element's text instead of a number, several can go in one call
(`steps`), `open` can jump straight to a screen (a link, a share, an intent), and every action answers with the new
screen (or says nothing changed).
"""

from __future__ import annotations

import base64
import functools
import importlib.util
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

HOST_LOG = "/data/local/tmp/hm-bghost.log"  # the host's output; only the shell user can write there
APP_PKG = "com.omarqaterge.hermesmobile"
HOST_CLASS = "com.omarqaterge.hermesmobile.bg.BgHost"
RISH_BIN = Path("/data/data/com.termux/files/home/bin/rish")
RISH_USR_BIN = Path("/data/data/com.termux/files/usr/bin/rish")
_preferred_rish: Optional[Path] = None
PREFS = Path.home() / ".hermes" / "mobile" / "bgapps.json"
SHOT_DIR = Path.home() / ".hermes" / "cache" / "phone_app"
NOTES_DIR = Path.home() / ".hermes" / "mobile" / "app-notes"   # <package>.md: what the model learned about an app
NOTES_MAX = 3000                     # characters kept per app (the newest)
MAX_STEPS = 20

# Apps refused unless the user allowed them (Settings → Background apps). Matched on package name and label, so it is
# best effort: generic words (bank, pay, wallet, authenticator, password…) plus well-known apps from many countries
# whose names don't say what they are.
SENSITIVE = re.compile(
    r"bank|banco|banque|\bpay\b|payment|pay\b|paypal|wallet|money|finance|venmo|zelle|cash ?app|squareup\.cash|klarna"
    r"|affirm|afterpay|chime|sofi|revolut|bunq|monzo|starling|\bn26\b|\bwise\b|transferwise|tikkie|chase|wellsfargo"
    r"|bofa|citibank|citimobile|hsbc|barclays|santander|lloyds|natwest|nubank|mercadopago|paytm|phonepe|paisa|\bupi\b|bhim|alipay|kakaopay"
    r"|\bing\b|\.ing\.|trading|trade|invest|broker|stock|robinhood|etoro|crypto|coin|binance|kraken|metamask|trustwallet"
    r"|ledger|authenticator|\bauthy\b|\b2fa\b|\botp\b|totp|password|passkey|keepass|bitwarden|1password|lastpass"
    r"|dashlane|\bkeeper\b|proton ?pass|enpass|vault|credential|digid|\beid\b|bankid|itsme",
    re.I)

# Set by the plugin's register(): notify(kind, title, body, session, **extra), log(msg) and event(area, name, **fields)
# (one fixed-shape line in the diagnostic log).
notify: Optional[Callable[..., None]] = None
log: Callable[[str], None] = lambda m: None
event: Callable[..., None] = lambda area, name, **fields: None

_lock = threading.RLock()
_token = ""                          # this start's token (the key of its local authentication), "" = no host of ours
_port = 0                            # the port the kernel gave this start, from its LISTENING line
_state: Dict[str, Any] = {}          # {session, pkg, label, at}  (at = owner's last phone_app call)
DEADLINE_S = 10.0                    # how long to wait for a started host to answer
STALE_S = 130.0                      # same as the host's idle timeout: an owner silent this long has let go
STALE_IDLE_S = 20.0                  # owner's turn is over and it has been quiet this long: let go sooner
turn_running: Optional[Callable[[str], bool]] = None   # set by the plugin: is this chat's turn still running?
_granted: set = set()                # (session, pkg) already approved in this chat
_names: Dict[int, str] = {}          # element number -> its text, from the last capture (for the status line)
_last_view = ""                      # the last element list the model was shown (to say "nothing changed")
_apps_cache: Tuple[float, List[dict]] = (0.0, [])


class PhoneAppError(Exception):
    pass


# ── settings ────────────────────────────────────────────────────────────────

def read_prefs() -> dict:
    try:
        d = json.loads(PREFS.read_text())
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def write_prefs(allow_sensitive: bool) -> dict:
    d = read_prefs()
    d["allow_sensitive"] = bool(allow_sensitive)
    PREFS.parent.mkdir(parents=True, exist_ok=True)
    tmp = PREFS.with_suffix(".tmp")
    tmp.write_text(json.dumps(d))
    tmp.replace(PREFS)
    return d


def is_sensitive(pkg: str, label: str = "") -> bool:
    return bool(SENSITIVE.search(pkg.replace("_", " ")) or SENSITIVE.search(label or ""))


MIN_SDK = 34  # VIRTUAL_DISPLAY_FLAG_STEAL_TOP_FOCUS_DISABLED: without it every tap would pull focus off the user's screen


@functools.lru_cache(maxsize=1)
def android_sdk() -> int:
    """The phone's API level (0 = unknown). Checks ANDROID_SDK env and /system/build.prop before getprop."""
    env_sdk = (os.environ.get("ANDROID_SDK") or "").strip()
    if env_sdk.isdigit():
        return int(env_sdk)
    try:
        for line in Path("/system/build.prop").read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("ro.build.version.sdk="):
                val = line.partition("=")[2].strip()
                if val.isdigit():
                    return int(val)
    except OSError:
        pass
    for exe in ("/system/bin/getprop", "getprop"):
        try:
            out = subprocess.run([exe, "ro.build.version.sdk"], capture_output=True, text=True, timeout=3).stdout.strip()
            if out.isdigit():
                return int(out)
        except Exception:
            continue
    return 0


def _rish_candidates() -> List[Path]:
    """Existing Termux rish paths in preference order: ~/bin/rish first, $PREFIX/bin/rish second
    (promoting a previously working candidate while it still matches one of the current paths)."""
    out: List[Path] = []
    seen = set()
    for p in (RISH_BIN, RISH_USR_BIN):
        if p is None:
            continue
        key = str(p)
        if key in seen:
            continue
        seen.add(key)
        try:
            if p.exists():
                out.append(p)
        except OSError:
            continue
    if _preferred_rish is not None and len(out) > 1:
        pref = str(_preferred_rish)
        for i, p in enumerate(out):
            if str(p) == pref:
                if i > 0:
                    out.insert(0, out.pop(i))
                break
    return out


def find_rish() -> Optional[Path]:
    cands = _rish_candidates()
    return cands[0] if cands else None


def availability() -> Tuple[bool, str]:
    if find_rish() is None:
        return False, "Needs Shizuku (rish isn't set up)"
    sdk = android_sdk()
    if 0 < sdk < MIN_SDK:
        return False, "Needs Android 14 or newer"
    return True, ""


# ── app notes ───────────────────────────────────────────────────────────────

def _notes_file(pkg: str) -> Optional[Path]:
    return NOTES_DIR / f"{pkg}.md" if re.fullmatch(r"[A-Za-z0-9_.]+", pkg or "") else None


def read_notes(pkg: str) -> str:
    f = _notes_file(pkg)
    try:
        return f.read_text().strip() if f else ""
    except Exception:
        return ""


def add_note(pkg: str, text: str) -> None:
    """Keep what worked in an app for the next time (shown on open). The newest NOTES_MAX characters stay."""
    f = _notes_file(pkg)
    if not f:
        raise PhoneAppError("no app to write a note for")
    line = " ".join(text.split())[:500]
    if not line:
        raise PhoneAppError("note needs text")
    old = read_notes(pkg)
    body = (old + "\n" if old else "") + f"- {time.strftime('%Y-%m-%d')}: {line}"
    if len(body) > NOTES_MAX:
        body = body[-NOTES_MAX:]
        body = body[body.find("\n") + 1:] if "\n" in body else body
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(body + "\n")
    tmp.replace(f)


# ── host process ───────────────────────────────────────────────────────────

def _rish_env() -> Dict[str, str]:
    env = dict(os.environ)
    env.setdefault("RISH_APPLICATION_ID", "com.termux")
    return env


def _rish_failed_output(text: str) -> bool:
    """True when a non-zero rish call looks like rish/Shizuku itself failed rather than the inner command."""
    lines = []
    for line in (text or "").splitlines():
        low = line.lower()
        if "getprop:" in low and ("not found" in low or "inaccessible" in low):
            continue
        lines.append(line)
    low = "\n".join(lines).lower()
    return any(tok in low for tok in (
        "permission denied", "request timeout", "server is not running", "binder",
        "writable", "securityexception", "classnotfoundexception", "noclassdeffounderror",
        "no such file", "not found", "cannot find",
    ))


def _rish(cmd: str, stdin: str = "", timeout: float = 20) -> str:
    global _preferred_rish
    candidates = _rish_candidates() or [RISH_BIN]
    kw: Dict[str, Any] = {"capture_output": True, "text": True, "timeout": timeout, "env": _rish_env()}
    if stdin:
        kw["input"] = stdin
    else:
        kw["stdin"] = subprocess.DEVNULL
    last_out = ""
    last_err: Optional[BaseException] = None
    for idx, rish in enumerate(candidates):
        has_next = idx + 1 < len(candidates)
        try:
            p = subprocess.run([str(rish), "-c", cmd], **kw)
        except (OSError, subprocess.TimeoutExpired) as e:
            last_err = e
            if has_next:
                continue
            raise
        out = (p.stdout or "") + (p.stderr or "")
        last_out = out
        if p.returncode == 0 and not _rish_failed_output(out):
            _preferred_rish = rish
            return out
        if has_next and (p.returncode in (126, 127) or (p.returncode != 0 and _rish_failed_output(out))):
            continue
        if p.returncode == 0:
            _preferred_rish = rish
        return out
    if last_err is not None:
        raise last_err
    return last_out


def _local_auth():
    """local_auth.py from this folder (the plugin's own; the folder isn't an importable package)."""
    mod = sys.modules.get("hm_local_auth")
    if mod is None:
        spec = importlib.util.spec_from_file_location(
            "hm_local_auth", os.path.join(os.path.dirname(os.path.abspath(__file__)), "local_auth.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        sys.modules["hm_local_auth"] = mod
    return mod


UNVERIFIED = "The background host didn't answer correctly; try again."
# How long the host may take to answer one call, by what it does: scroll_to swipes up to 16 times, each followed by up
# to 1.5 s of settling; open waits up to 10 s for the app's first screen; wait_for up to 12 s; a capture with a picture
# reads the whole screen and encodes it; everything else (one action and its settling, at most 1.5 s) is quick.
DEADLINES = {"/scroll_to": 45.0, "/open": 30.0, "/wait_for": 30.0, "/capture": 20.0}
DEADLINE_DEFAULT = 10.0


class _HostAnswer(Exception):
    """The verified host answered with an HTTP error status."""

    def __init__(self, code: int):
        super().__init__(code)
        self.code = code


def _unverified(why: str) -> None:
    try:
        event("local", "unverified", port="bghost", why=why, side="plugin")
    except Exception:
        pass


def _request(path: str, body: Optional[dict] = None, timeout: Optional[float] = None, raw: bool = False):
    """One request to this start's host: a hello first (the host proves it holds this start's token, for the port it
    listens on), then the request signed with the token, on the same connection. Raises PhoneAppError (UNVERIFIED) for a
    host that doesn't verify (nothing is sent to it), _HostAnswer for an error status, OSError for a broken answer."""
    if not _token or not _port:
        raise PhoneAppError("no background host is running; open the app again")
    la = _local_auth()
    data = json.dumps(body or {}).encode() if body is not None or path not in ("/status",) else None
    try:
        # The call's own bound (DEADLINES), or the caller's shorter one (closing at the end of a turn).
        limit = DEADLINES.get(path, DEADLINE_DEFAULT) if timeout is None else float(timeout)
        s = la.session("bghost", _port, _token, timeout=limit)  # the host sends nothing until the call is done
        a = s.request("POST" if data is not None else "GET", path, data, deadline_s=limit)
    except la.Unverified as e:
        _unverified(e.why)
        raise PhoneAppError(UNVERIFIED) from None
    if a.status >= 300:
        raise _HostAnswer(a.status)
    return a.body if raw else json.loads(a.body.decode() or "{}")


def _alive() -> bool:
    """This start's host answers the hello with this start's token on its own port. Nothing is sent but the hello."""
    if not _token or not _port:
        return False
    la = _local_auth()
    try:
        la.session("bghost", _port, _token, timeout=2).close()
        return True
    except la.Unverified:
        return False


def _apk_path() -> str:
    out = _rish(f"pm path {APP_PKG}")
    for line in out.splitlines():
        if line.startswith("package:") and line.endswith(".apk"):
            return line[len("package:"):].strip()
    if "Server is not running" in out or "not running" in out.lower():
        raise PhoneAppError("Shizuku isn't running. Ask the user to open Shizuku and start it, then try again.")
    raise PhoneAppError("The Hermux app isn't installed (or Shizuku can't see it).")


_LISTENING = re.compile(r"LISTENING ([0-9]{1,5}) ([0-9a-f]{8})")
_LISTENING_OLD = re.compile(r"LISTENING [0-9]{1,5}")  # a host from an app older than local authentication: no key id
OLD_APP = "The Hermux app on this phone is older than its Hermes plugin. Ask the user to update the Hermux app, then try again."
OLD_APP_AFTER_S = 2.0  # a line without a key id must stay the only one this long (it may be left from an earlier start)


def listening_port(text: str, kid: str) -> int:
    """The port of the host's ``LISTENING <port> <kid>`` line that names ``kid`` (this start's token), else 0: a line
    left from another start names another key id and never counts."""
    for line in (text or "").splitlines():
        m = _LISTENING.fullmatch(line.strip())
        if m and m.group(2) == kid and 1024 <= int(m.group(1)) <= 65535:
            return int(m.group(1))
    return 0


def ensure_host() -> None:
    """Start the background host if this start's host doesn't verify (it exits by itself after 2 idle minutes).

    A host that doesn't answer the hello with our token is not ours to use: any host left from before is stopped
    (its token is lost anyway) and a fresh one starts, with a new token, on a port the kernel picks. Its port comes
    from its own LISTENING line, which names its token's key id, in a file only the shell user can write."""
    global _token, _port
    with _lock:
        if _alive():
            return
        ok, why = availability()
        if not ok:
            raise PhoneAppError(why)
        apk = _apk_path()
        la = _local_auth()
        tok = secrets.token_hex(24)
        kid = la.kid(tok)
        _token, _port = "", 0
        # The token and HM_AUTH=mac (only signed requests, never the raw token) go in on stdin, never on a command
        # line. Port 0: the kernel picks a free one. The host closes rish's pipes, so rish returns at once.
        # A host from before (its token is lost, or it didn't prove it) is stopped first, in a call of its own: this
        # start's command line names the host's class, so the pattern would match it too.
        _rish("pkill -f 'app_process.*[B]gHost'", timeout=10)
        script = ("read -r T; read -r A; cd /data/local/tmp; (HM_TOKEN=$T HM_AUTH=$A "
                  "CLASSPATH=" + apk + " setsid nohup app_process / " + HOST_CLASS + " 0 </dev/null >" + HOST_LOG
                  + " 2>&1 &)")
        try:
            _rish(script, stdin=tok + "\nmac\n", timeout=20)
        except subprocess.TimeoutExpired:
            pass
        deadline = time.time() + DEADLINE_S
        tail = ""
        old_since = None
        while time.time() < deadline:
            try:
                tail = _rish("tail -n 20 " + HOST_LOG, timeout=5)
            except subprocess.TimeoutExpired:
                tail = ""
            port = listening_port(tail, kid)
            if port:
                _token, _port = tok, port
                if _alive():
                    return
                _token, _port = "", 0
                break  # it named our key id but didn't prove it: not ours to use
            if "Android 14" in tail or "HM_TOKEN missing" in tail:
                break
            if any(_LISTENING_OLD.fullmatch(l.strip()) for l in tail.splitlines()):
                old_since = old_since or time.time()
                if time.time() - old_since >= OLD_APP_AFTER_S:
                    # It takes only the raw token, which this plugin never sends: stop it and say what to do.
                    _rish("pkill -f 'app_process.*[B]gHost'", timeout=10)
                    raise PhoneAppError(OLD_APP)
            time.sleep(0.4)
        if "Android 14" in tail:
            raise PhoneAppError("Background apps need Android 14 or newer.")
        if listening_port(tail, kid):
            _unverified("bad_proof")
            raise PhoneAppError(UNVERIFIED)
        said = " ".join(l for l in tail.splitlines() if not l.startswith("LISTENING"))
        raise PhoneAppError("The background host didn't start: " + " ".join(said.split())[-300:])


def call(path: str, body: Optional[dict] = None) -> dict:
    try:
        r = _request(path, body)
    except _HostAnswer as e:
        if e.code == 404:  # the plugin is newer than the app on the phone
            raise PhoneAppError(f"this needs a newer Hermux app ({path[1:]} is missing); ask the user to update it") from e
        raise PhoneAppError(f"the background host answered {e.code}") from e
    except OSError as e:
        raise PhoneAppError("lost the background host; open the app again") from e
    if not r.get("ok"):
        raise PhoneAppError(str(r.get("error") or "failed"))
    return r


# ── apps ────────────────────────────────────────────────────────────────────

def list_apps() -> List[dict]:
    global _apps_cache
    if time.time() - _apps_cache[0] < 300 and _apps_cache[1]:
        return _apps_cache[1]
    ensure_host()
    apps = sorted(call("/apps").get("apps", []), key=lambda a: a.get("label", "").lower())
    _apps_cache = (time.time(), apps)
    return apps


def resolve_app(name: str) -> dict:
    n = (name or "").strip()
    if not n:
        raise PhoneAppError("say which app (its name or package)")
    apps = list_apps()
    for a in apps:
        if a["pkg"] == n:
            return a
    low = n.lower()
    for test in (lambda l: l == low, lambda l: l.startswith(low), lambda l: low in l):
        hits = [a for a in apps if test(a.get("label", "").lower())]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            raise PhoneAppError("several apps match: " + ", ".join(f"{a['label']} ({a['pkg']})" for a in hits[:8]))
    raise PhoneAppError(f"no app called {n!r}; use action='list_apps'")


def intent_of(a: dict) -> Optional[dict]:
    """open's way into a screen: `intent` {action, data, type, extras}, or the shorthands `url` (open a link) and
    `share_text` (send text to the app, as its share sheet would). None = the app's first screen."""
    if isinstance(a.get("intent"), dict):
        i = a["intent"]
        out = {k: i[k] for k in ("action", "data", "type") if isinstance(i.get(k), str) and i[k]}
        if isinstance(i.get("extras"), dict):
            out["extras"] = {str(k): v for k, v in i["extras"].items() if isinstance(v, (str, int, float, bool))}
        return out
    if a.get("url"):
        return {"action": "android.intent.action.VIEW", "data": str(a["url"])}
    if a.get("share_text"):
        return {"action": "android.intent.action.SEND", "type": "text/plain",
                "extras": {"android.intent.extra.TEXT": str(a["share_text"])}}
    return None


# ── approval ────────────────────────────────────────────────────────────────

def _approve(session: str, pkg: str, label: str) -> Optional[str]:
    """None when allowed. Asked once per app per chat; /yolo and approvals-off pass through Hermes's gate."""
    if (session, pkg) in _granted:
        return None
    try:
        from tools.approval import request_tool_approval
    except Exception:
        return "BLOCKED: Hermux's approval gate is unavailable, so phone_app can't ask the user"
    res = request_tool_approval(
        "phone_app", f"Use {label} in the background: Hermux opens it on a hidden screen and can read, tap and type in it",
        rule_key=f"phone_app:{pkg}")
    if not res.get("approved"):
        return str(res.get("message") or "the user said no")
    _granted.add((session, pkg))
    return None


# ── formatting ──────────────────────────────────────────────────────────────

_MORE = {("after", False): "more below", ("before", False): "more above", ("both", False): "more above and below",
         ("after", True): "more to the right", ("before", True): "more to the left", ("both", True): "more both ways"}


def format_elements(els: List[dict]) -> str:
    """One line per element: `[n] role "name"` and its state. Position only for elements with no name (an icon's
    place is the best hint to what it is); a list says which way it scrolls instead. Old hosts send `cls`, not `role`."""
    lines = []
    for e in els:
        bits = [f"[{e['n']}]", e.get("role") or e.get("cls") or "element"]
        name = e.get("text") or e.get("desc") or ""
        if name:
            bits.append(json.dumps(name, ensure_ascii=False))
        if e.get("hint") and e.get("hint") != name:
            bits.append("hint=" + json.dumps(e["hint"], ensure_ascii=False))
        if "checked" in e:
            bits.append("on" if e["checked"] else "off")
        bits += [k for k in ("selected", "focused", "disabled") if e.get(k)]
        more = _MORE.get((e.get("more"), bool(e.get("horizontal"))))
        if more:
            bits.append(f"({more})")
        if not name and not e.get("hint") and not more:
            if e.get("id"):
                bits.append("id=" + e["id"])
            bits.append(f"@{e.get('x')},{e.get('y')}")
        lines.append(" ".join(bits))
    return "\n".join(lines)


def _save_image(b64: str) -> str:
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    for old in sorted(SHOT_DIR.glob("*.jpg"))[:-20]:  # keep the last 20
        try:
            old.unlink()
        except Exception:
            pass
    p = SHOT_DIR / f"screen-{int(time.time() * 1000)}.jpg"
    p.write_bytes(base64.b64decode(b64))
    return str(p)


def _capture(mode: str, after: str = "") -> dict:
    """The screen for the model. after = the action that just ran: if the screen looks exactly as before, say so
    instead of sending the same list again."""
    global _last_view
    want_img = mode in ("vision", "som")
    want_tree = mode in ("ax", "som")
    r = call("/capture", {"tree": want_tree, "image": want_img, "marks": mode == "som", "max_w": 720})
    out: Dict[str, Any] = {"app": _state.get("label")}
    where = " > ".join(x for x in (r.get("screen"), r.get("title")) if x and x != _state.get("label"))
    if where:
        out["screen"] = where
    if r.get("popup"):
        out["popup"] = "a dialog or menu is open: its elements come first"
    if want_tree:
        els = r.get("elements", [])
        _names.clear()
        _names.update({e["n"]: str(e.get("text") or e.get("desc") or e.get("hint") or "") for e in els})
        view = where + "\n" + format_elements(els)
        if after and view == _last_view and not want_img:
            out["screen_changed"] = False
            out["note"] = ("The list stopped moving: this is its end." if after == "scroll" else
                           "Nothing on the screen changed (the elements are as in the last list). It may need more "
                           "time (wait_for, wait_after) or another way.")
            return out
        _last_view = view
        out["elements"] = format_elements(els) or "(nothing readable: try mode='som' for a screenshot)"
    if want_img and r.get("image_b64"):
        out["screenshot_path"] = _save_image(r["image_b64"])
        out["note"] = ("Look at screenshot_path with your vision tool; the numbers drawn on it are the element numbers."
                       if mode == "som" else "Look at screenshot_path with your vision tool.")
    if r.get("black"):
        out["note"] = ("This app hides its screen from pictures (it shows black); use the element list, not "
                       "screenshots.")
    return out


def chip_label(args: Optional[dict] = None) -> str:
    """The status chip's short text: "Using <app>" (owner's wording)."""
    a = args if isinstance(args, dict) else {}
    if a.get("action") == "open" and a.get("app"):
        return f"Using {a['app']}"
    return f"Using {_state['label']}" if _state.get("label") else "Phone"


def end_session(sid: str) -> None:
    """The chat's turn is over (finished, failed or interrupted): close its app and take the card away.

    The tool only said "done" when the model called close/hand_over. A model that just stops talking left the app
    open and the card on screen until the app's own 130 s timer. Nothing is done for another chat's app."""
    with _lock:
        if not _state or (_state.get("session") and _state["session"] != sid):
            return
        try:
            _request("/close", {}, timeout=5)
        except Exception as e:  # the host is gone or busy: the card must go anyway
            log(f"phone_app end_session close: {type(e).__name__}: {e}")
        _end_use("Finished")


def _start_use(session: str, pkg: str, label: str, action: str) -> None:
    """An app is now open for this chat: remember it and tell the phone app to show its card. With `_end_use`, the
    only place `_state` is set."""
    _end_use(notify=False)
    _state.update({"session": session, "pkg": pkg, "label": label, "at": time.time()})
    _event("open", action)


def _end_use(action: str = "", notify: bool = True) -> None:
    """No app is open any more: send the "done" event first (unless `notify` is False; `_event` needs the state), so
    the phone app's card goes at once instead of after its own timeout, then clear `_state` and `_last_view`. The
    only place `_state` is cleared; with nothing open it sends nothing."""
    global _last_view
    if notify and _state:
        _event("done", action or "Closed")
    _state.clear()
    _last_view = ""


def _event(state: str, action: str = "") -> None:
    if notify is None or not _state:
        return
    try:
        # The token goes only to an app whose listener proved itself (the plugin's _post); auth "mac": the host takes
        # only signed requests, so the app must say hello to it too.
        notify("bgapp", _state.get("label", ""), action, _state.get("session", ""), state=state, pkg=_state.get("pkg", ""),
               label=_state.get("label", ""), action=action, port=_port, token=_token if state != "done" else "",
               auth="mac")
    except Exception as e:
        log(f"bgapp event failed: {e}")


# ── tool ────────────────────────────────────────────────────────────────────

STEP_ACTIONS = ("tap", "long_press", "set_text", "type", "key", "submit", "toggle", "scroll", "scroll_to", "swipe",
                "wait_for", "wait")

TOOL_SCHEMA = {
    "name": "phone_app",
    "description": (
        "Use an app on the user's phone WITHOUT taking their screen: the app runs on a hidden screen while the user keeps "
        "using the phone. Workflow: action='open' (app name or package; add url, share_text or intent to land on the "
        "right screen at once). Every action answers with the screen's numbered elements (or says nothing changed), so "
        "you rarely need 'capture'. Point at an element by its text with target (\"Save\", \"Search\") or by its number. "
        "Put several actions in one call with steps. Actions return as soon as the screen settles; when something "
        "slow follows (loading, a search, sending), use wait_for with the text you expect, or wait_after. Write a "
        "note when you learn how to do something in an app: it is shown the next time it opens. 'close' when done "
        "(or 'hand_over' to put the app on the user's real screen). The user is asked once per app per chat. Banking, "
        "payment, password and 2FA apps are refused unless the user allowed them in Settings."),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["list_apps", "open", "capture", "tap", "long_press", "set_text", "type",
                                                  "key", "submit", "toggle", "scroll", "scroll_to", "swipe", "wait_for",
                                                  "wait", "steps", "note", "hand_over", "close"],
                       "description": "What to do. capture is free (no side effects). submit = the keyboard's Search/Send/Go "
                                      "button of a field (more reliable than key enter). toggle = a switch or checkbox. "
                                      "scroll_to = scroll until target is on screen. wait_for = wait until target shows "
                                      "(or with gone=true, disappears)."},
            "app": {"type": "string", "description": "open: the app's name as shown on the phone, or its package."},
            "url": {"type": "string", "description": "open: a link to open in the app (https:, geo:, tel:, mailto:, an app's deep link)."},
            "share_text": {"type": "string", "description": "open: text to share into the app (a new note, a message draft)."},
            "intent": {"type": "object", "description": "open: an Android intent {action, data, type, extras}, e.g. "
                                                        "{action: 'android.intent.action.INSERT', data: 'content://com.android.calendar/events', "
                                                        "extras: {title: 'Dentist', beginTime: 1767261600000}}. Only intents that open a screen."},
            "target": {"type": "string", "description": "tap/long_press/set_text/submit/toggle/scroll_to/wait_for: the element's text, "
                                                        "label or hint, read fresh from the screen (no capture needed)."},
            "element": {"type": "integer", "description": "The element's number from the last list (instead of target)."},
            "coordinate": {"type": "array", "items": {"type": "integer"}, "description": "tap/long_press: [x, y] on the hidden screen "
                                                                                       "(720x1600). swipe: [x1, y1, x2, y2]."},
            "text": {"type": "string", "description": "set_text: the field's new text (replaces it). type: text added to the focused "
                                                      "field. note: what to remember about this app."},
            "on": {"type": "boolean", "description": "toggle: the state wanted; it is only tapped when not already so."},
            "gone": {"type": "boolean", "description": "wait_for: wait until target is no longer on the screen."},
            "key": {"type": "string", "description": "key: back, enter, del, tab, search, menu, up, down, left, right, space."},
            "direction": {"type": "string", "enum": ["up", "down", "left", "right"], "description": "scroll/scroll_to direction (down = further down the list)."},
            "mode": {"type": "string", "enum": ["ax", "som", "vision"], "description": "capture: ax = element list (default), som = list + "
                                                                                       "screenshot with the numbers drawn on it, vision = screenshot only."},
            "seconds": {"type": "number", "description": "wait: seconds (max 10). wait_for: how long at most (default 8, max 12)."},
            "wait_after": {"type": "number", "description": "Seconds to wait after the action before looking (max 10), when you know "
                                                            "the app is slow to answer it."},
            "steps": {"type": "array", "items": {"type": "object"}, "description": "steps: actions to run in order, each an object with "
                                                                                  "the same fields (action, target, text…): one of "
                                                                                  + ", ".join(STEP_ACTIONS) + ". Stops at the first "
                                                                                  "that fails. The screen is returned once, at the end."},
            "capture_after": {"type": "boolean", "description": "Return the screen after the action (default true; false saves time "
                                                                "when you don't need it)."},
        },
        "required": ["action"],
    },
}

_VERB = {"tap": "Tapping", "long_press": "Long-pressing", "set_text": "Typing", "type": "Typing", "key": "Pressing",
         "submit": "Submitting", "toggle": "Switching", "scroll": "Scrolling", "scroll_to": "Scrolling to",
         "swipe": "Swiping", "capture": "Looking", "wait": "Waiting", "wait_for": "Waiting for", "note": "Noting"}


def action_label(args: dict) -> str:
    """The status line for a call (the plugin's _tool_label)."""
    a = args if isinstance(args, dict) else {}
    act = str(a.get("action") or "")
    label = _state.get("label") or a.get("app") or "an app"
    if act == "open":
        return f"Opening {a.get('app') or 'an app'} in the background"
    if act == "list_apps":
        return "Listing the phone's apps"
    if act in ("close", "hand_over"):
        return f"{'Closing' if act == 'close' else 'Handing over'} {label}"
    if act == "steps":
        n = len(a["steps"]) if isinstance(a.get("steps"), list) else 0
        return f"{label}: doing {n} step{'s' if n != 1 else ''}"
    verb = _VERB.get(act, "Using")
    what = ""
    if act in ("set_text", "type") and a.get("text"):
        what = f" “{str(a['text'])[:40]}”"
    elif act == "key" and a.get("key"):
        what = f" {a['key']}"
    elif a.get("target"):
        what = f" “{str(a['target'])[:40]}”"
    elif act in ("tap", "long_press", "toggle") and a.get("element") is not None:
        name = _names.get(int(a["element"]), "") if str(a["element"]).isdigit() else ""
        what = f" “{name[:40]}”" if name else ""
    return f"{label}: {verb.lower()}{what}"


def tool_handler(args: Dict[str, Any], session_id: str = "", task_id: str = "", **_: Any) -> str:
    sid = session_id or task_id or ""
    a = args if isinstance(args, dict) else {}
    act = str(a.get("action") or "").strip()
    try:
        return json.dumps(_run(act, a, sid), ensure_ascii=False)
    except PhoneAppError as e:
        return json.dumps({"ok": False, "action": act, "error": str(e)}, ensure_ascii=False)
    except Exception as e:
        log(f"phone_app {act}: {type(e).__name__}: {e}")
        return json.dumps({"ok": False, "action": act, "error": f"{type(e).__name__}: {e}"}, ensure_ascii=False)


def _free_if_stale(sid: str) -> None:
    """Another chat owns the app but has let go: its turn is over (and quiet a while) or it was silent for STALE_S.
    Close the old app so this chat can use the phone. A chat that is still working keeps it."""
    owner = _state.get("session")
    if not _state or not owner or owner == sid:
        return
    age = time.time() - float(_state.get("at") or 0)
    running = True
    if turn_running is not None:
        try:
            running = bool(turn_running(owner))
        except Exception:
            running = True
    if age > STALE_S or (not running and age > STALE_IDLE_S):
        log(f"phone_app: taking over from {owner} (idle {age:.0f}s, turn running={running})")
        end_session(owner)


def _need_open(sid: str) -> None:
    if not _state or not _alive():
        _end_use("Lost the app")
        raise PhoneAppError("no app is open; use action='open' first")
    if _state.get("session") and sid and _state["session"] != sid:
        raise PhoneAppError(f"another chat is using {_state.get('label')} right now")


def _where(a: dict) -> dict:
    """Which element an action works on, for the host: {n} or {target} (an empty dict = none given)."""
    if a.get("element") is not None:
        return {"n": int(a["element"])}
    if a.get("target"):
        return {"target": str(a["target"])}
    return {}


def _act(act: str, a: dict) -> dict:
    """One action on the open app (no capture). Returns what the host said that the model should know."""
    if act in ("tap", "long_press", "toggle", "scroll_to", "wait_for") and not a.get("target") and a.get("text") \
            and a.get("element") is None and not a.get("coordinate"):
        a = {**a, "target": a["text"]}  # models often write tap(text="Save")
    path = "/" + act
    if act in ("tap", "long_press"):
        body = _where(a)
        if not body:
            c = a.get("coordinate")
            if not (isinstance(c, list) and len(c) == 2):
                raise PhoneAppError(f"{act} needs target (the element's text), element (its number) or coordinate [x, y]")
            body = {"x": int(c[0]), "y": int(c[1])}
    elif act == "set_text":
        body = _where(a)
        if not body:
            raise PhoneAppError("set_text needs target (the field's label or hint) or element (a text field's number)")
        body["text"] = str(a.get("text") or "")
    elif act == "type":
        body = {"text": str(a.get("text") or "")}
    elif act == "key":
        body = {"name": str(a.get("key") or "")}
    elif act == "submit":
        body = _where(a)
    elif act == "toggle":
        body = _where(a)
        if not body:
            raise PhoneAppError("toggle needs target (the switch's label) or element")
        if isinstance(a.get("on"), bool):
            body["on"] = a["on"]
    elif act == "scroll":
        body = {"direction": str(a.get("direction") or "down"), "n": int(a.get("element") or 0)}
    elif act == "scroll_to":
        body = {"target": str(a.get("target") or ""), "direction": str(a.get("direction") or "down")}
    elif act == "wait_for":
        body = {"target": str(a.get("target") or ""), "gone": bool(a.get("gone")), "seconds": float(a.get("seconds") or 8)}
    elif act == "swipe":
        c = a.get("coordinate")
        if not (isinstance(c, list) and len(c) == 4):
            raise PhoneAppError("swipe needs coordinate [x1, y1, x2, y2]")
        body = {"x1": int(c[0]), "y1": int(c[1]), "x2": int(c[2]), "y2": int(c[3])}
    elif act == "wait":
        time.sleep(max(0.0, min(float(a.get("seconds") or 1), 10.0)))
        return {}
    else:
        raise PhoneAppError(f"unknown action {act!r}")
    r = call(path, body)
    _event("act", action_label({**a, "action": act}))
    return {k: r[k] for k in ("via", "target", "checked", "changed", "found", "waited_ms") if k in r and r[k] != ""}


def _wait_after(a: dict) -> None:
    s = a.get("wait_after")
    if isinstance(s, (int, float)) and s > 0:
        time.sleep(min(float(s), 10.0))


def _open(a: dict, sid: str) -> dict:
    intent = intent_of(a)
    if intent is not None:
        # Which app the link or intent opens decides the approval and the sensitive-app check, not the words used.
        pkg = resolve_app(str(a["app"]))["pkg"] if a.get("app") else ""
        ensure_host()
        r = call("/resolve", {"intent": intent, "pkg": pkg})
        pkg, label = r["pkg"], r.get("label") or r["pkg"]
    else:
        app = resolve_app(str(a.get("app") or ""))
        pkg, label = app["pkg"], app.get("label") or app["pkg"]
    if pkg == APP_PKG:
        raise PhoneAppError("that is Hermux itself")
    if is_sensitive(pkg, label) and not read_prefs().get("allow_sensitive"):
        raise PhoneAppError(f"{label} looks like a banking, payment, password or 2FA app. The user has not allowed "
                            "those (Settings → Access & privacy → Background apps in the phone app); don't try another way.")
    if _state and _state.get("session") not in ("", sid) and _alive():
        raise PhoneAppError(f"another chat is using {_state.get('label')} right now")
    denied = _approve(sid, pkg, label)
    if denied:
        return {"ok": False, "action": "open", "error": denied}
    ensure_host()
    r = call("/open", {"pkg": pkg, **({"intent": intent} if intent is not None else {})})
    _start_use(sid, pkg, r.get("label") or label, f"Opened {r.get('label') or label}")
    out = {"ok": True, "opened": _state["label"], "package": pkg}
    notes = read_notes(pkg)
    if notes:
        out["your_notes_for_this_app"] = notes
    out.update(_capture("ax"))
    return out


def _run(act: str, a: dict, sid: str) -> dict:
    with _lock:
        _free_if_stale(sid)
        if _state and _state.get("session") == sid:
            _state["at"] = time.time()
        if act == "list_apps":
            return {"ok": True, "apps": [f"{x['label']} ({x['pkg']})" for x in list_apps()]}
        if act == "open":
            return _open(a, sid)
        if act in ("close", "hand_over"):
            if not _state or not _alive():
                _end_use("Closed")
                return {"ok": True, "note": "nothing was open"}
            _need_open(sid)
            call("/" + act, {})
            label = _state.get("label")
            _end_use("Closed" if act == "close" else "Handed over")
            return {"ok": True, ("closed" if act == "close" else "handed_over"): label}
        if act == "note":
            pkg = resolve_app(str(a["app"]))["pkg"] if a.get("app") else _state.get("pkg", "")
            add_note(pkg, str(a.get("text") or ""))
            return {"ok": True, "noted": True}
        if act == "wait" and not _state:
            _act("wait", a)
            return {"ok": True}
        _need_open(sid)
        if act == "capture":
            _event("act", "Looking at the screen")
            return {"ok": True, **_capture(str(a.get("mode") or "ax"))}
        if act == "steps":
            steps = a.get("steps")
            if not isinstance(steps, list) or not steps:
                raise PhoneAppError("steps needs a list of actions")
            if len(steps) > MAX_STEPS:
                raise PhoneAppError(f"at most {MAX_STEPS} steps in one call")
            out: Dict[str, Any] = {"ok": True, "action": "steps"}
            done: List[str] = []
            for i, st in enumerate(steps, 1):
                sa = str(st.get("action") or "") if isinstance(st, dict) else ""
                if sa not in STEP_ACTIONS:
                    out.update({"ok": False, "error": f"step {i}: {sa or '?'} can't be a step (only {', '.join(STEP_ACTIONS)})"})
                    break
                try:
                    r = _act(sa, st)
                    _wait_after(st)
                except PhoneAppError as e:
                    out.update({"ok": False, "error": f"step {i} ({sa}) failed: {e}"})
                    break
                done.append(sa + (f" {json.dumps(r, ensure_ascii=False)}" if r else ""))
            out["done"] = done
            if a.get("capture_after", True) is not False:
                out.update(_capture("ax", after=str(steps[len(done) - 1].get("action")) if done else "steps"))
            return out
        if act not in STEP_ACTIONS:
            raise PhoneAppError(f"unknown action {act!r}")
        out = {"ok": True, "action": act, **_act(act, a)}
        _wait_after(a)
        if a.get("capture_after", act != "wait"):
            out.update(_capture("ax", after=act))
        return out
