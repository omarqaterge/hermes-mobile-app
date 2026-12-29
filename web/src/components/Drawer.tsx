import { useEffect, useRef, useState } from 'react'
import { startDraft, switchProfile } from '../gateway'
import { getState, setState, useStore, type Screen } from '../store'
import { SessionList } from './SessionList'
import { haptic } from '../bridge'
import { setSideHidden, useSidePanel } from '../sidepanel'
import { refreshPanelValues as refreshValues, usePanelValues } from '../panelvalues'
import { refreshProjects } from '../projects'
import { loadNestedCounts } from '../subagents'
import { lessMotion } from '../motion'
import { HermuxMark, ModelLogo } from './BrandLogo'
import { Icon, type IconName } from './icons'
import { ProfileAvatarBadge } from './ProfileAvatar'
import { Sheet } from './Screens'
import { Row, Section } from './ui'
import { openLibrary } from '../library'
import { useLang } from '../i18n'

// The side panel: a glass sheet that lies over the chat (8 px in from the left, top and bottom edges), or, on a wide
// screen, the docked column. Top, pinned: the Hermux brand header and a circular search button that opens the Search
// screen. Then, scrolling with the list: two rows (Scheduled, Library) and the chats. Bottom, floating over the chats
// as a translucent glass dock: Settings on the far left, compact bot switcher, and wider New chat pill. Spec 3.13.

const botName = (p?: { display_name?: string | null; name?: string }, fallback = '') => p?.display_name || p?.name || fallback

/** What the panel reads when it opens, at most once a minute each: no timer. */
function refreshPanelValues(): void {
  refreshValues()
  refreshProjects()
  void loadNestedCounts(getState().profile)
}

export function Drawer() {
  const { t } = useLang()
  const open = useStore(s => s.drawer)
  const conn = useStore(s => s.conn)
  const profiles = useStore(s => s.profiles)
  const profile = useStore(s => s.profile)
  const [botSheet, setBotSheet] = useState(false)
  const [wide, hidden] = useSidePanel()
  const docked = wide && !hidden

  // The rows' values load when the panel opens (docked: once at start, and again when the app returns, App.tsx), at
  // most once a minute: no timer. On a phone they are read once the sheet is in place, so the answer lands after the
  // slide and not in the middle of it (the transition's end; one short safety wait if no end comes).
  const aside = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const scrollTimer = useRef(0)
  const lastScrollAt = useRef(0)
  useEffect(() => () => window.clearTimeout(scrollTimer.current), [])
  const onListScroll = () => {
    const el = listRef.current
    if (!el) return
    const now = Date.now()
    lastScrollAt.current = now
    if (!el.classList.contains('scrolling')) el.classList.add('scrolling')
    if (scrollTimer.current) return
    const check = () => {
      const remaining = 700 - (Date.now() - lastScrollAt.current)
      if (remaining > 16) {
        scrollTimer.current = window.setTimeout(check, remaining)
      } else {
        listRef.current?.classList.remove('scrolling')
        scrollTimer.current = 0
      }
    }
    scrollTimer.current = window.setTimeout(check, 700)
  }
  useEffect(() => {
    if (conn !== 'open') return
    if (docked) return refreshPanelValues()
    const el = aside.current
    if (!open || !el) return
    if (lessMotion()) return refreshPanelValues()
    let done = false
    const go = () => {
      if (done) return
      done = true
      refreshPanelValues()
    }
    el.addEventListener('transitionend', go, { once: true })
    const safety = window.setTimeout(go, 500)
    return () => {
      done = true
      window.clearTimeout(safety)
      el.removeEventListener('transitionend', go)
    }
  }, [open, docked, profile, conn])

  const current = profiles.find(p => p.name === profile)
  const name = botName(current, profile)
  const go = (screen: Exclude<Screen, null>) => {
    haptic()
    setState({ screen, screenProfile: null, drawer: false })
  }

  // The bot sheet opens over the chat once the panel has left, so a glass sheet never lies on the glass panel.
  const openBotSheet = () => {
    haptic()
    setState({ drawer: false })
    if (lessMotion() || docked) setBotSheet(true)
    else window.setTimeout(() => setBotSheet(true), 200)
  }

  return (
    <>
      <div className={`drawer-backdrop${open ? ' show' : ''}`} onClick={() => setState({ drawer: false })} />
      <aside ref={aside} className={`drawer${open ? ' open' : ''}`} aria-label={t('drawer.chats')}>
        <div className="drawer-body">
          <div className="drawer-top">
            <div className="drawer-brand">
              <HermuxMark className="drawer-logo" />
              <span className="drawer-brand-name">Hermux</span>
            </div>
            <div className="drawer-top-actions">
              <button
                className="icon-btn drawer-search-btn"
                aria-label={t('drawer.search')}
                onClick={() => go('search')}
              >
                <Icon n="search" />
              </button>
              {/* Only shown while the list is docked on a wide screen (styles.css): hides it, also from Settings and other pages. */}
              <button className="icon-btn side-hide" aria-label={t('drawer.hideChatList')} onClick={() => { haptic(); setSideHidden(true) }}>
                <Icon n="panelClose" />
              </button>
            </div>
          </div>
          <div ref={listRef} className="drawer-list" onScroll={onListScroll}>
            <PanelRows go={go} />
            <SessionList />
          </div>
          <div className="drawer-bar">
            <button className="icon-btn drawer-settings-btn" aria-label={t('drawer.navSettings')} onClick={() => go('settings')}>
              <Icon n="settings" size={18} />
            </button>
            <button className="bot-btn" aria-label={`Bot: ${name}`} onClick={openBotSheet}>
              <ProfileAvatarBadge profile={profile} label={name} size="sm" />
              <span className="bot-btn-name" dir="auto">{name}</span>
              <span className="bot-btn-chevron" aria-hidden="true">
                <Icon n="chevronsUpDown" size={13} />
              </span>
            </button>
            <button className="new-chat" aria-label={t('drawer.newChat')} onClick={() => startDraft()}>
              <Icon n="compose" size={16} />
              <span className="new-chat-label">{t('drawer.newChat')}</span>
            </button>
          </div>
        </div>
      </aside>
      {botSheet && <BotSheet onClose={() => setBotSheet(false)} />}
    </>
  )
}

/** The two rows at the top of the scrolling area. The Scheduled value arrives after the panel has opened; read here so
 *  it re-renders these rows and not the chat list beside them. */
function PanelRows({ go }: { go: (screen: Exclude<Screen, null>) => void }) {
  const { t } = useLang()
  const values = usePanelValues()
  const rows: { icon: IconName; label: string; value?: string; onClick: () => void }[] = [
    { icon: 'clock', label: t('drawer.scheduled'), value: values.scheduled, onClick: () => go('cron') },
    { icon: 'folder', label: t('drawer.library'), onClick: () => { haptic(); openLibrary(); setState({ drawer: false }) } }
  ]
  return (
    <div className="panel-rows">
      {rows.map(r => (
        <button key={r.label} className="panel-row" onClick={r.onClick}>
          <span className="panel-row-icon" aria-hidden="true"><Icon n={r.icon} /></span>
          <span className="panel-row-name">{r.label}</span>
          {r.value && <span className="panel-row-value">{r.value}</span>}
        </button>
      ))}
    </div>
  )
}

/** The bots, the current one marked (a tap switches), then what this bot remembers and Manage bots. */
function BotSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang()
  const profiles = useStore(s => s.profiles)
  const profile = useStore(s => s.profile)
  const current = profiles.find(p => p.name === profile)
  const open = (screen: Exclude<Screen, null>) => {
    onClose()
    setState({ screen, screenProfile: null, drawer: false })
  }
  return (
    <Sheet title={t('drawer.navBots')} onClose={onClose}>
      <div className="sheet-scroll">
        <div className="bot-list">
          {profiles.map(p => (
            <button
              key={p.name}
              className={`picker-opt${p.name === profile ? ' on' : ''}`}
              aria-pressed={p.name === profile}
              onClick={() => {
                haptic()
                onClose()
                if (p.name !== profile) void switchProfile(p.name)
              }}
            >
              <ProfileAvatarBadge profile={p.name} label={botName(p, p.name)} size="sm" />
              <span className="set-text">
                <span className="set-title">{botName(p, p.name)}</span>
                {p.model ? (
                  <span className="set-sub">
                    <span className="inline-brand">
                      <ModelLogo model={p.model} provider={p.provider} size={13} fallback="none" />
                      <span className="inline-brand-text">{p.model}</span>
                    </span>
                  </span>
                ) : null}
              </span>
              <span className="picker-check">{p.name === profile ? <Icon n="check" /> : null}</span>
            </button>
          ))}
        </div>
        <Section>
          <Row icon="brain" tone="purple" title={`What ${botName(current, profile)} remembers`} chevron onClick={() => open('memory')} />
          <Row icon="bot" tone="gold" title={t('drawer.manageBotsTitle')} chevron onClick={() => open('bots')} />
        </Section>
      </div>
    </Sheet>
  )
}
