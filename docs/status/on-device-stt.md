# On-device speech-to-text

**State** (2026-12-11): Settings → Voice → Speech recognition lets dictation and Live mode use a model on the phone
(sherpa-onnx in the APK): the built-in default model is **Cohere Transcribe 2.0 Nano** (int4, 14 languages, ~481 MB,
Apache-2.0, with a dictation language picker), replacing the four earlier English-only models (Moonshine Base,
Moonshine Tiny, NeMo FastConformer, Zipformer). Verified on an Android 15 `arm64-v8a` emulator (0% WER on the English
sample; the int8 variant produced garbled output on arm64 so int4 is used). Users can still bring any sherpa-onnx model
from a Hugging Face link or the phone's files, and any previously downloaded model stays listed so it can still be used
or deleted. Every model is checked on a test recording in a separate process (`SttProbe`) before use. The browser check
is in `tools/web-e2e/checks/13-player-and-voice.cjs`.

**Next:** measure Cohere Transcribe 2.0 Nano speed, memory and battery on real phones and adjust preview/VAD defaults
if needed; maybe load the chosen model when the composer opens, so the first dictation starts sooner.

**Needs a real phone:** the checklist in docs/manual-tests.md ("On-device dictation").

**Links:** spec 4.6 "On-device dictation", 3.15 "Speech recognition", `tools/sherpa-onnx.sh`.
