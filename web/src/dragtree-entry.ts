// Lazy bundle `hm-dragtree` (vite.config.ts, loaded by dragtree-lazy.ts when the drawer opens or a row is dragged).
import { DropFxController } from './dragdropfx'
import {
  buildChatDragSnapshot,
  buildDragTreeSnapshot,
  CHAT_MERGE_ANCHOR_RADIUS_PX,
  CHAT_SPRING_EXPAND_MS,
  computeIntraListStep,
  findChatMergeTarget,
  resolveChatDropZone,
  resolveFolderInsertDisplacement,
  TreeDragDisplacer
} from './dragtree'

export interface DragTreeBundle {
  DropFxController: typeof DropFxController
  buildChatDragSnapshot: typeof buildChatDragSnapshot
  buildDragTreeSnapshot: typeof buildDragTreeSnapshot
  CHAT_MERGE_ANCHOR_RADIUS_PX: typeof CHAT_MERGE_ANCHOR_RADIUS_PX
  CHAT_SPRING_EXPAND_MS: typeof CHAT_SPRING_EXPAND_MS
  computeIntraListStep: typeof computeIntraListStep
  findChatMergeTarget: typeof findChatMergeTarget
  resolveChatDropZone: typeof resolveChatDropZone
  resolveFolderInsertDisplacement: typeof resolveFolderInsertDisplacement
  TreeDragDisplacer: typeof TreeDragDisplacer
}

const bundle: DragTreeBundle = {
  DropFxController,
  buildChatDragSnapshot,
  buildDragTreeSnapshot,
  CHAT_MERGE_ANCHOR_RADIUS_PX,
  CHAT_SPRING_EXPAND_MS,
  computeIntraListStep,
  findChatMergeTarget,
  resolveChatDropZone,
  resolveFolderInsertDisplacement,
  TreeDragDisplacer
}

;(window as unknown as { __hmDragTree?: DragTreeBundle }).__hmDragTree = bundle
export default bundle
