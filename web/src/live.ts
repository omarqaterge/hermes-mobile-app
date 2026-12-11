// Live mode: a hands-free voice conversation.
//   listen → (you pause for 2 s) → send what you said → wait for the reply → read it aloud → listen again …
// until you press the button again. Interrupt cuts the reading short and listens at once.
// Android does the listening/speaking (Voice.java); this is the loop.
// The microphone is off while Hermes thinks. While it speaks it stays on (barge-in, a setting): what it hears is
// compared with what Hermes is saying, and only words that aren't Hermes's own echo cut it off.
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import { answerRequest, errText, sendPrompt } from './gateway'
import { approvalKind, fireStep, hearRoute, hiddenKeepsSpeech, isOn, listeningAction, muteStep, overAction, overRestartDue, mayListenOver, replyAction, restartDue, type HearKind, type LiveFlags, type LivePhase } from './livestate'
import { phoneDataTextOf } from './phone-data-request'
import { leaveLockView } from './lockview'
import { markSettingsDirty } from './settings-dirty'
import { getState, subscribe, toast } from './store'
import { canListenOver, liveBridge, onTtsDone, setLiveMuted, setLivePhase, speak, speakable, startListening, startListeningOver, stopListening, stopSpeaking, voiceErrorText, voiceInputAvailable } from './voice'

const PAUSE_KEY = 'hm.live.pause'
/** Seconds of silence after your last words before the message is sent (Settings → Voice). */
export function getLivePause(): number {
  try {
    const v = parseFloat(localStorage.getItem(PAUSE_KEY) || '')
    return v >= 0.5 && v <= 10 ? v : 2
  } catch {
    return 2
  }
}
export function setLivePause(sec: number): void {
  try {
    localStorage.setItem(PAUSE_KEY, String(sec))
  } catch {
    /* ignore */
  }
  markSettingsDirty()
}
const BARGE_KEY = 'hm.live.bargein'
/** Talking while Hermes speaks cuts it off (Settings → Voice → Live mode → Interrupt by talking; on by default). */
export function getLiveBargeIn(): boolean {
  try {
    return localStorage.getItem(BARGE_KEY) !== '0'
  } catch {
    return true
  }
}
export function setLiveBargeIn(on: boolean): void {
  try {
    localStorage.setItem(BARGE_KEY, on ? '1' : '0')
  } catch {
    /* ignore */
  }
  markSettingsDirty()
}
/** Barge-in can work here: the setting is on and the phone app can listen while it speaks. */
export const bargeInAvailable = (): boolean => getLiveBargeIn() && canListenOver()

const THINK_MAX_MS = 10 * 60_000 // give up waiting for a reply after this and listen again
const IDLE_MAX_MS = 5 * 60_000 // live mode ends itself after this long without any speech (it sends what it hears to an agent that can run commands)

let buffer = '' // finished phrases of the current message
let partial = '' // the phrase being recognised right now
let phase: LivePhase = 'off'
let pauseTimer: ReturnType<typeof setTimeout> | null = null
let thinkTimer: ReturnType<typeof setTimeout> | null = null
let unTts: (() => void) | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
let muted = false // mic off, session still running
// The pause ran out while the last phrase was only a preview (an on-device model finishes a phrase a moment after you
// stop, and its previews lag behind): wait this long for the phrase itself before sending, so no words are cut off.
const FINAL_WAIT_MS = 1500
let finalWait = false
// Barge-in: the microphone is on while Hermes speaks (`over`). `spoken` holds the words of what it is saying, so its
// own voice coming back through the microphone can be told from yours.
let over = false
let spoken = new Set<string>()

const wordsOf = (t: string): string[] => t.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean)
const STOP_WORDS = new Set(['stop', 'wait', 'hold', 'enough', 'pause', 'quiet', 'shush', 'hermes'])

/** Words heard while Hermes speaks: the user (true) or Hermes's own voice through the microphone (false). Two or more
 * words, most of them not in what Hermes is saying, are the user; so is a lone stop word ("stop", "wait"…) that Hermes
 * isn't saying. One stray word is not enough: a misheard echo would cut every long reply. */
export function isUserSpeech(heard: string, spokenWords: Set<string>): boolean {
  const w = wordsOf(heard)
  const novel = w.filter(x => !spokenWords.has(x))
  if (w.length === 1) return novel.length === 1 && STOP_WORDS.has(novel[0])
  return novel.length >= 2 && novel.length / w.length > 0.5
}
/** Only stop words: you cut Hermes off, there is nothing to send. */
const onlyStop = (t: string): boolean => wordsOf(t).every(x => STOP_WORDS.has(x))

export const liveAvailable = (): boolean => voiceInputAvailable()
export const liveOn = (): boolean => isOn(phase)

/** The state the decisions in livestate.ts look at (the table there). */
const flags = (): LiveFlags => ({ phase, muted, over, finalWait, pausePending: pauseTimer !== null })

const join = (a: string, b: string) => [a, b].filter(Boolean).join(' ').trim()

function clearTimers() {
  if (pauseTimer) clearTimeout(pauseTimer)
  if (thinkTimer) clearTimeout(thinkTimer)
  if (idleTimer) clearTimeout(idleTimer)
  pauseTimer = thinkTimer = idleTimer = null
  finalWait = false
}

/** (Re)start the "nobody is talking" countdown; any recognised speech resets it. */
function armIdle() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (phase !== 'listening') return
    toast('Live mode ended: no speech for 5 minutes')
    stopLive()
  }, IDLE_MAX_MS)
}

function goto(p: LivePhase) {
  phase = p
  setLivePhase(p)
}

function listen() {
  if (!isOn(phase)) return
  clearTimers()
  buffer = ''
  partial = ''
  goto('listening')
  if (muted) return // stay on, but with the microphone closed until the user unmutes
  armIdle()
  over = false
  startListening(hear)
}

/** What the recogniser hears, in every phase. */
function hear(kind: HearKind, t: string) {
  const route = hearRoute(flags())
  if (route === 'over') return overheard(kind, t)
  if (route === 'ignore') return // late words after we already sent, after stopping, or while muted
  const action = listeningAction(kind, flags())
  if (action === 'note-partial') {
    partial = t
    armIdle()
    arm() // still speaking: restart the 2 s countdown
  } else if (action === 'final-send' || action === 'final-arm' || action === 'final-keep') {
    buffer = join(buffer, t)
    partial = ''
    if (action === 'final-send') {
      // the phrase we were waiting for: send now
      if (pauseTimer) clearTimeout(pauseTimer)
      fire()
    } else if (action === 'final-arm') arm() // a phrase that arrived only as a final still counts as speech
  } else if (action === 'fail') {
    toast(voiceErrorText(t, true), 'error', 8000)
    stopLive()
  } else if (action === 'restart') {
    // The recogniser stopped by itself (not because we sent): start it again.
    setTimeout(() => restartDue(flags()) && listen(), 400)
  }
}

/** Read `text` aloud, listening meanwhile when barge-in is on. */
function speakLive(text: string) {
  goto('speaking')
  spoken = new Set(wordsOf(speakable(text)))
  speak('live', text)
  listenOver()
}

function listenOver() {
  over = false
  if (!mayListenOver(flags(), bargeInAvailable())) return
  over = true
  startListeningOver(hear)
}

/** Heard while Hermes speaks: its own voice is ignored; yours cuts it off and becomes the start of your message. */
function overheard(kind: HearKind, t: string) {
  const action = overAction(kind, (kind === 'partial' || kind === 'final') && isUserSpeech(t, spoken))
  if (action === 'give-up') {
    over = false // no barge-in for this reply (the tap still works); the error shows if it happens while listening
    stopListening(true)
    return
  }
  if (action === 'restart') {
    setTimeout(() => overRestartDue(flags()) && startListeningOver(hear), 400) // stopped by itself: again
    return
  }
  if (action === 'ignore') return
  bargeIn()
  hear(kind, onlyStop(t) ? '' : t)
}

/** You talked over Hermes: it stops, and the recogniser that heard you goes on as the normal listening phase. */
function bargeIn() {
  over = false
  stopSpeaking() // its late tts-done is ignored: the phase is no longer 'speaking'
  clearTimers()
  buffer = ''
  partial = ''
  goto('listening')
  armIdle()
}

function arm() {
  finalWait = false
  if (pauseTimer) clearTimeout(pauseTimer)
  pauseTimer = setTimeout(fire, getLivePause() * 1000)
}

function fire() {
  pauseTimer = null
  const step = fireStep(flags(), !!partial, !!join(buffer, partial))
  if (step === 'wait-final') {
    finalWait = true
    pauseTimer = setTimeout(fire, FINAL_WAIT_MS)
    return
  }
  finalWait = false
  const text = join(buffer, partial)
  if (step === 'drop') return
  goto('thinking')
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  stopListening(true)
  thinkTimer = setTimeout(() => phase === 'thinking' && listen(), THINK_MAX_MS)
  if (approval) return answerByVoice(text)
  sendPrompt(text).catch(e => {
    toast(errText(e), 'error')
    listen()
  })
}

/** gateway.ts calls this when a reply finishes (empty text = failed or nothing to read). */
function onReply(text: string) {
  const action = replyAction(phase, text)
  if (action === 'ignore') return
  if (thinkTimer) clearTimeout(thinkTimer)
  thinkTimer = null
  if (action === 'listen') return listen()
  speakLive(text)
}

// ── approvals by voice ──
// Hermes asks to run something: read it out, listen, and map what you say to an answer. The sheet stays on
// screen, so a tap works too; two answers that aren't clear leave it to the sheet.
let approval: { req: ServerRequest; tries: number; tapOnly?: boolean } | null = null

/** "allow" / "yes" → once, "… this chat/session" → session, "deny" / "no" / "don't" → deny, else null. */
export function voiceChoice(said: string, choices: string[]): string | null {
  const t = ` ${said.toLowerCase().replace(/[^a-z' ]+/g, ' ')} `
  if (/ (deny|no|nope|don't|do not|dont|stop|cancel|reject|never) /.test(t)) return choices.includes('deny') ? 'deny' : null
  const yes = / (allow|yes|yeah|yep|ok|okay|sure|approve|go ahead|do it|fine) /.test(t)
  if (yes && / (session|this chat|for now|this conversation) /.test(t) && choices.includes('session')) return 'session'
  if (yes) return choices.includes('once') ? 'once' : null
  return null
}

function approvalChoices(req: ServerRequest): string[] {
  const p = req.params as Record<string, unknown>
  if (Array.isArray(p.choices) && p.choices.length) return p.choices as string[]
  return ['once', p.allow_session !== false ? 'session' : '', 'deny'].filter(Boolean)
}

function stillOpen(req: ServerRequest): boolean {
  return getState().requests.some(r => r.id === req.id)
}

/** What Live mode says when Hermes asks for approval: just the question (the details are on the screen; reading a
 * long command out loud took ages). "Allow for this chat" still works when said (voiceChoice). */
export function approvalPrompt(_choices: string[]): string {
  return 'Hermux needs your permission. Allow or deny?'
}

/** Said instead of the usual question for a phone-data request: audio could be answering it, so it is never allowed by voice. */
export const PHONE_DATA_VOICE = 'Hermux wants to read your phone. This needs a tap in the app. Tap Allow or Deny on the screen.'

/** May this request be answered by voice? Never a phone-data request: audio could be answering it. */
export function voiceMayAnswer(req: ServerRequest): boolean {
  return phoneDataTextOf(req.params as Record<string, unknown>) === null
}

function onApproval(req: ServerRequest) {
  if (phase === 'off') return
  if (!voiceMayAnswer(req)) {
    // Said once, then anything heard is NOT an answer (it is kept apart from the prompts below): the sheet stays.
    approval = { req, tries: 0, tapOnly: true }
    askAloud(PHONE_DATA_VOICE)
    return
  }
  approval = { req, tries: 0 }
  askAloud(approvalPrompt(approvalChoices(req)))
}

function askAloud(text: string) {
  if (thinkTimer) clearTimeout(thinkTimer)
  thinkTimer = null
  stopListening(true)
  if (pauseTimer) clearTimeout(pauseTimer)
  pauseTimer = null
  speakLive(text)
}

function answerByVoice(said: string) {
  const a = approval
  if (!a) return
  if (!stillOpen(a.req)) {
    approval = null // answered on the screen meanwhile
    return
  }
  if (a.tapOnly || !voiceMayAnswer(a.req)) {
    // Whatever was said, a phone-data request is not answered by voice (allow or deny): say it once more, then leave it.
    if (++a.tries < 2) return askAloud(PHONE_DATA_VOICE)
    approval = null
    toast('Reading the phone needs a tap in the app', 'warn')
    return listen()
  }
  const choice = voiceChoice(said, approvalChoices(a.req))
  if (choice) {
    approval = null
    if (!answerRequest(a.req, { choice })) return listen() // over the lock screen: it asked for an unlock
    toast(choice === 'deny' ? 'Denied' : choice === 'session' ? 'Allowed for this chat' : 'Allowed once')
    return
  }
  if (++a.tries < 2) return askAloud('Sorry. Say allow, or deny.')
  approval = null
  toast('Answer the approval on the screen', 'warn')
}

export function startLive(): void {
  if (isOn(phase) || getState().screen != null) return
  muted = false
  setLiveMuted(false)
  liveBridge.active = true
  liveBridge.onReply = onReply
  liveBridge.onApproval = onApproval
  liveBridge.stop = stopLive
  unTts = onTtsDone(onSpoken)
  goto('listening') // listen() does nothing while the phase is 'off'
  listen()
}

/** Cut Hermes off while it speaks and listen at once (the Interrupt button; talking over it does the same when
 * barge-in is on). An approval question being read stays open: the answer is heard next. */
export function interruptLive(): void {
  if (phase !== 'speaking') return
  stopSpeaking() // its late tts-done is ignored: the phase is no longer 'speaking'
  relisten()
}

/** The reading ended by itself: listen. */
function onSpoken() {
  if (phase === 'speaking') relisten()
}

/** Listen afresh. A recogniser left on during the reading (barge-in) is restarted, so the last bit of Hermes's own
 * voice it was still working on never reaches the message. */
function relisten() {
  if (over) stopListening(true)
  over = false
  listen() // muted: listening with the microphone closed, as after a reply
}

/** Mic off/on without ending the conversation. Muting throws away what was said but not yet sent. */
export function setLiveMute(on: boolean): void {
  const step = muteStep(flags(), on)
  if (step === 'none') return
  muted = on
  setLiveMuted(on)
  if (on) {
    if (pauseTimer) clearTimeout(pauseTimer)
    if (idleTimer) clearTimeout(idleTimer) // nothing is being heard, so nothing can be sent by accident
    pauseTimer = idleTimer = null
    buffer = partial = ''
    if (step === 'mute-close-mic') stopListening(true)
    over = false
  } else if (step === 'unmute-listen') listen()
  else if (step === 'unmute-listen-over') listenOver()
}

/** End Live mode. `keepSpeech`: let a reply that is being read play to the end (Android's TTS engine runs in its own
 * service, so it carries on with the app off screen). */
export function stopLive(opts?: { keepSpeech?: boolean }): void {
  if (!isOn(phase)) return
  muted = false
  setLiveMuted(false)
  liveBridge.active = false
  approval = null
  over = false
  clearTimers()
  unTts?.()
  unTts = null
  goto('off')
  stopListening(true)
  if (!opts?.keepSpeech) stopSpeaking()
  leaveLockView() // shown over the lock screen for talking: the lock screen comes back
}

/** Leaving the app ends Live mode: the microphone can't stay open off screen. A reply being read keeps playing;
 * an approval question is cut (answering it needs the microphone). */
function onLiveHidden(): void {
  stopLive({ keepSpeech: hiddenKeepsSpeech(phase, approvalKind(approval)) })
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') onLiveHidden()
})

// Leaving the chat for any full-screen page (Setup check, Settings, Skills, …) covers the Live bar and ends Live mode
// at once so the microphone never stays open off the chat screen.
if (typeof subscribe === 'function') {
  subscribe(() => {
    if (isOn(phase) && getState().screen != null) stopLive()
  })
}

/** "2 seconds", "1.5 seconds" for hints. */
export const fmtPause = (sec: number): string => `${sec} ${sec === 1 ? 'second' : 'seconds'}`
