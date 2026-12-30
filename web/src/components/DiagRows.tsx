// Settings → About: the switch for the diagnostic log and its delete button. The log is on the phone only; it leaves only
// when the user includes it in a problem report (Report.tsx).
import { useState } from 'react'
import { confirmDialog } from '../dialog'
import { clearDiagnostics, diagnosticsEnabled, setDiagnosticsEnabled } from '../diagnostics-prefs'
import { useLang } from '../i18n'
import { toast } from '../store'
import { Row, ToggleRow } from './ui'

export function DiagRows() {
  const { t } = useLang()
  const [on, setOn] = useState(diagnosticsEnabled)
  return (
    <>
      <ToggleRow
        title={t('settings.about.diagLog')}
        sub={t('settings.about.diagLogSub')}
        on={on}
        onChange={v => {
          setOn(v)
          setDiagnosticsEnabled(v)
          if (!v) toast('Diagnostic log off and deleted')
        }}
      />
      {on && (
        <Row
          icon="broom"
          tone="red"
          title={t('settings.about.diagDelete')}
          sub={t('settings.about.diagDeleteSub')}
          onClick={() => {
            void confirmDialog({ title: 'Delete the diagnostic log?', message: "It can't be brought back. New events are kept from now on.", confirmLabel: t('common.delete'), danger: true }).then(ok => {
              if (!ok) return
              clearDiagnostics()
              toast('Diagnostic log deleted')
            })
          }}
        />
      )}
    </>
  )
}
