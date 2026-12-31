import { useNested } from '../subagents'
import { askUnlock, lockView } from '../lockview'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { bargeInAvailable, fmtPause, getLivePause, interruptLive, liveAvailable, setLiveMute, startLive, stopLive } from '../live'
import { startListening, stopListening, useVoice, voiceErrorText, voiceInputAvailable } from '../voice'
import { accessOf, afterChatOpens, attachFile, clearAttachments, composerPrefill, defaultAccess, detachAttachment, errText, interrupt, queueMessage, sendPrompt, unqueueMessage } from '../gateway'
import { getState, setState, toast, useStore, type Attachment } from '../store'
import { viewSettled } from '../chatview'
import { useApprovalsMode } from '../approvals-mode'
import { useLockView } from '../needsyou'
import { haptic } from '../bridge'
import { matchCommands, refreshCommands, useCommandCatalog, type CommandEntry } from '../commands'
import { PickerSheet, type PickerQuickAction } from './ui'
import { LazyQuickConnectorsSheet as QuickConnectorsSheet } from './LazyScreens'
import { loadModalsUi } from './ModalsCore'
import { getDraft, setDraft } from '../drafts'
import { Spinner } from './Spinner'
import { QuoteBar } from './QuoteBar'
import { ctxLevel, ringDash } from '../ctxring'
import { clearStashes, deleteStash, editStash, getStash, pushStash, stashes, useStashes } from '../stash'
import { StashSheet } from './StashSheet'
import { confirmDialog } from '../dialog'
import { AutoButton } from './AutoAccess'
import { QUEUE_MAX, enqueue, setPaused, useQueue } from '../queue'
import { clearQuotes, removeQuote, setQuotes, useQuotes, withQuotes } from '../quote'
import { resolveModelBrand } from '../brand-logos'
import { Icon } from './icons'
import { ModelLogo } from './BrandLogo'
import { noteStarDay } from '../starask'
import { LastSpeed, StatusLine, TrayBody } from './Tray'
import { trayFirstSend, trayForChat, useTray } from '../tray'
import { composerLight, noteSent } from '../agentmotion'
import { EdgeLight } from './AgentMotion'
import { bgForChat } from '../bgapp'
import { useLang } from '../i18n'

const EMPTY: Attachment[] = []

const EFFORT_SHORT: Record<string, string> = { medium: 'med', minimal: 'min', none: 'off' }

/** A sub-agent outlives the reply that started it: the chat's Stop stays until they have ended. */
const useSubAgentsRun = (): boolean => useNested(useStore(s => s.active?.storedId ?? '')).live > 0

export function Composer({ injected, onInjected }: { injected: string | null; onInjected: () => void }) {
  const { locale, t } = useLang()
  const wrapRef = useRef<HTMLDivElement>(null)
  const attachActions: PickerQuickAction[] = [
    { value: 'camera', label: t('composer.camera'), icon: 'camera' },
    { value: 'photo', label: t('composer.photo'), icon: 'image' },
    { value: 'file', label: t('composer.file'), icon: 'file' }
  ]
  // Each chat keeps its own unsent text; the new-chat screen has one per profile.
  const draftKey = useStore(s => s.active?.storedId || `new:${s.profile}`)
  const fresh = useStore(s => (s.active?.items.length ?? 0) === 0)
  const keyRef = useRef(draftKey)
  const freshRef = useRef(fresh)
  const [text, setText] = useState(() => getDraft(draftKey))
  // The tray (tray.ts): open on a new chat, closed on a chat from the list. `firstSent` is set when the first message
  // of a new chat leaves the composer, so the chat it becomes keeps the tray as it is.
  const tray = useTray()
  const firstSent = useRef(false)
  useLayoutEffect(() => {
    const prev = keyRef.current
    const wasFresh = freshRef.current
    freshRef.current = fresh
    if (prev === draftKey) return
    keyRef.current = draftKey
    const carried = firstSent.current
    firstSent.current = false
    // The new-chat screen just became a real chat (first attachment, share…), or an empty chat was replaced by
    // one with the picked model: the text stays with it.
    if ((prev.startsWith('new:') || wasFresh) && fresh) {
      setDraft(prev, '')
      setDraft(draftKey, text)
      trayForChat('carry')
      return
    }
    trayForChat(carried && (prev.startsWith('new:') || wasFresh) ? 'carry' : draftKey.startsWith('new:') ? 'new' : 'listed')
    setText(getDraft(draftKey))
  }, [draftKey, fresh]) // eslint-disable-line react-hooks/exhaustive-deps
  const listening = useVoice(v => v.listening)
  const live = useVoice(v => v.live)
  const liveMuted = useVoice(v => v.liveMuted)
  const livePartial = useVoice(v => v.partial)
  // Dictation inserts at the cursor: `pre`/`post` are the text before/after it, `live` the phrase still being
  // recognised (shown between them), `caret` where the cursor should be. Edits and cursor moves made while
  // dictating re-anchor it, so what you typed is never overwritten.
  const dict = useRef<{ pre: string; post: string; live: string; caret: number } | null>(null)
  const pendingCaret = useRef<number | null>(null)
  const [busy, setBusy] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const photoInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [attachMenu, setAttachMenu] = useState(false)
  const [stashMenu, setStashMenu] = useState(false)
  const [connectorsMenu, setConnectorsMenu] = useState(false)
  const [attaching, setAttaching] = useState(0)
  const running = useStore(s => s.active?.running ?? false)
  const subAgentsRun = useSubAgentsRun()
  const waiting = useStore(s => s.requests.length > 0)
  // The background-app card above carries the travelling light while it shows; the text box's then stands still.
  const bgHere = useStore(s => bgForChat(s.bg, s.active ? s.active.storedId : s.opening) != null)
  const model = useStore(s => s.active?.info.model ?? s.defaultModel)
  const provider = useStore(s => s.active?.info.provider ?? s.profiles.find(p => p.name === s.profile)?.provider ?? '')
  const effort = useStore(s => s.active?.info.reasoning_effort || s.defaultEffort)
  const attachments = useStore(s => s.active?.attachments ?? EMPTY)
  const conn = useStore(s => s.conn)
  const opening = useStore(s => s.opening)
  const settled = useStore(viewSettled)
  const autoMode = useStore(s => (!viewSettled(s) ? 'off' : s.active ? accessOf(s.active) : defaultAccess()))
  const autoLocked = useLockView()
  const hermesMode = useApprovalsMode()
  const shownHermesMode = autoLocked ? null : hermesMode
  const profile = useStore(s => s.profile)
  const catalog = useCommandCatalog()
  const quotes = useQuotes()
  const chatId = useStore(s => s.active?.storedId)
  const queue = useQueue(chatId)
  // Quotes belong to the chat they were taken from.
  useEffect(() => clearQuotes(), [chatId])

  // Slash autocomplete: open while the text is "/<letters>" (no space yet) and something matches.
  // The token can sit anywhere: a "/word" right before the caret, at the start or after whitespace.
  const [caret, setCaret] = useState(text.length)
  const tok = text.includes('/') ? /(^|\s)(\/[^\s]*)$/.exec(text.slice(0, caret)) : null
  const slashQuery = tok ? tok[2] : null
  const slashStart = tok ? caret - tok[2].length : 0
  const matches = slashQuery != null && catalog ? matchCommands(catalog, slashQuery) : []
  const showMenu = slashQuery != null && (catalog == null || matches.length > 0)

  // Warm the catalog in the background once Hermes is reachable and the chat has opened (commands.catalog and the
  // skills scan are heavy for Hermes on a phone), and per profile.
  useEffect(() => {
    if (conn !== 'open') return
    let current = true
    void afterChatOpens().then(() => current && getState().conn === 'open' && refreshCommands())
    return () => {
      current = false
    }
  }, [conn, profile])
  useEffect(() => {
    if (slashQuery != null) refreshCommands()
  }, [slashQuery != null]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    composerPrefill.set = (t: string) => {
      setText(t)
      setCaret(t.length)
      ta.current?.focus()
    }
  }, [])

  // Stash: only the typed text is put aside; quotes and attachments stay where they are.
  const stashList = useStashes(attachMenu || stashMenu)
  const putText = (t: string) => {
    setText(t)
    setCaret(t.length)
    ta.current?.focus()
  }
  const stashDraft = () => {
    if (!text.trim()) return
    pushStash(text, chatId || null)
    putText('')
    toast('Draft stashed')
  }
  const pickStash = (id: string) => {
    const st = getStash(id)
    if (!st) return
    const cur = text.trim()
    if (cur && !stashes().some(x => x.text.trim() === cur)) {
      pushStash(text, chatId || null)
      toast('Current draft stashed')
    }
    putText(st.text)
    setStashMenu(false)
  }
  const updateStash = (id: string, nextText: string) => {
    editStash(id, nextText)
  }
  const removeStash = (id: string) => {
    deleteStash(id)
    if (stashes().length === 0) setStashMenu(false)
  }
  const clearAllStashes = async () => {
    if (
      await confirmDialog({
        title: 'Clear all stashed drafts?',
        message: 'The drafts you put aside will be deleted.',
        confirmLabel: t('common.clear'),
        danger: true
      })
    ) {
      clearStashes()
      setStashMenu(false)
    }
  }

  const pick = (c: CommandEntry) => {
    haptic()
    const ins = `/${c.name} `
    const rest = text.slice(caret).replace(/^ /, '')
    setText(text.slice(0, slashStart) + ins + rest)
    const pos = slashStart + ins.length
    setCaret(pos)
    requestAnimationFrame(() => {
      ta.current?.focus()
      ta.current?.setSelectionRange(pos, pos)
    })
  }

  useEffect(() => {
    if (injected != null) {
      const v = injected + (injected.endsWith(' ') ? '' : ' ')
      setText(v)
      setCaret(v.length)
      onInjected()
      ta.current?.focus()
    }
  }, [injected, onInjected])

  useEffect(() => {
    setDraft(keyRef.current, text)
  }, [text])
  useLayoutEffect(() => {
    const c = pendingCaret.current
    if (c == null) return
    pendingCaret.current = null
    ta.current?.setSelectionRange(c, c) // never focuses, so the keyboard stays as it is
    setCaret(c)
  }, [text])

  /** Show `live` (a phrase being recognised, or a finished one when `done`) at the dictation cursor. */
  const dictate = (live: string, done: boolean) => {
    const d = dict.current
    if (!d) return
    const head = d.pre + (d.pre && live && !/\s$/.test(d.pre) ? ' ' : '') + live
    const tail = d.post && live && !/^\s/.test(d.post) ? ' ' + d.post : d.post
    d.caret = head.length
    if (done) {
      d.pre = head
      d.live = ''
    } else d.live = live
    pendingCaret.current = head.length
    setText(head + tail)
  }
  /** The user typed or moved the cursor while dictating: carry on from there. */
  const reanchor = (value: string, at: number) => {
    const d = dict.current
    if (!d) return
    d.pre = value.slice(0, at)
    d.post = value.slice(at)
    d.live = ''
    d.caret = at
  }

  /** Send `typed` (with the quotes in front of it, unless it is a slash command); the text box is cleared only when `fromBox`. */
  const send = async (over?: { quotes: string[]; typed: string }, mode: 'send' | 'queue' = 'send') => {
    if (!viewSettled(getState())) return
    const fromBox = !over
    const t = over ? over.typed : text
    const slash = fromBox && t.trimStart().startsWith('/')
    const qs = slash ? [] : over ? over.quotes : quotes
    if ((!t.trim() && !qs.length) || busy) return
    haptic()
    const full = withQuotes(qs, t)
    if (mode === 'send' && (keyRef.current.startsWith('new:') || freshRef.current)) {
      // The first message of a new chat: a tray that opened by itself closes as the message leaves the composer.
      firstSent.current = true
      trayFirstSend()
    }
    if (mode === 'queue') {
      // Waits for the end of the running reply (queue.ts); the quotes go with it, as in a normal send.
      if (!chatId || slash || attachments.length) return
      if (!enqueue(chatId, full.trim())) return void toast(`The queue is full (${QUEUE_MAX} messages)`, 'error')
      setPaused(chatId, false)
      setText('')
      if (qs.length) clearQuotes()
      return
    }
    if (conn !== 'open') {
      // Offline: keep it and send it on reconnect (one message; a second one joins it).
      const prev = getState().queued?.text
      queueMessage(prev ? `${prev}\n\n${full.trim()}` : full.trim())
      if (fromBox) setText('')
      if (qs.length && fromBox) clearQuotes()
      return
    }
    setBusy(true)
    if (fromBox) setText('')
    if (fromBox && qs.length) clearQuotes()
    noteSent() // the message lifts out of the composer as it lands in the chat (agentmotion.ts)
    noteStarDay() // a day of use, for the rare "Enjoying Hermux?" card (starask.ts)
    try {
      await sendPrompt(full)
    } catch (err) {
      if (fromBox) {
        setText(t)
        if (qs.length) setQuotes(qs)
      }
      toast(errText(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const offline = conn !== 'open' || !!opening || !settled
  const modelAria =
    effort && model
      ? t('composer.modelAriaWithEffort', { model, effort: effort === 'none' ? t('composer.reasoningOff') : effort })
      : t('composer.modelAria', { model: model || t('composer.modelNone') })
  useLayoutEffect(() => {
    const status =
      autoMode === 'auto'
        ? t('composer.autoStatusAuto')
        : autoMode === 'full'
          ? t('composer.autoStatusFull')
          : shownHermesMode === 'smart'
            ? t('composer.autoStatusSmart')
            : shownHermesMode === 'off'
              ? t('composer.autoStatusApprovalsOff')
              : t('composer.autoStatusOff')
    const aria = t('composer.autoAria', { status })
    wrapRef.current?.querySelectorAll('.auto-btn').forEach(btn => {
      btn.setAttribute('aria-label', aria)
      btn.setAttribute('title', status)
    })
  }, [locale, autoMode, shownHermesMode, live, tray.open, showMenu, t])
  const placeholder = opening
    ? t('composer.opening')
    : quotes.length && !text
      ? t('composer.quotePlaceholder')
      : offline
        ? t('composer.offlinePlaceholder')
        : running
          ? t('composer.runningPlaceholder')
          : t('composer.placeholder')

  // Fit the box to its text (or placeholder). Measure again when the placeholder changes and when Live mode
  // gives the box back: a chat switched while it was hidden was measured at the wrong width and stayed 2 rows.
  // Expanded (the button in the box's corner, shown once the text no longer fits): the box takes the screen between the
  // top bar and the rest of the bottom bar, and follows it as the keyboard opens or closes. It closes when the box is
  // emptied (a send), when another chat opens and when Live mode starts.
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useEffect(() => {
    if (expanded && (!text || live !== 'off')) setExpanded(false)
  }, [expanded, text, live])
  useEffect(() => setExpanded(false), [draftKey])
  useEffect(() => {
    const el = ta.current
    if (!el || live !== 'off') return
    const fit = () => {
      el.style.height = 'auto'
      const full = el.scrollHeight
      setOverflows(full > BOX_MAX)
      if (!expanded) {
        el.style.height = `${Math.min(full, BOX_MAX)}px`
        return
      }
      fitExpanded(el)
    }
    fit()
    if (!expanded) return
    // Only while expanded, and only on a resize: the keyboard opening or closing changes the room there is.
    const vv = window.visualViewport
    window.addEventListener('resize', fit)
    vv?.addEventListener('resize', fit)
    return () => {
      window.removeEventListener('resize', fit)
      vv?.removeEventListener('resize', fit)
    }
  }, [text, placeholder, live, expanded])

  const queued = useStore(s => s.queued)

  const addFiles = async (files: File[]) => {
    setAttaching(n => n + files.length)
    for (const f of files) {
      try {
        await attachFile(f)
      } catch (err) {
        toast(errText(err), 'error')
      } finally {
        setAttaching(n => n - 1)
      }
    }
  }
  const detach = (a: Attachment) => {
    haptic()
    detachAttachment(a).catch(err => toast(errText(err), 'error'))
  }

  return (
    <div ref={wrapRef} className={`composer-wrap${tray.mode === 'tucked' && !tray.open && live === 'off' ? ' tray-closed' : ''}`}>
      {queued && (
        <div className="queued-chip">
          <span className="queued-text"><Icon n="hourglass" /> Sends when Hermux is back: {queued.text.length > 80 ? queued.text.slice(0, 78) + '…' : queued.text}{queued.atts?.length ? ` (${queued.atts.length} attached)` : ''}</span>
          <button
            className="icon-btn"
            aria-label="Don't send"
            onClick={() => {
              const t = unqueueMessage()
              setText(text ? `${t}\n\n${text}` : t)
            }}
          >
            <Icon n="close" />
          </button>
        </div>
      )}
      <QuoteBar onExplain={sel => void send({ quotes: [sel], typed: 'Explain this.' })} />
      {showMenu && (
        <div className="slash-menu" role="listbox">
          {catalog == null && <div className="dim small pad">{t('composer.loadingCommands')}</div>}
          {matches.map(c => (
            <button key={`${c.kind}:${c.name}`} className="slash-item" onMouseDown={e => e.preventDefault()} onClick={() => pick(c)}>
              <span className="slash-name">
                /{c.name}
                {c.kind === 'skill' && <span className="tag">skill</span>}
              </span>
              <span className="slash-desc">{c.desc}</span>
            </button>
          ))}
        </div>
      )}
      {quotes.length > 0 && (
        <div className="attach-row quote-row">
          {quotes.map((q, i) => (
            <span key={`${i}-${q.slice(0, 20)}`} className="chip quote-chip">
              <Icon n="quote" size={13} />
              <span className="quote-chip-text">{q.replace(/\s+/g, ' ').slice(0, 60)}{q.length > 60 ? '…' : ''}</span>
              <button className="attach-x" aria-label="Remove quote" onClick={() => { haptic(); removeQuote(i) }}>
                <Icon n="close" />
              </button>
            </span>
          ))}
        </div>
      )}
      {(attachments.length > 0 || attaching > 0) && (
        <div className="attach-row">
          {attachments.map((a, i) => (
            a.preview ? (
              <span key={`${a.path || a.name}-${i}`} className="attach-thumb">
                <img src={a.preview} alt={a.name} />
                <button className="attach-x" aria-label={`Remove ${a.name}`} onClick={() => detach(a)}><Icon n="close" /></button>
              </span>
            ) : (
            <span key={`${a.path || a.name}-${i}`} className="chip attach-chip">
              <Icon n={a.kind === 'image' ? 'image' : 'clip'} /> <span className="attach-name">{a.name}</span>
              <button className="attach-x" aria-label={`Remove ${a.name}`} onClick={() => detach(a)}>
                <Icon n="close" />
              </button>
            </span>
            )
          ))}
          {attaching > 0 && (
            <span className="chip">
              <Spinner small /> {t('composer.attaching')}
            </span>
          )}
          {attachments.length > 1 && (
            <button
              className="mini"
              onClick={() => {
                haptic()
                clearAttachments().catch(err => toast(errText(err), 'error'))
              }}
            >
              clear
            </button>
          )}
        </div>
      )}
      {live !== 'off' && <StatusLine />}
      {live !== 'off' && (
        <div className={`live-bar live-${live}`}>
          <span className="live-dot" />
          <div className="live-text">
            <div className="live-phase">
              Live · {liveMuted ? 'Mic muted' : live === 'listening' ? 'Listening…' : live === 'thinking' ? 'Hermux is thinking…' : 'Hermux is speaking…'}
            </div>
            {liveMuted ? (
              <div className="live-hint">Replies are still read aloud</div>
            ) : live === 'listening' && livePartial ? (
              <div className="live-partial">{livePartial}</div>
            ) : live === 'speaking' ? (
              <div className="live-hint">{bargeInAvailable() ? 'Talk or tap Interrupt to cut in' : 'Tap Interrupt to talk'}</div>
            ) : (
              <div className="live-hint">Pause for {fmtPause(getLivePause())} to send</div>
            )}
          </div>
          <AutoButton hideWhenOff compact />
          {live === 'speaking' && (
            // Cut the reading short and listen now (talking over Hermes does the same when barge-in is on).
            <button className="btn live-interrupt" onClick={() => { haptic(); interruptLive() }}>
              Interrupt
            </button>
          )}
          <button
            className={`live-mute${liveMuted ? ' on' : ''}`}
            aria-label={liveMuted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={liveMuted}
            onClick={() => {
              haptic()
              setLiveMute(!liveMuted)
            }}
          >
            <Icon n={liveMuted ? 'micOff' : 'mic'} size={20} />
          </button>
          <button className="btn danger" onClick={() => { haptic(); stopLive() }}>
            End
          </button>
        </div>
      )}
      {live === 'off' && (
        // The tray (Tray.tsx): the live status line and, under it, the model Hermes reports for this chat
        // (session.info), or the profile default before a chat exists, with the Auto button, the last reply's speed and
        // the context ring. Closed, nothing in it is rendered.
        <TrayBody open={tray.open} tucked={tray.mode === 'tucked'}>
          <StatusLine />
          {!showMenu && (
            <div className="model-row">
              <button className="model-chip" aria-label={modelAria} onClick={() => { haptic(); setState({ sheet: 'model' }) }} disabled={offline}>
                <ModelLogo model={model} provider={provider} size={13} />
                {/* Keyed by their values: a new model or level arrives softly (agent-motion.css). */}
                <span className="model-chip-name" key={model || ''}>{model ? model.replace(/^.*\//, '') : t('composer.chooseModel')}</span>
                {effort && model ? <span className="model-chip-effort" key={effort}>{EFFORT_SHORT[effort] ?? effort}</span> : null}
              </button>
              <AutoButton />
              <LastSpeed />
              <ContextRing />
            </div>
          )}
        </TrayBody>
      )}
      <div className={`composer${live !== 'off' ? ' composer-hidden' : ''}${expanded ? ' expanded' : ''}`}>
        <EdgeLight state={composerLight(running, subAgentsRun, waiting)} still={bgHere} />
        {live === 'off' && (expanded || overflows) && (
          <button
            className="icon-btn composer-expand"
            aria-label={expanded ? 'Shrink the text box' : 'Expand the text box'}
            aria-expanded={expanded}
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              haptic()
              setExpanded(x => !x)
              ta.current?.focus()
            }}
          >
            <Icon n={expanded ? 'shrink' : 'expand'} size={16} />
          </button>
        )}
        <button className="icon-btn" aria-label={t('composer.add')} onClick={() => { haptic(); void loadModalsUi().catch(() => {}); setAttachMenu(true) }} disabled={offline}>
          <Icon n="plus" size={22} />
        </button>
        <input
          ref={photoInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={e => {
            const files = Array.from(e.target.files || [])
            e.target.value = ''
            void addFiles(files)
          }}
        />
        <input
          ref={cameraInput}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={e => {
            const files = Array.from(e.target.files || [])
            e.target.value = ''
            void addFiles(files)
          }}
        />
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={e => {
            const files = Array.from(e.target.files || [])
            e.target.value = ''
            void addFiles(files)
          }}
        />
        {attachMenu && (
          <PickerSheet
            title={t('composer.add')}
            quickActions={attachActions}
            options={[
              {
                value: 'model',
                label: model ? model.replace(/^.*\//, '') : t('composer.chooseModel'),
                sub: `Model${effort ? ` · ${({ medium: 'medium', minimal: 'minimal' } as Record<string, string>)[effort] ?? effort} reasoning` : ''}`,
                icon: model && resolveModelBrand(model, provider) ? <ModelLogo model={model} provider={provider} size={18} /> : 'sparkles',
                chevron: true
              },
              {
                value: 'connectors',
                label: t('composer.connectors'),
                sub: t('composer.connectorsSub'),
                icon: 'plug',
                chevron: true
              },
              ...(text.trim() ? [{ value: 'stash', label: t('composer.stashDraft'), sub: t('composer.stashDraftSub'), icon: 'archive' }] : []),
              ...(stashList.length ? [{ value: 'stashes', label: t('composer.stashedDraftsCount', { count: stashList.length }), sub: stashList[0].text.trim().slice(0, 50), icon: 'layers', chevron: true }] : [])
            ]}
            value=""
            onPick={v => {
              if (v === 'model') setState({ sheet: 'model' })
              else if (v === 'connectors') {
                if (lockView()) askUnlock('Unlock the phone to manage connectors')
                else setConnectorsMenu(true)
              } else if (v === 'stash') stashDraft()
              else if (v === 'stashes') setStashMenu(true)
              else (v === 'camera' ? cameraInput : v === 'photo' ? photoInput : fileInput).current?.click()
            }}
            onClose={() => setAttachMenu(false)}
          />
        )}
        {connectorsMenu && (
          <QuickConnectorsSheet
            profile={getState().active?.profile || profile}
            onClose={() => setConnectorsMenu(false)}
          />
        )}
        <button
          className="icon-btn"
          aria-label={t('composer.commands')}
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            const el = ta.current
            const at = el ? el.selectionStart : text.length
            if (!(slashQuery != null)) {
              const ins = at > 0 && !/\s/.test(text[at - 1]) ? ' /' : '/'
              setText(text.slice(0, at) + ins + text.slice(at))
              setCaret(at + ins.length)
              requestAnimationFrame(() => el?.setSelectionRange(at + ins.length, at + ins.length))
            }
            el?.focus()
          }}
          disabled={offline}
        >
          /
        </button>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder}
          disabled={!settled}
          onChange={e => {
            const next = e.target.value
            const pos = e.target.selectionStart
            setText(next)
            if (next.includes('/') || slashQuery != null || dict.current) setCaret(pos)
            reanchor(next, pos)
          }}
          onSelect={e => {
            const el = e.currentTarget
            const d = dict.current
            if (el.value.includes('/') || slashQuery != null || d) setCaret(el.selectionStart)
            if (!d || el.selectionStart !== el.selectionEnd || el.selectionStart === d.caret) return
            // Cursor moved by hand: drop the half-recognised phrase (it comes back whole, at the new spot).
            let v = el.value
            let at = el.selectionStart
            if (d.live) {
              const s0 = d.pre.length + (d.pre && !/\s$/.test(d.pre) ? 1 : 0)
              const s1 = s0 + d.live.length
              v = v.slice(0, s0) + v.slice(s1)
              at = at >= s1 ? at - d.live.length : Math.min(at, s0)
              pendingCaret.current = at
              setText(v)
            }
            reanchor(v, at)
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send(undefined, running ? 'queue' : 'send')
            }
          }}
        />
        {!text.trim() && !quotes.length && !running && !listening && liveAvailable() && (
          <button key="live"
            className="send live-btn"
            aria-label={t('composer.liveConversation')}
            title={`Live: talk, pause ${fmtPause(getLivePause())} to send, Hermux answers out loud`}
            disabled={busy || offline}
            onClick={() => {
              haptic()
              startLive()
            }}
          >
            <Icon n="audioLines" size={20} strokeWidth={2.2} />
          </button>
        )}
        {!text.trim() && !quotes.length && !running && !subAgentsRun && !listening && voiceInputAvailable() ? (
          <button key="mic"
            className="send mic"
            aria-label={t('composer.dictate')}
            disabled={busy || offline}
            onClick={() => {
              haptic()
              const el = ta.current
              const at = el && document.activeElement === el ? el.selectionStart : text.length
              dict.current = { pre: text.slice(0, at), post: text.slice(at), live: '', caret: at }
              startListening((kind, t) => {
                // Keeps listening until you stop it: each finished phrase is inserted at the cursor, the live one shown there.
                if (kind === 'final') dictate(t, true)
                else if (kind === 'partial') dictate(t, false)
                else if (kind === 'error') toast(voiceErrorText(t), 'error', 8000)
                else if (kind === 'end') dict.current = null // no focus() here: it popped the keyboard up over the Send button
              })
            }}
          >
            <Icon n="mic" size={20} />
          </button>
        ) : listening ? (
          <button key="mic-on" className="send mic on" aria-label={t('composer.stopDictation')} onClick={() => { haptic(); stopListening() }}>
            <span className="stop-square" />
          </button>
        ) : (running || subAgentsRun) && !text.trim() && !quotes.length ? (
          <button key="stop" className="send stop" aria-label={t('composer.stop')} disabled={!settled || !!opening} onClick={() => {
            if (!viewSettled(getState()) || getState().opening) return
            haptic()
            // Stopping work that goes on without a reply is an action: over the lock screen it waits for an unlock.
            if (!running && lockView()) return askUnlock('Unlock the phone to stop this')
            void interrupt()
          }}>
            <span className="stop-square" />
          </button>
        ) : running ? (
          <Fragment key="run">
            <button className="send steer" aria-label={t('composer.steer')} title="Send into the running task now" onClick={() => void send()} disabled={busy || !settled || !!opening}>
              {t('composer.steer')}
            </button>
            <button
              className="send queue"
              aria-label={queue.items.length >= QUEUE_MAX ? 'Queue (full)' : attachments.length ? 'Queue (remove attachments first)' : t('composer.queue')}
              title="Send after the running reply ends"
              onClick={() => void send(undefined, 'queue')}
              disabled={busy || !settled || !!opening || !chatId || text.trimStart().startsWith('/') || attachments.length > 0 || queue.items.length >= QUEUE_MAX}
            >
              <Icon n="clock" size={14} />
              <span>{t('composer.queue')}</span>
            </button>
          </Fragment>
        ) : (
          <button key="send" className="send" aria-label={conn !== 'open' ? t('composer.sendOffline') : t('composer.send')} onClick={() => void send()} disabled={(!text.trim() && !quotes.length) || busy || !settled || !!opening}>
            <Icon n="send" size={20} />
          </button>
        )}
      </div>
      {stashMenu && (
        <StashSheet
          items={stashList}
          onSelect={pickStash}
          onEdit={updateStash}
          onDelete={removeStash}
          onClearAll={clearAllStashes}
          onClose={() => setStashMenu(false)}
        />
      )}
    </div>
  )
}

/** Small ring at the right end of the model row: how full the chat's context window is. Tap for the details sheet. */
function ContextRing() {
  const { t } = useLang()
  const ctx = useStore(s => s.active?.ctx)
  // Always there: an empty ring until the fill is known (a new chat, or Hermes has not reported it yet).
  const pct = ctx ? Math.min(100, Math.max(0, ctx.percent)) : 0
  const { dasharray, dashoffset } = ringDash(pct, 7)
  const label = pct > 0 && pct < 1 ? '<1' : String(Math.round(pct))
  return (
    <button className={`ctx-ring ${ctxLevel(pct)}`} aria-label={ctx ? t('composer.contextUsedAria', { pct: label }) : t('composer.contextUnknownAria')} onClick={() => { haptic(); setState({ sheet: 'context' }) }}>
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" fill="none" strokeWidth="2.5">
        <circle className="ctx-ring-track" cx="9" cy="9" r="7" />
        <circle className="ctx-ring-fill" cx="9" cy="9" r="7" strokeLinecap="round" strokeDasharray={dasharray} strokeDashoffset={dashoffset} transform="rotate(-90 9 9)" />
      </svg>
    </button>
  )
}

/** The text box's tallest size while it fits its text (styles.css `.composer textarea` holds the same). */
const BOX_MAX = 180

/** Gives the expanded box the room between the top bar and the rest of the bottom bar (at least BOX_MAX): what the
 *  screen has, less anything in between that cannot shrink (the new chat's heading keeps its padding). */
function fitExpanded(el: HTMLTextAreaElement): void {
  const stage = el.closest('.stage')
  const bottom = el.closest('.bar-bottom')
  const top = stage?.querySelector('.bar-top')
  if (!stage || !bottom) return
  // Single read pass: derive non-textarea bottom chrome from current geometry, then write final height once.
  const stageRect = stage.getBoundingClientRect()
  const bottomRect = bottom.getBoundingClientRect()
  const elRect = el.getBoundingClientRect()
  const topH = top ? top.getBoundingClientRect().height : 0
  const rest = Math.max(0, bottomRect.height - elRect.height)
  const room = Math.floor(stageRect.height - topH - rest - 12)
  el.style.height = `${Math.max(BOX_MAX, room)}px`
}
