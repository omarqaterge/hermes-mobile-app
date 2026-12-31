#!/usr/bin/env python3
"""Development server: serves dist/index.html on 127.0.0.1:5180, injects the Hermes
dashboard session token (read from http://127.0.0.1:9119, e.g. the phone via
`adb forward tcp:9119 tcp:9119`) into sessionStorage, and exposes a dev
`window.HermesAndroid` bridge shim (default on; set `HM_DEV_SHELL=0` for plain-browser
mode) so every Android-only UI control (mic dictation, Live mode, Voice/STT, Notifications,
Phone data, etc.) renders identically in desktop browsers. The token never appears in a URL.
Loopback only."""
import http.server
import json
import os
import re
import signal
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

DIST = Path(__file__).resolve().parent / "dist" / "index.html"
# HM_HERMES_URL / HM_DEV_PORT: another mock or page port (tools/web-e2e/run.sh sets them when 9119/5180 are taken).
HERMES = os.environ.get("HM_HERMES_URL", "http://127.0.0.1:9119")
PORT = int(os.environ.get("HM_DEV_PORT", "5180"))
# HM_DEV_SHELL: inject a dev Android shell bridge so every native-gated UI element renders in the browser.
# Default on for manual development; tools/web-e2e/run.sh sets HM_DEV_SHELL=0 for automated tests.
DEV_SHELL = os.environ.get("HM_DEV_SHELL", "1").strip().lower() not in ("0", "false", "no", "off")


def _js(value) -> str:
    return json.dumps(value).replace("</", r"<\/")


def dev_inject_script(token: str, hermes: str, *, shell: bool = True) -> str:
    parts = [
        f"sessionStorage.setItem('hm.devToken',{_js(token)});sessionStorage.setItem('hm.devBase',{_js(hermes)});"
    ]
    if shell:
        parts.append("""(function(){if(window.HermesAndroid)return;
var tok=""" + _js(token) + """,base=""" + _js(hermes) + """,key='dev',taken=false;
var notify={finishes:true,needsMe:true,allowed:true,canAsk:false};
var lockOn=false,diagOn=false;
var pd={ready:true,master:false,kinds:{},switches:{},removed:{},perms:{},secure:true};
var stt={chosen:'',language:'en',models:[
  {id:'moonshine-v2-tiny-en',name:'Moonshine v2 Tiny (English)',kind:'moonshine',size:26000000,live:false,punctuation:true,recommended:true,custom:false,state:'none'},
  {id:'cohere-transcribe-2.0',name:'Cohere Transcribe 2.0 (14 languages)',kind:'cohere-transcribe',size:210000000,live:false,punctuation:true,custom:false,state:'none'}
]};
var voices={engines:[{name:'com.google.android.tts',label:'Speech Recognition & Synthesis from Google'}],engine:'com.google.android.tts',voices:[{name:'en-us-x-sfg-local',locale:'en-US',label:'English (United States)',quality:400,online:false}]};
var noop=function(){};
var watchId=null;
var emitVoice=function(kind,val){setTimeout(function(){window.__hmVoice&&window.__hmVoice(kind,val);},0);};
window.HermesAndroid={
  handshake:function(){if(taken)return '';taken=true;return key;},
  getBaseUrl:function(){return base;},
  getToken:function(){return tok;},
  getTokenAsync:function(_k,id){
    fetch('/__token',{cache:'no-store'}).then(function(r){return r.ok?r.json():{token:tok};}).then(function(j){var t=(j&&typeof j.token==='string')?j.token:tok;if(t)tok=t;window.__hmToken&&window.__hmToken(id,t);},function(){window.__hmToken&&window.__hmToken(id,tok);});
  },
  httpAsync:function(_k,id,m,p,b){
    fetch('/__api'+p,{method:m,headers:b!=null?{'Content-Type':'application/json'}:undefined,body:b!=null?b:undefined}).then(function(r){return r.text().then(function(t){window.__hmHttp&&window.__hmHttp(id,r.status,t);});},function(e){window.__hmHttp&&window.__hmHttp(id,0,String(e));});
  },
  mediaBase:function(){return '';},
  startHermes:noop,
  watchHermes:function(){
    if(watchId)return;
    var tries=0;
    var poll=function(){
      if(++tries>120){watchId=null;return;}
      fetch('/__token',{cache:'no-store'}).then(function(r){return r.ok?r.json():null;}).then(function(j){
        if(j&&j.token){tok=j.token;watchId=null;window.__hmHermesReady&&window.__hmHermesReady();}
        else{watchId=setTimeout(poll,1500);}
      },function(){watchId=setTimeout(poll,1500);});
    };
    watchId=setTimeout(poll,1500);
  },
  isInForeground:function(){return !document.hidden;},
  appVersion:function(){return 'web-dev';},
  isSystemDark:function(){return !!(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);},
  setBackground:noop,haptic:noop,setEdgeGrab:noop,notify:noop,cancelNotification:noop,setLastChat:noop,chatSeen:noop,setUnseen:noop,
  openExternal:function(_k,u){window.open(u,'_blank','noopener');},
  copyText:function(_k,t){navigator.clipboard&&navigator.clipboard.writeText&&navigator.clipboard.writeText(t).catch(noop);},
  copyRich:function(_k,t,h){
    if(navigator.clipboard&&navigator.clipboard.write&&typeof ClipboardItem!=='undefined'){
      navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([h],{type:'text/html'}),'text/plain':new Blob([t],{type:'text/plain'})})]).catch(function(){navigator.clipboard.writeText&&navigator.clipboard.writeText(t).catch(noop);});
    }else if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).catch(noop);}
  },
  shareText:function(_k,title,text){if(navigator.share){navigator.share({title:title,text:text}).catch(noop);}else if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).catch(noop);}},
  openFile:function(){return false;},
  sharedItem:function(){return '';},
  saveImage:function(_k,id){setTimeout(function(){window.__hmImage&&window.__hmImage(id,false);},0);},
  shareImage:function(_k,id){setTimeout(function(){window.__hmImage&&window.__hmImage(id,false);},0);},
  saveBackup:function(_k,id){setTimeout(function(){window.__hmBackup&&window.__hmBackup(id,JSON.stringify({ok:false,error:'Backup saving requires the Android app'}));},0);},
  saveDownload:function(_k,id,filename,mime,text){
    try{
      var name=String(filename||'hermux-chat.md');
      var blob=new Blob([String(text||'')],{type:(mime||'text/markdown')+';charset=utf-8'});
      var u=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=u;a.download=name;a.style.display='none';document.body.appendChild(a);a.click();a.remove();
      setTimeout(function(){URL.revokeObjectURL(u);},1000);
      setTimeout(function(){window.__hmDownload&&window.__hmDownload(id,JSON.stringify({ok:true,filename:name,location:'Downloads/'+name,sizeBytes:blob.size}));},0);
    }catch(e){
      setTimeout(function(){window.__hmDownload&&window.__hmDownload(id,JSON.stringify({ok:false,error:String(e)}));},0);
    }
  },
  speak:function(){setTimeout(function(){window.__hmVoice&&window.__hmVoice('tts-done','');},400);},
  stopSpeaking:noop,ttsControl:noop,setReadAloud:noop,openTtsEngineApp:noop,
  listVoices:function(){emitVoice('voices',JSON.stringify(voices));},
  startListening:function(){emitVoice('ready','');},
  startListeningOver:function(){emitVoice('ready','');},
  stopListening:function(){emitVoice('end','');},
  cancelListening:function(){emitVoice('end','');},
  listSttModels:function(){return JSON.stringify(stt);},
  setSttModel:function(_k,id){stt.chosen=id||'';emitVoice('stt-models',JSON.stringify(stt));},
  setSttLanguage:function(_k,lang){stt.language=lang||'en';emitVoice('stt-models',JSON.stringify(stt));},
  downloadSttModel:noop,cancelSttDownload:noop,deleteSttModel:noop,testSttModel:noop,addSttModelUrl:noop,pickSttModelFiles:noop,
  isAssistant:function(){return false;},
  openAssistantSettings:noop,setLockAssist:noop,requestUnlock:noop,leaveLockScreen:noop,
  notifyChoices:function(){return JSON.stringify(notify);},
  setNotifyChoice:function(_k,which,val){notify[which]=val==='true';return true;},
  approvalLockState:function(){return JSON.stringify({on:lockOn,secure:true});},
  setApprovalLock:function(_k,on){lockOn=!!on;},
  confirmApproval:function(_k,id){setTimeout(function(){window.hermesApprovalConfirm&&window.hermesApprovalConfirm(id,'ok');},0);},
  confirmIdentity:function(_k,id){setTimeout(function(){window.hermesApprovalConfirm&&window.hermesApprovalConfirm(id,'ok');},0);},
  forgetApproval:noop,
  phoneTextScale:function(){return 1;},
  phoneDataState:function(){return JSON.stringify(pd);},
  phoneDataSet:function(_k,id,kind,on){
    var v=!!on;pd.switches[kind]=v;
    if(kind==='master'){pd.master=v;}else{pd.perms[kind]=v;pd.kinds[kind]=v;}
    setTimeout(function(){window.hermesPhoneData&&window.hermesPhoneData(id,'ok');},0);
  },
  phoneDataOpenSettings:noop,phoneDataFullAccess:noop,remoteBlock:noop,remoteAllowOnce:noop,
  phoneDataGrant:function(){return true;},
  phoneDataTainted:function(){return false;},
  phoneDataAnyRead:function(){return false;},
  phoneDataOverflowed:function(){return false;},
  phoneDataLost:function(){return false;},
  phoneDataForget:function(_k,id){setTimeout(function(){window.hermesPhoneData&&window.hermesPhoneData(id,'ok');},0);},
  phoneDataAllowMore:function(_k,id){setTimeout(function(){window.hermesPhoneData&&window.hermesPhoneData(id,'ok');},0);},
  setupState:function(){return JSON.stringify({termux:true,runCommand:true,notifications:true,batteryApp:true,batteryTermux:true,termuxApi:true,termuxBoot:true,shizuku:true,shizukuRunning:true,startError:''});},
  setupFix:noop,installHelperApp:noop,probeTermux:noop,probeTermuxNow:noop,installUpdate:noop,
  setupCommand:function(){return true;},
  setupProgress:function(){return '';},
  signInTermux:function(){return false;},
  diagEnabled:function(){return diagOn;},
  setDiagEnabled:function(_k,on){diagOn=!!on;},
  diagLog:function(){return JSON.stringify({enabled:diagOn,phone:'web-dev',lines:[]});},
  diagEvent:noop,diagClear:noop,
  remoteDebuggingState:function(){return JSON.stringify({available:true,on:false,minutesLeft:0});},
  openRemoteDebugging:noop,turnOffRemoteDebugging:noop,
  pluginState:function(){return JSON.stringify({state:'current',detail:'',installed:'dev',apk:'dev',running:'',tries:0,maxTries:3});},
  pluginUpdate:function(){return 'ok';},
  pluginUpdateConfirmed:function(){return 'ok';},
  uninstallState:function(){return JSON.stringify({started:false,running:false,removed:false,result:null});},
  uninstallStart:function(){return 'ok';},
  uninstallApp:function(){return true;},
  bgState:function(){return '';},
  bgFrameAsync:noop,bgAction:function(){return 'ok';}
};})();""")
    return "<script>" + "".join(parts) + "</script>"


sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
from devtoken import dashboard_token  # noqa: E402


_token_lock = threading.Lock()
_token_cache = ""


def _fetch_hermes_token() -> str:
    try:
        return dashboard_token(HERMES, plain=True, timeout=5)
    except (Exception, SystemExit):
        return ""


def hermes_token(*, refresh: bool = False, stale: str = "") -> str:
    """With the phone's key (HM_EVENT_KEY, or on the phone its key file): a verified dashboard's token only (the key is
    never sent). Without one, the page's token as served (tools/web-e2e's mock, a throwaway Hermes).
    Cached in-process; pass refresh=True to fetch fresh (or stale=<tok> to refresh only if unchanged)."""
    global _token_cache
    if not refresh:
        with _token_lock:
            if _token_cache:
                return _token_cache
    with _token_lock:
        if not refresh and _token_cache:
            return _token_cache
        if refresh and stale and _token_cache and _token_cache != stale:
            return _token_cache
        tok = _fetch_hermes_token()
        _token_cache = tok
        return tok


class Handler(http.server.BaseHTTPRequestHandler):
    def _send_upstream(self, url: str, body, token: str):
        req = urllib.request.Request(url, data=body, method=self.command,
                                     headers={"X-Hermes-Session-Token": token,
                                              "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
        except Exception as e:  # unreachable
            return 502, json.dumps({"detail": str(e)}).encode()

    def _proxy(self):
        """/__api/<path> → Hermes dashboard with the session token (the bridge's httpAsync job)."""
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        url = HERMES + self.path[len("/__api"):]
        token = hermes_token()
        status, data = self._send_upstream(url, body, token)
        if status in (401, 403):
            refreshed = hermes_token(refresh=True, stale=token)
            if refreshed:
                status, data = self._send_upstream(url, body, refreshed)
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self._proxy() if self.path.startswith("/__api/") else self.send_error(404)

    def do_PUT(self):
        self._proxy() if self.path.startswith("/__api/") else self.send_error(404)

    def do_PATCH(self):
        self._proxy() if self.path.startswith("/__api/") else self.send_error(404)

    def do_DELETE(self):
        self._proxy() if self.path.startswith("/__api/") else self.send_error(404)

    def do_GET(self):
        if self.path.startswith("/__api/"):
            self._proxy()
            return
        path = self.path.split("?")[0]
        if path == "/__token":  # fresh token per connect, like the Android bridge
            body = json.dumps({"token": hermes_token(refresh=True)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith("/lazy/"):
            name = path[len("/lazy/"):]
            if not re.fullmatch(r"[a-z0-9._-]+\.js", name) or ".." in name or "/" in name:
                self.send_error(404)
                return
            lazy_root = (DIST.parent / "lazy").resolve()
            target = (lazy_root / name).resolve()
            if target.parent != lazy_root or not target.is_file():
                self.send_error(404)
                return
            body = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/favicon.ico":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path not in ("/", "/index.html"):
            self.send_error(404)
            return
        token = hermes_token()
        inject = dev_inject_script(token, HERMES, shell=DEV_SHELL)
        body = DIST.read_text(encoding="utf-8").replace("<head>", "<head>" + inject, 1).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    # A plain `kill` (run.sh stopping it) ends it quietly, without bash's "Terminated" line.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    # Printed once the port is ours: tools/web-e2e/run.sh waits for this line.
    print(f"devserver on http://127.0.0.1:{PORT}", flush=True)
    server.serve_forever()
