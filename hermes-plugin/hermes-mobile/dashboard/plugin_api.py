"""Dashboard API for the Hermux app: built-in memory entries (MEMORY.md / USER.md).

Mounted at /api/plugins/hermes-mobile/. Uses Hermes's own MemoryStore so writes take the same
file locks, character limits and threat scanning as the agent's memory tool — and the memory
sync script sees ordinary, canonical files.
"""

import asyncio
from collections import OrderedDict
import copy
import gc
import hashlib
import hmac
import json
import logging
import math
import os
import re
import stat
import sys
import threading
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter()
_log = logging.getLogger(__name__)

# ── who may read the dashboard's session token ──
# Hermes puts its session token into every page it serves, which is fine on a computer. On Android every app shares
# 127.0.0.1, so any installed app with internet access could read that page and then drive Hermes. Pages keep the token
# only for a caller holding the app's event key (a file only Termux's user can read); everyone else gets a page saying
# it was withheld. This lives in the plugin, not in a Hermes patch, because the plugin follows every app update.
#
# Local authentication (local_auth.py): the guard also answers GET /hermux/hello (a proof that it holds the key, over the
# caller's nonce and the address it listens on) and GET /hermux/token (the session token, for a request signed with the
# key over the hello's nonces, with a proof over the token), and adds X-Hermux-Proof to the answer of any /api/ request
# that sends X-Hermux-Nonce. Both routes are answered here, before Hermes, so they need no session token. Pages keep
# the token for the raw key only until ~/.hermes-mobile/enforced exists (the app writes it when it ends the
# compatibility window); after that the raw key gets the withheld page and is reported once a day.
_TERMUX_HOME = "/data/data/com.termux/files/home"
_KEY_HEADER = "X-Hermes-Mobile-Key"
_KEY_HEADER_B = _KEY_HEADER.lower().encode()
_PAGE_TOKEN = re.compile(rb"window\.__HERMES_SESSION_TOKEN__\s*=\s*[^;<]*;")
_WITHHELD = b"window.__HERMUX_TOKEN_WITHHELD__=1;"
_HELLO_PATH = "/hermux/hello"
_TOKEN_PATH = "/hermux/token"
_AUTH_HEADER = b"x-hermux-auth"
_NONCE_HEADER = b"x-hermux-nonce"
_PROOF_HEADER = b"x-hermux-proof"
_MAX_LOCAL_BODY = 4096  # a token request has no body; anything larger is refused unread
_MAX_PAGE = 4 << 20  # the page rendered to find the token, when Hermes keeps it nowhere else
_TOKEN_TEXT = re.compile(r"[\x21-\x7e]{1,512}")
_PAGE_TOKEN_VALUE = re.compile(rb'__HERMES_SESSION_TOKEN__\s*=\s*"([^"\\<]{1,512})"')


_TERMUX_HOME_IS_DIR: Optional[bool] = None
_TERMUX_ISDIR_FN = None
_TERMUX_KEY_PATH = Path(_TERMUX_HOME, ".hermes-mobile", "key")


def _reset_key_file_cache() -> None:
    """Reset cached Termux-home check and key reader (for tests)."""
    global _TERMUX_HOME_IS_DIR, _TERMUX_ISDIR_FN, _key_reader
    _TERMUX_HOME_IS_DIR = None
    _TERMUX_ISDIR_FN = None
    _key_reader = None


def _key_file() -> Optional[Path]:
    """The event key's file, or None off a phone, where loopback isn't shared and nothing needs withholding."""
    global _TERMUX_HOME_IS_DIR, _TERMUX_ISDIR_FN
    override = os.environ.get("HM_DASH_KEY_FILE")  # the contract check's throwaway Hermes
    if override:
        return Path(override)
    isdir_fn = os.path.isdir
    if _TERMUX_HOME_IS_DIR is None or _TERMUX_ISDIR_FN is not isdir_fn:
        _TERMUX_HOME_IS_DIR = isdir_fn(_TERMUX_HOME)
        _TERMUX_ISDIR_FN = isdir_fn
    return _TERMUX_KEY_PATH if _TERMUX_HOME_IS_DIR else None


def _enforced() -> bool:
    """The app has switched the raw key off: ~/.hermes-mobile/enforced (next to the key file) exists."""
    path = _key_file()
    return path is not None and path.with_name("enforced").exists()


_legacy_daily = None


def _note_legacy() -> bool:
    """The raw key reached the page after the switch (the token was withheld): at most once a day in this process, the
    diagnostic event `local legacy_key port=dashboard side=plugin` and a signed `local_legacy` event to the app
    (``local_auth.report_legacy``, on a thread of its own), which then replaces the key. True when it was due."""
    global _legacy_daily
    la = _local_auth()
    if la is None:
        return False
    if _legacy_daily is None:
        _legacy_daily = la.Daily()
    if not _legacy_daily.due():
        return False
    try:
        _diag_mod().event("local", "legacy_key", port="dashboard", side="plugin")
    except Exception:
        pass
    key = _event_key()
    if key:
        import threading

        threading.Thread(target=_report_legacy, args=(la, key), daemon=True).start()
    return True


def _report_legacy(la, key: str) -> None:
    la.report_legacy("dashboard", key)


def _local_auth():
    """The plugin's local_auth.py (one folder up), or None when it can't be loaded: then the hello routes answer 503 and
    everything else works as before."""
    import importlib.util

    mod = sys.modules.get("hm_local_auth")
    if mod is None:
        try:
            spec = importlib.util.spec_from_file_location("hm_local_auth", Path(__file__).resolve().parent.parent / "local_auth.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
        except Exception:
            return None
        sys.modules["hm_local_auth"] = mod
    return mod


_key_reader = None
_KEY_STAT_TTL_S = 2.0


def _event_key_and_kid(force: bool = False) -> tuple[str, str]:
    """The event key and its cached kid (local_auth.KeyFile: inode, mtime in ns and size, with 2 s stat TTL)."""
    global _key_reader
    la = _local_auth()
    if la is None:
        path = _key_file()
        try:
            return (path.read_text().strip() if path else ""), ""
        except OSError:
            return "", ""
    if _key_reader is None:
        _key_reader = la.KeyFile(_key_file, stat_ttl=_KEY_STAT_TTL_S)
    return _key_reader.read_with_kid(force=force)


def _event_key(force: bool = False) -> str:
    """The event key, read again only when its file changes (or immediately when force=True)."""
    return _event_key_and_kid(force=force)[0]


def _session_token() -> str:
    """Hermes's session token, taken in process: the pinned Hermes keeps it in hermes_cli.web_server._SESSION_TOKEN
    (read at every call: Hermes may replace it). "" when it isn't there."""
    tok = getattr(sys.modules.get("hermes_cli.web_server"), "_SESSION_TOKEN", None)
    return tok if isinstance(tok, str) and _TOKEN_TEXT.fullmatch(tok) else ""


def _one_header(scope, name: bytes):
    """A request header's value when it is there exactly once, else None (twice is ambiguous: not used)."""
    hit = None
    for k, v in scope.get("headers") or ():
        if k == name or k.lower() == name:
            if hit is not None:
                return None
            hit = v
    return hit


async def _answer(send, status: int, obj: dict, extra=()) -> None:
    body = json.dumps(obj, separators=(",", ":")).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
               (b"cache-control", b"no-store"), *extra]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


async def _read_body(receive, limit: int):
    """The request body, or None when it is larger than ``limit`` or the client went away."""
    body = b""
    while True:
        message = await receive()
        if message.get("type") != "http.request":
            return None
        body += message.get("body", b"")
        if len(body) > limit:
            return None
        if not message.get("more_body"):
            return body


def _hello_nonce(la, query: bytes):
    """``(nc, kid hint)`` of ``v=1&nc=<nonce>[&kid=<kid>]`` (``local_auth.hello_args``: each once, nothing else; a
    malformed hint counts as absent), else None."""
    return la.hello_args(query)


class _TokenGuard:
    """ASGI middleware: takes the session token out of HTML pages unless the request carries the event key (and the
    raw key is not switched off yet), answers local authentication's hello and token routes itself, and records failed
    /api/ws handshakes in the diagnostic log without reading headers, tokens, or message data."""

    _WS_NOTE_EVERY = 60.0  # seconds: one diagnostic event per distinct /api/ws failure shape per minute

    def __init__(self, app):
        self.app = app
        la = _local_auth()
        self._pending = la.PendingHellos() if la is not None else None
        self._ws_noted: dict = {}

    def _allowed(self, scope) -> bool:
        """The page may keep its token: off a phone, or for the raw key before the switch. The raw key after it is
        refused like any other caller and reported (``_note_legacy``)."""
        path = _key_file()
        if path is None:
            return True
        key = _event_key(force=True).encode()
        given = b""
        for k, v in scope.get("headers") or ():
            if k == _KEY_HEADER_B or k.lower() == _KEY_HEADER_B:
                given = v
        if not (key and hmac.compare_digest(given, key)):
            return False
        if _enforced():
            _note_legacy()
            return False
        return True

    @staticmethod
    def _addr(la, scope):
        """This server's own address as the proof names it (from the connection, not from anything the client sent)."""
        server = scope.get("server")
        if not isinstance(server, (tuple, list)) or len(server) != 2:
            return None
        return la.server_addr(server[0], server[1])

    def _proving(self, scope, send):
        """``send``, adding X-Hermux-Proof (``1 <kid> <proof over the nonce, this address and the status>``) to the answer
        when the request sent a well-formed X-Hermux-Nonce. Only the start of the answer is touched: bodies stream as
        before."""
        nc = _one_header(scope, _NONCE_HEADER)
        la = _local_auth() if nc is not None else None
        where = self._addr(la, scope) if la is not None else None
        if where is None:
            return send
        try:
            nc = nc.decode("ascii").strip(" \t")
            key, kid = _event_key_and_kid(force=False)
        except UnicodeDecodeError:
            return send
        if not kid or not la.is_nonce(nc):
            return send

        async def proving(message):
            if message.get("type") == "http.response.start":
                try:
                    proof = la.answer_proof(key, "dashboard", where, nc, la.NO_NONCE, f"rest {int(message['status'])}")
                except (ValueError, KeyError, TypeError):
                    return await send(message)
                headers = [(k, v) for k, v in message.get("headers", []) if k.lower() != _PROOF_HEADER]
                headers.append((_PROOF_HEADER, f"1 {kid} {proof}".encode()))
                message = {**message, "headers": headers}
            await send(message)

        return proving

    async def _page_token(self, scope) -> str:
        """The session token from the page Hermes serves at /, rendered here without leaving the process: only when
        Hermes keeps it in no module variable this file knows."""
        host = _one_header(scope, b"host") or b"127.0.0.1"
        sub = {**scope, "method": "GET", "path": "/", "raw_path": b"/", "query_string": b"", "headers": [(b"host", host)]}
        status, chunks, size = [0], [], [0]
        sent = [False]

        async def receive():
            if not sent[0]:
                sent[0] = True
                return {"type": "http.request", "body": b"", "more_body": False}
            return {"type": "http.disconnect"}

        async def collect(message):
            if message.get("type") == "http.response.start":
                status[0] = int(message.get("status", 0))
            elif message.get("type") == "http.response.body" and size[0] <= _MAX_PAGE:
                b = message.get("body", b"")
                size[0] += len(b)
                chunks.append(b)

        try:
            await self.app(sub, receive, collect)
        except Exception:
            return ""
        if status[0] != 200 or size[0] > _MAX_PAGE:
            return ""
        m = _PAGE_TOKEN_VALUE.search(b"".join(chunks))
        tok = m.group(1).decode("ascii", "replace") if m else ""
        return tok if _TOKEN_TEXT.fullmatch(tok) else ""

    async def _local(self, scope, receive, send):
        """GET /hermux/hello and GET /hermux/token (local authentication), answered here and never passed to Hermes."""
        if scope.get("method") != "GET":
            return await _answer(send, 405, {"hermux": 1, "error": "method"}, [(b"allow", b"GET")])
        la = _local_auth()
        where = self._addr(la, scope) if la is not None else None
        key, kid = _event_key_and_kid(force=True)
        if where is None or self._pending is None or not kid:  # no key to prove with, or not reached on 127.0.0.1
            return await _answer(send, 503, {"hermux": 1, "error": "unavailable"})
        if scope["path"] == _HELLO_PATH:
            args = _hello_nonce(la, scope.get("query_string") or b"")
            if args is None:
                return await _answer(send, 400, {"hermux": 1, "error": "bad_request"})
            nc, hint = args
            key = la.hello_key([key], hint)  # the key file holds one key: a hint for any other is ignored
            ns, j = la.hello_answer(key, "dashboard", where, nc)
            self._pending.add(ns, nc, kid, where)
            return await _answer(send, 200, j)
        refused = {"hermux": 1, "error": "refused"}
        auth = la.parse_auth(_one_header(scope, _AUTH_HEADER), with_nc=True)
        if auth is None:
            return await _answer(send, 403, refused)
        a_kid, ns, nc, given = auth
        pending = self._pending.take(ns)  # used up here, whatever the request proves
        body = await _read_body(receive, _MAX_LOCAL_BODY)
        if body is None:
            return await _answer(send, 413, {"hermux": 1, "error": "too_large"})
        if pending is None:
            return await _answer(send, 403, refused)
        p_nc, p_kid, p_where = pending
        query = scope.get("query_string") or b""
        target = (scope.get("raw_path") or scope["path"].encode()).decode("latin-1") + ("?" + query.decode("latin-1") if query else "")
        if not (la.same(p_nc, nc) and la.same(p_kid, a_kid) and la.same(a_kid, kid) and p_where == where
                and la.request_ok(key, "dashboard", where, nc, ns, "GET", target, body, given)):
            return await _answer(send, 403, refused)
        token = _session_token() or await self._page_token(scope)
        if not token:
            return await _answer(send, 503, {"hermux": 1, "error": "unavailable"})
        proof = la.answer_proof(key, "dashboard", where, nc, ns, "token", token.encode())
        return await _answer(send, 200, {"hermux": 1, "token": token, "proof": proof})

    def _note_ws(self, name: str, **fields) -> None:
        key = (name, tuple(sorted(fields.items())))
        now = time.monotonic()
        if now - self._ws_noted.get(key, -self._WS_NOTE_EVERY) < self._WS_NOTE_EVERY:
            return
        if len(self._ws_noted) >= 64:
            self._ws_noted.clear()
        self._ws_noted[key] = now
        try:
            _diag_mod().event("ws", name, **fields)
        except Exception:
            pass

    async def _observe_ws(self, scope, receive, send):
        """Record /api/ws handshake failures and abnormal server closes using only ASGI lifecycle types and numeric codes."""
        if not _slow_done:
            _slow_all(force=True)
        accepted = False
        closed_code = None
        denial_status = None
        raised = None

        async def observing(message):
            nonlocal accepted, closed_code, denial_status
            mtype = message.get("type")
            if mtype == "websocket.accept":
                accepted = True
            elif mtype == "websocket.close":
                code = message.get("code")
                closed_code = code if isinstance(code, int) and 0 <= code <= 9999 else 1000
            elif mtype == "websocket.http.response.start":
                status = message.get("status")
                if isinstance(status, int) and 100 <= status <= 599:
                    denial_status = status
            await send(message)

        try:
            await self.app(scope, receive, observing)
        except Exception as e:
            raised = type(e).__name__
            raise
        finally:
            if not accepted:
                if raised is not None:
                    self._note_ws("reject", why="error", error=raised)
                elif denial_status is not None:
                    self._note_ws("reject", why="http", status=denial_status)
                elif closed_code is not None:
                    self._note_ws("reject", why="close", code=closed_code)
                else:
                    self._note_ws("reject", why="no_accept")
            elif closed_code is not None and closed_code not in (1000, 1001):
                self._note_ws("server_close", code=closed_code)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"] in (_HELLO_PATH, _TOKEN_PATH):
            return await self._local(scope, receive, send)
        if scope["type"] == "http" and scope["path"].startswith("/api/"):
            return await self.app(scope, receive, self._proving(scope, send))
        if scope["type"] == "websocket" and scope.get("path") == "/api/ws":
            return await self._observe_ws(scope, receive, send)
        if scope["type"] != "http" or self._allowed(scope):
            return await self.app(scope, receive, send)
        start = None
        body = []

        async def guarded(message):
            nonlocal start
            if message["type"] == "http.response.start":
                is_html = False
                for k, v in message.get("headers") or ():
                    if k == b"content-type" or k.lower() == b"content-type":
                        is_html = v.startswith(b"text/html")
                        break
                if not is_html:
                    return await send(message)
                start = message
                return
            if start is None:
                return await send(message)
            body.append(message.get("body", b""))
            if message.get("more_body"):
                return
            html = _PAGE_TOKEN.sub(_WITHHELD, b"".join(body))
            headers = [(k, v) for k, v in start.get("headers", []) if k != b"content-length"]
            headers.append((b"content-length", str(len(html)).encode()))
            await send({**start, "headers": headers})
            await send({"type": "http.response.body", "body": html})

        await self.app(scope, receive, guarded)


def _install_token_guard() -> None:
    """Runs when the dashboard imports this file, before its server starts. Without the guard, pages stay as Hermes
    serves them, so say so in the log: tools/hermes-contract fails if the pinned Hermes ever stops allowing this."""
    server = sys.modules.get("hermes_cli.web_server")
    app = getattr(server, "app", None)
    if app is None or any(getattr(m.cls, "__name__", "") == "_TokenGuard" for m in app.user_middleware):
        return
    try:
        app.add_middleware(_TokenGuard)
    except Exception as e:
        _log.error("hermes-mobile: session token guard not installed: %s", e)


_install_token_guard()


# ── shared model providers, subscriptions, keys and custom endpoints across all profiles ──
_SHARED_READ_PATHS = frozenset({
    "/api/model/options",
    "/api/env",
    "/api/providers/oauth",
    "/api/providers/custom-endpoints",
    "/api/credentials/pool",
    "/api/plugins/hermes-mobile/provider-usage",
})
_MAX_SYNC_BODY = 256 * 1024  # PUT/DELETE /api/env and PUT /api/config JSON bodies are tiny


def _shared_providers_mod():
    import importlib.util

    mod = sys.modules.get("hm_shared_providers")
    if mod is None:
        spec = importlib.util.spec_from_file_location(
            "hm_shared_providers", Path(__file__).resolve().parent.parent / "shared_providers.py"
        )
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_shared_providers"] = mod
        spec.loader.exec_module(mod)
    return mod


def _default_skills_mod():
    import importlib.util

    mod = sys.modules.get("hm_default_skills")
    if mod is None:
        spec = importlib.util.spec_from_file_location(
            "hm_default_skills", Path(__file__).resolve().parent.parent / "default_skills.py"
        )
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_default_skills"] = mod
        spec.loader.exec_module(mod)
    return mod


def _root_and_own_profile() -> tuple[Optional[Path], str]:
    """(root_home, process_profile_name); (None, 'default') when Hermes home isn't resolvable."""
    try:
        from hermes_constants import get_hermes_home
        base = Path(get_hermes_home())
    except Exception:
        return None, "default"
    if base.parent.name == "profiles":
        return base.parent.parent, base.name
    return base, "default"


def _query_profile(query_bytes: bytes) -> Optional[str]:
    if not query_bytes:
        return None
    from urllib.parse import parse_qs

    vals = parse_qs(query_bytes.decode("latin-1"), keep_blank_values=False).get("profile")
    return vals[0].strip() if vals and vals[0].strip() else None


def _sync_after_write(method: str, path: str, query: bytes, raw_body: Optional[bytes]) -> None:
    """Propagate a completed provider/key/custom-endpoint/profile write to every Hermes profile."""
    from urllib.parse import unquote

    root, own_profile = _root_and_own_profile()
    if root is None:
        return
    sp = _shared_providers_mod()
    q_profile = _query_profile(query)
    body_obj = None
    if raw_body:
        try:
            parsed = json.loads(raw_body.decode("utf-8"))
            if isinstance(parsed, dict):
                body_obj = parsed
        except Exception:
            body_obj = None
    b_profile = str(body_obj.get("profile") or "").strip() if body_obj else ""
    req_profile = b_profile or q_profile
    source = own_profile if not req_profile or req_profile.lower() == "current" else req_profile

    if method == "POST" and path in ("/api/profiles", "/api/profiles/import"):
        link_profiles(root)
        sp.sync_all(root)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return
    if method == "POST" and path == "/api/providers/custom-endpoints":
        sp.propagate_custom_providers(root, source)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return
    if method == "DELETE" and path.startswith("/api/providers/custom-endpoints/"):
        tail = unquote(path[len("/api/providers/custom-endpoints/"):]).strip("/")
        if tail and "/" not in tail:
            sp.propagate_custom_providers(root, source, deleted_id=tail)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return
    if method in ("PUT", "DELETE") and path == "/api/env":
        key = str((body_obj or {}).get("key") or "").strip()
        if key:
            sp.propagate_env_key(root, source, key)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return
    if method == "PUT" and path == "/api/config":
        cfg = (body_obj or {}).get("config")
        if isinstance(cfg, dict):
            if "providers" in cfg or "custom_providers" in cfg:
                sp.propagate_custom_providers(root, source)
            if "credential_pool_strategies" in cfg:
                sp.propagate_pool_strategies(root, source)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return
    if method == "DELETE" and path.startswith("/api/credentials/pool/"):
        parts = [unquote(x) for x in path[len("/api/credentials/pool/"):].strip("/").split("/") if x]
        if len(parts) == 2:
            sp.propagate_provider_env_vars(root, source, parts[0])
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return
    if method == "DELETE" and path == "/api/providers/oauth/anthropic":
        sp.clear_shared_anthropic_oauth(root)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)


def _sync_before_read() -> None:
    root, _ = _root_and_own_profile()
    if root is None:
        return
    sp = _shared_providers_mod()
    if sp.ensure_synced(root):
        link_profiles(root)


class _SharedProvidersGuard:
    """ASGI middleware: keeps providers, subscriptions, keys and custom endpoints shared across all profiles."""

    def __init__(self, app):
        self.app = app

    @staticmethod
    def _needs_body(method: str, path: str) -> bool:
        return (method in ("PUT", "DELETE") and path == "/api/env") or (method == "PUT" and path == "/api/config")

    @staticmethod
    def _is_watched_write(method: str, path: str) -> bool:
        if method == "POST" and path in ("/api/profiles", "/api/profiles/import", "/api/providers/custom-endpoints"):
            return True
        if method == "DELETE" and (
            path.startswith("/api/providers/custom-endpoints/")
            or path.startswith("/api/credentials/pool/")
            or path == "/api/providers/oauth/anthropic"
        ):
            return True
        return _SharedProvidersGuard._needs_body(method, path)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        method = scope.get("method", "")
        path = scope.get("path", "")

        if (method == "GET" and path in _SHARED_READ_PATHS) or (
            method == "POST"
            and (path == "/api/credentials/pool" or (path.startswith("/api/providers/oauth/") and path.endswith("/start")))
        ):
            try:
                root, _ = _root_and_own_profile()
                if root is not None:
                    sp = _shared_providers_mod()
                    cached = sp.ensure_synced_cached(root) if hasattr(sp, "ensure_synced_cached") else False
                    if not cached:
                        await asyncio.to_thread(_sync_before_read)
            except Exception as e:
                _log.warning("hermes-mobile: shared provider pre-read sync failed: %s", e)
            return await self.app(scope, receive, send)

        if not self._is_watched_write(method, path):
            return await self.app(scope, receive, send)

        raw_body: Optional[bytes] = None
        inner_receive = receive
        if self._needs_body(method, path):
            chunks: list[dict] = []
            buf = bytearray()
            too_big = False
            while True:
                msg = await receive()
                chunks.append(msg)
                if msg.get("type") != "http.request":
                    break
                b = msg.get("body", b"")
                if len(buf) + len(b) > _MAX_SYNC_BODY:
                    too_big = True
                    break
                buf.extend(b)
                if not msg.get("more_body"):
                    break
            if not too_big:
                raw_body = bytes(buf)
            idx = 0

            async def replay_receive():
                nonlocal idx
                if idx < len(chunks):
                    m = chunks[idx]
                    idx += 1
                    return m
                return await receive()

            inner_receive = replay_receive

        status_code = 0
        synced = False
        query = scope.get("query_string") or b""

        async def watching_send(message):
            nonlocal status_code, synced
            mtype = message.get("type")
            if mtype == "http.response.start":
                status_code = int(message.get("status", 0))
            elif mtype == "http.response.body" and not message.get("more_body") and not synced:
                synced = True
                if 200 <= status_code < 300:
                    import asyncio

                    try:
                        await asyncio.to_thread(_sync_after_write, method, path, query, raw_body)
                    except Exception as e:
                        _log.warning("hermes-mobile: shared provider sync failed: %s", e)
            await send(message)

        await self.app(scope, inner_receive, watching_send)


def _install_shared_providers_guard() -> None:
    server = sys.modules.get("hermes_cli.web_server")
    app = getattr(server, "app", None)
    if app is None or any(getattr(m.cls, "__name__", "") == "_SharedProvidersGuard" for m in app.user_middleware):
        return
    try:
        app.add_middleware(_SharedProvidersGuard)
    except Exception as e:
        _log.error("hermes-mobile: shared providers middleware not installed: %s", e)


_install_shared_providers_guard()


def _own_port(request) -> int:
    """The port of the dashboard that received ``request``: this very process. Its own WebSocket goes there."""
    server = getattr(request, "scope", {}).get("server") if request is not None else None
    if isinstance(server, (tuple, list)) and len(server) == 2 and server[0] == "127.0.0.1" \
            and isinstance(server[1], int) and 1 <= server[1] <= 65535:
        return server[1]
    return 9119


def _own_page_token(port: int = 9119) -> str:
    """The session token for the plugin's own calls to the gateway (/approve, /stop). Taken in process: this is the
    dashboard's own process (``_session_token``). Only if Hermes keeps it nowhere this file knows, from a verified
    dashboard on ``port`` (``local_auth.dashboard_token``: the hello, the signed token request and the proof over the
    answer); the key itself is never sent. "" when neither works. Blocking: call it in a thread."""
    tok = _session_token()
    if tok:
        return tok
    la = _local_auth()
    key = _event_key(force=True)
    if la is None or not key:
        return ""
    try:
        return la.dashboard_token(port, key, timeout=5)
    except (la.Unverified, OSError, ValueError):
        return ""


# Hermes's own rule for a profile's name (hermes_constants.PROFILE_ID_RE).
_PROFILE_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


def _home(profile: Optional[str]) -> Path:
    from hermes_constants import get_hermes_home

    base = Path(get_hermes_home())
    # The dashboard may run with a profile HERMES_HOME; profiles live under the default home.
    root = base.parent.parent if base.parent.name == "profiles" else base
    if not profile or profile == "default":
        return root
    if not _PROFILE_NAME.fullmatch(profile):
        raise HTTPException(status_code=400, detail="bad profile")
    profiles = os.path.normpath(root / "profiles")
    home_path = os.path.normpath(os.path.join(profiles, profile))
    if not home_path.startswith(profiles + os.sep):  # normpath, not realpath: a profile may be a link to elsewhere
        raise HTTPException(status_code=400, detail="bad profile")
    home = Path(home_path)
    if not home.is_dir():
        raise HTTPException(status_code=404, detail="profile not found")
    return home


_LIMITS_LOCK = threading.Lock()
_LIMITS_CACHE: dict[str, tuple[object, tuple[int, int]]] = {}


def _limits(home: Path) -> tuple[int, int]:
    cfg_path = home / "config.yaml"
    p_str = str(cfg_path)
    stamp = _file_stamp(cfg_path)
    if stamp is None:
        return 2200, 1375
    with _LIMITS_LOCK:
        hit = _LIMITS_CACHE.get(p_str)
        if hit is not None and hit[0] == stamp:
            return hit[1]
    mem, user = 2200, 1375
    try:
        import yaml

        cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
        m = cfg.get("memory") or {}
        mem = int(m.get("memory_char_limit", mem))
        user = int(m.get("user_char_limit", user))
    except Exception:
        pass
    res = (mem, user)
    with _LIMITS_LOCK:
        if len(_LIMITS_CACHE) >= 64:
            _LIMITS_CACHE.clear()
        _LIMITS_CACHE[p_str] = (stamp, res)
    return res


def _store(profile: Optional[str]):
    from tools.memory_tool_store import MemoryStore

    home = _home(profile)
    mem_limit, user_limit = _limits(home)

    class ProfileMemoryStore(MemoryStore):
        def _path_for(self, target: str) -> Path:  # type: ignore[override]
            return home / "memories" / ("USER.md" if target == "user" else "MEMORY.md")

    store = ProfileMemoryStore(mem_limit, user_limit)
    for target in ("memory", "user"):
        store._set_entries(target, list(dict.fromkeys(store._read_file(store._path_for(target)))))
    return store


def _snapshot(store, target: str) -> dict:
    entries = store._entries_for(target)
    return {
        "target": target,
        "entries": entries,
        "used": store._char_count(target),
        "limit": store._char_limit(target),
    }


_MEMORY_CACHE_LOCK = threading.Lock()
_MEMORY_CACHE: OrderedDict[str, tuple[tuple, bytes, str]] = OrderedDict()
_MEMORY_CACHE_MAX = 32


def _bytes_etag(raw: bytes) -> str:
    return f'"{hashlib.blake2b(raw, digest_size=12).hexdigest()}"'


def _json_etag_response(request: Optional[Request], raw_bytes: bytes, etag: str):
    from fastapi.responses import Response

    hdrs = {"ETag": etag, "Cache-Control": "no-cache"}
    inm = request.headers.get("if-none-match") if request is not None else None
    if inm and _etag_matches(inm, etag):
        return Response(status_code=304, headers=hdrs)
    return Response(content=raw_bytes, media_type="application/json", headers=hdrs)


def _memory_stamp(home: Path) -> tuple:
    mem_dir = home / "memories"
    return (_file_stamp(mem_dir / "MEMORY.md"), _file_stamp(mem_dir / "USER.md"), _file_stamp(home / "config.yaml"))


def _invalidate_memory_cache(home: Path) -> None:
    with _MEMORY_CACHE_LOCK:
        _MEMORY_CACHE.pop(str(home), None)


def _build_memory_bytes(profile: Optional[str], home: Path, stamp: tuple) -> tuple[bytes, str]:
    data = get_memory(profile)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    etag = _bytes_etag(raw)
    key = str(home)
    with _MEMORY_CACHE_LOCK:
        _MEMORY_CACHE[key] = (stamp, raw, etag)
        _MEMORY_CACHE.move_to_end(key)
        while len(_MEMORY_CACHE) > _MEMORY_CACHE_MAX:
            _MEMORY_CACHE.popitem(last=False)
    return raw, etag


def get_memory(profile: Optional[str] = None):
    store = _store(profile)
    return {"memory": _snapshot(store, "memory"), "user": _snapshot(store, "user")}


@router.get("/memory")
async def _memory_route(request: Request, profile: Optional[str] = None):
    home = _home(profile)
    stamp = _memory_stamp(home)
    key = str(home)
    with _MEMORY_CACHE_LOCK:
        hit = _MEMORY_CACHE.get(key)
        if hit is not None and hit[0] == stamp:
            _MEMORY_CACHE.move_to_end(key)
            raw, etag = hit[1], hit[2]
        else:
            raw = None
    if raw is None:
        raw, etag = await asyncio.to_thread(_build_memory_bytes, profile, home, stamp)
    return _json_etag_response(request, raw, etag)


@router.get("/tool-result")
def get_tool_result(id: str, profile: Optional[str] = None):
    """Stored output of one tool call (resumed transcripts omit it). Read-only, by tool_call_id,
    so it works across compressed/continued session lineages."""
    import sqlite3

    db_path = _home(profile) / "state.db"
    if not db_path.exists():
        raise HTTPException(status_code=404, detail="no session database")
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5)
    try:
        row = con.execute(
            "SELECT content, tool_name FROM messages WHERE role = 'tool' AND tool_call_id = ? ORDER BY id DESC LIMIT 1",
            (id,),
        ).fetchone()
    finally:
        con.close()
    if not row:
        raise HTTPException(status_code=404, detail="output not stored")
    content = row[0] if isinstance(row[0], str) else ""
    limit = 60_000
    return {"tool_name": row[1], "content": content[:limit], "truncated": len(content) > limit}


class MemoryEdit(BaseModel):
    action: str  # add | replace | remove
    target: str = "memory"  # memory | user
    content: Optional[str] = None
    old_text: Optional[str] = None


@router.post("/memory")
def edit_memory(body: MemoryEdit, profile: Optional[str] = None):
    if body.target not in ("memory", "user"):
        raise HTTPException(status_code=400, detail="target must be memory or user")
    store = _store(profile)
    if body.action == "add":
        result = store.add(body.target, body.content or "")
    elif body.action == "replace":
        result = store.replace(body.target, body.old_text or "", body.content or "")
    elif body.action == "remove":
        result = store.remove(body.target, body.old_text or "")
    else:
        raise HTTPException(status_code=400, detail="action must be add, replace or remove")
    _invalidate_memory_cache(_home(profile))
    try:
        dirty = Path.home() / ".hermes" / "mobile" / "memory-dirty"
        dirty.parent.mkdir(parents=True, exist_ok=True)
        dirty.touch()
    except OSError:
        pass
    return {"result": result, body.target: _snapshot(store, body.target)}


# ── Always-on bots (see ../bots.py; the keeper process does the starting/stopping) ──

_BOTS_LOCK = threading.Lock()


def _bots():
    import importlib.util

    mod = sys.modules.get("hm_bots")
    if mod is None:
        with _BOTS_LOCK:
            mod = sys.modules.get("hm_bots")
            if mod is None:
                spec = importlib.util.spec_from_file_location("hm_bots", Path(__file__).resolve().parent.parent / "bots.py")
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                sys.modules["hm_bots"] = mod
    root = _home(None)
    if getattr(mod, "ROOT", None) != root:
        mod.ROOT = root
        mod.STATE = mod.ROOT / "mobile" / "bots.json"
        mod.HEARTBEAT = mod.ROOT / "mobile" / "bots.heartbeat"
        mod.LOG = mod.ROOT / "logs" / "mobile-gateway.log"
    return mod


class BotKeep(BaseModel):
    keep: bool
    restart: bool = False


@router.get("/bots")
def get_bots():
    return _bots().status()


@router.put("/bots/{name}")
def put_bot(name: str, body: BotKeep):
    bots = _bots()
    if not bots.valid(name):
        raise HTTPException(status_code=404, detail="profile not found")
    bots.set_keep(name, body.keep, body.restart)
    return bots.status()


@router.get("/bots/log")
def get_bots_log():
    return {"log": _bots().log_tail()}


# ── approvals from the notification ────────────────────────

class Approve(BaseModel):
    session: str
    key: Optional[str] = None
    choice: str
    request_id: Optional[str] = None
    profile: Optional[str] = None


@router.post("/approve")
async def approve(body: Approve, request: Request):
    """Answer a pending approval from the app's notification buttons: the same ``approval.respond``
    the gateway offers every client, over this dashboard's own WebSocket."""
    import asyncio
    import json

    import websockets

    if body.choice not in ("once", "session", "always", "deny"):
        raise HTTPException(status_code=400, detail="bad choice")
    if not body.request_id:
        # Without an id Hermes answers the session's oldest waiting approval, which may not be the one shown.
        raise HTTPException(status_code=409, detail="no request id: answer in the app")
    port = _own_port(request)
    token = await asyncio.to_thread(_own_page_token, port)
    if not token:
        raise HTTPException(status_code=503, detail="no dashboard token")
    last = None
    async with websockets.connect(f"ws://127.0.0.1:{port}/api/ws?token={token}", max_size=None) as ws:
        for n, sid in enumerate(dict.fromkeys(x for x in (body.session, body.key) if x), 1):
            params = {"session_id": sid, "choice": body.choice}
            if body.request_id:
                params["request_id"] = body.request_id
            if body.profile and body.profile != "default":
                params["profile"] = body.profile
            await ws.send(json.dumps({"jsonrpc": "2.0", "id": n, "method": "approval.respond", "params": params}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), 10))
                if msg.get("id") == n:
                    break
            last = msg.get("result") or msg.get("error")
            if (msg.get("result") or {}).get("resolved"):
                return {"resolved": msg["result"]["resolved"]}
    raise HTTPException(status_code=409, detail=f"nothing resolved: {last}")


class Stop(BaseModel):
    session: str
    turn_id: Optional[str] = None


def _active_turn_id(sessions: list[str]) -> str:
    """The plugin's active turn_id for any of ``sessions`` from the in-process plugin registry, or '' when unknown.
    Never reads activity.json (which can be forged, uses a shorter cutoff, and blocks the event loop)."""
    wanted = [s for s in dict.fromkeys(sessions) if isinstance(s, str) and s]
    if not wanted:
        return ""
    plug = sys.modules.get("hm_plugin")
    if plug is None:
        return ""
    raw = getattr(plug, "_turn_lookups", None)
    if isinstance(raw, list):
        reg_lock = getattr(plug, "_turn_lookups_lock", None)
        if reg_lock is not None:
            with reg_lock:
                lookups = list(reversed(raw))
        else:
            lookups = list(reversed(raw))
    else:
        single = getattr(plug, "_active_turn_id", None)
        lookups = [single] if callable(single) else []
    for lookup in lookups:
        if not callable(lookup):
            continue
        for sid in wanted:
            try:
                tid = lookup(sid)
            except Exception:
                tid = ""
            if _is_text(tid) and 0 < len(tid) <= 128:
                return tid
    return ""


@router.post("/stop")
async def stop(body: Stop, request: Request):
    """Stop a running turn from the status chip's Stop button: find the live runtime that holds this stored
    chat (``session.active_list``) and send it the same ``session.interrupt`` the app's stop button sends.
    When ``turn_id`` is given, refuses with 409 unless the live turn's id is known in-process and matches (failing
    closed between turns or before a new turn's first stream event); requests with no ``turn_id`` (older apps) still
    interrupt as before. Includes the interrupted turn's ``turn_id`` in the answer when known."""
    import asyncio
    import json

    import websockets

    if not body.session:
        raise HTTPException(status_code=400, detail="no session")
    port = _own_port(request)
    token = await asyncio.to_thread(_own_page_token, port)
    if not token:
        raise HTTPException(status_code=503, detail="no dashboard token")

    async with websockets.connect(f"ws://127.0.0.1:{port}/api/ws?token={token}", max_size=None) as ws:
        async def call(n, method, params):
            await ws.send(json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), 10))
                if msg.get("id") == n:
                    return msg

        live = ((await call(1, "session.active_list", {})).get("result") or {}).get("sessions") or []
        matched = [s for s in live if body.session in (s.get("session_key"), s.get("id")) and s.get("id")]
        rts = [s.get("id") for s in matched]
        if not rts:
            raise HTTPException(status_code=404, detail="that chat isn't running here")
        live_tid = next((s.get("turn_id") for s in matched if _is_text(s.get("turn_id")) and s.get("turn_id")), "")
        if not live_tid:
            ids = [body.session] + [x for s in matched for x in (s.get("session_key"), s.get("id")) if x]
            live_tid = _active_turn_id(ids)
        if body.turn_id and (not live_tid or body.turn_id != live_tid):
            raise HTTPException(status_code=409, detail="that turn already ended")
        for n, rt in enumerate(rts, 2):
            msg = await call(n, "session.interrupt", {"session_id": rt})
            if (msg.get("result") or {}).get("status") == "interrupted":
                out = {"interrupted": rt}
                if live_tid:
                    out["turn_id"] = live_tid
                return out
    raise HTTPException(status_code=409, detail="not interrupted")


# ── media for the app's players (byte ranges, so video can seek) ──

def parse_range(header: Optional[str], size: int):
    """``Range: bytes=a-b`` → (start, end) inclusive; None = whole file; "bad" = unsatisfiable (416).
    Only single ranges (what media players send)."""
    import re

    m = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*", header or "")
    if not m or not (m.group(1) or m.group(2)):
        return None
    if m.group(1):
        start = int(m.group(1))
        end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
    else:
        n = int(m.group(2))
        if n == 0:
            return "bad"
        start, end = max(0, size - n), size - 1
    if start >= size or start > end:
        return "bad"
    return start, end


@router.get("/media")
async def media(path: str, request: Request):
    """A file on the phone, streamed with Range support. The app's WebView reaches it through
    MainActivity.shouldInterceptRequest (which adds the session token), so <video> can seek and nothing
    travels as base64 through the JS bridge."""
    import mimetypes
    import os

    from starlette.responses import Response, StreamingResponse

    p = os.path.realpath(os.path.expanduser(path))
    if not os.path.isfile(p):
        raise HTTPException(status_code=404, detail="not found")
    size = os.path.getsize(p)
    ctype = mimetypes.guess_type(p)[0] or "application/octet-stream"
    rng = parse_range(request.headers.get("range"), size)
    if rng == "bad":
        return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
    start, end = rng if rng else (0, size - 1)
    length = max(0, end - start + 1)

    def body():
        with open(p, "rb") as f:
            f.seek(start)
            left = length
            while left > 0:
                chunk = f.read(min(256 * 1024, left))
                if not chunk:
                    break
                left -= len(chunk)
                yield chunk

    headers = {"Accept-Ranges": "bytes", "Content-Length": str(length), "Cache-Control": "no-store"}
    if rng:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(body(), status_code=206 if rng else 200, media_type=ctype, headers=headers)


# ── battery: Hermes Desktop's file watchers ──
# The dashboard runs the gateway's poll threads, tuned for Hermes Desktop on a laptop: a change watcher
# waking every 0.5 s (pet sprite, pairing, platforms, projects, bot relay outbox…), a display lease
# watcher every 0.5 s and per-chat kanban/bot-mailbox polls every 5 s. Under proot every syscall is
# traced, so on the phone they cost ~2.5 s of CPU a minute even with the app closed. The app only
# listens for `sessions.changed`, so that one stays quick and the rest slow down. The threads read
# these values on every pass from `tui_gateway.server` (bind_module rebinds them there).
_WATCH_EVERY = {"sessions.changed": 2.0, "cron.changed": 30.0}
_WATCH_DEFAULT = 30.0
_POLL_EVERY = {"_LEASE_POLL_S": 30.0, "_KANBAN_POLL_SECONDS": 30.0, "_BOT_DELIVERY_POLL_SECONDS": 30.0}
# Group-chat (hosted room) runtime: its idle fallback poll (5 s) only matters if a write's wakeup() is missed; it
# must stay under the room lease TTL (30 s) it renews.
_ROOM_IDLE_POLL = 25.0
# Each live chat has a notification poller blocking on the process-wide completion queue with a 0.5 s timeout
# (the app keeps up to 3 chats live). A put still wakes it at once; /loop checks run every 5 s regardless.
_NOTIF_QUEUE_WAIT = 30.0
_watchers_slowed = False
_extras_slowed = set()
_slow_done = False
_slow_last_try = 0.0
_SLOW_RETRY_INTERVAL_S = 60.0


def slow_desktop_watchers(server=None) -> dict:
    """Raise the poll intervals (never lowers one). Returns what changed; {} once done or not loaded yet."""
    global _watchers_slowed
    if server is None:
        if _watchers_slowed:
            return {}
        import sys

        server = sys.modules.get("tui_gateway.server")  # never import it: that's Hermes's call to make
        if server is None:
            return {}
    changed = {}
    watches = getattr(server, "_CHANGE_WATCHES", None)
    if isinstance(watches, dict):
        for event, spec in list(watches.items()):
            want = _WATCH_EVERY.get(event, _WATCH_DEFAULT)
            if isinstance(spec, tuple) and spec and isinstance(spec[0], (int, float)) and spec[0] < want:
                watches[event] = (want, *spec[1:])
                changed[event] = want
    for name, want in _POLL_EVERY.items():
        v = getattr(server, name, None)
        if isinstance(v, (int, float)) and v < want:
            setattr(server, name, want)
            changed[name] = want
    # The watcher loop also checks the Desktop skin on every 0.5 s wake; the app has no skins.
    skin = getattr(server, "_broadcast_skin_if_changed", None)
    if callable(skin) and not getattr(skin, "_hm_slow", False):
        import time

        last = [float("-inf")]  # not 0.0: monotonic() counts from boot, so the first check would wait out the first 30 s

        def slow_skin():
            if time.monotonic() - last[0] >= _WATCH_DEFAULT:
                last[0] = time.monotonic()
                skin()

        slow_skin._hm_slow = True
        server._broadcast_skin_if_changed = slow_skin
        changed["skin"] = _WATCH_DEFAULT
    _watchers_slowed = True
    if changed:
        import logging

        logging.getLogger("hermes_mobile").info("battery: slowed desktop watchers %s", changed)
    return changed


def slow_background_polls(groups=None, registry=None) -> dict:
    """The group-chat runtime and the per-chat notification pollers (see above). Each part runs once, when its
    module is loaded; returns what changed."""
    import sys

    changed = {}
    if "room" not in _extras_slowed:
        groups = groups or sys.modules.get("tui_gateway.methods_groups")
        runtime = getattr(getattr(groups, "_service", None), "runtime", None)
        if runtime is not None:
            v = getattr(runtime, "poll_interval_seconds", None)
            if isinstance(v, (int, float)):
                if v < _ROOM_IDLE_POLL and getattr(runtime, "lease_ttl_seconds", 30.0) > _ROOM_IDLE_POLL:
                    runtime.poll_interval_seconds = _ROOM_IDLE_POLL
                    changed["room"] = _ROOM_IDLE_POLL
            _extras_slowed.add("room")
    if "notif" not in _extras_slowed:
        if registry is None:
            mod = sys.modules.get("tools.process_registry")
            registry = getattr(mod, "process_registry", None)
        q = getattr(registry, "completion_queue", None)
        if q is not None and callable(getattr(q, "get", None)):
            plain = type(q).get

            def get(block=True, timeout=None, _q=q, _get=plain):
                if block and timeout is not None and 0 < timeout < _NOTIF_QUEUE_WAIT:
                    timeout = _NOTIF_QUEUE_WAIT  # only the pollers' short sleep; a put wakes it at once
                return _get(_q, block, timeout)

            get._hm_slow = True
            if not getattr(q.get, "_hm_slow", False):
                try:
                    q.get = get
                    changed["notif"] = _NOTIF_QUEUE_WAIT
                except (AttributeError, TypeError):
                    pass
            _extras_slowed.add("notif")
    if changed:
        import logging

        logging.getLogger("hermes_mobile").info("battery: slowed background polls %s", changed)
    return changed


_slow_failed = False


def _slow_all(force: bool = False) -> None:
    global _slow_failed, _slow_done, _slow_last_try
    if _slow_done:
        return
    now = time.monotonic()
    if not force and _slow_last_try and (now - _slow_last_try) < _SLOW_RETRY_INTERVAL_S:
        return
    _slow_last_try = now
    try:
        slow_desktop_watchers()
        slow_background_polls()
        if _watchers_slowed and "room" in _extras_slowed and "notif" in _extras_slowed:
            _slow_done = True
    except Exception:
        if not _slow_failed:  # say it once; the dashboard works the same without these
            _slow_failed = True
            import logging

            logging.getLogger("hermes_mobile").exception("battery: slowing background polls failed")


def _slow_all_startup() -> None:
    _slow_all(force=True)


def _install_slow_hooks() -> None:
    """Run _slow_all() on FastAPI startup and once 10 s after import so late-loaded watchers are throttled even when
    /activity is never called (idle boot)."""
    try:
        if hasattr(router, "on_startup") and _slow_all_startup not in router.on_startup:
            router.on_startup.append(_slow_all_startup)
    except Exception:
        pass
    try:
        server = sys.modules.get("hermes_cli.web_server")
        app = getattr(server, "app", None)
        app_router = getattr(app, "router", None)
        if app_router is not None and hasattr(app_router, "on_startup") and _slow_all_startup not in app_router.on_startup:
            app_router.on_startup.append(_slow_all_startup)
    except Exception:
        pass
    t = threading.Timer(10.0, _slow_all, kwargs={"force": True})
    t.daemon = True
    t.start()


_slow_all(force=True)
_install_slow_hooks()


# ── which plugin this is (the app's plugin update compares it with the copy in its APK) ──

_PLUGIN_INFO_LOCK = threading.Lock()
_PLUGIN_INFO_CACHE: dict[str, tuple[object, dict]] = {}
_PLUGIN_INFO_DEFAULT = {"stamp": 0, "hash": "", "source": ""}


def plugin_info(folder: Optional[Path] = None) -> dict:
    """BUILD_STAMP ("STAMP HASH SOURCE", written by android/build.sh and install.sh): stamp 0 = a copy without one."""
    folder = folder or Path(__file__).resolve().parent.parent
    stamp_path = folder / "BUILD_STAMP"
    st = _file_stamp(stamp_path)
    key = str(stamp_path)
    if st is None:
        with _PLUGIN_INFO_LOCK:
            _PLUGIN_INFO_CACHE.pop(key, None)
        return dict(_PLUGIN_INFO_DEFAULT)
    with _PLUGIN_INFO_LOCK:
        hit = _PLUGIN_INFO_CACHE.get(key)
        if hit is not None and hit[0] == st:
            return dict(hit[1])
    try:
        stamp, digest, source = stamp_path.read_text().split()[:3]
        info = {"stamp": int(stamp), "hash": digest, "source": source}
    except (OSError, ValueError):
        info = dict(_PLUGIN_INFO_DEFAULT)
    with _PLUGIN_INFO_LOCK:
        if len(_PLUGIN_INFO_CACHE) >= 32:
            _PLUGIN_INFO_CACHE.clear()
        _PLUGIN_INFO_CACHE[key] = (st, info)
    return dict(info)


@router.get("/plugin-info")
async def get_plugin_info():
    return plugin_info()


# ── the diagnostic log on this side (diag.py): only for Report a problem, and only checked lines leave ──

def _diag_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_diag")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_diag", Path(__file__).resolve().parent.parent / "diag.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_diag"] = mod
        spec.loader.exec_module(mod)
    return mod


class DiagPrefs(BaseModel):
    enabled: bool = True


@router.get("/diag")
async def get_diag():
    import asyncio

    return await asyncio.to_thread(lambda: _diag_mod().snapshot(plugin_info()["stamp"]))


@router.put("/diag")
async def put_diag(body: DiagPrefs):
    import asyncio

    await asyncio.to_thread(_diag_mod().set_enabled, body.enabled)
    return {"ok": True}


@router.delete("/diag")
async def delete_diag():
    import asyncio

    await asyncio.to_thread(_diag_mod().clear)
    return {"ok": True}


# ── what Hermes is doing right now (feeds the app's banner) ──

ACTIVITY_MAX_BYTES = 1 << 20  # the same limit as the hooks' in __init__.py
ACTIVITY_FUTURE_S = 60  # an entry dated further ahead than this was not written by a hook, and would never age out
ACTIVITY_MAX_PROCESSES = 64  # live process entries served from: a real phone has a handful
ACTIVITY_MAX_LOOKUPS = 1024  # /proc lookups per answer, however many entries a forged file holds


def _read_activity_file(path) -> dict:
    """activity.json's entries, or none. It can't block on a named pipe in the file's place, follows no link, and reads
    a regular file of a sane size only."""
    try:
        fd = os.open(str(path), os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return {}
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > ACTIVITY_MAX_BYTES:
            return {}
        raw = b""
        while len(raw) <= ACTIVITY_MAX_BYTES:
            part = os.read(fd, 65536)
            if not part:
                break
            raw += part
    except OSError:
        return {}
    finally:
        os.close(fd)
    if len(raw) > ACTIVITY_MAX_BYTES:
        return {}
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


WAIT_LONGEST = 86400  # the longest a request is listed (the same limit as the hooks' in __init__.py)
WAIT_MOST = 64  # the most open requests one entry can count
WAIT_KINDS = ("approval", "phone_data", "question")
WAIT_WHO = ("", "A sub-agent")


def _is_number(v) -> bool:
    try:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    except OverflowError:  # an integer too big for a float
        return False


def _is_text(v) -> bool:
    """A string that can be sent: one holding a lone surrogate passes `str` but can't be encoded, and would break the answer."""
    if not isinstance(v, str):
        return False
    try:
        v.encode("utf-8")
        return True
    except UnicodeError:
        return False


def _waiting_entry(pid, w, now: float):
    """One open request as the app may see it, or None. activity.json can be edited by anything running as Hermes's
    user, so only what the hooks write passes, field by field, and nothing else in the entry goes out."""
    try:
        if not (str(pid).isdigit() and isinstance(w, dict)):
            return None
        session, kind, who, since, until = (w.get(k) for k in ("session", "kind", "who", "since", "until"))
        if not (_is_text(session) and session and isinstance(kind, str) and kind in WAIT_KINDS
                and isinstance(who, str) and who in WAIT_WHO and _is_number(since) and _is_number(until)
                and now < until <= now + WAIT_LONGEST):
            return None
        profile, count, last = w.get("profile"), w.get("open"), w.get("last")
        if isinstance(profile, str) and not _is_text(profile):
            return None
        max_t = now + ACTIVITY_FUTURE_S
        since_c = min(max(since, 0.0), max_t)
        last_c = min(max(last, 0.0), max_t) if _is_number(last) else since_c
        return {"session": session, "kind": kind, "who": who, "profile": profile if isinstance(profile, str) else "",
                "since": since_c, "until": until,
                "open": count if isinstance(count, int) and not isinstance(count, bool) and 1 <= count <= WAIT_MOST else 1,
                "last": last_c}
    except Exception:
        return None


NESTED_MOST = 500
NESTED_LONGEST = 6 * 3600
NESTED_EFFORTS = ("minimal", "low", "medium", "high", "xhigh", "max", "ultra")
NESTED_ROWS = 200
NESTED_DEPTH = 8
NESTED_INDEX_LIMIT = 5000
NESTED_ID_MAX = 200
NESTED_TITLE_MAX = 500
NESTED_MODEL_MAX = 200
NESTED_REASON_MAX = 100
NESTED_CONFIG_MAX = 200_000   # bytes of a row's model_config that are read at all (counted as a blob: length() of text stops at a NUL)


def _nested_entry(n, now: float):
    """How many sub-agents run in a chat, or None: a chat id and a number, nothing else (the file is editable)."""
    try:
        session, running, until = n.get("session"), n.get("running"), n.get("until")
        if not (_is_text(session) and session and len(session) <= NESTED_ID_MAX and isinstance(running, int)
                and not isinstance(running, bool) and 0 < running <= NESTED_MOST and _is_number(until)
                and now < until <= now + NESTED_LONGEST):
            return None
        return {"session": session, "running": running}
    except Exception:
        return None


def _delegate_config(raw):
    """A session row's model_config when the row is a delegated sub-agent's (Hermes marks it `_delegate_from`), else None."""
    import json

    try:
        cfg = json.loads(raw) if isinstance(raw, str) else None
    except (ValueError, RecursionError):
        return None
    return cfg if isinstance(cfg, dict) and cfg.get("_delegate_from") else None


def _file_stamp(path: Path):
    """(inode, mtime_ns, size) for ``path``, or None when it cannot be stat'd."""
    try:
        st = os.stat(path)
        return (st.st_ino, st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _is_continuation(raw) -> bool:
    """Whether a child row's model_config can belong to a compression continuation (never a branch, sub-agent, or damaged JSON)."""
    if raw is None or raw == "":
        return True
    if not isinstance(raw, str):
        return False
    try:
        cfg = json.loads(raw)
    except (ValueError, RecursionError):
        return False
    return isinstance(cfg, dict) and not cfg.get("_delegate_from") and not cfg.get("_branched_from")


def _nested_effort(cfg: dict) -> str:
    """The reasoning level Hermes gave the sub-agent: a level, "none" (off), "" (it set none: the model's default)."""
    rc = cfg.get("reasoning_config")
    if not isinstance(rc, dict):
        return ""
    if rc.get("enabled") is False:
        return "none"
    effort = rc.get("effort")
    return effort if isinstance(effort, str) and effort in NESTED_EFFORTS else ""


def _nested_con(profile):
    import sqlite3
    from urllib.parse import quote

    db_path = _home(profile) / "state.db"
    if not db_path.exists():
        return None
    return sqlite3.connect(f"file:{quote(str(db_path), safe='/')}?mode=ro", uri=True, timeout=5)


def _chat_segments(con, session: str) -> list:
    """The chat's stored id and the ones a context compression rotated it away from, nearest first."""
    out = [session]
    for _ in range(16):
        row = con.execute(
            "SELECT p.id, c.model_config FROM sessions c JOIN sessions p ON p.id = c.parent_session_id "
            "WHERE c.id = ? AND p.end_reason = 'compression' "
            "AND length(CAST(p.id AS BLOB)) <= ? "
            "AND COALESCE(length(CAST(c.model_config AS BLOB)), 0) <= ?",
            (out[-1], NESTED_ID_MAX, NESTED_CONFIG_MAX)).fetchone()
        if not row or not _is_text(row[0]) or len(row[0]) > NESTED_ID_MAX or not _is_continuation(row[1]) or row[0] in out:
            break
        out.append(row[0])
    return out


def _format_subagent_goal(content, title) -> str:
    if _is_text(content) and content.strip() and not content.lstrip().startswith(("[", "{")):
        return content.strip()
    return _title_goal(title)


def _subagent_goal(con, sid: str, title) -> str:
    """Its first message is the goal it was given; the stored title ("Subagent: <goal> #2") when that can't be read."""
    import sqlite3

    try:
        row = con.execute("SELECT substr(content, 1, 400) FROM messages WHERE session_id = ? AND role = 'user' "
                          "ORDER BY id LIMIT 1", (sid,)).fetchone()
    except sqlite3.Error:
        row = None
    return _format_subagent_goal(row[0] if row else None, title)


_DEFAULT_SUBAGENT_GOAL = _subagent_goal


def _batch_first_user_messages(con, sids: list) -> dict:
    """Batch-fetch substr(content, 1, 400) of the first user message for each session id in ``sids``."""
    import sqlite3

    out: dict = {}
    if not sids:
        return out
    try:
        for i in range(0, len(sids), 500):
            chunk = sids[i:i + 500]
            marks = ",".join("?" * len(chunk))
            for sid, content in con.execute(
                f"SELECT session_id, substr(content, 1, 400) FROM messages "
                f"WHERE id IN (SELECT MIN(id) FROM messages WHERE session_id IN ({marks}) AND role = 'user' "
                f"GROUP BY session_id)",
                chunk,
            ):
                out[sid] = content
    except sqlite3.Error:
        return {}
    return out


def _title_goal(title) -> str:
    import re

    t = title if _is_text(title) else ""
    return re.sub(r"\s+#\d+$", "", t[len("Subagent: "):] if t.startswith("Subagent: ") else t)


@router.get("/nested")
def get_nested(session: str, profile: Optional[str] = None):
    """A chat's sub-agents, at every depth, as Hermes stored them: what it runs on (the reasoning level Hermes really gave
    it is only here), when it started and ended. Read-only; asked for when the app is about to show them. A plain def."""
    import sqlite3

    children: list = []
    if not (_is_text(session) and session and len(session) <= NESTED_ID_MAX):
        return {"children": children, "segments": []}
    con = None
    try:
        con = _nested_con(profile)
        if con is None:
            return {"children": children, "segments": []}
        segments = _chat_segments(con, session)
        frontier = list(segments)
        seen = set(segments)
        for _ in range(NESTED_DEPTH):
            if not frontier or len(children) >= NESTED_ROWS:
                break
            marks = ",".join("?" * len(frontier))
            rows = con.execute(
                f"SELECT id, parent_session_id, substr(title, 1, ?), substr(model, 1, ?), model_config, "
                f"started_at, ended_at, substr(end_reason, 1, ?), message_count "
                f"FROM sessions WHERE parent_session_id IN ({marks}) "
                f"AND length(CAST(id AS BLOB)) <= ? AND length(CAST(parent_session_id AS BLOB)) <= ? "
                f"AND length(CAST(model_config AS BLOB)) <= ? "
                f"ORDER BY started_at LIMIT ?",
                (NESTED_TITLE_MAX, NESTED_MODEL_MAX, NESTED_REASON_MAX,
                 *frontier, NESTED_ID_MAX, NESTED_ID_MAX, NESTED_CONFIG_MAX, NESTED_ROWS)).fetchall()
            frontier = []
            pending = []
            pending_seen: set = set()
            for sid, parent, title, model, raw, started, ended, reason, messages in rows:
                try:   # one damaged row costs only that row
                    cfg = _delegate_config(raw)
                    if (cfg is None or sid in seen or sid in pending_seen or not _is_text(sid) or not _is_text(parent)
                            or len(sid) > NESTED_ID_MAX or len(parent) > NESTED_ID_MAX):
                        continue
                    pending_seen.add(sid)
                    pending.append((sid, parent, title, model, cfg, started, ended, reason, messages))
                except Exception:
                    continue
            first_msgs = (
                _batch_first_user_messages(con, [p[0] for p in pending])
                if pending and _subagent_goal is _DEFAULT_SUBAGENT_GOAL
                else None
            )
            for sid, parent, title, model, cfg, started, ended, reason, messages in pending:
                if len(children) >= NESTED_ROWS:
                    break
                try:   # one damaged row costs only that row
                    goal = (
                        _format_subagent_goal(first_msgs.get(sid), title)
                        if first_msgs is not None
                        else _subagent_goal(con, sid, title)
                    )
                    child = {"id": sid, "parent": session if parent in segments else parent,
                             "goal": goal, "model": model if _is_text(model) else "",
                             "effort": _nested_effort(cfg), "started": started if _is_number(started) else 0,
                             "ended": ended if _is_number(ended) else 0, "reason": reason if _is_text(reason) else "",
                             "messages": messages if isinstance(messages, int) and not isinstance(messages, bool) else 0}
                except Exception:
                    continue
                seen.add(sid)
                frontier.append(sid)
                children.append(child)
    except sqlite3.Error:
        return {"children": [], "segments": []}
    finally:
        if con is not None:
            con.close()
    return {"children": children, "segments": segments}


def _nested_index(con) -> tuple:
    """(sub-agent -> who started it, compressed-away chat -> the segment after it, title of each sub-agent)."""
    parents: dict = {}
    titles: dict = {}
    for sid, parent, title, raw in con.execute(
            "SELECT id, parent_session_id, substr(title, 1, ?), model_config FROM sessions "
            "WHERE parent_session_id IS NOT NULL "
            "AND length(CAST(id AS BLOB)) <= ? AND length(CAST(parent_session_id AS BLOB)) <= ? "
            "AND length(CAST(model_config AS BLOB)) <= ? AND model_config LIKE '%_delegate_from%' "
            "ORDER BY started_at DESC LIMIT ?",
            (NESTED_TITLE_MAX, NESTED_ID_MAX, NESTED_ID_MAX, NESTED_CONFIG_MAX, NESTED_INDEX_LIMIT)):
        try:
            if (_is_text(sid) and _is_text(parent) and len(sid) <= NESTED_ID_MAX and len(parent) <= NESTED_ID_MAX
                    and _delegate_config(raw) is not None):
                parents[sid] = parent
                titles[sid] = title
        except Exception:
            continue
    # A compressed chat's own continuation only: its sub-agents and branches also name it as their parent.
    after: dict = {}
    for old, new, raw in con.execute(
            "SELECT p.id, c.id, c.model_config FROM sessions c JOIN sessions p ON p.id = c.parent_session_id "
            "WHERE p.end_reason = 'compression' "
            "AND length(CAST(p.id AS BLOB)) <= ? AND length(CAST(c.id AS BLOB)) <= ? "
            "AND COALESCE(length(CAST(c.model_config AS BLOB)), 0) <= ? "
            "ORDER BY c.started_at DESC LIMIT ?",
            (NESTED_ID_MAX, NESTED_ID_MAX, NESTED_CONFIG_MAX, NESTED_INDEX_LIMIT)):
        try:
            if (_is_text(old) and _is_text(new) and len(old) <= NESTED_ID_MAX and len(new) <= NESTED_ID_MAX
                    and old not in after and _is_continuation(raw)):
                after[old] = new
        except Exception:
            continue
    return parents, after, titles


def _top_chat(sid: str, parents: dict, after: dict) -> str:
    chat = sid
    for _ in range(NESTED_DEPTH + 1):
        if chat not in parents:
            break
        chat = parents[chat]
    for _ in range(16):
        if chat not in after:
            break
        chat = after[chat]
    return chat


_NESTED_INDEX_CACHE_MAX = 32
_nested_index_lock = threading.Lock()
_nested_index_cache: dict = {}


def _nested_index_cached(profile: Optional[str]):
    """Cached (parents, after, titles, counts) keyed by db path and (db, db-wal) file stamps."""
    db_path = _home(profile) / "state.db"
    key = str(db_path)
    db_stamp = _file_stamp(db_path)
    if db_stamp is None:
        with _nested_index_lock:
            _nested_index_cache.pop(key, None)
        return None
    stamp = (db_stamp, _file_stamp(Path(f"{db_path}-wal")))
    with _nested_index_lock:
        entry = _nested_index_cache.get(key)
        if entry is not None and entry[0] == stamp:
            del _nested_index_cache[key]
            _nested_index_cache[key] = entry
            return entry[1], entry[2], entry[3], entry[4]
    con = _nested_con(profile)
    if con is None:
        return None
    try:
        parents, after, titles = _nested_index(con)
    finally:
        con.close()
    counts: dict = {}
    for sid in parents:
        chat = _top_chat(sid, parents, after)
        counts[chat] = counts.get(chat, 0) + 1
    with _nested_index_lock:
        _nested_index_cache.pop(key, None)
        if len(_nested_index_cache) >= _NESTED_INDEX_CACHE_MAX:
            _nested_index_cache.pop(next(iter(_nested_index_cache)))
        _nested_index_cache[key] = (stamp, parents, after, titles, counts)
    return parents, after, titles, counts


@router.get("/nested-counts")
def get_nested_counts(profile: Optional[str] = None):
    """How many sub-agents each chat has had, for the chat list's "3 sub-agents". Numbers only."""
    import sqlite3

    try:
        cached = _nested_index_cached(profile)
    except sqlite3.Error:
        return {"counts": {}}
    if cached is None:
        return {"counts": {}}
    _parents, _after, _titles, counts = cached
    return {"counts": dict(counts)}


@router.get("/nested-search")
def get_nested_search(q: str, profile: Optional[str] = None):
    """Sub-agents whose goal holds these words, each with its top chat: the chat list shows them under that chat."""
    import sqlite3

    needle = q.strip().lower()[:100] if isinstance(q, str) else ""
    hits: list = []
    if len(needle) < 2:
        return {"hits": hits}
    try:
        cached = _nested_index_cached(profile)
    except sqlite3.Error:
        return {"hits": []}
    if cached is None:
        return {"hits": hits}
    parents, after, titles, _counts = cached
    for sid, title in titles.items():
        goal = _title_goal(title)
        if needle in goal.lower():
            hits.append({"chat": _top_chat(sid, parents, after), "child": sid, "goal": goal})
            if len(hits) >= 20:
                break
    return {"hits": hits}


def _activity_item(it, now: float):
    """One line of work as the app may see it, or None: the hooks' fields only, with the types they write."""
    try:
        if not isinstance(it, dict) or not _is_number(it.get("ts")):
            return None
        fields = [it.get(k) for k in ("session", "text", "short", "profile")]
        if not all(_is_text(v) for v in fields) or not fields[0]:
            return None
        if it["ts"] > now + ACTIVITY_FUTURE_S or now - it["ts"] > (60 if it.get("review") else 180):
            return None
        return {"session": fields[0], "text": fields[1], "short": fields[2], "profile": fields[3],
                "review": bool(it.get("review")), "ts": it["ts"]}
    except Exception:
        return None


_ORIG_PATH = Path
_SELF_PID_STR = str(os.getpid())
_ACTIVITY_HOME_ENV = os.environ.get("HOME")
ACTIVITY_PATH = Path.home() / ".hermes" / "mobile" / "activity.json"
_PID_ALIVE_TTL_S = 1.5
_pid_alive_lock = threading.Lock()
_pid_alive_cache: dict[str, tuple[float, bool]] = {}
_activity_cache_lock = threading.Lock()
_activity_cache: dict = {"path": None, "stamp": None, "data": None}


def _activity_path() -> Path:
    global _ACTIVITY_HOME_ENV, ACTIVITY_PATH
    if Path is not _ORIG_PATH:
        return Path.home() / ".hermes" / "mobile" / "activity.json"
    cur_home = os.environ.get("HOME")
    if cur_home != _ACTIVITY_HOME_ENV:
        _ACTIVITY_HOME_ENV = cur_home
        ACTIVITY_PATH = Path.home() / ".hermes" / "mobile" / "activity.json"
    return ACTIVITY_PATH


def _pid_alive_fast(pid: str) -> bool:
    if Path is not _ORIG_PATH:
        return Path("/proc", pid).exists()
    if pid == _SELF_PID_STR:
        return True
    now_m = time.monotonic()
    with _pid_alive_lock:
        hit = _pid_alive_cache.get(pid)
        if hit is not None and (now_m - hit[0]) < _PID_ALIVE_TTL_S:
            return hit[1]
    try:
        os.kill(int(pid), 0)
        alive = True
    except PermissionError:
        alive = True
    except (ProcessLookupError, ValueError, OSError):
        alive = False
    with _pid_alive_lock:
        if len(_pid_alive_cache) >= 512:
            _pid_alive_cache.clear()
        _pid_alive_cache[pid] = (now_m, alive)
    return alive


def _read_activity_cached(path: Path, stamp=None) -> dict:
    p_str = str(path)
    if stamp is None:
        stamp = _file_stamp(path)
    if stamp is None:
        with _activity_cache_lock:
            _activity_cache["path"] = p_str
            _activity_cache["stamp"] = None
            _activity_cache["data"] = {}
        return {}
    with _activity_cache_lock:
        if _activity_cache["path"] == p_str and _activity_cache["stamp"] == stamp and _activity_cache["data"] is not None:
            return _activity_cache["data"]
    data = _read_activity_file(path)
    with _activity_cache_lock:
        _activity_cache["path"] = p_str
        _activity_cache["stamp"] = stamp
        _activity_cache["data"] = data
    return data


def _build_activity_out(data: dict) -> dict:
    if not data:
        return {"items": [], "waiting": []}
    now = time.time()
    items = []
    waiting = []
    nested: dict = {}
    live = lookups = 0
    for pid, entry in data.items():
        if live >= ACTIVITY_MAX_PROCESSES or lookups >= ACTIVITY_MAX_LOOKUPS:
            break
        try:  # one entry, whatever it holds, can't break the others
            if not (isinstance(entry, dict) and str(pid).isdigit()
                    and (entry.get("items") or entry.get("waiting") or entry.get("nested"))):
                continue
            # A Hermes process that died mid-turn (killed, restarted) can't report "done": drop its entries. Only live
            # ones count toward the limit, so dead (or forged) entries can't use up the places.
            lookups += 1
            if not _pid_alive_fast(str(pid)):
                continue
            live += 1
            at = entry.get("at")
            if _is_number(at) and at > now + ACTIVITY_FUTURE_S:
                continue
            # Before the age check: nothing refreshes an entry while its chat only waits for an answer.
            raw = entry.get("waiting")
            for w in raw if isinstance(raw, list) else []:
                clean = _waiting_entry(pid, w, now)
                if clean:
                    waiting.append(clean)
            raw = entry.get("nested")
            for n in raw[:NESTED_MOST] if isinstance(raw, list) else []:
                clean = _nested_entry(n, now)
                if clean:
                    nested[clean["session"]] = min(nested.get(clean["session"], 0) + clean["running"], NESTED_MOST)
            listed = entry.get("items")
            if not _is_number(at) or now - at > 300 or not isinstance(listed, list):
                continue
            for it in listed:
                clean = _activity_item(it, now)
                if clean:
                    items.append(clean)
        except Exception:
            continue
    items.sort(key=lambda i: i["ts"], reverse=True)
    waiting.sort(key=lambda w: w["since"])  # oldest first, so a row keeps its place in the list
    out = {"items": items, "waiting": waiting}
    if nested:
        out["nested"] = [{"session": k, "running": v} for k, v in nested.items()]
    return out


def get_activity():  # a plain def for direct/sync callers; HTTP route uses async fast-path below
    """Live work reported by the plugin hooks in every Hermes process, including background self-review. `waiting`:
    the requests (approval, phone data, question) that are open right now: which chat, what kind, who asks, since and
    until when. It carries none of a request's text and nothing here can answer one. A malformed entry is skipped."""
    _slow_all()  # in case the gateway (or a chat's poller) loaded after this module
    return _build_activity_out(_read_activity_cached(_activity_path()))


_EMPTY_ACTIVITY_BYTES = b'{"items":[],"waiting":[]}'
_EMPTY_ACTIVITY_ETAG = _bytes_etag(_EMPTY_ACTIVITY_BYTES)


@router.get("/activity")
async def _activity_route(request: Request):
    """Fast-path idle GET /activity directly on the event loop (1 stat, 0 threadpool hop, ETag/304); offload cache miss."""
    _slow_all()
    path = _activity_path()
    p_str = str(path)
    stamp = _file_stamp(path)
    if stamp is None:
        with _activity_cache_lock:
            _activity_cache["path"] = p_str
            _activity_cache["stamp"] = None
            _activity_cache["data"] = {}
        return _json_etag_response(request, _EMPTY_ACTIVITY_BYTES, _EMPTY_ACTIVITY_ETAG)
    data = None
    with _activity_cache_lock:
        if _activity_cache["path"] == p_str and _activity_cache["stamp"] == stamp and _activity_cache["data"] is not None:
            cached_data = _activity_cache["data"]
            if not cached_data:
                return _json_etag_response(request, _EMPTY_ACTIVITY_BYTES, _EMPTY_ACTIVITY_ETAG)
            if Path is _ORIG_PATH:
                data = cached_data
    if data is None:
        data = await asyncio.to_thread(_read_activity_cached, path, stamp)
    out = _build_activity_out(data)
    if not out.get("items") and not out.get("waiting") and not out.get("nested"):
        return _json_etag_response(request, _EMPTY_ACTIVITY_BYTES, _EMPTY_ACTIVITY_ETAG)
    raw = json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return _json_etag_response(request, raw, _bytes_etag(raw))


# ── what of the phone Hermes can reach (the app's Setup check) ──

_RISH = Path("/data/data/com.termux/files/home/bin/rish")  # Shizuku's shell, put there by the installer
_RISH_USR = Path("/data/data/com.termux/files/usr/bin/rish")  # Shizuku's own export ($PREFIX/bin/rish)
_preferred_rish: Optional[Path] = None
_phone_cache: dict = {}

_SHIZUKU_RANK = {"ok": 4, "denied": 3, "blocked": 3, "off": 2, "error": 1}


def _rish_candidates() -> list[tuple[str, Path]]:
    """Existing Termux rish paths in preference order: installer's ~/bin/rish first, Shizuku's $PREFIX/bin/rish second
    (promoting a previously working candidate while it still matches one of the current paths)."""
    out: list[tuple[str, Path]] = []
    seen: set[str] = set()
    for src, path in (("home_bin", _RISH), ("usr_bin", _RISH_USR)):
        if path is None:
            continue
        key = str(path)
        if key in seen:
            continue
        seen.add(key)
        try:
            if path.exists():
                out.append((src, path))
        except OSError:
            continue
    if _preferred_rish is not None and len(out) > 1:
        pref = str(_preferred_rish)
        for i, (_, p) in enumerate(out):
            if str(p) == pref:
                if i > 0:
                    out.insert(0, out.pop(i))
                break
    return out


def find_rish() -> Optional[Path]:
    """First existing Termux rish wrapper (~/bin/rish or $PREFIX/bin/rish), or None."""
    cands = _rish_candidates()
    return cands[0][1] if cands else None


def _rish_env() -> dict:
    """Environment for running Termux's rish from Debian: keep os.environ and default RISH_APPLICATION_ID."""
    env = dict(os.environ)
    env.setdefault("RISH_APPLICATION_ID", "com.termux")
    return env


def _strip_harmless_rish(text: str) -> str:
    """Drop rish's harmless 'getprop: inaccessible or not found' lines inside Debian proot before classifying errors."""
    lines = []
    for line in (text or "").splitlines():
        low = line.lower()
        if "getprop:" in low and ("not found" in low or "inaccessible" in low):
            continue
        lines.append(line)
    return "\n".join(lines)


def _classify_rish_output(text: str, returncode: Optional[int]) -> tuple[str, str]:
    """Classify `rish -c id` output into (state, why) using closed tokens (never raw text)."""
    if "uid=2000" in text or "uid=0(" in text:
        return "ok", "ok"
    cleaned = _strip_harmless_rish(text)
    low = cleaned.lower()
    if "writable" in low:
        return "error", "dex_writable"
    if any(tok in low for tok in (
        "securityexception", "classnotfoundexception", "noclassdeffounderror",
        "unsatisfiedlinkerror", "no such file", "not found", "cannot find",
    )):
        return "error", "exec_error"
    if "request timeout" in low:
        return "blocked", "request_timeout"
    if "permission denied" in low or "permission" in low:
        return "denied", "permission"
    if returncode in (126, 127):
        return "error", "exec_error"
    if not cleaned.strip():
        return "off", "empty"
    return "off", "not_running"


def _probe_rish_candidate(path: Path, env: dict) -> tuple[str, Optional[int], str]:
    """Run `rish -c id` against one candidate (with one retry on 'Request timeout'). Returns (state, rc, why)."""
    import subprocess

    try:
        # A first call makes Shizuku ask whether Termux may use it; rish waits for the answer. A Shizuku app frozen
        # in the background can miss the first request ("Request timeout"): one retry.
        text = ""
        rc: Optional[int] = None
        for _ in range(2):
            r = subprocess.run(
                [str(path), "-c", "id"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=20,
                env=env,
            )
            rc = r.returncode
            text = (r.stdout or "") + (r.stderr or "")
            if "request timeout" not in text.lower():
                break
        state, why = _classify_rish_output(text, rc)
        return state, rc, why
    except subprocess.TimeoutExpired:
        return "denied", None, "timeout"  # still waiting on Shizuku's prompt
    except OSError:
        return "error", None, "exec_error"
    except Exception:
        return "error", None, "exec_error"


def _record_shizuku_diag(result: str, rc: Optional[int], src: str, why: str) -> None:
    """Record a privacy-safe diagnostic event when Shizuku is not working (closed enum fields only)."""
    try:
        _diag_mod().event("shizuku", "check", result=result, rc=rc, src=src, why=why)
    except Exception:
        pass


def phone_access_now() -> dict:
    """files: /sdcard is readable here (only a Hermes started after Termux got the permission sees it).
    termux_api: a termux-* command answers (needs the Termux:API app). shizuku: ok | off (not running) |
    denied (Termux not allowed in Shizuku) | blocked (the Shizuku app doesn't answer: missing or battery-restricted) |
    error (rish failed to run or load its dex) | missing (no rish: neither ~/bin/rish nor $PREFIX/bin/rish exists)."""
    global _preferred_rish
    import shutil
    import subprocess

    try:
        files = any(True for _ in Path("/sdcard").iterdir())
    except Exception:
        files = False
    cmd = shutil.which("termux-battery-status") or "/usr/local/bin/termux-battery-status"
    has_api_cmd = Path(cmd).exists()
    candidates = _rish_candidates()

    def _probe_api() -> bool:
        if not has_api_cmd:
            return False
        # The Termux:API app may be asleep (frozen in the background) and miss the first call: one retry, so the
        # Setup check doesn't flash "Hermes can't reach it" for one round.
        for _ in range(2):
            try:
                out = subprocess.run([cmd], capture_output=True, text=True, timeout=10).stdout
                if "percentage" in out:
                    return True
            except Exception:
                pass
        return False

    def _probe_shizuku():
        if not candidates:
            return "missing", None, "none", "missing", None
        env = _rish_env()
        best: Optional[tuple[str, Optional[int], str, str]] = None
        for src, path in candidates:
            state, rc, why = _probe_rish_candidate(path, env)
            if state == "ok":
                return "ok", None, src, "ok", path
            if best is None or _SHIZUKU_RANK.get(state, 0) > _SHIZUKU_RANK.get(best[0], 0):
                best = (state, rc, src, why)
        if best is not None:
            return best[0], best[1], best[2], best[3], None
        return "missing", None, "none", "missing", None

    if has_api_cmd and candidates:
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_api = pool.submit(_probe_api)
            f_shz = pool.submit(_probe_shizuku)
            api = f_api.result()
            shizuku, diag_rc, diag_src, diag_why, pref = f_shz.result()
    else:
        api = _probe_api()
        shizuku, diag_rc, diag_src, diag_why, pref = _probe_shizuku()

    _preferred_rish = pref
    if shizuku != "ok":
        _record_shizuku_diag(shizuku, diag_rc, diag_src, diag_why)
    return {"files": files, "termux_api": api, "shizuku": shizuku}


_phone_lock = None


@router.get("/phone-access")
async def phone_access(refresh: bool = False):
    """Runs two short commands concurrently; cached 60 s when ok/missing (15 s while degraded), or bypassed with
    ?refresh=1. One check at a time: rish can wait 20 s on Shizuku's "Allow Termux?" prompt, and overlapping calls
    would each ask again."""
    global _phone_lock
    if _phone_lock is None:
        _phone_lock = asyncio.Lock()

    def fresh():
        if refresh:
            return False
        v = _phone_cache.get("v")
        ttl = 60 if v is not None and v.get("shizuku") in ("ok", "missing") else 15
        return v is not None and time.monotonic() - _phone_cache.get("t", 0) < ttl

    if fresh():
        return _phone_cache["v"]
    async with _phone_lock:
        if fresh():  # a call that waited for the lock gets the answer the one before it just found
            return _phone_cache["v"]
        v = await asyncio.to_thread(phone_access_now)
        _phone_cache.update(v=v, t=time.monotonic())
        return v


# ── app preferences that should follow the user across installs (pins + custom chat order) ──

_PREFS = Path.home() / ".hermes" / "mobile" / "prefs.json"
_prefs_lock = threading.Lock()
_prefs_cache_path: Optional[str] = None
_prefs_cache_stamp = None
_prefs_cache_data: dict = {}


def _clone_json(v):
    t = type(v)
    if t is dict:
        return {
            k: (val if type(val) in (str, int, float, bool) or val is None else _clone_json(val))
            for k, val in v.items()
        }
    if t is list:
        return [
            item if type(item) in (str, int, float, bool) or item is None else _clone_json(item)
            for item in v
        ]
    return copy.deepcopy(v) if isinstance(v, (dict, list)) else v


def _read_prefs_unlocked(copy_data: bool = True) -> dict:
    global _prefs_cache_path, _prefs_cache_stamp, _prefs_cache_data
    path = _PREFS
    stamp = _file_stamp(path)
    path_s = str(path)
    if stamp is None:
        _prefs_cache_path = None
        _prefs_cache_stamp = None
        _prefs_cache_data = {}
        return {}
    if _prefs_cache_path == path_s and _prefs_cache_stamp == stamp:
        return _clone_json(_prefs_cache_data) if copy_data else _prefs_cache_data
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError("prefs root must be an object")
    except Exception:
        _prefs_cache_path = None
        _prefs_cache_stamp = None
        _prefs_cache_data = {}
        return {}
    _prefs_cache_path = path_s
    _prefs_cache_stamp = stamp
    _prefs_cache_data = raw
    return _clone_json(raw) if copy_data else raw


def _read_prefs() -> dict:
    with _prefs_lock:
        return _read_prefs_unlocked(copy_data=True)


class ChatFolderPrefs(BaseModel):
    id: str
    name: str
    chatIds: list[str] = []
    collapsed: bool = False
    projectId: Optional[str] = None
    parentId: Optional[str] = None


class OrderPrefs(BaseModel):
    pinned: list[str] = []
    manual: Optional[list[str]] = None
    folders: list[ChatFolderPrefs] = []
    projectChats: dict[str, list[str]] = Field(default_factory=dict)
    at: int = 0  # client clock, ms: newest wins


@router.post("/refresh-logins")
async def refresh_logins(profile: Optional[str] = None):
    """Refresh an expired Claude-subscription token so the model picker can ask Anthropic for the live list.
    Hermes's own list fetch is read-only and never refreshes (only a real Claude request does), so after a day on
    another model the token is stale, the fetch 401s and the picker falls back to Hermes's built-in (older) list."""

    def work() -> dict:
        try:
            from agent.credential_pool import load_pool

            available, _pending = load_pool("anthropic")._available_entries(clear_expired=True, refresh=True)
            return {"ok": True, "anthropic": len(available)}
        except Exception as e:  # no Anthropic login, or Hermes changed its internals: the picker just shows what it can
            return {"ok": False, "error": str(e)[:200]}

    return await _in_profile(profile, work)


@router.get("/prefs")
def get_prefs(profile: Optional[str] = None):
    key = profile or "default"
    with _prefs_lock:
        data = _read_prefs_unlocked(copy_data=False)
        entry = data.get(key)
        order = entry.get("order") if isinstance(entry, dict) else None
        return {"order": _clone_json(order) if order is not None else None}


@router.put("/prefs")
def put_prefs(body: OrderPrefs, profile: Optional[str] = None):
    global _prefs_cache_path, _prefs_cache_stamp, _prefs_cache_data
    key = profile or "default"
    with _prefs_lock:
        data = _read_prefs_unlocked()
        entry = data.get(key)
        cur = (entry.get("order") if isinstance(entry, dict) else None) or {}
        try:
            cur_at = int(cur.get("at", 0)) if isinstance(cur, dict) else 0
        except (TypeError, ValueError):
            cur_at = 0
        if body.at >= cur_at:
            data[key] = {"order": body.model_dump()}
            _PREFS.parent.mkdir(parents=True, exist_ok=True)
            tmp = _PREFS.with_name(f"{_PREFS.name}.{os.getpid()}.{threading.get_ident()}.tmp")
            try:
                tmp.write_text(json.dumps(data), encoding="utf-8")
                tmp.replace(_PREFS)
            except Exception:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
                raise
            _prefs_cache_path = str(_PREFS)
            _prefs_cache_stamp = _file_stamp(_PREFS)
            _prefs_cache_data = _clone_json(data)
        out_entry = data.get(key)
        order = out_entry.get("order") if isinstance(out_entry, dict) else None
        return {"order": _clone_json(order) if order is not None else None}


# ── background apps (the phone_app tool's settings) ──

def _phone_app_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_phone_app")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_phone_app", Path(__file__).resolve().parent.parent / "phone_app.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_phone_app"] = mod
        spec.loader.exec_module(mod)
    return mod


class BgAppPrefs(BaseModel):
    allow_sensitive: bool = False


@router.get("/bgapps")
def bgapps_get():
    m = _phone_app_mod()
    ok, why = m.availability()
    out = {"allow_sensitive": bool(m.read_prefs().get("allow_sensitive")), "available": ok}
    if why:
        out["reason"] = why
    return out


@router.put("/bgapps")
def bgapps_put(body: BgAppPrefs):
    m = _phone_app_mod()
    d = m.write_prefs(body.allow_sensitive)
    ok, why = m.availability()
    out = {"allow_sensitive": bool(d.get("allow_sensitive")), "available": ok}
    if why:
        out["reason"] = why
    return out


# ── cards in replies (OpenUI): on/off for new chats ──

def _openui_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_openui")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_openui", Path(__file__).resolve().parent.parent / "openui.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_openui"] = mod
        spec.loader.exec_module(mod)
    return mod


class OpenUIPrefs(BaseModel):
    enabled: bool = True


@router.get("/openui")
def openui_get():
    return {"enabled": _openui_mod().enabled()}


@router.put("/openui")
def openui_put(body: OpenUIPrefs):
    return {"enabled": _openui_mod().set_enabled(body.enabled)}


# ── Auto access (the app's Auto button; which chats block Hermes's dangerous-command list under /yolo) ──

def _auto_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_auto_mode")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_auto_mode", Path(__file__).resolve().parent.parent / "auto_mode.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_auto_mode"] = mod
        spec.loader.exec_module(mod)
    return mod


class AutoMode(BaseModel):
    session: str
    mode: str = ""


@router.get("/auto")
def auto_get(session: str = ""):
    return {"session": session, "mode": _auto_mod().mode_of(session)}


@router.put("/auto")
def auto_put(body: AutoMode):
    try:
        mode = _auto_mod().set_mode(body.session, body.mode)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"session": body.session, "mode": mode}


# ── canvas (documents shared by Hermes and the user, per chat) ──

_CANVAS_LOCK = __import__("threading").Lock()


def _canvas():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_canvas")
    if mod is not None:
        return mod
    with _CANVAS_LOCK:
        mod = sys.modules.get("hm_canvas")
        if mod is None:
            spec = importlib.util.spec_from_file_location("hm_canvas", Path(__file__).resolve().parent.parent / "canvas.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            sys.modules["hm_canvas"] = mod
        return mod


def _cv(fn, *a, **k):
    """Run a canvas call, turning its errors into HTTP errors (409 for conflicts, 403 for refused paths)."""
    c = _canvas()
    try:
        return fn(c)(*a, **k)
    except c.CanvasError as e:
        msg = str(e)
        status = 409 if msg.startswith("conflict") else 403 if msg.startswith("refused") else 400
        raise HTTPException(status_code=status, detail=msg)


class CanvasCreate(BaseModel):
    session: str
    title: str = "Untitled"
    content: str = ""
    type: str = ""
    lang: str = ""


class CanvasWrite(BaseModel):
    session: str
    id: str
    content: str
    base_rev: Optional[int] = None
    title: str = ""
    type: str = ""
    lang: str = ""
    note: str = ""


class CanvasRef(BaseModel):
    session: str
    id: str = ""
    rev: int = 0
    title: str = ""
    path: str = ""
    force: bool = False


def _etag_matches(header_val: str, etag: str) -> bool:
    if not header_val or not etag:
        return False
    target = etag[2:] if etag.startswith("W/") else etag
    for raw in header_val.split(","):
        tok = raw.strip()
        if tok == "*":
            return True
        if tok.startswith("W/"):
            tok = tok[2:]
        if tok == target:
            return True
    return False


def canvas_list(session: str):
    """Synchronous canvas listing; HTTP GET /canvas uses the async stamp-cached ETag/304 route below."""
    return {"docs": _canvas().list_docs(session)}


@router.get("/canvas")
async def canvas_list_route(session: str, request: Request):
    c = _canvas()
    if hasattr(c, "peek_list_docs_bytes") and hasattr(c, "list_docs_bytes"):
        hit = c.peek_list_docs_bytes(session)
        if hit is not None:
            raw, etag = hit
        else:
            raw, etag = await asyncio.to_thread(c.list_docs_bytes, session)
        return _json_etag_response(request, raw, etag)
    hit = c.peek_list_docs(session) if hasattr(c, "peek_list_docs") else None
    if hit is not None:
        docs, etag = hit
    elif hasattr(c, "list_docs_with_stamp"):
        docs, etag = await asyncio.to_thread(c.list_docs_with_stamp, session)
    else:
        docs = await asyncio.to_thread(c.list_docs, session)
        return {"docs": docs}
    raw = json.dumps({"docs": docs}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return _json_etag_response(request, raw, etag)


@router.get("/canvas/doc")
def canvas_get(session: str, id: str):
    return _cv(lambda c: c.get, session, id)


@router.get("/canvas/version")
def canvas_version(session: str, id: str, rev: int):
    return _cv(lambda c: c.get_version, session, id, rev)


@router.post("/canvas/doc")
def canvas_create(body: CanvasCreate):
    return _cv(lambda c: c.create, body.session, body.title, body.content, body.type, body.lang, by="user")


@router.put("/canvas/doc")
def canvas_write(body: CanvasWrite):
    return _cv(lambda c: c.write, body.session, body.id, body.content, by="user", note=body.note, base_rev=body.base_rev,
               title=body.title, type=body.type, lang=body.lang)


@router.post("/canvas/restore")
def canvas_restore(body: CanvasRef):
    return _cv(lambda c: c.restore, body.session, body.id, body.rev, by="user")


@router.post("/canvas/rename")
def canvas_rename(body: CanvasRef):
    return _cv(lambda c: c.rename, body.session, body.id, body.title)


@router.post("/canvas/open-file")
def canvas_open_file(body: CanvasRef):
    return _cv(lambda c: c.open_file, body.session, body.path, by="user")


@router.post("/canvas/save-file")
def canvas_save_file(body: CanvasRef):
    return _cv(lambda c: c.save_file, body.session, body.id, force=body.force)


@router.delete("/canvas/doc")
def canvas_delete(session: str, id: str):
    _cv(lambda c: c.delete, session, id)
    return {"ok": True}


# ── canvas gallery (every chat's canvas documents in one list, by type, searchable, with their chat) ──

def _gallery():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_gallery")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_gallery", Path(__file__).resolve().parent.parent / "gallery.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_gallery"] = mod
        spec.loader.exec_module(mod)
    return mod


def gallery_list(q: str = ""):
    """Every chat's canvas documents by type; `q` searches titles and text."""
    return _gallery().list_all(q)


@router.get("/gallery")
async def _gallery_route(request: Request, q: str = ""):
    g = _gallery()
    if hasattr(g, "peek_list_all_bytes") and hasattr(g, "list_all_bytes"):
        hit = g.peek_list_all_bytes(q)
        if hit is not None:
            raw, etag = hit
        else:
            raw, etag = await asyncio.to_thread(g.list_all_bytes, q)
        return _json_etag_response(request, raw, etag)
    data = await asyncio.to_thread(g.list_all, q)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return _json_etag_response(request, raw, _bytes_etag(raw))


# ── library (saved copies from older app versions; the gallery lists them, nothing new is saved) ──

def _library():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_library")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_library", Path(__file__).resolve().parent.parent / "library.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_library"] = mod
        spec.loader.exec_module(mod)
    return mod


def _lb(fn, *a, **k):
    """Run a library call, turning its errors into HTTP 400s."""
    lib = _library()
    try:
        return fn(lib)(*a, **k)
    except lib.LibraryError as e:
        raise HTTPException(status_code=400, detail=str(e))


class LibrarySave(BaseModel):
    session: str
    id: str
    category: str = ""


class LibraryUpdate(BaseModel):
    id: str
    title: str = ""
    category: str = ""


def library_list():
    lib = _library()
    items = lib.list_items()
    return {"items": items, "categories": lib.categories(items)}


@router.get("/library")
async def _library_route(request: Request):
    lib = _library()
    if hasattr(lib, "peek_list_bytes") and hasattr(lib, "list_items_bytes"):
        hit = lib.peek_list_bytes()
        if hit is not None:
            raw, etag = hit
        else:
            raw, etag = await asyncio.to_thread(lib.list_items_bytes)
        return _json_etag_response(request, raw, etag)
    data = await asyncio.to_thread(library_list)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return _json_etag_response(request, raw, _bytes_etag(raw))


@router.get("/library/item")
def library_get(id: str):
    return _lb(lambda lib: lib.get, id)


@router.post("/library")
def library_save(body: LibrarySave):
    doc = _cv(lambda c: c.get, body.session, body.id, with_versions=False)
    return _lb(lambda lib: lib.save, doc, body.category, body.session)


@router.put("/library/item")
def library_update(body: LibraryUpdate):
    return _lb(lambda lib: lib.update, body.id, body.title, body.category)


@router.delete("/library/item")
def library_delete(id: str):
    _lb(lambda lib: lib.delete, id)
    return {"ok": True}


def _chat_search():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_chat_search")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_chat_search", Path(__file__).resolve().parent.parent / "chat_search.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_chat_search"] = mod
        spec.loader.exec_module(mod)
    return mod


def chat_files_list(q: str = "", kind: str = "", limit: int = 120):
    """Every file, document and media item sent or received across chats (all profiles)."""
    return _chat_search().list_files(q=q, kind=kind, limit=limit)


@router.get("/chat-files")
async def _chat_files_route(request: Request, q: str = "", kind: str = "", limit: int = 120):
    cs = _chat_search()
    if hasattr(cs, "peek_list_files_bytes") and hasattr(cs, "list_files_bytes"):
        hit = cs.peek_list_files_bytes(q=q, kind=kind, limit=limit)
        if hit is not None:
            raw, etag = hit
        else:
            raw, etag = await asyncio.to_thread(cs.list_files_bytes, q=q, kind=kind, limit=limit)
        return _json_etag_response(request, raw, etag)
    data = await asyncio.to_thread(cs.list_files, q=q, kind=kind, limit=limit)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return _json_etag_response(request, raw, _bytes_etag(raw))


class CleanupBody(BaseModel):
    keep: list[str] = []


@router.post("/cleanup")
def cleanup(body: Optional[CleanupBody] = None, dry_run: bool = False):
    """Delete uploads (photos, attached files) and canvas folders that no existing chat uses.
    The app calls this after deleting a chat, with `keep` = names attached in its composer.
    Uploads newer than 15 min are always kept."""
    try:
        return _chat_search().cleanup(dry_run=dry_run, keep=(body.keep if body else []))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"{type(e).__name__}: {e}")


# ── file checkpoints per chat (snapshots Hermes takes before write_file / patch) ──

def _checkpoints():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_checkpoints")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_checkpoints", Path(__file__).resolve().parent.parent / "checkpoints.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_checkpoints"] = mod
        spec.loader.exec_module(mod)
    return mod


def _snapshot_of(session: str, workdir: str, snap: str):
    try:
        found = _checkpoints().find(session, workdir, snap)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not found:
        raise HTTPException(status_code=404, detail="This snapshot is gone (Hermux keeps 20 per folder).")
    return found


def checkpoints_list(session: str):
    """The chat's snapshots, grouped by the folder Hermes snapshotted (newest first)."""
    try:
        return _checkpoints().list_for_session(session)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/checkpoints")
async def _checkpoints_route(session: str, request: Request):
    """The chat's snapshots, grouped by the folder Hermes snapshotted (newest first), cached with ETag/304."""
    cp = _checkpoints()
    try:
        if hasattr(cp, "peek_list_for_session_bytes") and hasattr(cp, "list_for_session_bytes"):
            hit = cp.peek_list_for_session_bytes(session)
            if hit is not None:
                raw, etag = hit
            else:
                raw, etag = await asyncio.to_thread(cp.list_for_session_bytes, session)
            return _json_etag_response(request, raw, etag)
        data = await asyncio.to_thread(cp.list_for_session, session)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return _json_etag_response(request, raw, _bytes_etag(raw))


@router.get("/checkpoints/diff")
def checkpoints_diff(session: str, workdir: str, snap: str):
    base, wd, commit, _ = _snapshot_of(session, workdir, snap)
    r = _checkpoints().diff(base, wd, commit)
    if "error" in r:
        raise HTTPException(status_code=409, detail=r["error"])
    return r


class CheckpointRestore(BaseModel):
    session: str
    workdir: str
    snap: str
    file: str = ""


@router.post("/checkpoints/restore")
def checkpoints_restore(body: CheckpointRestore):
    base, wd, commit, files = _snapshot_of(body.session, body.workdir, body.snap)
    if body.file and body.file not in files:
        raise HTTPException(status_code=400, detail="This chat didn't edit that file in this snapshot.")
    r = _checkpoints().restore(base, wd, commit, body.file, session=body.session)
    if "error" in r:
        raise HTTPException(status_code=409, detail=r["error"])
    return r


@router.delete("/checkpoints")
def checkpoints_forget(session: str):
    """Forget a deleted chat's list (Hermes's folder snapshots stay for other chats)."""
    try:
        _checkpoints().delete_ledger(session)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True}


# ── live data in cards (OpenUI Query): read-only, allow-listed tools (openui_tools.json) ──

def _openui_query_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_openui_query")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_openui_query", Path(__file__).resolve().parent.parent / "openui_query.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_openui_query"] = mod
        spec.loader.exec_module(mod)
    return mod


class OpenUICall(BaseModel):
    name: str
    args: dict = {}


@router.post("/openui/call")
async def openui_call(body: OpenUICall):
    """A card's Query(): 403 for a tool not on the list, 504 after 30 s, 502 when the tool itself failed."""
    import asyncio

    m = _openui_query_mod()
    try:
        return await asyncio.wait_for(asyncio.to_thread(m.call_tool, body.name, body.args), timeout=30)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e))
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="timed out")
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e)[:300])


# ── Claude (Pro/Max) sign-in in the app's own UI: the PKCE login `hermes auth add anthropic` runs in a terminal,
# as two calls (claude_login.py). Saved to the ?profile= profile's credential pool; tokens are never returned. ──


def _claude_login_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_claude_login")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_claude_login", Path(__file__).resolve().parent.parent / "claude_login.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_claude_login"] = mod
        spec.loader.exec_module(mod)
    return mod


async def _in_profile(profile: Optional[str], fn):
    """Run fn on a worker thread inside the profile's home + secret scope, like Hermes's own credential routes."""
    try:
        from hermes_cli.web_routers._common import config_scoped_to_thread
    except Exception:  # older Hermes: the plugin route's own ?profile= scope still applies (copied into the thread)
        import asyncio

        return await asyncio.to_thread(fn)
    return await config_scoped_to_thread(profile, fn)


class ClaudeFinish(BaseModel):
    session_id: str
    code: str


@router.post("/claude-login/start")
async def claude_login_start(profile: Optional[str] = None):
    m = _claude_login_mod()
    try:
        return await _in_profile(profile, lambda: m.start(profile))
    except Exception as e:  # Hermes moved its helpers: the app falls back to Termux
        raise HTTPException(status_code=501, detail=f"In-app Claude sign-in isn't available with this agent version ({str(e)[:120]})")


@router.post("/claude-login/finish")
async def claude_login_finish(body: ClaudeFinish, profile: Optional[str] = None):
    m = _claude_login_mod()
    try:
        def _finish():
            # Ensure auth.json is linked across profiles before saving so the login lands in the shared root store.
            root, _ = _root_and_own_profile()
            if root is not None:
                try:
                    _shared_providers_mod().sync_auth_files(root)
                except Exception:
                    pass
            return m.finish(body.session_id, body.code, profile)

        return await _in_profile(profile, _finish)
    except m.LoginError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Saving the Claude login failed ({type(e).__name__})")


@router.post("/claude-login/cancel")
async def claude_login_cancel(body: dict):
    return {"ok": _claude_login_mod().cancel(str((body or {}).get("session_id") or ""))}


# ── the plugin in every profile ──
# Each Hermes profile loads plugins from its own plugins/ folder, so a profile made later (Bots page, `hermes profile
# create`) has no status chip, approvals or canvas until ours is linked in. phone/install.sh links it into the profiles
# that exist at install time; this covers the ones made after (on every dashboard start and after the app creates one).


def link_profiles(root: Optional[Path] = None) -> list[str]:
    """Point <profile>/plugins/hermes-mobile at the main home's copy in every profile; returns the profiles changed.
    A copy left there (a cloned profile) is replaced: it would never be updated."""
    import shutil

    root = root or _home(None)
    target = root / "plugins" / "hermes-mobile"
    changed: list[str] = []
    if not target.is_dir():
        return changed
    try:
        profiles = sorted(p for p in (root / "profiles").iterdir() if p.is_dir())
    except OSError:
        return changed
    for p in profiles:
        link = p / "plugins" / "hermes-mobile"
        try:
            if link.is_symlink() and link.resolve() == target.resolve():
                continue
            if link.is_symlink() or link.is_file():
                link.unlink()
            elif link.is_dir():
                shutil.rmtree(link)
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(target)
            changed.append(p.name)
        except OSError:
            continue
    return changed


@router.post("/profiles/link")
async def profiles_link():
    import asyncio

    def _run():
        linked = link_profiles()
        root, _ = _root_and_own_profile()
        if root is not None:
            try:
                sp = _shared_providers_mod()
                sp.sync_all(root)
                if hasattr(sp, "invalidate_sync_cache"):
                    sp.invalidate_sync_cache(root)
            except Exception as e:
                _log.warning("hermes-mobile: shared provider sync on profiles/link failed: %s", e)
            try:
                _default_skills_mod().seed_all_if_on_phone(root)
            except Exception as e:
                _log.warning("hermes-mobile: default skills seed on profiles/link failed: %s", e)
        return {"linked": linked}

    return await asyncio.to_thread(_run)


@router.post("/providers/sync")
async def providers_sync():
    """Merge and mirror all model providers, subscriptions, keys and custom endpoints across every profile."""
    def _run():
        root, _ = _root_and_own_profile()
        if root is None:
            return {"ok": False, "auth": [], "config": [], "env": []}
        link_profiles(root)
        sp = _shared_providers_mod()
        res = sp.sync_all(root)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
        return {"ok": True, **res}

    return await asyncio.to_thread(_run)


# Rows Hermes stores as role=user that the user never typed: model-switch notices, compaction summaries, background
# and delegation reports, auto-continue nudges. Hermes hides them in the transcript too (session_history.py).
_NOT_TYPED_KINDS = ("hidden", "model_switch", "async_delegation_complete", "auto_continue", "internal_notification",
                    "process_complete")
_NOT_TYPED_KINDS_SET = frozenset(_NOT_TYPED_KINDS)
_NOT_TYPED_PREFIXES = ("[System:", "[System note:", "[CONTEXT COMPACTION", "[ASYNC DELEGATION", "[IMPORTANT:",
                       "[Your active task list", "[STILL IN PROGRESS", "[Note: model was just switched")

_SENT_COUNTS_CACHE_MAX = 16
_sent_counts_lock = threading.Lock()
_sent_counts_cache: OrderedDict = OrderedDict()
_TABLE_COLS_CACHE_MAX = 64
_table_cols_lock = threading.Lock()
_table_cols_cache: OrderedDict = OrderedDict()
_USER_MARKS_CACHE_MAX = 32
_user_marks_lock = threading.Lock()
_user_marks_cache: OrderedDict = OrderedDict()


def _db_wal_stamp(db_path: Path):
    db_st = _file_stamp(db_path)
    if db_st is None:
        return None
    return (db_st, _file_stamp(Path(f"{db_path}-wal")))


def _table_cols(con, db_key: str, db_ino: int, table: str) -> frozenset:
    ck = (db_key, db_ino, table)
    with _table_cols_lock:
        hit = _table_cols_cache.get(ck)
        if hit is not None:
            _table_cols_cache.move_to_end(ck)
            return hit
    cols = frozenset(r[1] for r in con.execute(f"PRAGMA table_info({table})").fetchall())
    with _table_cols_lock:
        _table_cols_cache[ck] = cols
        _table_cols_cache.move_to_end(ck)
        while len(_table_cols_cache) > _TABLE_COLS_CACHE_MAX:
            _table_cols_cache.popitem(last=False)
    return cols


def sent_counts(db_path: Path, ids: list) -> dict:
    """{chat id: messages the user sent}, over each chat's compression lineage. Read-only, cached by (db, wal) stamp."""
    import sqlite3

    ids = [i for i in ids if isinstance(i, str) and i][:500]
    if not ids:
        return {}
    stamp = _db_wal_stamp(db_path)
    if stamp is None:
        return {}
    ck = (str(db_path), tuple(ids))
    with _sent_counts_lock:
        hit = _sent_counts_cache.get(ck)
        if hit is not None and hit[0] == stamp:
            _sent_counts_cache.move_to_end(ck)
            return dict(hit[1])
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5)
    try:
        marks = ",".join("?" * len(ids))
        kinds = ",".join("?" * len(_NOT_TYPED_KINDS))
        prefixes = " ".join("AND m.content NOT LIKE ? || '%'" for _ in _NOT_TYPED_PREFIXES)
        rows = con.execute(
            f"""WITH RECURSIVE chain(root, sid) AS (
                  SELECT id, id FROM sessions WHERE id IN ({marks})
                  UNION SELECT chain.root, c.id FROM chain JOIN sessions p ON p.id = chain.sid
                    JOIN sessions c ON c.parent_session_id = p.id WHERE p.end_reason = 'compression')
                SELECT chain.root, COUNT(m.id) FROM chain JOIN messages m ON m.session_id = chain.sid
                WHERE m.role = 'user' AND COALESCE(m.display_kind, '') NOT IN ({kinds})
                  AND TRIM(COALESCE(m.content, '')) != '' {prefixes}
                GROUP BY chain.root""",
            (*ids, *_NOT_TYPED_KINDS, *_NOT_TYPED_PREFIXES),
        ).fetchall()
    except sqlite3.Error:
        return {}
    finally:
        con.close()
    out = {i: 0 for i in ids} | {r[0]: r[1] for r in rows}
    with _sent_counts_lock:
        _sent_counts_cache[ck] = (stamp, out)
        _sent_counts_cache.move_to_end(ck)
        while len(_sent_counts_cache) > _SENT_COUNTS_CACHE_MAX:
            _sent_counts_cache.popitem(last=False)
    return dict(out)


class SentCountsBody(BaseModel):
    ids: list[str]


@router.post("/sent-counts")
def post_sent_counts(body: SentCountsBody, profile: Optional[str] = None):
    """How many messages the user sent in each listed chat, for the drawer's "N msgs" (session.list's
    message_count also counts replies and tool calls)."""
    return {"counts": sent_counts(_home(profile) / "state.db", body.ids)}


USER_MARKS_MAX = 5000
_SCRUB_MAX_TEXT = 180
_IMAGE_PART_KINDS = frozenset({"image_url", "input_image", "image"})
_TEXT_PART_KINDS = frozenset({"text", "input_text", "output_text"})


def _scrub_preview(raw: str) -> str:
    """Whitespace-collapsed 180-char preview of a user row for the chat scrubber, matching web/src/scrub.ts."""
    import json
    import re

    text = raw
    has_image_part = False
    stripped = raw.lstrip()
    if stripped.startswith("["):
        try:
            parts = json.loads(raw)
        except Exception:
            parts = None
        if isinstance(parts, list):
            chunks = []
            for part in parts:
                if isinstance(part, str):
                    chunks.append(part)
                elif isinstance(part, dict):
                    kind = part.get("type") if isinstance(part.get("type"), str) else ""
                    if isinstance(part.get("text"), str):
                        chunks.append(part["text"])
                    elif kind in _TEXT_PART_KINDS and isinstance(part.get("content"), str):
                        chunks.append(part["content"])
                    elif kind in _IMAGE_PART_KINDS:
                        has_image_part = True
            text = " ".join(chunks)
    first_file = ""
    first_img = ""
    kept_lines = []
    for line in text.splitlines():
        m = re.match(r"^@(file|image):(.+)$", line)
        if m:
            kind, path = m.group(1), m.group(2).strip()
            name = re.split(r"[\\/]", path)[-1] or path
            if kind == "file" and not first_file:
                first_file = name
            elif kind == "image" and not first_img:
                first_img = name
        else:
            kept_lines.append(line)
    collapsed = " ".join("\n".join(kept_lines).split())
    if not collapsed:
        collapsed = first_file or first_img or ("Photo" if has_image_part else "")
    if len(collapsed) > _SCRUB_MAX_TEXT:
        collapsed = collapsed[: _SCRUB_MAX_TEXT - 1].rstrip() + "…"
    return collapsed


def _lineage_segments(con, session: str, scols=None) -> list:
    """Every segment of a chat's compression lineage, oldest first (walking both backward and forward)."""
    if scols is None:
        scols = {r[1] for r in con.execute("PRAGMA table_info(sessions)").fetchall()}
    has_cfg = "model_config" in scols
    ancestors = [session]
    if "parent_session_id" in scols and "end_reason" in scols:
        for _ in range(16):
            if has_cfg:
                row = con.execute(
                    "SELECT p.id, c.model_config FROM sessions c JOIN sessions p ON p.id = c.parent_session_id "
                    "WHERE c.id = ? AND p.end_reason = 'compression' "
                    "AND length(CAST(p.id AS BLOB)) <= ? "
                    "AND COALESCE(length(CAST(c.model_config AS BLOB)), 0) <= ?",
                    (ancestors[-1], NESTED_ID_MAX, NESTED_CONFIG_MAX),
                ).fetchone()
                if not row or not _is_text(row[0]) or len(row[0]) > NESTED_ID_MAX or not _is_continuation(row[1]) or row[0] in ancestors:
                    break
                ancestors.append(row[0])
            else:
                row = con.execute(
                    "SELECT p.id FROM sessions c JOIN sessions p ON p.id = c.parent_session_id "
                    "WHERE c.id = ? AND p.end_reason = 'compression' "
                    "AND length(CAST(p.id AS BLOB)) <= ?",
                    (ancestors[-1], NESTED_ID_MAX),
                ).fetchone()
                if not row or not _is_text(row[0]) or len(row[0]) > NESTED_ID_MAX or row[0] in ancestors:
                    break
                ancestors.append(row[0])
    ordered = list(reversed(ancestors))
    seen = set(ordered)
    if "parent_session_id" in scols and "end_reason" in scols:
        for _ in range(16):
            if has_cfg:
                rows = con.execute(
                    "SELECT c.id, c.model_config FROM sessions p JOIN sessions c ON c.parent_session_id = p.id "
                    "WHERE p.id = ? AND p.end_reason = 'compression' "
                    "AND length(CAST(c.id AS BLOB)) <= ? "
                    "AND COALESCE(length(CAST(c.model_config AS BLOB)), 0) <= ?",
                    (ordered[-1], NESTED_ID_MAX, NESTED_CONFIG_MAX),
                ).fetchall()
                nxt = next(
                    (r[0] for r in rows if _is_text(r[0]) and len(r[0]) <= NESTED_ID_MAX and r[0] not in seen and _is_continuation(r[1])),
                    None,
                )
            else:
                rows = con.execute(
                    "SELECT c.id FROM sessions p JOIN sessions c ON c.parent_session_id = p.id "
                    "WHERE p.id = ? AND p.end_reason = 'compression' "
                    "AND length(CAST(c.id AS BLOB)) <= ?",
                    (ordered[-1], NESTED_ID_MAX),
                ).fetchall()
                nxt = next((r[0] for r in rows if _is_text(r[0]) and len(r[0]) <= NESTED_ID_MAX and r[0] not in seen), None)
            if not nxt:
                break
            seen.add(nxt)
            ordered.append(nxt)
    return ordered


def user_marks(db_path: Path, session: str) -> dict:
    """All user messages across a chat's compression lineage ({marks: [{row_id, text, from_end}], total_rows})."""
    import sqlite3
    from urllib.parse import quote

    if not (_is_text(session) and session and len(session) <= NESTED_ID_MAX):
        return {"marks": [], "total_rows": 0}
    stamp = _db_wal_stamp(db_path)
    if stamp is None:
        return {"marks": [], "total_rows": 0}
    db_key = str(db_path)
    ck = (db_key, session)
    with _user_marks_lock:
        hit = _user_marks_cache.get(ck)
        if hit is not None and hit[0] == stamp:
            _user_marks_cache.move_to_end(ck)
            res = hit[1]
            return {"marks": [dict(m) for m in res["marks"]], "total_rows": res["total_rows"]}
    db_ino = stamp[0][0]
    con = None
    try:
        con = sqlite3.connect(f"file:{quote(db_key, safe='/')}?mode=ro", uri=True, timeout=5)
        scols = _table_cols(con, db_key, db_ino, "sessions")
        segments = _lineage_segments(con, session, scols=scols)
        mcols = _table_cols(con, db_key, db_ino, "messages")
        dk_expr = "COALESCE(m.display_kind, '')" if "display_kind" in mcols else "''"
        dc_expr = "substr(m.display_content, 1, 2000)" if "display_content" in mcols else "NULL"
        seg_vals = ",".join("(?, ?)" for _ in segments)
        seg_params = []
        for ord_i, sid in enumerate(segments):
            seg_params.extend([sid, ord_i])
        kinds = ",".join("?" * len(_NOT_TYPED_KINDS))
        rows = con.execute(
            f"WITH segs(sid, ord) AS (VALUES {seg_vals}), "
            "numbered AS ("
            f"  SELECT m.id AS row_id, m.role AS role, {dk_expr} AS display_kind, "
            "    ROW_NUMBER() OVER (ORDER BY segs.ord, m.id) AS pos, "
            "    COUNT(*) OVER () AS total_rows "
            "  FROM segs JOIN messages m ON m.session_id = segs.sid"
            ") "
            f"SELECT n.row_id, n.pos, n.total_rows, n.role, substr(m.content, 1, 2000), {dc_expr}, n.display_kind "
            "FROM numbered n JOIN messages m ON m.id = n.row_id "
            f"WHERE (n.role = 'user' AND n.display_kind NOT IN ({kinds})) OR n.pos = n.total_rows "
            "ORDER BY n.pos ASC",
            (*seg_params, *_NOT_TYPED_KINDS),
        ).fetchall()
    except sqlite3.Error:
        return {"marks": [], "total_rows": 0}
    finally:
        if con is not None:
            con.close()
    total_rows = int(rows[0][2]) if rows and rows[0][2] else 0
    marks = []
    for row_id, pos, _tr, role, content, display_content, dk in rows:
        if role != "user" or dk in _NOT_TYPED_KINDS_SET:
            continue
        raw = display_content if isinstance(display_content, str) else (content if isinstance(content, str) else "")
        if raw.lstrip().startswith(_NOT_TYPED_PREFIXES):
            continue
        text = _scrub_preview(raw)
        if not text:
            continue
        marks.append({"row_id": int(row_id), "text": text, "from_end": int(total_rows - pos + 1)})
    if len(marks) > USER_MARKS_MAX:
        marks = marks[-USER_MARKS_MAX:]
    res = {"marks": marks, "total_rows": total_rows}
    with _user_marks_lock:
        _user_marks_cache[ck] = (stamp, res)
        _user_marks_cache.move_to_end(ck)
        while len(_user_marks_cache) > _USER_MARKS_CACHE_MAX:
            _user_marks_cache.popitem(last=False)
    return {"marks": [dict(m) for m in marks], "total_rows": total_rows}


@router.get("/user-marks")
def get_user_marks(session: str, profile: Optional[str] = None):
    """All user messages across a chat's compression lineage (row_id, preview text, reverse row offset) for the
    full-chat scrubber so the rail covers unloaded earlier turns without loading the whole transcript."""
    return user_marks(_home(profile) / "state.db", session)


_MALLOC_TRIM_INIT = False
_MALLOC_TRIM_FN = None
_MALLOC_TRIM_LOCK = threading.Lock()


def _reclaim_memory_now() -> bool:
    """Run gc.collect() and best-effort glibc malloc_trim(0) on Linux (safely no-op on macOS/musl)."""
    global _MALLOC_TRIM_INIT, _MALLOC_TRIM_FN
    try:
        gc.collect()
    except Exception:
        pass
    if not _MALLOC_TRIM_INIT:
        with _MALLOC_TRIM_LOCK:
            if not _MALLOC_TRIM_INIT:
                _MALLOC_TRIM_INIT = True
                if sys.platform.startswith("linux"):
                    try:
                        import ctypes

                        libc = ctypes.CDLL("libc.so.6")
                        fn = getattr(libc, "malloc_trim", None)
                        if fn is not None:
                            fn.argtypes = [ctypes.c_size_t]
                            fn.restype = ctypes.c_int
                            _MALLOC_TRIM_FN = fn
                    except Exception:
                        _MALLOC_TRIM_FN = None
    if _MALLOC_TRIM_FN is not None:
        try:
            return bool(_MALLOC_TRIM_FN(0))
        except Exception:
            return False
    return False


def _run_boot_sync() -> None:
    """Offload boot-time profile linking, provider sync, and default skill seeding off module import."""
    try:
        try:
            link_profiles()
        except Exception:
            pass
        _root_boot, _ = _root_and_own_profile()
        if _root_boot is not None:
            try:
                sp = _shared_providers_mod()
                sp.sync_all(_root_boot)
                if hasattr(sp, "invalidate_sync_cache"):
                    sp.invalidate_sync_cache(_root_boot)
            except Exception:
                pass
        try:
            _default_skills_mod().seed_all_if_on_phone(_root_boot)
        except Exception:
            pass
    except Exception:
        pass
    finally:
        try:
            _reclaim_memory_now()
        except Exception:
            pass


_boot_sync_thread = threading.Thread(target=_run_boot_sync, daemon=True, name="hermes-mobile-boot-sync")
_boot_sync_thread.start()


# ── Google Workspace (Settings → Connectors): Hermes's google-workspace skill script, run for the ?profile= home
# (google_workspace.py). Plain defs: the script blocks, so FastAPI runs them on its thread pool. ──

def _google_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_google_workspace")
    if mod is None:
        spec = importlib.util.spec_from_file_location("hm_google_workspace", Path(__file__).resolve().parent.parent / "google_workspace.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hm_google_workspace"] = mod
        spec.loader.exec_module(mod)
    return mod


def _google(profile: Optional[str], fn):
    m = _google_mod()
    home = _home(profile)
    try:
        warning = fn(m, home)
    except m.GoogleError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {**m.status(home), **({"warning": warning} if warning else {})}


class GoogleClient(BaseModel):
    text: str


class GoogleFinish(BaseModel):
    url: str


@router.get("/google")
def google_get(profile: Optional[str] = None):
    return _google(profile, lambda m, home: None)


@router.put("/google/client")
def google_client(body: GoogleClient, profile: Optional[str] = None):
    return _google(profile, lambda m, home: m.save_client_secret(home, body.text))


@router.post("/google/start")
def google_start(profile: Optional[str] = None):
    m = _google_mod()
    try:
        return {"url": m.start(_home(profile))}
    except m.GoogleError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/google/finish")
def google_finish(body: GoogleFinish, profile: Optional[str] = None):
    return _google(profile, lambda m, home: m.finish(home, body.url))


@router.post("/google/install")
def google_install(profile: Optional[str] = None):
    return _google(profile, lambda m, home: m.install_deps(home))


@router.delete("/google")
def google_delete(profile: Optional[str] = None):
    return _google(profile, lambda m, home: m.revoke(home))


# ── Provider quota and account usage (provider_usage.py): on-demand, fail-open, TTL-cached.
# Plain def: upstream usage HTTP calls block, so FastAPI runs it on its thread pool. ──


_provider_usage_lock = threading.Lock()


def _provider_usage_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_provider_usage")
    if mod is not None:
        return mod
    with _provider_usage_lock:
        mod = sys.modules.get("hm_provider_usage")
        if mod is None:
            spec = importlib.util.spec_from_file_location("hm_provider_usage", Path(__file__).resolve().parent.parent / "provider_usage.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            sys.modules["hm_provider_usage"] = mod
    return mod


@router.get("/provider-usage")
def get_provider_usage(profile: Optional[str] = None, provider: Optional[str] = None, refresh: bool = False):
    """Normalized quota windows and account usage for the profile's providers."""
    home = _home(profile)
    return _provider_usage_mod().fetch_provider_usage(home=home, profile=profile, provider=provider, refresh=refresh)


# ── Mirrored non-secret app UI settings (app_settings.py): survive APK reinstall ──

_app_settings_lock = threading.Lock()


def _app_settings_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_app_settings")
    if mod is not None:
        return mod
    with _app_settings_lock:
        mod = sys.modules.get("hm_app_settings")
        if mod is None:
            spec = importlib.util.spec_from_file_location("hm_app_settings", Path(__file__).resolve().parent.parent / "app_settings.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            sys.modules["hm_app_settings"] = mod
    return mod


class AppSettingsBody(BaseModel):
    at: int = 0
    settings: dict = {}


@router.get("/app-settings")
def get_app_settings():
    """Return mirrored non-secret app UI settings (global across profiles, fail-open)."""
    try:
        return _app_settings_mod().read_settings()
    except Exception:
        return {"at": 0, "settings": {}}


@router.put("/app-settings")
def put_app_settings(body: AppSettingsBody):
    """Store mirrored non-secret app UI settings (last-write-wins by `at`, allowlisted keys only)."""
    m = _app_settings_mod()
    try:
        return m.write_settings(body.at, body.settings)
    except m.AppSettingsError as e:
        raise HTTPException(400, str(e))


# ── Backup export, inspection, and import (backup.py): plain defs run blocking tar/IO off the event loop ──

_backup_lock = threading.Lock()


def _backup_mod():
    import importlib.util
    import sys

    mod = sys.modules.get("hm_backup")
    if mod is not None:
        return mod
    with _backup_lock:
        mod = sys.modules.get("hm_backup")
        if mod is None:
            spec = importlib.util.spec_from_file_location("hm_backup", Path(__file__).resolve().parent.parent / "backup.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            sys.modules["hm_backup"] = mod
    return mod


def _parse_multipart_file_fallback(raw: bytes, content_type: str) -> bytes:
    """Extract the `file` part from a multipart/form-data body using stdlib only."""
    from email.parser import BytesParser
    from email.policy import default

    header = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
    msg = BytesParser(policy=default).parsebytes(header + raw)
    if not msg.is_multipart():
        raise HTTPException(400, "invalid multipart upload")
    for part in msg.iter_parts():
        if part.get_param("name", header="content-disposition") == "file":
            payload = part.get_payload(decode=True)
            if payload is not None:
                return payload
    raise HTTPException(400, "missing file upload")


async def _read_backup_upload_async(request: Request, max_bytes: int) -> bytes:
    import base64

    ctype = (request.headers.get("content-type") or "").strip()
    ctype_low = ctype.lower()
    is_json = ctype_low.startswith("application/json")
    is_multipart = ctype_low.startswith("multipart/form-data")
    # JSON base64 or multipart adds framing overhead; check both raw and decoded limits.
    wire_limit = ((max_bytes * 4) // 3 + 4096) if is_json else (max_bytes + 65536 if is_multipart else max_bytes)

    cl = request.headers.get("content-length")
    if cl is not None:
        try:
            if int(cl) > wire_limit:
                raise HTTPException(413, "backup archive exceeds 50 MiB limit")
        except ValueError:
            pass

    if is_multipart:
        try:
            form = await request.form()
        except RuntimeError:
            # python-multipart not installed: fall back to bounded raw stream + stdlib MIME parser.
            chunks: list[bytes] = []
            total = 0
            async for chunk in request.stream():
                total += len(chunk)
                if total > wire_limit:
                    raise HTTPException(413, "backup archive exceeds 50 MiB limit")
                chunks.append(chunk)
            data = _parse_multipart_file_fallback(b"".join(chunks), ctype)
            if len(data) > max_bytes:
                raise HTTPException(413, "backup archive exceeds 50 MiB limit")
            return data
        try:
            upload = form.get("file")
            if upload is None or not hasattr(upload, "read"):
                raise HTTPException(400, "missing file upload")
            chunks = []
            total = 0
            while True:
                chunk = await upload.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(413, "backup archive exceeds 50 MiB limit")
                chunks.append(chunk)
            return b"".join(chunks)
        finally:
            await form.close()

    chunks = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > wire_limit:
            raise HTTPException(413, "backup archive exceeds 50 MiB limit")
        chunks.append(chunk)
    raw = b"".join(chunks)

    if is_json:
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception:
            raise HTTPException(400, "invalid JSON backup payload")
        if not isinstance(parsed, dict) or not isinstance(parsed.get("data_base64"), str):
            raise HTTPException(400, "missing data_base64 field")
        b64 = parsed["data_base64"]
        if len(b64) > ((max_bytes * 4) // 3 + 16):
            raise HTTPException(413, "backup archive exceeds 50 MiB limit")
        try:
            decoded = base64.b64decode(b64, validate=True)
        except Exception:
            raise HTTPException(400, "invalid base64 backup payload")
        if len(decoded) > max_bytes:
            raise HTTPException(413, "backup archive exceeds 50 MiB limit")
        return decoded

    return raw


def _read_backup_upload(request: Request, max_bytes: int) -> bytes:
    import anyio

    return anyio.from_thread.run(_read_backup_upload_async, request, max_bytes)


def _post_backup_import(root: Path) -> None:
    try:
        link_profiles(root)
    except Exception:
        pass
    try:
        sp = _shared_providers_mod()
        sp.sync_all(root)
        if hasattr(sp, "invalidate_sync_cache"):
            sp.invalidate_sync_cache(root)
    except Exception:
        pass


class BackupExportBody(BaseModel):
    include_keys: bool = False
    settings: Optional[dict] = None
    encoding: Optional[str] = None


@router.post("/backup/export")
def post_backup_export(body: Optional[BackupExportBody] = None):
    """Export ~/.hermes (excluding bulk/cache/code dirs, and keys by default) plus sanitized app settings."""
    import base64
    from fastapi.responses import Response

    req = body or BackupExportBody()
    m = _backup_mod()
    try:
        data, filename = m.export_backup(_home(None), include_keys=req.include_keys, settings=req.settings)
    except m.BackupError as e:
        raise HTTPException(e.status_code, str(e))
    if req.encoding == "base64":
        return {
            "filename": filename,
            "content_type": "application/gzip",
            "data_base64": base64.b64encode(data).decode("ascii"),
            "size_bytes": len(data),
        }
    return Response(
        content=data,
        media_type="application/gzip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/backup/inspect")
def post_backup_inspect(request: Request):
    """Validate and preview a .tar.gz backup archive without modifying disk."""
    m = _backup_mod()
    raw = _read_backup_upload(request, m.MAX_UPLOAD_BYTES)
    try:
        return m.inspect_backup(raw)
    except m.BackupError as e:
        raise HTTPException(e.status_code, str(e))


@router.post("/backup/import")
def post_backup_import(request: Request, restore_keys: bool = False):
    """Validate and atomically restore a .tar.gz backup into ~/.hermes (keys off by default)."""
    m = _backup_mod()
    raw = _read_backup_upload(request, m.MAX_UPLOAD_BYTES)
    try:
        return m.import_backup(
            _home(None),
            raw,
            restore_keys=bool(restore_keys),
            on_post_import=_post_backup_import,
        )
    except m.BackupError as e:
        raise HTTPException(e.status_code, str(e))
