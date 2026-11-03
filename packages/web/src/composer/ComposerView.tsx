/**
 * composer 的**展示层**（无 hook、props 进 props 出）：队列面板 + 表单 + 两个浮层 + 工具簇 + 尾部。
 *
 * 状态全部由 `components/Composer.tsx` 持有，这一层只画 + 转发动作——于是判据可以在 Node 里
 * 直接调用本组件拿元素树、点按钮断言动作参数（不需要 jsdom），也能 `renderToStaticMarkup` 钉结构。
 *
 * DOM 次序与 id/class **逐块对齐旧 `html.ts:98-108`**：样式层是逐字搬来的 `page.css`，
 * id 对不上就等于重写样式（迁移的判据是「同一份样式、换渲染层」）。
 */
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode, RefObject } from 'react'

import type { CommandInfo, ModelGroup, Prefs } from '../lib/types.ts'

import { CmdsMenu } from './CmdsMenu.tsx'
import { ModelSeat } from './ModelSeat.tsx'
import { QueuePanel } from './QueuePanel.tsx'
import { RefsMenu } from './RefsMenu.tsx'
import type { ContextChip } from './context.ts'
import { modelSeatLabel, type MenuStyle, type ModelMenuPane } from './models.ts'
import type { RefCandidate } from './refs.ts'
import {
  busyPlacements,
  interjectLabel,
  interjectTitle,
  runningHint,
  sendButtonAria,
  sendButtonLabel,
  sendButtonTitle,
} from './send.ts'
import type { QueuedInput } from './types.ts'

export interface ComposerMenusState {
  refs: { list: readonly RefCandidate[]; index: number; visible: boolean }
  cmds: { list: readonly CommandInfo[]; index: number; visible: boolean }
  model: { open: boolean; pane: ModelMenuPane; query: string; style: MenuStyle | null }
}

export interface ComposerViewState {
  value: string
  hasSession: boolean
  running: boolean
  prefs: Prefs
  queue: readonly QueuedInput[]
  /** store.state.queue 的长度（运行态提示里的「已排队 N 条」）。 */
  queueCount: number
  contextChip: ContextChip | null
  models: readonly ModelGroup[]
  currentModel: string | null
  menus: ComposerMenusState
  queueCollapsed: boolean
  editingId: string | null
  editDraft: string
  dropActive: boolean
  attaching: boolean
}

export interface ComposerViewRefs {
  textarea: RefObject<HTMLTextAreaElement | null>
  fileInput: RefObject<HTMLInputElement | null>
  modelButton: RefObject<HTMLButtonElement | null>
  modelMenu: RefObject<HTMLDivElement | null>
  modelSearch: RefObject<HTMLInputElement | null>
}

export interface ComposerViewActions {
  onValueChange: (value: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  onCompositionEnd: () => void
  onCaretChange: () => void
  onBlur: () => void
  onSubmit: () => void
  onStop: () => void
  onInterject: () => void
  onAttach: () => void
  onFiles: (files: FileList | null) => void
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  onDragOver: (event: DragEvent<HTMLTextAreaElement>) => void
  onDragLeave: () => void
  onDrop: (event: DragEvent<HTMLTextAreaElement>) => void
  onToggleQueue: () => void
  onStartQueueEdit: (id: string) => void
  onDraftChange: (text: string) => void
  onCommitQueueEdit: (id: string) => void
  onCancelQueueEdit: () => void
  onQueueEditKeyDown: (event: KeyboardEvent<HTMLInputElement>, id: string) => void
  onRemoveQueueItem: (id: string) => void
  onToggleQueuePlacement: (item: QueuedInput) => void
  onToggleModelMenu: () => void
  onModelPaneChange: (pane: ModelMenuPane) => void
  onModelQueryChange: (query: string) => void
  onSwitchModel: (provider: string, providerName: string, model: string) => void
  /** 设置面板（P0-D）的接线点：没接就不画「管理模型」那行。 */
  onManageModels?: () => void
  onModelMenuKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
  onAcceptRef: (index: number) => void
  onAcceptCmd: (index: number) => void
}

export interface ComposerViewProps {
  state: ComposerViewState
  actions: ComposerViewActions
  refs: ComposerViewRefs
  /** 工具条里的外壳注入节点（权限档座位 `#accesschip`；位置在附件钮**之后**，与 dsh .tools 的 [add][modes] 同序）。 */
  chrome?: ReactNode
}

/** 空态与有会话态的两句 placeholder（旧页 `syncPlaceholder` 逐字）。 */
export function placeholderFor(hasSession: boolean): string {
  return hasSession
    ? '接着说（发到这个会话里；@ 引用工作区文件；Enter 发送，Shift+Enter 换行）'
    : '问点什么——这句会开一个新会话（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）'
}

export function ComposerView({ state, actions, refs, chrome }: ComposerViewProps): ReactNode {
  const placements = busyPlacements(state.prefs.sendWhileBusy)
  const menus = state.menus
  return (
    <>
      <QueuePanel
        items={state.queue}
        collapsed={state.queueCollapsed}
        editingId={state.editingId}
        draft={state.editDraft}
        onToggleCollapsed={actions.onToggleQueue}
        onStartEdit={actions.onStartQueueEdit}
        onDraftChange={actions.onDraftChange}
        onCommitEdit={actions.onCommitQueueEdit}
        onCancelEdit={actions.onCancelQueueEdit}
        onEditKeyDown={actions.onQueueEditKeyDown}
        onRemove={actions.onRemoveQueueItem}
        onTogglePlacement={actions.onToggleQueuePlacement}
      />
      <form
        id="composer"
        onSubmit={(event) => {
          event.preventDefault()
          actions.onSubmit()
        }}
      >
        <RefsMenu
          list={menus.refs.list}
          index={menus.refs.index}
          visible={menus.refs.visible}
          onAccept={actions.onAcceptRef}
        />
        <CmdsMenu
          list={menus.cmds.list}
          index={menus.cmds.index}
          visible={menus.cmds.visible}
          onAccept={actions.onAcceptCmd}
        />
        <textarea
          ref={refs.textarea}
          id="prompt"
          className={state.dropActive ? 'drop' : undefined}
          value={state.value}
          placeholder={placeholderFor(state.hasSession)}
          onChange={(event) => actions.onValueChange(event.target.value)}
          onKeyDown={actions.onKeyDown}
          onCompositionEnd={actions.onCompositionEnd}
          onClick={actions.onCaretChange}
          onSelect={actions.onCaretChange}
          onBlur={actions.onBlur}
          onPaste={actions.onPaste}
          onDragOver={actions.onDragOver}
          onDragLeave={actions.onDragLeave}
          onDrop={actions.onDrop}
        />
        <input
          ref={refs.fileInput}
          type="file"
          id="file-input"
          multiple
          hidden
          onChange={(event) => actions.onFiles(event.target.files)}
        />
        <div className="crow">
          <div className="tools">
            {/* dsh .tools 的顺序是 [add][modes]：＋ 在最左、模式座位在其右（实测 1600×1000 空态
                add 于 506、modes 于 546）。改前我们把权限档座位放最前，视觉上像另一种输入栏。 */}
            <button
              className="add"
              id="attach"
              type="button"
              title="附件（拖进来也行）：落盘到工作区 .daluo/uploads/，随后插入 @ 提及"
              aria-label="附件"
              disabled={state.attaching}
              onClick={actions.onAttach}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
            {chrome}
            {state.running ? (
              <button
                className="btn"
                id="interject"
                type="button"
                title={interjectTitle(placements.alt)}
                onClick={actions.onInterject}
              >
                {interjectLabel(placements.alt)}
              </button>
            ) : null}
            {state.running ? (
              <button
                className="btn"
                id="stop"
                type="button"
                title="中断这一轮（待发队列不丢：那些排队项还在，下次发送照常投递）"
                onClick={actions.onStop}
              >
                停止
              </button>
            ) : null}
          </div>
          <div className="trailing">
            {state.contextChip === null ? null : (
              <button className="ctxchip" id="ctxchip" type="button" title={state.contextChip.title}>
                {state.contextChip.text}
              </button>
            )}
            <ModelSeat
              open={menus.model.open}
              pane={menus.model.pane}
              query={menus.model.query}
              label={modelSeatLabel(state.models, state.currentModel)}
              groups={state.models}
              currentModel={state.currentModel}
              style={menus.model.style}
              buttonRef={refs.modelButton}
              menuRef={refs.modelMenu}
              searchRef={refs.modelSearch}
              onToggle={actions.onToggleModelMenu}
              onPaneChange={actions.onModelPaneChange}
              onQueryChange={actions.onModelQueryChange}
              onSwitch={actions.onSwitchModel}
              onManage={actions.onManageModels}
              onMenuKeyDown={actions.onModelMenuKeyDown}
            />
            <button
              className={`primary${state.running ? ' busy' : ''}`}
              id="send"
              type="submit"
              aria-label={sendButtonAria(state.running, placements.main)}
              title={sendButtonTitle(state.running, placements.main)}
              disabled={state.value.trim() === ''}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path
                  d="M8 13V3.5M3.5 8L8 3.5 12.5 8"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
              </svg>
              <span className="plabel" id="send-label">
                {sendButtonLabel(state.running, placements.main)}
              </span>
            </button>
          </div>
        </div>
        {state.running ? (
          <div className="fnote" id="composer-hint">
            {runningHint({ main: placements.main, queueCount: state.queueCount })}
          </div>
        ) : null}
      </form>
    </>
  )
}
