import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import type { ApprovalChoice, ClarifyQuestion } from '@hermes/shared/gateway-contract.generated'
import { answerRequest, rejectRequest, requestChat } from '../gateway'
import { useStore, type AppState } from '../store'
import { plainTitle } from './Title'
import { sheetCanAnswer, sheetShown, useLockView } from '../needsyou'
import { haptic } from '../bridge'
import { Linked } from './Linked'
import { phoneDataTextOf, phoneDataView, splitUntrusted } from '../phone-data-request'
import { tidyApprovalText } from '../text'
import { useBackHandler } from '../backstack'
import { ADVANCE_MS, nextStep } from '../clarify'
import { Icon } from './icons'
import { askerOf, quotedGoal } from '../subagents'
import { arrivedAt, subAgentAsks } from '../waiting'

/** Runs `answer` unless the tap came too soon after this sheet took over from another request (needsyou.ts). Refusing
 *  (Deny, Cancel) never goes through here. */
const confirming = (req: ServerRequest, answer: () => void) => (e: React.MouseEvent) => {
  if (sheetCanAnswer(req.id, e.timeStamp)) answer()
}

const CHOICE_LABEL: Record<ApprovalChoice, string> = {
  once: 'Allow once',
  session: 'Allow this session',
  always: 'Always allow',
  deny: 'Deny'
}

/** A phone-data read (contacts, calendar, calls, messages, location, photos): the app's own wording, written from the
 *  decoded request and shown as text only, never the plugin's text; only Allow once and Deny. A request that can't be
 *  parsed shows a warning and Deny only. */
function PhoneDataApproval({ req, text }: { req: ServerRequest; text: string }) {
  const v = phoneDataView(text)
  return (
    <>
      <div className="sheet-title"><Icon n="warning" /> {v.ok ? 'Let Hermux read your phone?' : 'Unreadable phone data request'}</div>
      <div className="sheet-scroll">
        <div className="sheet-desc">
          {splitUntrusted(v.text).map((p, i) =>
            p.untrusted ? (
              // text that came from the request: its own element, plain text, visibly different from the app's words
              <code key={i} className="pd-untrusted" style={{ fontFamily: 'monospace', padding: '1px 6px', borderRadius: 4, background: 'color-mix(in srgb, currentColor 14%, transparent)', border: '1px solid color-mix(in srgb, currentColor 30%, transparent)' }}>
                {p.text}
              </code>
            ) : (
              <span key={i}>{p.text}</span>
            )
          )}
        </div>
        {v.ok ? <div className="sheet-desc">Only this once. What it reads goes into the chat and to your model provider.</div> : null}
        <AskedBy req={req} />
      </div>
      <div className="sheet-actions approval-actions">
        <div className={`approval-row1${v.ok ? '' : ' solo'}`}>
          <button
            className="btn danger"
            onClick={() => {
              haptic()
              answerRequest(req, { choice: 'deny' })
            }}
          >
            Deny
          </button>
          {v.ok ? (
            <button
              className="btn primary"
              onClick={confirming(req, () => {
                haptic()
                answerRequest(req, { choice: 'once' })
              })}
            >
              Allow once
            </button>
          ) : null}
        </div>
      </div>
    </>
  )
}

function Approval({ req }: { req: ServerRequest }) {
  const p = req.params as Record<string, unknown>
  const phoneData = phoneDataTextOf(p)
  if (phoneData !== null) return <PhoneDataApproval req={req} text={phoneData} />
  const choices = ((p.choices as ApprovalChoice[] | undefined)?.length
    ? (p.choices as ApprovalChoice[])
    : (['once', p.allow_session !== false ? 'session' : null, p.allow_permanent ? 'always' : null, 'deny'].filter(Boolean) as ApprovalChoice[]))
  const hasDeny = choices.includes('deny')
  const hasOnce = choices.includes('once')
  const row1: ApprovalChoice[] = [...(hasDeny ? (['deny'] as ApprovalChoice[]) : []), ...(hasOnce ? (['once'] as ApprovalChoice[]) : [])]
  const row2: ApprovalChoice[] = choices.filter(c => c !== 'deny' && c !== 'once')
  return (
    <>
      <div className="sheet-title"><Icon n="warning" /> Approve {String(p.tool_name || 'command')}?</div>
      {/* A long warning or command scrolls; the answer buttons always stay on screen. */}
      <div className="sheet-scroll command-scroll">
        {p.description ? <div className="sheet-desc"><Linked text={tidyApprovalText(String(p.description))} /></div> : null}
        {p.command ? <pre className="sheet-code"><Linked text={String(p.command)} /></pre> : null}
        <AskedBy req={req} />
      </div>
      <div className="sheet-actions approval-actions">
        {row1.length > 0 && (
          <div className={`approval-row1${row1.length === 1 ? ' solo' : ''}`}>
            {row1.map(c => (
              <button
                key={c}
                className={c === 'deny' ? 'btn danger' : 'btn primary'}
                onClick={e => {
                  if (c !== 'deny' && !sheetCanAnswer(req.id, e.timeStamp)) return
                  haptic()
                  answerRequest(req, { choice: c })
                }}
              >
                {CHOICE_LABEL[c] || c}
              </button>
            ))}
          </div>
        )}
        {row2.length > 0 && (
          <div className="approval-row2">
            {row2.map(c => (
              <button
                key={c}
                className="approval-minor"
                onClick={e => {
                  if (!sheetCanAnswer(req.id, e.timeStamp)) return
                  haptic()
                  answerRequest(req, { choice: c })
                }}
              >
                {CHOICE_LABEL[c] || c}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

function OneQuestion({
  req,
  q,
  value,
  onChange,
  onPicked
}: {
  req: ServerRequest
  q: ClarifyQuestion
  value: string
  onChange: (v: string) => void
  onPicked?: () => void
}) {
  const selected = value ? value.split('\n') : []
  return (
    <div className="clarify-q">
      <div className="sheet-desc strong"><Linked text={q.question} /></div>
      {q.choices?.length ? (
        <div className="choice-list">
          {q.choices.map(c => {
            const on = selected.includes(c)
            return (
              <button
                key={c}
                className={`choice${on ? ' on' : ''}`}
                aria-pressed={on}
                onClick={confirming(req, () => {
                  haptic()
                  if (q.multi_select) onChange((on ? selected.filter(x => x !== c) : [...selected, c]).join('\n'))
                  else {
                    onChange(c)
                    onPicked?.()
                  }
                })}
              >
                <Icon n={q.multi_select ? (on ? 'squareCheck' : 'square') : on ? 'active' : 'circle'} />{' '}
                {c}
              </button>
            )
          })}
        </div>
      ) : null}
      <textarea
        className="sheet-input"
        rows={2}
        placeholder={q.choices?.length ? 'Or type your own answer…' : 'Your answer…'}
        value={q.choices?.includes(value) ? '' : value}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  )
}

function Clarify({ req }: { req: ServerRequest }) {
  const p = req.params as Record<string, unknown>
  const questions: ClarifyQuestion[] = (p.questions as ClarifyQuestion[] | undefined)?.length
    ? (p.questions as ClarifyQuestion[])
    : [{ qid: '_', question: String(p.question || 'Hermux has a question'), choices: (p.choices as string[]) || null, multi_select: Boolean(p.multi_select) }]
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [step, setStep] = useState(0)
  const timer = useRef<number | undefined>(undefined)
  const n = questions.length
  const multi = n > 1
  const ready = questions.every(q => (answers[q.qid] || '').trim())
  const stopTimer = () => window.clearTimeout(timer.current)
  useEffect(() => stopTimer, [])
  const goTo = (i: number) => {
    stopTimer()
    haptic()
    setStep(Math.max(0, Math.min(n - 1, i)))
  }
  // Back (Android) steps to the previous question; on the first one the sheet registers nothing, as before.
  useBackHandler(() => goTo(step - 1), multi && step > 0)
  // After a single-choice pick, move on by itself; a second tap restarts the pause.
  const picked = () => {
    if (!multi || step >= n - 1) return
    stopTimer()
    const from = step
    timer.current = window.setTimeout(() => {
      haptic()
      setStep(nextStep(answersRef.current, questions, from))
    }, ADVANCE_MS)
  }
  const answersRef = useRef(answers)
  answersRef.current = answers
  const shown = multi ? [questions[step]] : questions
  const last = step >= n - 1
  return (
    <>
      <div className="sheet-title"><Icon n="help" /> Hermux asks</div>
      {multi ? (
        <div className="clarify-steps">
          <span>
            Question {step + 1} of {n}
          </span>
          <span className="clarify-dots">
            {questions.map((q, k) => (
              <button
                key={q.qid}
                className={`clarify-dot${(answers[q.qid] || '').trim() ? ' done' : ''}${k === step ? ' on' : ''}`}
                aria-label={`Go to question ${k + 1}`}
                onClick={confirming(req, () => goTo(k))}
              />
            ))}
          </span>
        </div>
      ) : null}
      <div className="sheet-scroll">
        {shown.map(q => (
          <OneQuestion
            key={q.qid}
            req={req}
            q={q}
            value={answers[q.qid] || ''}
            onChange={v => {
              answersRef.current = { ...answersRef.current, [q.qid]: v }
              setAnswers(answersRef.current)
            }}
            onPicked={picked}
          />
        ))}
      </div>
      <div className="sheet-actions">
        <button className="btn" onClick={confirming(req, () => answerRequest(req, { answer: '' }))}>
          Skip
        </button>
        {multi && step > 0 ? (
          <button className="btn" onClick={() => goTo(step - 1)}>
            Back
          </button>
        ) : null}
        {multi && !last ? (
          <button className="btn primary" onClick={confirming(req, () => goTo(step + 1))}>
            Next
          </button>
        ) : (
          <button
            className="btn primary"
            disabled={!ready}
            onClick={confirming(req, () => {
              haptic()
              if (p.questions && (p.questions as unknown[]).length) answerRequest(req, { answers })
              else answerRequest(req, { answer: answers['_'] })
            })}
          >
            Answer
          </button>
        )}
      </div>
    </>
  )
}

function MaskedValue({ req }: { req: ServerRequest }) {
  const p = req.params as Record<string, unknown>
  const [value, setValue] = useState('')
  const title =
    req.method === 'sudo' ? <><Icon n="lock" /> Password needed</> : req.method === 'secret' ? <><Icon n="key" /> {String(p.env_var || 'Secret')}</> : <><Icon n="hash" /> Code needed</>
  return (
    <>
      <div className="sheet-title">{title}</div>
      <div className="sheet-scroll">
        <div className="sheet-desc"><Linked text={String(p.prompt || p.command || p.message || 'Hermux needs a value to continue.')} /></div>
      </div>
      <input
        className="sheet-input"
        type={req.method === 'otp' ? 'text' : 'password'}
        inputMode={req.method === 'otp' ? 'numeric' : undefined}
        autoFocus
        value={value}
        onChange={e => setValue(e.target.value)}
      />
      <div className="sheet-actions">
        <button className="btn" onClick={() => rejectRequest(req)}>
          Cancel
        </button>
        <button className="btn primary" disabled={!value} onClick={confirming(req, () => answerRequest(req, { value }))}>
          Send
        </button>
      </div>
    </>
  )
}

/** The chat a request comes from when it is not the one on screen ('' when it is): a sheet can come up over another chat,
 *  and what it asks must not look like this chat's. */
function otherChat(s: AppState, req: ServerRequest): string {
  const chat = requestChat(req)
  if (!chat || chat === (s.opening ?? s.active?.storedId)) return ''
  return plainTitle(s.sessions.find(x => x.id === chat)?.title) || 'another chat'
}

/** After what is to be approved: who asks, when that is known. A goal is the model's text, so it is ordinary small type,
 *  quoted and cut short, and can't pass for the command. It is named only when the one sub-agent running has this command as
 *  its last, the feed says a sub-agent asks about this request (an entry no older than the request) and the chat itself
 *  isn't asking; otherwise, and over the lock screen, fixed words. */
function AskedBy({ req }: { req: ServerRequest }) {
  const p = req.params as Record<string, unknown>
  const chat = requestChat(req)
  const locked = useLockView()
  // Read when the request arrives: what the sub-agent reports next doesn't change who asked.
  const asker = useMemo(() => askerOf(chat, p.command), [req.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const asks = useStore(s => subAgentAsks(s.waiting, chat, arrivedAt(req.id)))
  if (!asks) return null
  const named = asker?.goal && !locked
  return <div className="sheet-asked dim small">{named ? <>Asked by the sub-agent working on <bdi>{quotedGoal(asker.goal)}</bdi></> : 'Asked by a sub-agent'}</div>
}

export function RequestSheet({ req }: { req: ServerRequest }) {
  const from = useStore(s => otherChat(s, req))
  const locked = useLockView() // no chat titles over the lock screen
  useLayoutEffect(() => sheetShown(req.id), [req.id])
  return (
    <div className="sheet-backdrop">
      <div className="sheet request-sheet" role="dialog">
        <div className="sheet-grip" />
        <div className="request-sheet-body">
          {from && !locked && <div className="sheet-from dim small">From {from}</div>}
          {req.method === 'approval' ? <Approval req={req} /> : req.method === 'clarify' ? <Clarify req={req} /> : <MaskedValue req={req} />}
        </div>
      </div>
    </div>
  )
}
