// Settings → Notifications: the two kinds of notification the person can turn off inside the app, the way to Android's
// own settings for the app's notifications, and a notice while Android shows none of them. The shell keeps the choices
// and does the posting (notifychoice.ts, NotifyChoice.java); this page never changes Android's channels.
import { useEffect, useState } from 'react'
import { confirmDialog } from '../dialog'
import { NOTIFY_CHANGED, notifyChoicesAvailable, openNotificationSettings, readNotifyState, setNotifyChoice, turnOnNotifications, type NotifyKind, type NotifyState } from '../notifychoice'
import { haptic } from '../bridge'
import { useLang } from '../i18n'
import { toast } from '../store'
import { IconChip, Row, Section, ToggleRow } from './ui'

/** The choices and Android's state, read when the page opens, when the app comes back on screen and when Android answered
 *  the permission dialog. No timer. */
export function useNotifyState(): NotifyState {
  const [s, setS] = useState(readNotifyState)
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') setS(readNotifyState())
    }
    document.addEventListener('visibilitychange', again)
    window.addEventListener(NOTIFY_CHANGED, again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      window.removeEventListener(NOTIFY_CHANGED, again)
    }
  }, [])
  return s
}

export const NEEDS_ME_OFF = 'Hermux will wait silently until you open the app.'

export function NotificationsPage() {
  const { t } = useLang()
  const read = useNotifyState()
  const [s, setS] = useState(read)
  useEffect(() => setS(read), [read])
  if (!notifyChoicesAvailable()) {
    return (
      <Section footer={t('settings.notifications.androidOnly')}>
        <Row title={t('settings.page.notifications')} value={t('settings.notifications.notAvailable')} />
      </Section>
    )
  }
  const set = (which: NotifyKind, on: boolean) => {
    if (!setNotifyChoice(which, on)) {
      toast(t('settings.notifications.cantChange'))
      return
    }
    setS(readNotifyState())
  }
  const needsMe = async (on: boolean) => {
    if (!on && !(await confirmDialog({ title: t('settings.notifications.needsMeConfirmTitle'), message: t('settings.notifications.needsMeOff'), icon: 'bell', confirmLabel: t('settings.notifications.turnOff') }))) return
    set('needsMe', on)
  }
  return (
    <>
      {!s.allowed && (
        <div className="attn-list">
          <div className="attn-card attn-gold" role="group" aria-label={t('settings.notifications.offTitle')}>
            <IconChip tone="gold">bell</IconChip>
            <div className="attn-text">
              <div className="attn-title">{t('settings.notifications.offTitle')}</div>
              <div className="attn-line">{t('settings.notifications.offBody')}</div>
              <button className="btn attn-btn primary" onClick={() => { haptic(); turnOnNotifications() }}>
                {s.canAsk ? t('settings.notifications.turnOn') : t('settings.notifications.openAndroid')}
              </button>
            </div>
          </div>
        </div>
      )}
      <Section title={t('settings.notifications.sectionTitle')} footer={t('settings.notifications.footer')}>
        <ToggleRow icon="done" tone="green" title={t('settings.notifications.finishes')} sub={t('settings.notifications.finishesSub')} on={s.finishes} onChange={on => set('finishes', on)} />
        <ToggleRow icon="hand" tone="purple" title={t('settings.notifications.needsMe')} sub={t('settings.notifications.needsMeSub')} on={s.needsMe} onChange={on => void needsMe(on)} />
      </Section>
      <Section>
        <Row icon="phone" tone="gray" title={t('settings.notifications.soundRow')} chevron onClick={() => openNotificationSettings()} />
      </Section>
    </>
  )
}
