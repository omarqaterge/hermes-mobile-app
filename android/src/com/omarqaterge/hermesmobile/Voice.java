package com.omarqaterge.hermesmobile;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Read-aloud (TextToSpeech) and dictation (SpeechRecognizer, or an on-device model through LocalStt) for the web UI. Results go back to the page
 * as window.__hmVoice(kind, text): tts-start | tts-seg | tts-paused | tts-resumed | tts-done | voices | ready | partial |
 * final | error | end | stt-fallback (the on-device model failed; the phone's recogniser took over).
 * All methods must be called on the main thread (TextToSpeech's progress callbacks arrive on a binder thread and are
 * posted to it). Read-aloud owns its playback state here, not in the page, so the media notification (TtsMedia) can
 * pause / resume / jump while the page is frozen in the background. Granularity is one ≤CHUNK utterance: pause and
 * resume restart the current chunk. Back / forward 5 s move the reading position by 5 seconds' worth of characters
 * (Android TTS cannot seek, so the text is split again from the new character and spoken from there).
 */
final class Voice {
    static final int REQ_MIC = 9;
    // Short utterances: onStart/onDone follow the audio, so the page times the player's position from them
    // (onRangeStart fires while the engine synthesizes, far ahead of what is heard). Also under the ~4000 char limit.
    private static final int CHUNK = 250;

    private final android.content.Context ctx;
    private final MainActivity a; // null when used by the background service (read-aloud only)
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private String ttsEngine = null; // package the current instance was created with (null = system default)
    private String pendingSpeech = null;
    // playback model of the current speak(): its chunks (text + {offset in the whole, length}) and the chunk heard now
    private final ArrayList<String> chunkText = new ArrayList<>();
    private final ArrayList<int[]> chunks = new ArrayList<>();
    private int cur = 0;
    private String full = ""; // the whole text of this reading; chunk offsets are positions in it
    // reading pace (chars/second), measured from the onStart times of consecutive chunks and smoothed like voice.ts does
    private double cps = 0;
    private int segIdx = -1; // chunk heard now and when it started (uptime ms); -1 = not known (just jumped / paused)
    private long segT0 = 0;
    private static final int JUMP_SECONDS = 5;
    private int base = 0; // characters of the page text before `full` (a reading restarted from the middle by the page)
    private boolean speaking = false; // between speak() and the end / stop
    private boolean paused = false;
    private String run = ""; // utterance id prefix of the current speakFrom(): callbacks of older runs are ignored
    // notification for this reading: chat title, chat to open, whether to show it at all (not for the voice test)
    private String title = "", session = null;
    private boolean notify = false;
    /** The instance that spoke last: the one the notification and media buttons control. Main thread only. */
    static Voice active;
    private Runnable afterReady = null;
    // last config from the page: engine package, voice name, speech rate, pitch
    private String cfgEngine = null, cfgVoice = null;
    private float cfgRate = 1f, cfgPitch = 1f;
    private SpeechRecognizer sr;
    private boolean listenAfterPermission = false;

    Voice(MainActivity a) {
        this.a = a;
        this.ctx = a;
    }

    /** Read-aloud only, for the background service (no page, no microphone). */
    Voice(android.content.Context ctx) {
        this.a = null;
        this.ctx = ctx;
    }

    private void js(String kind, String text) {
        if (a == null) return;
        final String code = "window.__hmVoice&&window.__hmVoice(" + JSONObject.quote(kind) + "," + JSONObject.quote(text == null ? "" : text) + ")";
        a.runOnUiThread(() -> a.web.evaluateJavascript(code, null));
    }

    // ── read aloud ──────────────────────────────────────────
    /** Applies the page's voice settings: {"engine":pkg|"","voice":name|"","rate":1.0,"pitch":1.0}. */
    private void applyConfig(String cfg) {
        try {
            JSONObject o = new JSONObject(cfg == null || cfg.isEmpty() ? "{}" : cfg);
            String eng = o.optString("engine", "");
            cfgEngine = eng.isEmpty() ? null : eng;
            cfgVoice = o.optString("voice", "");
            cfgRate = (float) Math.max(0.3, Math.min(3.0, o.optDouble("rate", 1.0)));
            cfgPitch = (float) Math.max(0.3, Math.min(2.5, o.optDouble("pitch", 1.0)));
            notify = o.optBoolean("notify", false);
            base = Math.max(0, o.optInt("base", 0));
            title = o.optString("title", "");
            String ses = o.optString("session", "");
            session = ses.isEmpty() ? null : ses;
        } catch (Exception ignored) {
        }
    }

    // The engine the page asked for (null = phone default) when `tts` was created; `ttsEngine` is the one in use, which
    // differs when the requested one failed to start and another installed engine took over.
    private String wantEngine = null;
    private final ArrayList<String> ttsTried = new ArrayList<>();

    /** (Re)creates TextToSpeech when needed, then runs `then` once it is ready. */
    private void withTts(Runnable then) {
        boolean sameEngine = tts != null && java.util.Objects.equals(wantEngine, cfgEngine);
        if (tts != null && ttsReady && sameEngine) {
            then.run();
            return;
        }
        afterReady = then;
        if (sameEngine) return; // still initialising
        if (tts != null) {
            tts.shutdown();
            tts = null;
            ttsReady = false;
        }
        wantEngine = cfgEngine;
        ttsTried.clear();
        createTts(cfgEngine);
    }

    private void createTts(String engine) {
        ttsEngine = engine;
        ttsTried.add(engine == null ? "" : engine);
        final TextToSpeech[] holder = new TextToSpeech[1];
        // Handled on the next main-loop turn: with no usable engine Android reports the failure from INSIDE the
        // constructor, before `tts` holds the new instance.
        TextToSpeech.OnInitListener init = status -> main.post(() -> onTtsInit(holder[0], status));
        tts = engine == null ? new TextToSpeech(ctx, init) : new TextToSpeech(ctx, init, engine);
        holder[0] = tts;
    }

    private void onTtsInit(TextToSpeech me, int status) {
        if (me == null || me != tts) return; // an instance we already replaced
        ttsReady = status == TextToSpeech.SUCCESS;
        if (!ttsReady) {
            // A missing/disabled default engine made every read-aloud fail: try the other installed engines first.
            me.shutdown();
            String next = nextTtsEngine();
            if (next != null) {
                createTts(next);
                return;
            }
            tts = null;
            afterReady = null;
            js("error", "tts-unavailable");
            finished();
            return;
        }
        me.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { main.post(() -> onChunkStart(id)); }
            @Override public void onDone(String id) { main.post(() -> { if (id.endsWith("-last") && ofRun(id) >= 0) finished(); }); }
            @Override public void onError(String id) { main.post(() -> { if (ofRun(id) >= 0) finished(); }); }
        });
        Runnable r = afterReady;
        afterReady = null;
        if (r != null) r.run();
    }

    /** An installed text-to-speech engine not tried yet in this attempt (Google's first), or null. */
    private String nextTtsEngine() {
        ArrayList<String> pkgs = new ArrayList<>();
        try {
            for (android.content.pm.ResolveInfo r : ctx.getPackageManager().queryIntentServices(
                    new Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0)) {
                if (r.serviceInfo != null && !pkgs.contains(r.serviceInfo.packageName)) pkgs.add(r.serviceInfo.packageName);
            }
        } catch (Exception ignored) { }
        pkgs.sort((x, y) -> (x.equals("com.google.android.tts") ? 0 : 1) - (y.equals("com.google.android.tts") ? 0 : 1));
        for (String p : pkgs) if (!ttsTried.contains(p)) return p;
        return null;
    }

    private void configureTts() {
        tts.setSpeechRate(cfgRate);
        tts.setPitch(cfgPitch);
        boolean set = false;
        if (cfgVoice != null && !cfgVoice.isEmpty()) {
            try {
                for (android.speech.tts.Voice v : tts.getVoices()) {
                    if (v.getName().equals(cfgVoice)) {
                        set = tts.setVoice(v) == TextToSpeech.SUCCESS;
                        break;
                    }
                }
            } catch (Exception ignored) {
            }
        }
        if (!set) tts.setLanguage(Locale.getDefault());
    }

    void speak(String text, String cfg) {
        if (text == null || text.trim().isEmpty()) return;
        if (text.length() > 40000) text = text.substring(0, 40000);
        // one reader at a time: the page and the background service each have an instance
        if (active != null && active != this && active.speaking) active.stopSpeaking();
        active = this;
        applyConfig(cfg);
        full = text;
        cps = 0;
        segIdx = -1;
        split(text, 0);
        speaking = true;
        paused = false;
        cur = 0;
        if (!notify) TtsMedia.hide(); // the voice test replaces a reading but shows no card
        else publish();
        withTts(() -> {
            configureTts();
            if (speaking && !paused) speakFrom(cur);
        });
    }

    /** Index of the chunk an utterance id of the CURRENT run stands for ("<run>-<i>" or "<run>-<i>-last"), else -1. */
    private int ofRun(String id) {
        if (id == null || run.isEmpty() || !id.startsWith(run + "-")) return -1;
        String rest = id.substring(run.length() + 1);
        if (rest.endsWith("-last")) rest = rest.substring(0, rest.length() - 5);
        try {
            int i = Integer.parseInt(rest);
            return i >= 0 && i < chunks.size() ? i : -1;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private void onChunkStart(String id) {
        int i = ofRun(id);
        if (i < 0 || paused) return;
        cur = i;
        int[] c = chunks.get(i);
        long now = android.os.SystemClock.uptimeMillis();
        if (segIdx >= 0 && i == segIdx + 1 && now - segT0 > 300) { // the previous chunk was heard whole
            double measured = chunks.get(segIdx)[1] * 1000.0 / (now - segT0);
            if (measured >= 2 && measured <= 120) cps = cps > 0 ? cps * 0.5 + measured * 0.5 : measured;
        }
        segIdx = i;
        segT0 = now;
        if (c[0] >= 0) js("tts-seg", c[0] + "," + c[1]);
        js("tts-pace", Double.toString(Math.round(pace() * 100) / 100.0));
        js("tts-start", id);
        publish(); // the pace may have been re-measured: re-anchor the system's progress bar
    }

    /** The reading ended by itself (last chunk heard) or failed. */
    private void finished() {
        if (!speaking) return;
        speaking = false;
        paused = false;
        run = "";
        js("tts-done", "");
        if (active == this) TtsMedia.hide();
    }

    private void publish() {
        if (notify && speaking && active == this) TtsMedia.show(ctx, title, session, !paused, positionMs(), durationMs());
    }

    // ── playback controls (page, notification, media buttons) ──
    /** Stop now but keep the place: the current chunk is read again on play(). */
    void pause() {
        if (!speaking || paused) return;
        paused = true;
        segIdx = -1;
        run = ""; // callbacks of what we just stopped don't count
        if (tts != null) tts.stop();
        js("tts-paused", Integer.toString(Math.max(0, chunks.get(cur)[0])));
        publish();
    }

    void play() {
        if (!speaking || !paused) return;
        paused = false;
        withTts(() -> {
            configureTts();
            if (speaking && !paused) speakFrom(cur);
        });
        js("tts-resumed", "");
        publish();
    }

    /** Chars per second: measured when known, else a typical pace scaled by the speech rate. */
    private double pace() {
        return cps > 0 ? cps : 14 * cfgRate;
    }

    /** Where in the whole text the reading is now: start of the chunk heard plus the progress estimated inside it. */
    private int position() {
        int[] c = chunks.get(cur);
        int at = Math.max(0, c[0]);
        if (paused || segIdx != cur) return at;
        double inside = (android.os.SystemClock.uptimeMillis() - segT0) / 1000.0 * pace();
        return at + (int) Math.max(0, Math.min(c[1] - 1, inside));
    }

    /** Position / length of the whole reading in ms at the current pace (time model: chars / pace). */
    private long positionMs() {
        if (chunks.isEmpty()) return 0;
        return Math.round((base + position()) / pace() * 1000);
    }

    private long durationMs() {
        return Math.round((base + full.length()) / pace() * 1000);
    }

    /** Moves the reading `dir` * 5 seconds (-1 back, +1 forward); paused: only the place moves (resume starts there). */
    void jump(int dir) {
        if (!speaking || chunks.isEmpty() || full.isEmpty()) return;
        moveTo(position() + dir * (int) Math.round(pace() * JUMP_SECONDS));
    }

    /** Seek bar of the system player: `ms` into the whole reading. */
    void seekMs(long ms) {
        if (!speaking || chunks.isEmpty() || full.isEmpty()) return;
        moveTo((int) Math.round(ms / 1000.0 * pace()) - base);
    }

    private void moveTo(int target) {
        int to = Math.max(0, Math.min(full.length() - 1, target));
        // start on a character that is read: the next one that isn't whitespace, else the last one that isn't
        int k = to;
        while (k < full.length() && Character.isWhitespace(full.charAt(k))) k++;
        if (k >= full.length()) {
            k = full.length() - 1;
            while (k > 0 && Character.isWhitespace(full.charAt(k))) k--;
        }
        to = k;
        split(full, to);
        if (chunks.isEmpty()) return;
        cur = 0;
        segIdx = -1;
        if (paused) js("tts-paused", Integer.toString(to));
        else {
            js("tts-pace", Double.toString(Math.round(pace() * 100) / 100.0));
            js("tts-seek", Integer.toString(to));
            if (tts != null && ttsReady) speakFrom(0);
        }
        publish();
    }

    private static final android.os.Handler MAIN = new android.os.Handler(android.os.Looper.getMainLooper());

    /** play | pause | toggle | rew | ff | seek:<ms> | stop for the instance reading now. Any thread (runs on the main one). */
    static void control(String cmd) {
        MAIN.post(() -> {
            Voice v = active;
            if (v != null && cmd != null && cmd.startsWith("seek:")) {
                try {
                    v.seekMs(Long.parseLong(cmd.substring(5)));
                } catch (NumberFormatException ignored) { }
                return;
            }
            if (v == null || cmd == null) {
                TtsMedia.hide(); // a card left over without a reader (e.g. the page that read it is gone)
                return;
            }
            switch (cmd) {
                case "play": v.play(); break;
                case "pause": v.pause(); break;
                case "toggle": if (v.paused) v.play(); else v.pause(); break;
                case "ff": v.jump(1); break;
                case "rew": v.jump(-1); break;
                case "stop": v.stopSpeaking(true); break;
                default: break;
            }
        });
    }

    /** Sends the installed engines and voices of `engine` to the page as JSON via 'voices'. */
    void listVoices(String cfg) {
        applyConfig(cfg);
        withTts(() -> {
            try {
                JSONObject out = new JSONObject();
                org.json.JSONArray engines = new org.json.JSONArray();
                for (TextToSpeech.EngineInfo e : tts.getEngines())
                    engines.put(new JSONObject().put("name", e.name).put("label", e.label));
                out.put("engines", engines);
                out.put("defaultEngine", tts.getDefaultEngine());
                out.put("engine", ttsEngine == null ? tts.getDefaultEngine() : ttsEngine);
                java.util.ArrayList<android.speech.tts.Voice> vs = new java.util.ArrayList<>();
                java.util.Set<android.speech.tts.Voice> all = tts.getVoices();
                if (all != null) vs.addAll(all);
                java.util.Collections.sort(vs, (x, y) -> {
                    int c = x.getLocale().getDisplayName().compareTo(y.getLocale().getDisplayName());
                    return c != 0 ? c : x.getName().compareTo(y.getName());
                });
                org.json.JSONArray arr = new org.json.JSONArray();
                for (android.speech.tts.Voice v : vs) {
                    if (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                    arr.put(new JSONObject()
                            .put("name", v.getName())
                            .put("locale", v.getLocale().toLanguageTag())
                            .put("label", v.getLocale().getDisplayName())
                            .put("quality", v.getQuality())
                            .put("online", v.isNetworkConnectionRequired()));
                }
                out.put("voices", arr);
                js("voices", out.toString());
            } catch (Exception e) {
                js("error", "voices-failed");
            }
        });
    }

    /** Splits the text from character `from0` on into ≤CHUNK utterances; each knows where it sits in the text (for tts-seg / tts-paused). */
    private void split(String text, int from0) {
        chunkText.clear();
        chunks.clear();
        String rest = text.substring(Math.max(0, Math.min(text.length(), from0))).trim();
        ArrayList<String> parts = new ArrayList<>();
        while (rest.length() > CHUNK) {
            int cut = Math.max(rest.lastIndexOf(". ", CHUNK), Math.max(rest.lastIndexOf("\n", CHUNK), rest.lastIndexOf(" ", CHUNK)));
            if (cut < CHUNK / 2) cut = CHUNK;
            parts.add(rest.substring(0, cut + 1).trim());
            rest = rest.substring(cut + 1).trim();
        }
        if (!rest.isEmpty()) parts.add(rest);
        int from = from0;
        for (String part : parts) {
            if (part.isEmpty()) continue;
            int at = text.indexOf(part, from);
            if (at >= 0) from = at + part.length();
            chunkText.add(part);
            chunks.add(new int[]{at, part.length()}); // at = -1: not found (never happens; no tts-seg then)
        }
    }

    /** Queues chunks k..end, replacing whatever is being read. */
    private void speakFrom(int k) {
        if (chunks.isEmpty()) {
            finished();
            return;
        }
        run = "hm" + System.nanoTime();
        for (int i = k; i < chunks.size(); i++) {
            String id = run + "-" + i + (i == chunks.size() - 1 ? "-last" : "");
            tts.speak(chunkText.get(i), i == k ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, id);
        }
    }

    boolean isSpeaking() {
        return speaking;
    }

    void stopSpeaking() {
        stopSpeaking(false);
    }

    /** byUser = the notification's Stop button / a media stop: tells the page to drop even a paused player ("stop"). */
    void stopSpeaking(boolean byUser) {
        pendingSpeech = null;
        speaking = false;
        paused = false;
        run = "";
        if (tts != null) tts.stop();
        js("tts-done", byUser ? "stop" : "");
        if (active == this) TtsMedia.hide();
    }

    private static final java.util.regex.Pattern P_OPENUI = java.util.regex.Pattern.compile("(?s)```openui(?:-lang)?.*?(?:```|$)");
    private static final java.util.regex.Pattern P_FENCE = java.util.regex.Pattern.compile("(?s)```.*?```");
    private static final java.util.regex.Pattern P_MEDIA = java.util.regex.Pattern.compile("(?m)^\\s*MEDIA:.*$");
    private static final java.util.regex.Pattern P_IMAGE = java.util.regex.Pattern.compile("!\\[[^\\]]*\\]\\([^)]*\\)");
    private static final java.util.regex.Pattern P_LINK = java.util.regex.Pattern.compile("\\[([^\\]]+)\\]\\([^)]*\\)");
    private static final java.util.regex.Pattern P_INLINE_CODE = java.util.regex.Pattern.compile("`([^`]+)`");
    private static final java.util.regex.Pattern P_HEADING = java.util.regex.Pattern.compile("(?m)^\\s{0,3}#{1,6}\\s+");
    private static final java.util.regex.Pattern P_BULLET = java.util.regex.Pattern.compile("(?m)^\\s*[-*+]\\s+");
    private static final java.util.regex.Pattern P_ORDERED = java.util.regex.Pattern.compile("(?m)^\\s*\\d+\\.\\s+");
    private static final java.util.regex.Pattern P_QUOTE = java.util.regex.Pattern.compile("(?m)^\\s*>\\s?");
    private static final java.util.regex.Pattern P_TABLE = java.util.regex.Pattern.compile("(?m)^\\s*\\|.*\\|\\s*$");
    private static final java.util.regex.Pattern P_HR = java.util.regex.Pattern.compile("(?m)^[-=*_]{3,}\\s*$");
    private static final java.util.regex.Pattern P_EMPH = java.util.regex.Pattern.compile("[*_~]{1,3}([^*_~\\n]+)[*_~]{1,3}");
    private static final java.util.regex.Pattern P_URL = java.util.regex.Pattern.compile("https?://\\S+");
    private static final java.util.regex.Pattern P_EMOJI = java.util.regex.Pattern.compile("[\\x{1F000}-\\x{1FFFF}\\x{2600}-\\x{27BF}\\x{FE0F}]");
    private static final java.util.regex.Pattern P_BLANK_LINES = java.util.regex.Pattern.compile("\\n{2,}");
    private static final java.util.regex.Pattern P_SPACES = java.util.regex.Pattern.compile("[ \\t]+");

    /** Markdown → text a voice can read (port of speakable() in voice.ts). */
    static String speakable(String md) {
        if (md == null) return "";
        String t = md;
        t = P_OPENUI.matcher(t).replaceAll(" (card shown in the app). ");
        t = t.replace("[card]", " (card shown in the app). "); // the plugin's strip_ui() marker in reply events
        t = P_FENCE.matcher(t).replaceAll(" (code omitted). ");
        t = P_MEDIA.matcher(t).replaceAll("");
        t = P_IMAGE.matcher(t).replaceAll("");
        t = P_LINK.matcher(t).replaceAll("$1");
        t = P_INLINE_CODE.matcher(t).replaceAll("$1");
        t = P_HEADING.matcher(t).replaceAll("");
        t = P_BULLET.matcher(t).replaceAll("");
        t = P_ORDERED.matcher(t).replaceAll("");
        t = P_QUOTE.matcher(t).replaceAll("");
        t = P_TABLE.matcher(t).replaceAll("");
        t = P_HR.matcher(t).replaceAll("");
        t = P_EMPH.matcher(t).replaceAll("$1");
        t = P_URL.matcher(t).replaceAll("link");
        t = P_EMOJI.matcher(t).replaceAll("");
        t = P_BLANK_LINES.matcher(t).replaceAll(".\n");
        t = P_SPACES.matcher(t).replaceAll(" ");
        return t.trim();
    }

    // ── dictation ───────────────────────────────────────────
    private boolean continuous = false; // keep listening (restart after each pause) until stopListening()
    private boolean listeningActive = false; // cleared on stop/cancel so a late LocalStt fallback cannot re-open the mic
    private int failures = 0; // consecutive real errors, to avoid a tight failure loop
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable restart = this::beginRecognition;
    private final Runnable forceEnd = () -> finishListening();
    private final Runnable fallbackRecognizer = () -> { if (listeningActive) startRecognizer(); };

    // Which recogniser to use: null = the phone's default (Settings → voice input). A missing or broken default made every
    // dictation fail at once ("stt-5" on older Android, "stt-10" on newer), even with a working recogniser installed, so
    // when the current one fails before it ever listened we try the others (Google's first) and remember the one that works.
    private android.content.ComponentName recognizer = null;
    private final ArrayList<android.content.ComponentName> tried = new ArrayList<>();
    private boolean triedDefault = false;
    private boolean recognizerWorked = false; // the current recogniser got as far as listening this session
    private static final String PREF_RECOGNIZER = "recognizer";

    void startListening() {
        if (a.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            listenAfterPermission = true;
            a.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
            return;
        }
        stopSpeaking(); // don't listen to ourselves
        listeningActive = true;
        main.removeCallbacks(fallbackRecognizer);
        if (a.stt.start(localSink)) return; // an on-device model is chosen (Settings → Voice → Speech recognition)
        startRecognizer();
    }

    /**
     * Live mode's barge-in: listen while Hermes is speaking, without stopping it, so the page can cut it off when it hears
     * you. The microphone must already be allowed (no permission prompt in the middle of a reply). The on-device model
     * listens through the echo canceller; the phone's recogniser takes its own microphone. The page tells Hermes's own
     * voice from yours by the words (live.ts).
     */
    void startListeningOver() {
        if (a.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            js("end", "");
            return;
        }
        listeningActive = true;
        main.removeCallbacks(fallbackRecognizer);
        if (a.stt.start(localSink, true)) return;
        startRecognizer();
    }

    /** Dictation through the on-device model: the same page events as Android's recogniser. */
    private final LocalStt.Sink localSink = new LocalStt.Sink() {
        private volatile boolean fellBack = false;
        @Override public void ready() { fellBack = false; js("ready", ""); }
        @Override public void partial(String text) { js("partial", text); }
        @Override public void phrase(String text) { js("final", text); }
        @Override public void failed(String code) {
            if ("mic-denied".equals(code)) {
                js("error", code);
                return;
            }
            // the model wouldn't load (or the microphone wouldn't open for it): carry on with the phone's recogniser
            fellBack = true;
            js("stt-fallback", code);
            main.post(fallbackRecognizer);
        }
        @Override public void end() {
            if (!fellBack) js("end", "");
            fellBack = false;
        }
    };

    private void startRecognizer() {
        if (!SpeechRecognizer.isRecognitionAvailable(a) && installedRecognizers().isEmpty()) {
            js("error", "stt-unavailable");
            js("end", "");
            return;
        }
        continuous = true;
        failures = 0;
        main.removeCallbacks(forceEnd);
        main.removeCallbacks(restart);
        tried.clear();
        recognizer = savedRecognizer(); // one that worked before, when the default didn't
        triedDefault = recognizer == null;
        if (recognizer != null) tried.add(recognizer);
        newRecognizer();
        beginRecognition();
    }

    private void newRecognizer() {
        if (sr != null) sr.destroy();
        recognizerWorked = false;
        sr = recognizer == null ? SpeechRecognizer.createSpeechRecognizer(a) : SpeechRecognizer.createSpeechRecognizer(a, recognizer);
        sr.setRecognitionListener(listener);
    }

    /** Installed speech recognition services, Google's first. */
    private ArrayList<android.content.ComponentName> installedRecognizers() {
        ArrayList<android.content.ComponentName> out = new ArrayList<>();
        try {
            for (android.content.pm.ResolveInfo r : a.getPackageManager().queryIntentServices(
                    new Intent(android.speech.RecognitionService.SERVICE_INTERFACE), 0)) {
                if (r.serviceInfo != null) out.add(new android.content.ComponentName(r.serviceInfo.packageName, r.serviceInfo.name));
            }
        } catch (Exception ignored) { }
        out.sort((x, y) -> rank(x) - rank(y));
        return out;
    }

    private static int rank(android.content.ComponentName c) {
        String p = c.getPackageName();
        return p.equals("com.google.android.googlequicksearchbox") ? 0 : p.equals("com.google.android.tts") ? 1 : p.startsWith("com.google.") ? 2 : 3;
    }

    private android.content.ComponentName defaultRecognizer() {
        try {
            String v = android.provider.Settings.Secure.getString(a.getContentResolver(), "voice_recognition_service");
            return v == null || v.isEmpty() ? null : android.content.ComponentName.unflattenFromString(v);
        } catch (Exception e) {
            return null;
        }
    }

    private android.content.ComponentName savedRecognizer() {
        String v = a.getSharedPreferences("voice", 0).getString(PREF_RECOGNIZER, null);
        android.content.ComponentName c = v == null ? null : android.content.ComponentName.unflattenFromString(v);
        return c != null && installedRecognizers().contains(c) ? c : null;
    }

    /** The current recogniser can't be used: switch to the next one not tried yet. False when none is left. */
    private boolean tryNextRecognizer() {
        android.content.ComponentName next = null;
        if (!triedDefault) {
            triedDefault = true;
            next = null; // the phone's default
        } else {
            android.content.ComponentName def = defaultRecognizer();
            for (android.content.ComponentName c : installedRecognizers()) {
                if (!tried.contains(c) && !c.equals(def)) { next = c; break; }
            }
            if (next == null) return false;
            tried.add(next);
        }
        recognizer = next;
        failures = 0;
        newRecognizer();
        main.postDelayed(restart, 200);
        return true;
    }

    private final RecognitionListener listener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle b) {
            if (!recognizerWorked) {
                recognizerWorked = true;
                // remember a fallback that works; forget it again once the default is the one working
                a.getSharedPreferences("voice", 0).edit()
                        .putString(PREF_RECOGNIZER, recognizer == null ? null : recognizer.flattenToString()).apply();
            }
            js("ready", "");
        }
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float v) {}
        @Override public void onBufferReceived(byte[] b) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int t, Bundle b) {}
        @Override public void onError(int code) {
            if (!continuous) {
                finishListening(); // the user stopped it
                return;
            }
            // 7 = nothing recognised, 6 = silence: normal while waiting for you to speak, just listen again
            if (code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                main.postDelayed(restart, 200);
                return;
            }
            // 4 server, 5 client, 9 the recogniser lacks permissions, 10+ can't bind / language missing: this
            // recogniser is unusable here. If it never listened, move on to another one straight away.
            boolean unusable = code == SpeechRecognizer.ERROR_CLIENT || code == SpeechRecognizer.ERROR_SERVER
                    || code == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS || code >= 10;
            if (unusable && !recognizerWorked && tryNextRecognizer()) return;
            // busy / client hiccups of a recogniser that did work: retry a few times on a fresh instance
            if ((code == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || code == SpeechRecognizer.ERROR_CLIENT) && ++failures <= 4) {
                main.postDelayed(() -> {
                    if (!continuous) return;
                    newRecognizer();
                    beginRecognition();
                }, 600);
                return;
            }
            if (unusable && tryNextRecognizer()) return;
            js("error", "stt-" + code);
            finishListening();
        }
        @Override public void onPartialResults(Bundle b) {
            String t = first(b);
            if (t != null) js("partial", t);
        }
        @Override public void onResults(Bundle b) {
            failures = 0;
            String t = first(b);
            if (t != null) js("final", t);
            if (continuous) main.postDelayed(restart, 150); // more to come: stay on until the user stops
            else finishListening();
        }
    };

    private void beginRecognition() {
        if (!continuous || sr == null) return;
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, a.getPackageName())
                // ask the recogniser to wait through long pauses (some engines ignore these; we restart anyway)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 30000L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 30000L);
        try {
            sr.startListening(i);
        } catch (Exception e) {
            if (!recognizerWorked && tryNextRecognizer()) return;
            js("error", "stt-start");
            finishListening();
        }
    }

    private void finishListening() {
        listeningActive = false;
        continuous = false;
        main.removeCallbacks(fallbackRecognizer);
        main.removeCallbacks(restart);
        main.removeCallbacks(forceEnd);
        if (sr != null) {
            sr.destroy();
            sr = null;
        }
        js("end", "");
    }

    private static String first(Bundle b) {
        ArrayList<String> l = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return l == null || l.isEmpty() ? null : l.get(0);
    }

    /** The user pressed stop (dictation): finish the current phrase, then end. */
    void stopListening() {
        listeningActive = false;
        main.removeCallbacks(fallbackRecognizer);
        boolean local = a != null && a.stt.listening();
        if (a != null) a.stt.stop(); // finishes the phrase being said, then "end"
        if (local && !continuous && sr == null) return;
        if (!continuous && sr == null) return;
        continuous = false;
        main.removeCallbacks(restart);
        if (sr != null) sr.stopListening(); // delivers the last words via onResults / onError, which then end the session
        main.postDelayed(forceEnd, 2000); // in case the engine never calls back
    }

    /** Immediate release (ending Live mode, muting, leaving the chat or app): close the microphone now, drop pending speech. */
    void cancelListening() {
        listeningActive = false;
        main.removeCallbacks(fallbackRecognizer);
        if (a != null) a.stt.stopNow();
        if (!continuous && sr == null) return;
        continuous = false;
        main.removeCallbacks(restart);
        main.removeCallbacks(forceEnd);
        if (sr != null) {
            try { sr.cancel(); } catch (Exception ignored) { }
            sr.destroy();
            sr = null;
        }
        js("end", "");
    }

    void onPermission(int[] results) {
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (listenAfterPermission) {
            listenAfterPermission = false;
            if (ok) startListening();
            else {
                js("error", "mic-denied");
                js("end", "");
            }
        }
    }

    void destroy() {
        listeningActive = false;
        listenAfterPermission = false;
        continuous = false;
        main.removeCallbacksAndMessages(null);
        if (sr != null) sr.destroy();
        if (tts != null) tts.shutdown();
        speaking = false;
        if (active == this) {
            active = null;
            TtsMedia.hide();
        }
    }
}
