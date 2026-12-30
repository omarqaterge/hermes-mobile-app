// Lazy bundle `hm-modals` (vite.config.ts, loaded by components/ModalsCore.tsx).
import { BtwActive } from './components/Btw'
import { ChatMenuSheet, DraftMenuSheet } from './components/ChatMenu'
import type { ModalsBundle } from './components/ModalsCore'
import { ReportSheet } from './components/Report'
import { RequestSheet } from './components/RequestSheet'
import { CommandsSheet, ContextSheet, GoalSheet, ModelSheet, RollbackSheet, SessionActionsSheet, StatusSheet } from './components/Sheets'
import { StarCardReady } from './components/StarCard'
import { StatsCardGate } from './components/StatsCard'
import { WhatsNewReady } from './components/WhatsNew'

const bundle: ModalsBundle = {
  BtwActive,
  StatsCardGate,
  WhatsNewReady,
  StarCardReady,
  ReportSheet,
  ModelSheet,
  CommandsSheet,
  GoalSheet,
  ContextSheet,
  RollbackSheet,
  SessionActionsSheet,
  StatusSheet,
  ChatMenuSheet,
  DraftMenuSheet,
  RequestSheet
}

;(window as unknown as { __hmModals?: ModalsBundle }).__hmModals = bundle
export default bundle
