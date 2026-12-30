// The menu for a chat (spec 3.5): from the header's Chat options on an open chat (`ChatMenuSheet`), on the empty
// new-chat screen (`DraftMenuSheet`), and the header both share with a row's menu in the chat list
// (`ChatMenuHeader`, SessionList.tsx). Built from the menu parts in ui.tsx (MenuSheet, MenuHeader, MenuActions,
// MenuGroup, MenuRow). Archive and Delete go through chatactions.ts, as the chat list's do.
import { errText, loadAllChatItems, undoLast } from '../gateway'
import { setAutoReadFor, setDraftRead, useAutoRead, useDraftAutoRead } from '../voice'
import { getState, setState, toast, useStore } from '../store'
import { canShare, copyText, shareText, haptic } from '../bridge'
import { chatMarkdown, exportChatTranscript } from '../export'
import { archiveChat, deleteChat, pinChat } from '../chatactions'
import { useOrder } from '../order'
import { Icon } from './icons'
import { ModelLogo } from './BrandLogo'
import { ProfileAvatarBadge } from './ProfileAvatar'
import { useLang } from '../i18n'
import { MenuAction, MenuActions, MenuGroup, MenuHeader, MenuNote, MenuRow, MenuSheet } from './ui'
import { ChatMenuHeader } from './ChatMenuHeader'
import { plainTitle } from './Title'

export { ChatMenuHeader }

const botName = (p?: { display_name?: string | null; name?: string }, fallback = '') => p?.display_name || p?.name || fallback

/** The header's Chat options on an open chat. */
export function ChatMenuSheet() {
  const { t } = useLang()
  const hasActive = useStore(s => Boolean(s.active))
  const id = useStore(s => s.active?.storedId ?? '')
  const title = useStore(s => s.active?.title ?? '')
  const model = useStore(s => s.active?.info.model ?? '')
  const provider = useStore(s => s.active?.info.provider ?? '')
  const running = useStore(s => s.active?.running ?? false)
  const profiles = useStore(s => s.profiles)
  const activeProfile = useStore(s => s.active?.profile ?? s.profile)
  const reading = useAutoRead(hasActive ? id : undefined)
  const [order] = useOrder(activeProfile)
  if (!hasActive) return null
  const profile = activeProfile
  const pinned = order.pinned.includes(id)
  const close = () => setState({ sheet: null })
  const act = (fn: () => void) => () => {
    close()
    fn()
  }
  // The model, and the bot when there are several.
  const bot = profiles.length > 1 ? botName(profiles.find(p => p.name === profile), profile) : ''
  const sub =
    model || bot ? (
      <span className="inline-brand">
        {model && (
          <>
            <ModelLogo model={model} provider={provider} size={13} fallback="none" />
            <span className="inline-brand-text">{model}</span>
          </>
        )}
        {model && bot ? <span>·</span> : null}
        {bot && (
          <>
            <ProfileAvatarBadge profile={profile} label={bot} size="xs" />
            <span className="inline-brand-text">{bot}</span>
          </>
        )}
      </span>
    ) : undefined
  const label = plainTitle(title)
  const shareable = canShare()
  return (
    <MenuSheet label={t('header.chatOptions')} onClose={close}>
      <ChatMenuHeader id={id} title={title} fallback={t('drawer.newChat')} sub={sub} onDone={close} />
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
              const cur = getState().active
              if (cur && !shareText(label || 'Chat', chatMarkdown(cur))) toast('Copied as Markdown')
            })}
          />
        ) : (
          <MenuAction
            icon="copy"
            label={t('chatMenu.copy')}
            name={t('chatMenu.copyChat')}
            onClick={act(() => {
              const cur = getState().active
              if (cur) void copyText(chatMarkdown(cur)).then(() => toast('Copied as Markdown'))
            })}
          />
        )}
        <MenuAction
          icon="download"
          label={t('chatMenu.export')}
          name={t('chatMenu.exportChat')}
          onClick={act(() => {
            const cur = getState().active
            if (!cur) return
            void exportChatTranscript(cur, { loadAll: () => loadAllChatItems(cur) })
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
          sub="This chat only"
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
