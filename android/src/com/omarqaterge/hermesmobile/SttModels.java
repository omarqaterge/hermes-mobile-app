package com.omarqaterge.hermesmobile;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * On-device dictation models (sherpa-onnx format): the built-in catalogue, how to recognise the files of a model the user
 * brings, and how its text is tidied. Plain Java, no Android classes, so tools/test_stt_models.sh tests it on a JDK.
 * The catalogue is here and not in the page so a download's URLs and SHA-256 hashes can't be changed from the web view.
 */
final class SttModels {
    private SttModels() {}

    // what kind of recogniser the files are for (LocalStt/SttEngine build the matching sherpa-onnx config)
    static final String COHERE_TRANSCRIBE = "cohere-transcribe"; // encoder + decoder (Cohere Transcribe 2.0)
    static final String MOONSHINE = "moonshine";          // encoder + merged decoder (Moonshine v2) or the four v1 parts
    static final String ONLINE = "online-transducer";     // streaming Zipformer / NeMo transducer: words while you speak
    static final String OFFLINE = "offline-transducer";   // non-streaming transducer (Parakeet, Zipformer): per phrase
    static final String WHISPER = "whisper";
    static final String SENSE_VOICE = "sense-voice";

    /** Streaming models hear everything; the others transcribe the phrases voice activity detection cuts out. */
    static boolean needsVad(String kind) {
        return !ONLINE.equals(kind);
    }

    static final class FileSpec {
        final String name, url, sha256;
        final long size;
        FileSpec(String name, String url, String sha256, long size) {
            this.name = name;
            this.url = url;
            this.sha256 = sha256;
            this.size = size;
        }
    }

    static final class Spec {
        final String id, name, kind, licence, good, weak;
        final boolean live, punctuation, recommended;
        final Map<String, String> roles; // role (encoder, decoder, joiner, mergedDecoder, tokens, …) → file name
        final FileSpec[] files;
        Spec(String id, String name, String kind, boolean live, boolean punctuation, boolean recommended, String good, String weak,
             String licence, Map<String, String> roles, FileSpec... files) {
            this.id = id;
            this.name = name;
            this.kind = kind;
            this.live = live;
            this.punctuation = punctuation;
            this.recommended = recommended;
            this.good = good;
            this.weak = weak;
            this.licence = licence;
            this.roles = roles;
            this.files = files;
        }
        long size() {
            long n = 0;
            for (FileSpec f : files) n += f.size;
            return n + (needsVad(kind) ? VAD.size : 0);
        }
    }

    private static final String HF = "https://huggingface.co/";

    private static FileSpec hf(String repo, String name, String sha, long size) {
        return new FileSpec(name, HF + repo + "/resolve/main/" + name, sha, size);
    }

    private static Map<String, String> roles(String... kv) {
        Map<String, String> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(kv[i], kv[i + 1]);
        return m;
    }

    /** Silero voice activity detection, shared by every model that isn't streaming (stt/vad/silero_vad.onnx). */
    static final FileSpec VAD = new FileSpec("silero_vad.onnx",
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
            "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6", 643854);

    /** Languages Cohere Transcribe 2.0 supports (code, English display name). */
    static final String[][] COHERE_LANGS = {
        {"en", "English"}, {"ar", "Arabic"}, {"zh", "Chinese"}, {"nl", "Dutch"}, {"fr", "French"},
        {"de", "German"}, {"el", "Greek"}, {"it", "Italian"}, {"ja", "Japanese"}, {"ko", "Korean"},
        {"pl", "Polish"}, {"pt", "Portuguese"}, {"es", "Spanish"}, {"vi", "Vietnamese"},
    };

    static boolean validCohereLang(String code) {
        if (code == null) return false;
        for (String[] l : COHERE_LANGS) if (l[0].equals(code)) return true;
        return false;
    }

    /** Chosen Cohere Transcribe language, falling back to the phone's language if supported, else English. */
    static String cohereLang(String pref, String localeLang) {
        if (validCohereLang(pref)) return pref;
        String loc = localeLang == null ? "" : localeLang.toLowerCase(Locale.ROOT);
        if (validCohereLang(loc)) return loc;
        return "en";
    }

    private static final String CT = "Sporer/sherpa-onnx-cohere-transcribe-2.0-nano-int4";

    /** The default on-device model the app suggests: Cohere Transcribe 2.0 Nano (int4, 14 languages). */
    static final Spec[] CATALOG = {
        new Spec("cohere-transcribe-2-nano", "Cohere Transcribe 2.0 Nano", COHERE_TRANSCRIBE, false, true, true,
                "Accurate across 14 languages, with punctuation and capitals. Works only on what you say, so it saves battery.",
                "Words appear after each short pause, not while you speak. Large download (~480 MB).",
                "Apache-2.0",
                roles("encoder", "encoder.onnx", "decoder", "decoder.onnx", "tokens", "tokens.txt"),
                hf(CT, "encoder.onnx", "fe9533c8ca1751a387f953dee23630b93af3a4200753e8c9adc024fb8d13f8c2", 378953),
                hf(CT, "encoder.onnx.data", "11578f6b291907a062353bdd0fdfb96d68bf12283b007d9638e5fbd0ae24d984", 375134208),
                hf(CT, "decoder.onnx", "f0db3d94f839be3df57a68ae9141d5581b9ce3925abc3af9a5ff1d7cdffaa8ba", 329228),
                hf(CT, "decoder.onnx.data", "d920308c540eda9bbd5b704ceb0abfc4bc89c8621c86903418baf24c3a786369", 103862272),
                hf(CT, "tokens.txt", "21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899", 207432)),
    };

    static Spec find(String id) {
        for (Spec s : CATALOG) if (s.id.equals(id)) return s;
        return null;
    }

    /** The model a set of files is (from a Hugging Face repo or picked on the phone): kind + role → file, or an error. */
    static final class Detected {
        String kind, error;
        final Map<String, String> roles = new LinkedHashMap<>();
    }

    /**
     * Recognises a sherpa-onnx model from its file names. `hint` is the repo or folder name (it tells streaming from
     * non-streaming transducers). int8 files win over full-precision copies of the same part.
     */
    static Detected detect(List<String> names, String hint) {
        Detected d = new Detected();
        List<String> files = new ArrayList<>();
        for (String n : names) {
            String l = n.toLowerCase(Locale.ROOT);
            if (l.endsWith(".onnx") || l.endsWith(".ort") || l.endsWith(".txt")) files.add(n);
        }
        String tokens = pick(files, "tokens.txt", null);
        if (tokens == null) tokens = pick(files, "tokens", ".txt");
        String all = ((hint == null ? "" : hint) + " " + String.join(" ", files)).toLowerCase(Locale.ROOT);
        if (tokens == null) {
            d.error = "No tokens.txt among the files, so this isn't a sherpa-onnx model. Look for one whose name starts with sherpa-onnx (most are by csukuangfj or k2-fsa).";
            return d;
        }
        d.roles.put("tokens", tokens);
        String enc2 = pick(files, "encoder_model", null), merged = pick(files, "decoder_model_merged", null);
        String pre = pick(files, "preprocess", null), unc = pick(files, "uncached_decode", null), cac = pick(files, "cached_decode", null);
        String encoder = pick(files, "encoder", null), decoder = pick(files, "decoder", null), joiner = pick(files, "joiner", null);
        String model = pick(files, "model", ".onnx");
        if (enc2 != null && merged != null) {
            d.kind = MOONSHINE;
            d.roles.put("encoder", enc2);
            d.roles.put("mergedDecoder", merged);
        } else if (pre != null && unc != null && cac != null && pick(files, "encode", null) != null) {
            d.kind = MOONSHINE;
            d.roles.put("preprocessor", pre);
            d.roles.put("encoder", pickExcluding(files, "encode", "decode"));
            d.roles.put("uncachedDecoder", unc);
            d.roles.put("cachedDecoder", cac);
        } else if (encoder != null && decoder != null && joiner != null) {
            d.kind = all.contains("streaming") || all.contains("chunk") || all.contains("online") ? ONLINE : OFFLINE;
            d.roles.put("encoder", encoder);
            d.roles.put("decoder", sibling(files, encoder, "encoder", "decoder", decoder));
            d.roles.put("joiner", sibling(files, encoder, "encoder", "joiner", joiner));
        } else if (encoder != null && decoder != null) { // no joiner: Cohere Transcribe or Whisper
            d.kind = all.contains("cohere") ? COHERE_TRANSCRIBE : WHISPER;
            d.roles.put("encoder", encoder);
            d.roles.put("decoder", sibling(files, encoder, "encoder", "decoder", decoder));
        } else if (model != null && (all.contains("sense") || all.contains("sensevoice"))) {
            d.kind = SENSE_VOICE;
            d.roles.put("model", model);
        } else {
            d.error = "These files aren't a model the app can run. It runs sherpa-onnx models: Cohere Transcribe, Moonshine, Whisper, SenseVoice, "
                    + "and Zipformer, NeMo or Parakeet transducers (encoder, decoder, joiner).";
        }
        return d;
    }

    /** The file whose name contains `part` (and ends with `ext` when given), preferring an int8 copy. */
    private static String pick(List<String> files, String part, String ext) {
        String best = null;
        for (String f : files) {
            String l = f.toLowerCase(Locale.ROOT);
            if (!l.contains(part) || (ext != null && !l.endsWith(ext))) continue;
            if (part.equals("encoder") && l.contains("encoder_model")) continue; // Moonshine v2, handled apart
            if (part.equals("decoder") && l.contains("decoder_model")) continue;
            if (part.equals("cached_decode") && l.contains("uncached")) continue;
            if (part.equals("model") && (l.contains("vad") || l.contains("encoder") || l.contains("decoder"))) continue;
            if (best == null || (l.contains("int8") && !best.toLowerCase(Locale.ROOT).contains("int8"))) best = f;
        }
        return best;
    }

    private static String pickExcluding(List<String> files, String part, String not) {
        String best = null;
        for (String f : files) {
            String l = f.toLowerCase(Locale.ROOT);
            if (!l.contains(part) || l.contains(not) || l.contains("preprocess")) continue;
            if (best == null || (l.contains("int8") && !best.toLowerCase(Locale.ROOT).contains("int8"))) best = f;
        }
        return best;
    }

    /** decoder/joiner exported with the encoder (same epoch, chunk and precision), when the folder has several. */
    private static String sibling(List<String> files, String encoder, String from, String to, String fallback) {
        String want = encoder.replace(from, to);
        return files.contains(want) ? want : fallback;
    }

    /**
     * Text as the composer should get it. Models without punctuation (transducers) give UPPER or lower case words: they
     * become a sentence in lower case with a capital first letter and a capital "I". Models with punctuation are kept.
     */
    static String tidy(String text, boolean punctuation) {
        String t = text == null ? "" : text.trim().replaceAll("\\s+", " ");
        if (t.isEmpty() || punctuation) return t;
        if (!t.equals(t.toUpperCase(Locale.ROOT)) && !t.equals(t.toLowerCase(Locale.ROOT))) return t; // already cased
        t = t.toLowerCase(Locale.ROOT).replaceAll("\\bi\\b", "I"); // also "I'm", "I've"
        return Character.toUpperCase(t.charAt(0)) + t.substring(1);
    }

    /**
     * Cuts a run of one word repeated at the end ("at the the the the"). A Moonshine-type decoder given audio that stops
     * mid-word (a preview while you speak) can loop like that; the finished phrase is decoded again from whole audio.
     */
    static String trimRepeats(String text) {
        String[] w = text.trim().split("\\s+");
        for (int i = 0; i + 2 < w.length; i++) {
            String a = w[i].replaceAll("[^\\p{L}\\p{N}']", "").toLowerCase(Locale.ROOT);
            if (a.isEmpty()) continue;
            int j = i + 1;
            while (j < w.length && w[j].replaceAll("[^\\p{L}\\p{N}']", "").toLowerCase(Locale.ROOT).equals(a)) j++;
            if (j - i >= 3) return String.join(" ", Arrays.copyOfRange(w, 0, i + 1));
        }
        return text.trim();
    }

    /** Words (letters, digits, apostrophes) in lower case, for comparing a transcript with what was said. */
    static String[] words(String t) {
        String s = t == null ? "" : t.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}' ]", " ").trim();
        return s.isEmpty() ? new String[0] : s.split("\\s+");
    }

    /** Word error rate of `hyp` against `ref` (0 = every word right), by edit distance over words. */
    static double wer(String ref, String hyp) {
        String[] r = words(ref), h = words(hyp);
        if (r.length == 0) return h.length == 0 ? 0 : 1;
        int[] d = new int[h.length + 1];
        for (int j = 0; j <= h.length; j++) d[j] = j;
        for (int i = 1; i <= r.length; i++) {
            int prev = d[0];
            d[0] = i;
            for (int j = 1; j <= h.length; j++) {
                int cur = d[j];
                d[j] = Math.min(Math.min(d[j] + 1, d[j - 1] + 1), prev + (r[i - 1].equals(h[j - 1]) ? 0 : 1));
                prev = cur;
            }
        }
        return (double) d[h.length] / r.length;
    }

    /** Whether a kind's own output has punctuation (Cohere Transcribe, Moonshine, Whisper and SenseVoice do). */
    static boolean punctuates(String kind) {
        return COHERE_TRANSCRIBE.equals(kind) || MOONSHINE.equals(kind) || WHISPER.equals(kind) || SENSE_VOICE.equals(kind);
    }
}
