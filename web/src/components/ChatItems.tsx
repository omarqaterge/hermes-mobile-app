import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { type ChatItem, toast } from '../store'
import { branchAt, filesOf, imagesOf, resendFrom, retryTurn, type MsgFile, type MsgImage } from '../gateway'
import { Markdown } from './Markdown'
import { isPhoneDataCall, useTainted } from '../phone-data-taint'
import { lockView, onLockView } from '../lockview'
import { copyRich, copyText, haptic } from '../bridge'
import { Chevron, Collapse, PickerSheet } from './ui'
import { toggleSpeak, useVoice } from '../voice'
import { splitQuote } from '../quote'
import { api } from '../api'
import { Lightbox, Media } from './Media'
import { DiffView, looksLikeDiff } from './Diff'
import { fmtDuration, formatOutput, memoryDiff, phoneAppLabel, plainText } from '../text'
import { runLabel, type ToolRun } from '../fold'
import { thoughtSecs, wholeTime, workLabel, type TurnWork } from '../turnfold'
import { commandLabel, stepMark, stepWord, thoughtLine, todoSteps, toolTitle } from '../toolsay'
import { Spinner } from './Spinner'
import { Linked } from './Linked'
import { VideoEmbeds } from './VideoEmbed'
import { Icon, type IconName } from './icons'
import { cascade, lessMotion, pauseWhenHidden, railCascadeClass } from '../motion'
import { justSent, toolLive, type RailPos } from '../agentmotion'
import { DrawnMark, ThinkOrb, useStepEnd } from './AgentMotion'
import { useStreamTail } from '../stream-tail'

// Stored outputs fetched for cards restored from history (resumed transcripts omit them).
const MAX_OUTPUT_CACHE = 50
const outputCache = new Map<string, string>()
function getCachedOutput(id: string): string | null {
  const v = outputCache.get(id)
  if (v === undefined) return null
  outputCache.delete(id)
  outputCache.set(id, v)
  return v
}
function setCachedOutput(id: string, value: string): void {
  outputCache.delete(id)
  outputCache.set(id, value)
  if (outputCache.size > MAX_OUTPUT_CACHE) {
    const first = outputCache.keys().next().value
    if (first !== undefined) outputCache.delete(first)
  }
}
// Ids we made up (`newId`) for tool rows without a tool_call_id. Real ids vary by provider: `call_…`, `toolu_…`.
const LOCAL_ID = /^[a-z]-[0-9a-z]+-\d+$/

const DIFF_DUP_ARGS = new Set(['content', 'old_string', 'new_string', 'patch', 'diff', 'old_text', 'new_text', 'operations'])

const TOOL_ICONS: Record<string, IconName> = {
  terminal: 'terminal',
  execute_code: 'play',
  read_file: 'file',
  write_file: 'pencil',
  patch: 'pencil',
  search_files: 'search',
  web_search: 'globe',
  web_extract: 'globe',
  browser_navigate: 'compass',
  skill_view: 'sparkles',
  skills_list: 'sparkles',
  memory: 'brain',
  todo: 'checklist',
  delegate_task: 'subagent',
  clarify: 'help',
  vision_analyze: 'eye',
  image_generate: 'palette',
  send_message: 'mail',
  phone_app: 'phone'
}

function argsPreview(args?: Record<string, unknown> | null): string {
  if (!args) return ''
  const first = args.command ?? args.path ?? args.query ?? args.url ?? args.name ?? args.goal
  return typeof first === 'string' ? first : ''
}

function railCls(rail?: RailPos, active?: boolean, down?: boolean, wait?: boolean, joinTop?: boolean, padBottom?: boolean): string {
  if (!rail) return ''
  return ` rail-row${active ? ' rail-active' : ''}${down ? ' rail-down' : ''}${wait ? ' rail-wait' : ''}${joinTop ? ' rail-join' : ''}${padBottom ? ' rail-pad' : ''}`
}

/** `live`: this is the one running step whose words shimmer (agentmotion.ts liveStep). */
export const ToolCard = memo(function ToolCard({
  item,
  live = false,
  rail,
  railActive = false,
  railDown = false,
  railWait = false,
  railCascade,
  joinTop = false,
  padBottom = false
}: {
  item: Extract<ChatItem, { kind: 'tool' }>
  live?: boolean
  rail?: RailPos
  railActive?: boolean
  railDown?: boolean
  railWait?: boolean
  railCascade?: number
  joinTop?: boolean
  padBottom?: boolean
}) {
  const [open, setOpen] = useState(false)
  // A step seen running that ends draws its tick or its cross once (agent-motion.css); one read from history does not.
  const ended = useStepEnd(toolLive(item.status), item.status === 'error')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => (live && root.current ? pauseWhenHidden(root.current) : undefined), [live])
  const [stored, setStored] = useState<string | null>(() => getCachedOutput(item.id))
  const [loadingOut, setLoadingOut] = useState(false)
  useEffect(() => {
    if (!open || item.resultText || stored != null || item.status !== 'done' || LOCAL_ID.test(item.id)) return
    setLoadingOut(true)
    api<{ content: string; truncated?: boolean }>('GET', `/api/plugins/hermes-mobile/tool-result?id=${encodeURIComponent(item.id)}`)
      .then(r => {
        const v = (r.content || '') + (r.truncated ? '\n… (truncated)' : '')
        setCachedOutput(item.id, v)
        setStored(v)
      })
      .catch(() => setStored(''))
      .finally(() => setLoadingOut(false))
  }, [open, item.id, item.resultText, item.status, stored])
  const rawOut = item.resultText || stored || ''
  const out = rawOut ? formatOutput(rawOut) : null
  // Media produced by a tool (image generation, screenshots, recordings…).
  // A phone_data result holds the user's own text (an SMS can carry a URL): plain text only, so opening the card
  // never fetches an image and no link in it can be tapped (including when bridged through `tool_call`).
  const plain = isPhoneDataCall(item)
  const T = (text: string) => (plain ? text : <Linked text={text} />)
  const mediaSrc = plain ? null :
    /(https?:\/\/[^\s"')]+\.(?:png|jpe?g|webp|gif|mp4|webm|mp3|m4a|wav)|(?:\/|~\/)[^\s"')]+\.(?:png|jpe?g|webp|gif|mp4|webm|mp3|m4a|wav))/i.exec(rawOut)?.[1] || null
  const label = item.context || (item.name === 'phone_app' ? phoneAppLabel(item.args) : '') || commandLabel(item) || argsPreview(item.args) || ''
  const title = toolTitle(item)
  const steps = todoSteps(item)
  const stepsDone = steps?.filter(t => t.status === 'completed' || t.status === 'done').length ?? 0
  const memDiff = item.name === 'memory' && item.status !== 'error' ? memoryDiff(item.args, rawOut) : undefined
  // With a diff on screen, the file body / replaced strings in the args are just a noisier copy.
  const hasDiff = Boolean(item.inlineDiff || out?.diff || memDiff)
  const args = steps ? null : item.args && hasDiff ? Object.fromEntries(Object.entries(item.args).filter(([k]) => !DIFF_DUP_ARGS.has(k))) : item.args
  const icon = TOOL_ICONS[item.name] || 'tool'
  let sec = 0
  return (
    <div
      ref={root}
      className={`tool tool-${item.status}${item.risk ? ' tool-risk' : ''}${live ? ' step-live' : ''}${ended === 'failed' ? ' step-failed' : ''}${railCls(rail, railActive, railDown, railWait, joinTop, padBottom)}${railCascadeClass(rail, railCascade)}`}
      data-rail={rail}
      style={rail && railCascade !== undefined ? cascade(railCascade) : undefined}
    >
      <button className="tool-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="tool-icon"><Icon n={icon} /></span>
        <span className="tool-name" title={item.name}>{title}</span>
        <span className="tool-label">{steps?.length ? `${stepsDone}/${steps.length} done` : label}</span>
        <span className="tool-state">
          {item.status === 'generating' || item.status === 'running' ? <Spinner /> : null}
          {item.status === 'done' ? (
            fmtDuration(item.duration) ? (
              <>
                <DrawnMark kind="done" draw={ended === 'done'} />
                <span>{fmtDuration(item.duration)}</span>
              </>
            ) : (
              <DrawnMark kind="done" draw={ended === 'done'} label="done" />
            )
          ) : null}
          {item.status === 'error' ? <DrawnMark kind="failed" draw={ended === 'failed'} label="failed" /> : null}
        </span>
      </button>
      <Collapse open={open}>
        <div className="tool-body">
          {item.risk && <div className="tool-risk-note cascade-sub" style={cascade(sec++)}><Icon n="warning" /> {item.risk}</div>}
          {steps && steps.length > 0 && (
            <ul className="tool-steps">
              {steps.map((t, i) => (
                <li key={i} className={`todo-${t.status} cascade-sub`} style={cascade(sec++)}>
                  <span className="step-mark"><Icon n={stepMark(t.status)} label={stepWord(t.status)} /></span> {T(t.content)}
                </li>
              ))}
            </ul>
          )}
          {args && Object.keys(args).length > 0 && (
            <div className="cascade-sub" style={cascade(sec++)}>
              <div className="tool-section">Arguments<span className="dim tool-raw">{item.name}</span></div>
              <pre className="tool-pre">{T(JSON.stringify(args, null, 2))}</pre>
            </div>
          )}
          {item.summary && (
            <div className="cascade-sub" style={cascade(sec++)}>
              <div className="tool-section">Summary</div>
              <div className="tool-text">{T(item.summary)}</div>
            </div>
          )}
          {item.inlineDiff && (
            <div className="cascade-sub" style={cascade(sec++)}>
              <div className="tool-section">Diff</div>
              <DiffView text={item.inlineDiff} />
            </div>
          )}
          {memDiff && !item.inlineDiff && (
            <div className="cascade-sub" style={cascade(sec++)}>
              <div className="tool-section">Diff</div>
              <DiffView text={memDiff} />
            </div>
          )}
          {mediaSrc && <div className="cascade-sub" style={cascade(sec++)}><Media src={mediaSrc} /></div>}
          {out?.diff && !item.inlineDiff && (
            <div className="cascade-sub" style={cascade(sec++)}>
              <div className="tool-section">Diff</div>
              <DiffView text={out.diff} />
            </div>
          )}
          {out && (out.text || !out.diff) && !steps?.length && (
            <div className="cascade-sub" style={cascade(sec++)}>
              <div className="tool-section">
                Output{out.meta ? <span className="dim"> · {out.meta}</span> : null}
                <button className="mini" onClick={() => void copyText(out.text)}>
                  Copy
                </button>
              </div>
              {looksLikeDiff(out.text) ? (
                <DiffView text={out.text} />
              ) : (
                <pre className="tool-pre">{T(out.text.length > 20000 ? out.text.slice(0, 20000) + '\n…' : out.text)}</pre>
              )}
            </div>
          )}
          {!out && loadingOut && <div className="tool-text dim cascade-sub" style={cascade(sec++)}>Loading output…</div>}
          {!out && !loadingOut && !item.summary && item.status === 'done' && stored !== null && <div className="tool-text dim cascade-sub" style={cascade(sec++)}>No output recorded</div>}
        </div>
      </Collapse>
    </div>
  )
})

/** The line a folded run of tool calls shows: icons of the tools used, "Ran 2 commands and read 3 files · 42s", a chevron. */
export const ToolRunHead = memo(function ToolRunHead({
  id,
  run,
  open,
  onToggle,
  live = false,
  rail,
  railActive = false,
  railDown = false,
  railWait = false,
  railCascade,
  railHeadReveal = false
}: {
  id: string
  run: ToolRun
  open: boolean
  onToggle: (id: string) => void
  live?: boolean
  rail?: RailPos
  railActive?: boolean
  railDown?: boolean
  railWait?: boolean
  railCascade?: number
  railHeadReveal?: boolean
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => (live && ref.current ? pauseWhenHidden(ref.current) : undefined), [live])
  return (
    <button
      ref={ref}
      className={`tool-run${run.running ? ' running' : ''}${live ? ' step-live' : ''}${railCls(rail, railActive, railDown, railWait)}${railCascadeClass(rail, railCascade, railHeadReveal)}`}
      data-rail={rail}
      style={rail && !railHeadReveal && railCascade !== undefined ? cascade(railCascade) : undefined}
      aria-expanded={open}
      onClick={() => { haptic(); onToggle(id) }}
    >
      <span className="tool-run-icons" aria-hidden="true">
        {run.names.slice(0, 4).map(n => (
          <span key={n} className="tool-icon"><Icon n={TOOL_ICONS[n] || 'tool'} /></span>
        ))}
      </span>
      <span className="tool-run-label">
        {runLabel(run)}
        {run.errors ? <span className="tool-run-err"> · {run.errors} failed</span> : null}
        <span className="tool-run-names">{run.names.join(', ')}</span>
      </span>
      {run.running ? <Spinner small /> : null}
      <span className="chev" aria-hidden="true"><Chevron open={open} /></span>
    </button>
  )
}, (a, b) =>
  a.id === b.id &&
  a.open === b.open &&
  a.onToggle === b.onToggle &&
  a.live === b.live &&
  a.rail === b.rail &&
  a.railActive === b.railActive &&
  a.railDown === b.railDown &&
  a.railWait === b.railWait &&
  a.railCascade === b.railCascade &&
  a.railHeadReveal === b.railHeadReveal &&
  a.run.start === b.run.start &&
  a.run.end === b.run.end &&
  a.run.running === b.run.running &&
  a.run.errors === b.run.errors &&
  a.run.tools === b.run.tools &&
  a.run.secs === b.run.secs &&
  a.run.summary === b.run.summary &&
  runLabel(a.run) === runLabel(b.run) &&
  a.run.names.join() === b.run.names.join()
)

/** The line a finished turn's work folds into (turnfold.ts): the tools' icons, "Worked 1m 20s · 14 steps", " · 1 failed"
 *  in the error colour, a chevron. A tap opens the turn to exactly what it showed before; another closes it. */
export const TurnWorkHead = memo(function TurnWorkHead({
  work,
  open,
  onToggle,
  arrive = false,
  rail,
  railDown = false,
  railWait = false,
  railHeadReveal = false
}: {
  work: TurnWork
  open: boolean
  onToggle: (w: TurnWork, wasOpen: boolean) => void
  arrive?: boolean
  rail?: RailPos
  railDown?: boolean
  railWait?: boolean
  railHeadReveal?: boolean
}) {
  return (
    <button
      className={`turn-work${arrive ? ' arrive' : ''}${railCls(rail, false, railDown, railWait)}${railCascadeClass(rail, undefined, railHeadReveal)}`}
      data-rail={rail}
      aria-expanded={open}
      onClick={() => { haptic(); onToggle(work, open) }}
    >
      <span className="tool-run-icons" aria-hidden="true">
        {work.names.slice(0, 4).map(n => (
          <span key={n} className="tool-icon"><Icon n={TOOL_ICONS[n] || 'tool'} /></span>
        ))}
      </span>
      <span className="turn-work-label">
        {workLabel(work)}
        {work.failed ? <span className="turn-work-err"> · {work.failed} failed</span> : null}
      </span>
      <span className="chev" aria-hidden="true"><Chevron open={open} /></span>
    </button>
  )
}, (a, b) =>
  // The turns are worked out again on every streamed batch: a line whose words did not change is not drawn again.
  a.open === b.open && a.arrive === b.arrive && a.onToggle === b.onToggle && a.rail === b.rail && a.railDown === b.railDown && a.railWait === b.railWait && a.railHeadReveal === b.railHeadReveal &&
  a.work.key === b.work.key && a.work.head === b.work.head && a.work.firstFailed === b.work.firstFailed &&
  workLabel(a.work) === workLabel(b.work) && a.work.failed === b.work.failed && a.work.names.join() === b.work.names.join())

/** Mounts inside `<Collapse open={open}>` only when open; staggers each top-level Markdown block with `.cascade-sub`. */
function ReasoningBody({ text, live, guard }: { text: string; live: boolean; guard: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const md = ref.current?.querySelector(':scope > .md')
    if (!md) return
    let idx = 0
    for (const child of Array.from(md.children)) {
      if (!(child instanceof HTMLElement)) continue
      child.classList.add('cascade-sub')
      child.style.setProperty('--cascade-i', String(Math.min(idx++, 8)))
    }
  }, [])
  return (
    <div ref={ref} className="reasoning-body">
      <Markdown text={text} streaming={live} guard={guard} />
    </div>
  )
}

/** A reply's thought. Live: "Thinking…" and a peek at its latest line. Finished and closed: "Thought for 12s" (when the
 *  page watched it stream, else "Thoughts") with its first line after it on the same row while there is room. */
function Reasoning({
  text,
  live,
  secs,
  still = false,
  guard = false,
  rail,
  railActive = false,
  railDown = false,
  railWait = false,
  railCascade,
  reveal = false,
  withReply = false
}: {
  text: string
  live: boolean
  secs?: number
  still?: boolean
  guard?: boolean
  rail?: RailPos
  railActive?: boolean
  railDown?: boolean
  railWait?: boolean
  railCascade?: number
  reveal?: boolean
  withReply?: boolean
}) {
  const [open, setOpen] = useState(false)
  const settled = useStepEnd(live, false) // the thought ended on screen: the orb gives way to the brain mark softly
  if (!text.trim()) return null
  const hasRailCascade = Boolean(rail && railCascade !== undefined)
  const style = railCascade !== undefined && (reveal || hasRailCascade) ? cascade(railCascade) : undefined
  return (
    <div
      className={`reasoning${open ? ' open' : ''}${withReply ? ' reasoning-above-reply' : ''}${reveal ? ' turn-reveal' : ''}${railCls(rail, railActive, railDown, railWait)}${railCascadeClass(rail, railCascade)}`}
      data-rail={rail}
      style={style}
    >
      <button className="reasoning-head" onClick={() => setOpen(o => !o)}>
        <span className={`reasoning-dot${settled ? ' settled' : ''}`}>{live ? <ThinkOrb still={still} /> : <Icon n="brain" size={16} />}</span>
        <span className="reasoning-title">{live ? 'Thinking…' : secs !== undefined ? `Thought for ${wholeTime(secs)}` : 'Thoughts'}</span>
        {!live && !open ? <span className="reasoning-line" aria-hidden="true">{thoughtLine(text)}</span> : null}
        <span className="chev"><Chevron open={open} /></span>
      </button>
      <Collapse open={open}><ReasoningBody text={text} live={live} guard={guard} /></Collapse>
      {live && !open ? <div className="reasoning-peek">{thoughtLine(text, true)}</div> : null}
    </div>
  )
}

function run(fn: () => Promise<void>): void {
  haptic()
  fn().catch(e => toast(e instanceof Error ? e.message : String(e), 'error'))
}

function IconBtn({ label, icon, filled, onClick, disabled }: { label: string; icon: IconName; filled?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button className="icon-act" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon n={icon} size={17} className={filled ? 'filled' : undefined} />
    </button>
  )
}

/** The rendered message as clean HTML (no buttons or widgets), for pasting into Docs, Gmail, Notes… */
function richHtml(root: Element | null | undefined): string {
  const src = root?.querySelector(':scope > .md')
  if (!src) return ''
  const c = src.cloneNode(true) as HTMLElement
  c.querySelectorAll('button, svg, .codeblock-bar, .caret, script, style, [aria-hidden="true"]').forEach(e => e.remove())
  c.querySelectorAll('[class]').forEach(e => e.removeAttribute('class'))
  c.querySelectorAll('[style]').forEach(e => e.removeAttribute('style'))
  return c.innerHTML
}

function CopyBtn({ text, choose }: { text: string; choose?: boolean }) {
  const [done, setDone] = useState(false)
  const [menu, setMenu] = useState(false)
  const btn = useRef<HTMLDivElement>(null)
  const flash = () => {
    haptic()
    setDone(true)
    setTimeout(() => setDone(false), 1200)
  }
  return (
    <div ref={btn} style={{ display: 'contents' }}>
      <IconBtn
        label="Copy"
        icon={done ? 'check' : 'copy'}
        onClick={() => {
          if (choose) return setMenu(true)
          void copyText(text)
          flash()
        }}
      />
      {menu && (
        <PickerSheet
          title="Copy reply"
          value=""
          options={[
            { value: 'text', label: 'Text only', sub: 'Plain words, no formatting marks' },
            { value: 'rich', label: 'With formatting', sub: 'Headings, bold, lists and tables when pasted into Docs, Gmail, Notes…' }
          ]}
          onPick={v => {
            if (v === 'text') void copyText(plainText(text))
            else {
              const html = richHtml(btn.current?.closest('.msg'))
              void (html ? copyRich(text, html) : copyText(text))
            }
            flash()
          }}
          onClose={() => setMenu(false)}
        />
      )}
    </div>
  )
}

/** True while the app is shown over the lock screen (lockview.ts), for hiding what starts a turn. */
const useLocked = (): boolean => useSyncExternalStore(onLockView, lockView)

function UserMsg({ item, actions, busy }: { item: Extract<ChatItem, { kind: 'user' }>; actions: boolean; busy: boolean }) {
  const [editing, setEditing] = useState(false)
  // Over the lock screen there is no Edit (it starts a turn): the button goes, and an edit box left open closes.
  const locked = useLocked()
  useEffect(() => {
    if (locked) setEditing(false)
  }, [locked])
  const [draft, setDraft] = useState(item.text)
  const [keep, setKeep] = useState<MsgImage[]>(() => imagesOf(item)) // photos sent again with the edit
  const [keepFiles, setKeepFiles] = useState<MsgFile[]>(() => filesOf(item)) // files sent again with the edit
  const time = useTimeTap(item.at)
  // The message the composer just sent lifts out of it once (agent-motion.css); history never moves.
  const [arrives] = useState(() => justSent(item.at))
  const quoted = splitQuote(item.text)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ta.current
    if (!editing || !el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [editing, draft])
  if (editing)
    return (
      <div className="msg user editing">
        {keepFiles.length > 0 && (
          <div className="attach-row edit-files">
            {keepFiles.map((f, i) => (
              <span key={`${f.ref}-${i}`} className="chip attach-chip">
                <Icon n="clip" /> {f.name}
                <button className="attach-x" aria-label={`Remove ${f.name}`} onClick={() => setKeepFiles(k => k.filter((_, j) => j !== i))}>
                  <Icon n="close" />
                </button>
              </span>
            ))}
          </div>
        )}
        {keep.length > 0 && (
          <div className="attach-row edit-images">
            {keep.map(im => (
              <div key={im.path} className="attach-thumb">
                {im.url && /^(?:blob:|data:image\/)/i.test(im.url.trim()) ? (
                  <img src={im.url} alt={im.name} />
                ) : (
                  <Media src={im.path || im.url || ''} alt={im.name} />
                )}
                <button className="attach-x" aria-label={`Remove ${im.name}`} onClick={() => setKeep(k => k.filter(x => x.path !== im.path))}>
                  <Icon n="close" />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          className="edit-box"
          value={draft}
          autoFocus
          onChange={e => setDraft(e.target.value)}
          // Keep Cancel/Send visible once the keyboard has resized the view.
          onFocus={e => {
            const el = e.currentTarget.parentElement
            setTimeout(() => el?.scrollIntoView({ block: 'end', behavior: lessMotion() ? 'auto' : 'smooth' }), 350)
          }}
        />
        <div className="edit-bar">
          <button className="edit-cancel" onClick={() => setEditing(false)}>
            Cancel
          </button>
          <button
            className="edit-send"
            disabled={busy || !draft.trim()}
            onClick={() => {
              setEditing(false)
              run(() => resendFrom(item.id, draft, keep, keepFiles))
            }}
          >
            Send
          </button>
        </div>
      </div>
    )
  return (
    <div className={`msg user${arrives ? ' just-sent' : ''}`} onClick={time.toggle}>
      <div className="bubble">
        {item.images?.length || item.files?.length ? (
          <div className="attach-row">
            {item.images?.map((n, i) =>
              item.imageUrls?.[i] ? (
                <MsgThumb key={`i-${n}-${i}`} src={item.imageUrls[i]} alt={n} />
              ) : item.imagePaths?.[i] ? (
                <div key={`i-${n}-${i}`} className="msg-thumb-wrap">
                  <Media src={item.imagePaths[i]} alt={n} />
                </div>
              ) : (
                <span key={`i-${n}-${i}`} className="chip"><Icon n="image" /> {n}</span>
              )
            )}
            {item.files?.map(n => <span key={`f-${n}`} className="chip"><Icon n="clip" /> {n}</span>)}
          </div>
        ) : null}
        {quoted.quotes.map((q, i) => (
          <blockquote key={i} className="msg-quote">
            <Linked text={q} />
          </blockquote>
        ))}
        <Linked text={quoted.body} />
        <VideoEmbeds text={quoted.body} />
      </div>
      {time.node}
      {actions && (
        <div className="msg-actions user-actions">
          <CopyBtn text={item.text} />
          {!locked && (
            <IconBtn
              label="Edit"
              icon="pencil"
              disabled={busy}
              onClick={() => {
                setDraft(item.text)
                setKeep(imagesOf(item))
                setKeepFiles(filesOf(item))
                setEditing(true)
                haptic()
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** A photo I just sent: tap to see it full screen (zoom, Save, Share). */
function MsgThumb({ src, alt }: { src: string; alt: string }) {
  const [zoom, setZoom] = useState(false)
  return (
    <>
      <img
        className="msg-thumb"
        src={src}
        alt={alt}
        onClick={e => {
          e.stopPropagation()
          haptic()
          setZoom(true)
        }}
      />
      {zoom && <Lightbox src={src} url={src} alt={alt} onClose={() => setZoom(false)} />}
    </>
  )
}

function SpeakBtn({ id, text }: { id: string; text: string }) {
  const on = useVoice(v => v.speakingId === id)
  return (
    <IconBtn label={on ? 'Stop reading' : 'Read aloud'} icon={on ? 'square' : 'speaker'} filled={on} onClick={() => { haptic(); toggleSpeak(id, text) }} />
  )
}

/** `quiet`: the reply's thought is folded into its turn's line (turnfold.ts), so it is not drawn. */
export const ItemView = memo(function ItemView({
  item,
  actions = false,
  busy = false,
  quiet = false,
  live = false,
  rail,
  railActive = false,
  railDown = false,
  railWait = false,
  railCascade,
  reasoningReveal,
  joinTop = false,
  padBottom = false
}: {
  item: ChatItem
  actions?: boolean
  busy?: boolean
  quiet?: boolean
  live?: boolean
  rail?: RailPos
  railActive?: boolean
  railDown?: boolean
  railWait?: boolean
  railCascade?: number
  reasoningReveal?: number
  joinTop?: boolean
  padBottom?: boolean
}) {
  switch (item.kind) {
    case 'user':
      return <UserMsg item={item} actions={actions} busy={busy} />
    case 'assistant':
      return <AssistantMsg item={item} actions={actions} busy={busy} quiet={quiet} live={live} rail={rail} railActive={railActive} railDown={railDown} railWait={railWait} railCascade={railCascade} reasoningReveal={reasoningReveal} joinTop={joinTop} padBottom={padBottom} />
    case 'tool':
      return <ToolCard item={item} live={live} rail={rail} railActive={railActive} railDown={railDown} railWait={railWait} railCascade={railCascade} joinTop={joinTop} padBottom={padBottom} />
    case 'subagent':
      return null // drawn by its group (App.tsx, SubAgents.tsx)
    case 'notice':
      return (
        <div className={`notice notice-${item.level}`}>
          <Markdown text={item.text} />
        </div>
      )
  }
})

/** `live`: this reply is the one thing that moves besides the text box's light (its orb or its caret); otherwise both
 *  stand still (agentmotion.ts liveStep). */
function AssistantMsg({
  item,
  actions,
  busy,
  quiet,
  live,
  rail,
  railActive,
  railDown,
  railWait,
  railCascade,
  reasoningReveal,
  joinTop,
  padBottom
}: {
  item: Extract<ChatItem, { kind: 'assistant' }>
  actions: boolean
  busy: boolean
  quiet: boolean
  live: boolean
  rail?: RailPos
  railActive: boolean
  railDown: boolean
  railWait: boolean
  railCascade?: number
  reasoningReveal?: number
  joinTop: boolean
  padBottom: boolean
}) {
  const tail = useStreamTail(item.id, item.streaming)
  const text = tail?.text ? item.text + tail.text : item.text
  const reasoning = tail?.reasoning ? item.reasoning + tail.reasoning : item.reasoning
  const time = useTimeTap(item.streaming ? undefined : item.at)
  const tainted = useTainted() // the chat has read phone data: remote media waits for a tap, addresses are checked first
  const locked = useLocked() // over the lock screen there is no Retry (it starts a turn)
  // A reply seen streaming: `streaming` marks it while it is written, and once complete its actions settle in
  // (agent-motion.css). One read from history does not.
  const settled = useStepEnd(item.streaming, false)
  return (
        <div className={`msg assistant${item.streaming ? ' streaming' : settled ? ' settled' : ''}${joinTop ? ' rail-join' : ''}${padBottom ? ' rail-pad' : ''}`} onClick={time.toggle}>
          {!quiet && (
            <Reasoning
              text={reasoning}
              live={item.streaming && !text}
              still={!live}
              guard={tainted}
              secs={thoughtSecs(item.id)}
              rail={rail}
              railActive={railActive}
              railDown={railDown}
              railWait={railWait}
              railCascade={reasoningReveal ?? railCascade}
              reveal={reasoningReveal !== undefined}
              withReply={Boolean(text)}
            />
          )}
          {text && (rail && railCascade !== undefined && reasoningReveal === undefined ? (
            <div className="turn-reveal" style={cascade(railCascade)}><Markdown text={text} streaming={item.streaming} interactive guard={tainted} /></div>
          ) : (
            <Markdown text={text} streaming={item.streaming} interactive guard={tainted} />
          ))}
          {item.streaming && text && <span className={`caret${live ? '' : ' still'}`} />}
          {item.warning && <div className="warn-line"><Icon n="warning" /> {item.warning}</div>}
          {!item.streaming && text && actions && (
            <div className="msg-actions">
              <CopyBtn text={text} choose />
              <SpeakBtn id={item.id} text={text} />
              {!locked && (
                <>
                  <IconBtn label="Retry" icon="refresh" disabled={busy} onClick={() => run(() => retryTurn(item.id))} />
                  <IconBtn label="Branch" icon="branch" disabled={busy} onClick={() => run(() => branchAt(item.id))} />
                </>
              )}
              {item.meta && <span className="msg-meta">{item.meta}</span>}
            </div>
          )}
          {time.node}
        </div>
  )
}

/** Tap a message (not a link, button, code or selected text) to show when it was sent. */
function useTimeTap(at?: number): { toggle: (e: React.MouseEvent) => void; node: React.ReactNode } {
  const [show, setShow] = useState(false)
  const toggle = (e: React.MouseEvent) => {
    if (!at) return
    const t = e.target as Element
    if (t.closest('a, button, input, textarea, summary, pre, code, table, .katex, .media, svg, .msg-actions, .video-embed')) return
    if (String(window.getSelection?.() || '')) return
    setShow(v => !v)
  }
  let node: React.ReactNode = null
  if (show && at) {
    const d = new Date(at)
    const today = d.toDateString() === new Date().toDateString()
    node = (
      <div className="msg-time">
        {today ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
      </div>
    )
  }
  return { toggle, node }
}
