// Unified runtime host registry (`window.__hmHost`, aliased to `window.__hmSubAgentHost`)
// shared by every external lazy IIFE bundle (`dist/lazy/hm-*.js`) built via `hostedByApp` in vite.config.ts.
// Guarantees ONE React instance, ONE ReactDOM instance, and ONE copy of every shared store/module.
import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import * as ReactDom from 'react-dom'
import * as ReactDomClient from 'react-dom/client'
import * as accessConfirm from './access-confirm'
import * as api from './api'
import * as applog from './applog'
import * as approvalLock from './approval-lock'
import * as approvalsMode from './approvals-mode'
import * as backstack from './backstack'
import * as boot from './boot'
import * as brandLogos from './brand-logos'
import * as bridge from './bridge'
import * as btw from './btw'
import * as canvas from './canvas'
import * as chatactions from './chatactions'
import * as checkpoints from './checkpoints'
import * as ctxring from './ctxring'
import * as custommodels from './custommodels'
import * as diaglog from './diaglog'
import * as diagnosticsPrefs from './diagnostics-prefs'
import * as dialog from './dialog'
import * as emptyBg from './empty-bg'
import * as favs from './favs'
import * as flash from './flash'
import * as gallery from './gallery'
import * as gateway from './gateway'
import * as health from './health'
import * as highlight from './highlight'
import * as i18n from './i18n'
import * as jump from './jump'
import * as library from './library'
import * as live from './live'
import * as lockview from './lockview'
import * as modelcache from './modelcache'
import * as modelReady from './model-ready'
import * as motion from './motion'
import * as needsyou from './needsyou'
import * as order from './order'
import * as panelvalues from './panelvalues'
import * as phoneDataRequest from './phone-data-request'
import * as phoneDataTaint from './phone-data-taint'
import * as pluginSync from './plugin-sync'
import * as profileAvatars from './profile-avatars'
import * as projects from './projects'
import * as providerUsage from './provider-usage'
import * as reasoningSliderStore from './reasoning-slider-store'
import * as releasenotes from './releasenotes'
import * as remotedebug from './remotedebug'
import * as reportOpen from './report-open'
import * as rich from './rich'
import * as settingsOpen from './settings-open'
import * as settingsSync from './settings-sync'
import * as setupBoot from './setup-boot'
import * as splitview from './splitview'
import * as starask from './starask'
import * as stats from './stats'
import * as store from './store'
import * as stt from './stt'
import * as subagents from './subagents'
import * as swipe from './swipe'
import * as text from './text'
import * as textscale from './textscale'
import * as theme from './theme'
import * as timelimit from './timelimit'
import * as tray from './tray'
import * as unread from './unread'
import * as voice from './voice'
import * as waiting from './waiting'
import * as whatsnew from './whatsnew'
import * as AgentMotion from './components/AgentMotion'
import * as AutoAccess from './components/AutoAccess'
import * as BrandLogo from './components/BrandLogo'
import * as ChatMenuHeader from './components/ChatMenuHeader'
import * as Diff from './components/Diff'
import * as EmptyBg from './components/EmptyBg'
import * as HtmlFrame from './components/HtmlFrame'
import * as icons from './components/icons'
import * as LazyScreens from './components/LazyScreens'
import * as Linked from './components/Linked'
import * as Markdown from './components/Markdown'
import * as Media from './components/Media'
import * as ModalsCore from './components/ModalsCore'
import * as ProfileAvatar from './components/ProfileAvatar'
import * as Shell from './components/Shell'
import * as Spinner from './components/Spinner'
import * as SubAgentsCore from './components/SubAgentsCore'
import * as Title from './components/Title'
import * as ui from './components/ui'
import * as useSheetDrag from './components/useSheetDrag'

export type LazyHostMap = Record<string, Record<string, unknown>>

let cachedHost: LazyHostMap | null = null

function buildHost(): LazyHostMap {
  return {
    react: React as unknown as Record<string, unknown>,
    'react/jsx-runtime': ReactJsxRuntime as unknown as Record<string, unknown>,
    'react-dom': ReactDom as unknown as Record<string, unknown>,
    'react-dom/client': ReactDomClient as unknown as Record<string, unknown>,
    'access-confirm': accessConfirm,
    api,
    applog,
    'approval-lock': approvalLock,
    'approvals-mode': approvalsMode,
    backstack,
    boot,
    'brand-logos': brandLogos,
    bridge,
    btw,
    canvas,
    chatactions,
    checkpoints,
    ctxring,
    custommodels,
    diaglog,
    'diagnostics-prefs': diagnosticsPrefs,
    dialog,
    'empty-bg': emptyBg,
    favs,
    flash,
    gallery,
    gateway,
    health,
    highlight,
    i18n,
    jump,
    library,
    live,
    lockview,
    modelcache,
    'model-ready': modelReady,
    motion,
    needsyou,
    order,
    panelvalues,
    'phone-data-request': phoneDataRequest,
    'phone-data-taint': phoneDataTaint,
    'plugin-sync': pluginSync,
    'profile-avatars': profileAvatars,
    projects,
    'provider-usage': providerUsage,
    'reasoning-slider-store': reasoningSliderStore,
    releasenotes,
    remotedebug,
    'report-open': reportOpen,
    rich,
    'settings-open': settingsOpen,
    'settings-sync': settingsSync,
    'setup-boot': setupBoot,
    splitview,
    starask,
    stats,
    store,
    stt,
    subagents,
    swipe,
    text,
    textscale,
    theme,
    timelimit,
    tray,
    unread,
    voice,
    waiting,
    whatsnew,
    'components/AgentMotion': AgentMotion,
    'components/AutoAccess': AutoAccess,
    'components/BrandLogo': BrandLogo,
    'components/ChatMenuHeader': ChatMenuHeader,
    'components/Diff': Diff,
    'components/EmptyBg': EmptyBg,
    'components/HtmlFrame': HtmlFrame,
    'components/icons': icons,
    'components/LazyScreens': LazyScreens,
    'components/Linked': Linked,
    'components/Markdown': Markdown,
    'components/Media': Media,
    'components/ModalsCore': ModalsCore,
    'components/ProfileAvatar': ProfileAvatar,
    'components/Shell': Shell,
    'components/Spinner': Spinner,
    'components/SubAgentsCore': SubAgentsCore,
    'components/Title': Title,
    'components/ui': ui,
    'components/useSheetDrag': useSheetDrag
  }
}

/** Registers and returns `window.__hmHost` (also aliased to `window.__hmSubAgentHost`). Never deleted so concurrent lazy chunks never race. */
export function ensureLazyHost(): LazyHostMap {
  if (!cachedHost) cachedHost = buildHost()
  if (typeof window !== 'undefined') {
    const w = window as unknown as { __hmHost?: LazyHostMap; __hmSubAgentHost?: LazyHostMap }
    w.__hmHost = cachedHost
    w.__hmSubAgentHost = cachedHost
  }
  return cachedHost
}

/** All registered module keys (used by unit tests & build-time verification). */
export function getLazyHostKeys(): string[] {
  return Object.keys(ensureLazyHost())
}
