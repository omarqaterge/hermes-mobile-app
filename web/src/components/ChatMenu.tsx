// The menu for a chat (spec 3.5): from the header's Chat options on an open chat (`ChatMenuSheet`), on the empty
// new-chat screen (`DraftMenuSheet`), and the header both share with a row's menu in the chat list
// (`ChatMenuHeader`, SessionList.tsx). Built from the menu parts in ui.tsx (MenuSheet, MenuHeader, MenuActions,
// MenuGroup, MenuRow). Archive and Delete go through chatactions.ts, as the chat list's do.
import { useState, type ReactNode } from 'react'
import { errText, loadAllChatItems, renameStored, undoLast } from '../gateway'
import { Title, keepBranch, plainTitle } from './Title'
import { hasChatOverride, setAutoReadFor, setDraftRead, useAutoRead, useDraftAutoRead } from '../voice'
import { setState, toast, useStore } from '../store'
import { canShare, copyText, shareText, haptic } from '../bridge'
import { chatMarkdown, exportChatTranscript } from '../export'
import { archiveChat, deleteChat, pinChat } from '../chatactions'
import { useOrder } from '../order'
import { Icon } from './icons'
import { ModelLogo } from './BrandLogo'
import { ProfileAvatarBadge } from './ProfileAvatar'
import { useLang } from '../i18n'
import { MenuAction, MenuActions, MenuGroup, MenuHeader, MenuNote, MenuRow, MenuSheet } from './ui'

/** The chat's title (the branch icon for a branch), the dim line under it, and the Rename button (a pencil), which swaps
 *  the header for the field "Chat title" and Save. Save closes the menu (`onDone`) and renames through the dashboard,
 *  keeping a branch's mark; toast "Renamed". */
export function ChatMenuHeader({ id, title, fallback, sub, onDone }: { id: string; title?: string | null; fallback: string; sub?: ReactNode; onDone: () => void }) {
  const { t } = useLang()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(plainTitle(title))
  if (editing)
    return (
      <form
        className="menu-rename"
        onSubmit={e => {
          e.preventDefault()
          onDone()
          renameStored(id, keepBranch(title, draft.trim()))
            .then(() => toast('Renamed'))
            .catch(err => toast(errText(err), 'error'))
        }}
      >
        <input className="sheet-input" autoFocus aria-label={t('chatMenu.chatTitle')} value={draft} onChange={e => setDraft(e.target.value)} placeholder={t('chatMenu.chatTitle')} />
        <button className="btn" type="submit">
          {t('common.save')}
        </button>
      </form>
    )
  return (
    <MenuHeader
      title={<Title text={title} fallback={fallback} />}
      sub={sub}
      action={
        <button
          className="icon-btn menu-head-btn"
          aria-label={t('chatMenu.rename')}
          onClick={() => {
            haptic()
            setEditing(true)
          }}
        >
          <Icon n="pencil" />
        </button>
      }
    />
  )
}

const botName = (p?: { display_name?: string | null; name?: string }, fallback = '') => p?.display_name || p?.name || fallback

/** The header's Chat options on an open chat. */
export function ChatMenuSheet() {
  const { t } = useLang()
  const active = useStore(s => s.active)
  const running = useStore(s => s.active?.running ?? false)
  const profiles = useStore(s => s.profiles)
  const activeProfile = useStore(s => s.active?.profile ?? s.profile)
  const reading = useAutoRead(active?.storedId)
  const [order] = useOrder(activeProfile)
  if (!active) return null
  const id = active.storedId
  const profile = active.profile
  const pinned = order.pinned.includes(id)
  const close = () => setState({ sheet: null })
  const act = (fn: () => void) => () => {
    close()
    fn()
  }
  // The model, and the bot when there are several.
  const bot = profiles.length > 1 ? botName(profiles.find(p => p.name === profile), profile) : ''
  const sub =
    active.info.model || bot ? (
      <span className="inline-brand">
        {active.info.model && (
          <>
            <ModelLogo model={active.info.model} provider={active.info.provider} size={13} fallback="none" />
            <span className="inline-brand-text">{active.info.model}</span>
          </>
        )}
        {active.info.model && bot ? <span>·</span> : null}
        {bot && (
          <>
            <ProfileAvatarBadge profile={profile} label={bot} size="xs" />
            <span className="inline-brand-text">{bot}</span>
          </>
        )}
      </span>
    ) : undefined
  const label = plainTitle(active.title)
  const shareable = canShare()
  return (
    <MenuSheet label={t('header.chatOptions')} onClose={close}>
      <ChatMenuHeader id={id} title={active.title} fallback={t('drawer.newChat')} sub={sub} onDone={close} />
      <MenuActions>
        <MenuAction icon="search" label={t('chatMenu.search')} name={t('chatMenu.searchInChat')} onClick={act(() => setState({ find: { q: '', i: 0 } }))} />
        <MenuAction
          icon="pin"
          label={pinned ? t('chatMenu.unpin') : t('chatMenu.pin')}
          name={pinned ? t('drawer.unpin') : t('drawer.pinToTop')}
          active={pinned}
          onClick={act(() => pinChat(profile, id, !pinned))}
        />
        {shareable ? (
          <MenuAction
            icon="share"
            label={t('chatMenu.share')}
            name={t('chatMenu.shareChat')}
            onClick={act(() => {
              if (!shareText(label || 'Chat', chatMarkdown(active))) toast('Copied as Markdown')
            })}
          />
        ) : (
          <MenuAction
            icon="copy"
            label={t('chatMenu.copy')}
            name={t('chatMenu.copyChat')}
            onClick={act(() => {
              void copyText(chatMarkdown(active)).then(() => toast('Copied as Markdown'))
            })}
          />
        )}
        <MenuAction
          icon="download"
          label={t('chatMenu.export')}
          name={t('chatMenu.exportChat')}
          onClick={act(() => {
            void exportChatTranscript(active, { loadAll: () => loadAllChatItems(active) })
              .then(res => {
                if (res.cancelled) return
                toast(res.location ? t('chatMenu.exportedToToast', { location: res.location }) : t('chatMenu.exportedToast'))
              })
              .catch(err => toast(errText(err) || t('chatMenu.exportError'), 'error'))
          })}
        />
      </MenuActions>
      <MenuGroup>
        <MenuRow
          icon="speaker"
          title={t('chatMenu.readRepliesAloud')}
          sub={hasChatOverride(id) ? 'Only this chat' : 'Follows the setting for all chats'}
          on={reading}
          onSwitch={on => {
            setAutoReadFor(id, on)
            toast(on ? 'Reading every reply aloud in this chat' : 'Read-aloud off for this chat')
          }}
        />
      </MenuGroup>
      <MenuGroup>
        <MenuRow icon="undo" title={t('chatMenu.undoLastTurn')} disabled={running} sub={running ? t('context.waitFinish') : undefined} onClick={act(() => void undoLast())} />
        <MenuRow icon="rewind" title={t('chatMenu.fileCheckpoints')} chevron onClick={() => setState({ sheet: 'rollback' })} />
        <MenuRow icon="info" title={t('chatMenu.chatDetails')} chevron onClick={() => setState({ sheet: 'session-actions' })} />
      </MenuGroup>
      <MenuGroup>
        <MenuRow icon="archive" title={t('chatMenu.archive')} onClick={act(() => void archiveChat(profile, id, true))} />
        <MenuRow icon="trash" title={t('common.delete')} danger onClick={act(() => void deleteChat(profile, id, label))} />
      </MenuGroup>
    </MenuSheet>
  )
}

/** The header's Chat options on the empty new-chat screen: only what makes sense before the first message. */
export function DraftMenuSheet() {
  const { t } = useLang()
  const reading = useDraftAutoRead()
  const close = () => setState({ sheet: null })
  return (
    <MenuSheet label={t('header.chatOptions')} onClose={close}>
      <MenuHeader title={t('drawer.newChat')} />
      <MenuGroup>
        <MenuRow
          icon="speaker"
          title={t('chatMenu.readRepliesAloud')}
          sub="Applies once the chat starts"
          on={reading}
          onSwitch={on => {
            setDraftRead(on)
            toast(on ? 'This chat will read every reply aloud' : 'Read-aloud off for this chat')
          }}
        />
      </MenuGroup>
      <MenuNote>{t('chatMenu.draftHint')}</MenuNote>
    </MenuSheet>
  )
}
