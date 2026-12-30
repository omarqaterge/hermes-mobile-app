// "Enjoying Hermux?": the rare card asking for a star on GitHub (starask.ts decides when).
import { haptic, openExternal } from '../bridge'
import { useBackHandler } from '../backstack'
import { useDialogOpen } from '../dialog'
import { answerStarAsk, STAR_URL, useStarAsk } from '../starask'
import { useStore } from '../store'
import { useWhatsNewAfterUpdate } from '../whatsnew'
import { Icon } from './icons'
import { useSheetDrag } from './useSheetDrag'

/** Shown over the chat when this start asks; waits while Setup, What's new, a dialog, a request, another sheet or a
 *  running reply is on screen, so it never interrupts. */
export function StarCard() {
  const due = useStarAsk()
  if (!due) return null
  return <StarCardReady />
}

export function StarCardReady() {
  const screen = useStore(s => s.screen)
  const sheet = useStore(s => s.sheet)
  const request = useStore(s => s.requests.length > 0)
  const running = useStore(s => !!s.active?.running)
  const whatsNew = useWhatsNewAfterUpdate().length > 0
  const dialog = useDialogOpen()
  if (screen || sheet || request || running || whatsNew || dialog) return null
  return <StarSheet />
}

function StarSheet() {
  const later = () => {
    haptic()
    answerStarAsk(false)
  }
  const star = () => {
    haptic()
    openExternal(STAR_URL)
    answerStarAsk(true)
  }
  const drag = useSheetDrag(later)
  useBackHandler(later)
  return (
    <div className="sheet-backdrop" onClick={later}>
      <div className="sheet star-card" role="dialog" aria-label="Enjoying Hermux?" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="star-card-icon" aria-hidden="true"><Icon n="star" size={28} /></div>
        <div className="sheet-title star-card-title">Enjoying Hermux?</div>
        <p className="star-card-text">Hermux is free and open source. A star on GitHub helps other people find it.</p>
        <div className="sheet-actions">
          <button className="btn" onClick={later}>Not now</button>
          <button className="btn primary" onClick={star}>Star on GitHub</button>
        </div>
      </div>
    </div>
  )
}
