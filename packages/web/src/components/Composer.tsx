/**
 * Composer 接线层（`spec/web-ui.md` 决策 8 / 9 / 26；`spec/web-frontend.md` 第 5 步「一次会话闭环」）。
 *
 * 分工：**状态与副作用都在这里**（React hook），展示全在 `composer/ComposerView.tsx`（无 hook）——
 * 后者可以在 Node 判据里直接调用、点按钮断言参数，不必起 jsdom。
 *
 * 行为口径（逐条对齐旧 `packages/server/src/ui/page.js`，那里是唯一真相）：
 * · 发送：先判命令（`/name`，跑着也执行）→ 跑着就进队列（档位由 `sendWhileBusy` 定）→ 否则 POST /chat；
 * · 队列：不乐观更新，动作一律 `store.queueOp`，结果以服务端 `pending` 为准；
 * · 模型：切换直接 `store.switchModel`（「目录里没有它 / 没验过 / 默认没存上」的如实回报在 store 里，不另拼文案）；
 * · `@` 引用与 `/` 命令：查询 120ms / 60ms 合并，触发判定与键盘全走 `composer/*.ts` 的纯函数；
 * · IME 组合期：`core/ime.ts` 的三重判据先行，组合中一个键都不吃；
 * · 附件：按钮 / 拖拽 / 粘贴三条入口，都先本地体检再 `store.uploadFile`，成功后插入 `@` 提及。
 *
 * 与旧页的两处有意偏离（都已写进实现注释）：①上传路径走 `formatMention`（带空格的路径会被引号包住，
 * 旧页直接拼 `@path` 时那种提及读不回来）；②运行态多一行 `.fnote` 提示（旧页只有按钮文案变化）。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import type { CommandInfo, Prefs } from '../lib/types.ts'
import { store } from '../state/store.ts'
import { useStore } from '../state/useStore.ts'

import { ComposerView, type ComposerMenusState, type ComposerViewActions } from '../composer/ComposerView.tsx'
import { runCommandLine } from '../composer/actions.ts'
import { checkAttachment, insertUploadPath, uploadNote } from '../composer/attach.ts'
import { commandQueryAt, completeCommand, filterCommands } from '../composer/commands.ts'
import { contextChip as buildContextChip, type ContextChip } from '../composer/context.ts'
import { composerKeyIntent, editKeyIntent, type ComposerKeyEvent } from '../composer/keyboard.ts'
import type { MenuStyle, ModelMenuPane } from '../composer/models.ts'
import { modelMenuStyleFor } from '../composer/position.ts'
import { queueAddOp, queueEditCommit, queueRemoveOp, togglePlacementOp } from '../composer/queue-ops.ts'
import { cycleIndex, insertMention, refTokenAt, type RefCandidate, type RefToken } from '../composer/refs.ts'
import { busyPlacements, sendIntent } from '../composer/send.ts'
import { fetchCommands, fetchRefs, fetchTokenSnapshot } from '../composer/sources.ts'
import { toQueuedInputs, type QueuedInput } from '../composer/types.ts'

interface ComposerProps {
  prefs: Prefs
  running: boolean
  queueCount: number
  /** 有没有当前会话（空态与有会话态两句 placeholder 不同）。 */
  hasSession: boolean
  /**
   * 设置面板（P0-D）的接线点：模型菜单「管理模型」跳设置里的模型页。
   * 外壳没接就不渲染那行（不摆一个按不动的钮）。
   */
  onOpenSettings?: () => void
  /** 工具条最前面的外壳注入节点（权限档芯片；不传就不画）。 */
  toolsSlot?: ReactNode
}

export function Composer({ prefs, running, queueCount, hasSession, onOpenSettings, toolsSlot }: ComposerProps): ReactNode {
  const state = useStore()
  const queued = toQueuedInputs(state.queue)
  const sessionName = state.session?.name ?? null

  const [value, setValue] = useState('')
  const [queueCollapsed, setQueueCollapsed] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [refList, setRefList] = useState<RefCandidate[]>([])
  const [refIndex, setRefIndex] = useState(-1)
  const [cmdList, setCmdList] = useState<CommandInfo[]>([])
  const [cmdIndex, setCmdIndex] = useState(-1)
  const [modelOpen, setModelOpen] = useState(false)
  const [modelPane, setModelPane] = useState<ModelMenuPane>('root')
  const [modelQuery, setModelQuery] = useState('')
  const [modelStyle, setModelStyle] = useState<MenuStyle | null>(null)
  const [attaching, setAttaching] = useState(false)
  const [dropActive, setDropActive] = useState(false)
  const [tokenEstimate, setTokenEstimate] = useState<number | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const modelButtonRef = useRef<HTMLButtonElement | null>(null)
  const modelMenuRef = useRef<HTMLDivElement | null>(null)
  const modelSearchRef = useRef<HTMLInputElement | null>(null)

  /** compositionend 之后 10ms 的保护窗口（Safari 的收尾 keydown 在 compositionend 之后）。 */
  const composingUntil = useRef(0)
  const refTokenRef = useRef<RefToken | null>(null)
  const refSeq = useRef(0)
  const cmdSeq = useRef(0)
  const cmdCache = useRef<CommandInfo[] | null>(null)
  const refTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cmdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 程序化改值后要把光标放到的位置（下一次渲染生效）。 */
  const pendingCaret = useRef<number | null>(null)

  /** 输入框此刻的真实文本与光标（异步回调里也不用怕闭包过期）。 */
  const readInput = useCallback((): { text: string; caret: number } => {
    const element = textareaRef.current
    if (element === null) return { text: value, caret: value.length }
    return { text: element.value, caret: element.selectionStart ?? element.value.length }
  }, [value])

  // ── 浮层：@ 引用 ───────────────────────────────────────────────────────────
  const hideRefs = useCallback((): void => {
    refSeq.current += 1
    refTokenRef.current = null
    setRefList([])
    setRefIndex(-1)
  }, [])

  const queryRefs = useCallback(async (): Promise<void> => {
    const { text, caret } = readInput()
    const token = refTokenAt(text, caret)
    if (token === undefined) {
      hideRefs()
      return
    }
    const seq = refSeq.current + 1
    refSeq.current = seq
    refTokenRef.current = token
    const list = await fetchRefs(token.query)
    if (seq !== refSeq.current) return // 期间又变过（或已收起）：旧结果不许回填
    setRefList(list)
    setRefIndex(list.length > 0 ? 0 : -1)
  }, [hideRefs, readInput])

  const scheduleRefs = useCallback((): void => {
    if (refTimer.current !== null) clearTimeout(refTimer.current)
    refTimer.current = setTimeout(() => {
      refTimer.current = null
      void queryRefs()
    }, 120)
  }, [queryRefs])

  // ── 浮层：斜杠命令 ─────────────────────────────────────────────────────────
  const hideCmds = useCallback((): void => {
    cmdSeq.current += 1
    setCmdList([])
    setCmdIndex(-1)
  }, [])

  const queryCmds = useCallback(async (): Promise<void> => {
    const { text, caret } = readInput()
    const query = commandQueryAt(text, caret)
    if (query === null) {
      hideCmds()
      return
    }
    const seq = cmdSeq.current + 1
    cmdSeq.current = seq
    let all = cmdCache.current
    if (all === null || all.length === 0) {
      all = await fetchCommands()
      if (seq !== cmdSeq.current) return
      if (all.length > 0) cmdCache.current = all // 空结果不缓存：下一次还有机会重取
    }
    if (all.length === 0) {
      hideCmds()
      return
    }
    const list = filterCommands(all, query)
    setCmdList(list)
    setCmdIndex(list.length > 0 ? 0 : -1)
  }, [hideCmds, readInput])

  const scheduleCmds = useCallback((): void => {
    if (cmdTimer.current !== null) clearTimeout(cmdTimer.current)
    cmdTimer.current = setTimeout(() => {
      cmdTimer.current = null
      void queryCmds()
    }, 60)
  }, [queryCmds])

  const scheduleMenus = useCallback((): void => {
    scheduleRefs()
    scheduleCmds()
  }, [scheduleRefs, scheduleCmds])

  // ── 浮层：模型菜单 ─────────────────────────────────────────────────────────
  const closeModelMenu = useCallback((): void => {
    setModelOpen(false)
    setModelPane('root')
    setModelQuery('')
    setModelStyle(null)
  }, [])

  // ── 队列动作（一律服务端为准）─────────────────────────────────────────────
  const toggleQueuePlacement = useCallback((item: QueuedInput): void => {
    void store.queueOp(togglePlacementOp(item))
  }, [])

  const removeQueueItem = useCallback(
    (id: string): void => {
      if (editingId === id) {
        setEditingId(null)
        setEditDraft('')
      }
      void store.queueOp(queueRemoveOp(id))
    },
    [editingId],
  )

  const startQueueEdit = useCallback(
    (id: string): void => {
      const item = queued.find((candidate) => candidate.id === id)
      if (item === undefined) return
      setEditingId(id)
      setEditDraft(item.content)
    },
    [queued],
  )

  const cancelQueueEdit = useCallback((): void => {
    setEditingId(null)
    setEditDraft('')
  }, [])

  const commitQueueEdit = useCallback(
    (id: string): void => {
      const item = queued.find((candidate) => candidate.id === id)
      setEditingId(null)
      setEditDraft('')
      if (item === undefined) return
      const payload = queueEditCommit(item, editDraft)
      if (payload !== null) void store.queueOp(payload)
    },
    [editDraft, queued],
  )

  const queueEditKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>, id: string): void => {
      const intent = editKeyIntent(event.nativeEvent as unknown as ComposerKeyEvent, composingUntil.current, Date.now())
      if (intent === 'commit') {
        event.preventDefault()
        commitQueueEdit(id)
      } else if (intent === 'cancel') {
        event.preventDefault()
        cancelQueueEdit()
      }
    },
    [cancelQueueEdit, commitQueueEdit],
  )

  // ── 发送 / 插话 / 停止 ─────────────────────────────────────────────────────
  const submit = useCallback((): void => {
    const intent = sendIntent({ text: value, running, sendWhileBusy: prefs.sendWhileBusy })
    if (intent.kind === 'empty') return
    hideRefs()
    hideCmds()
    if (intent.kind === 'command') {
      if (sessionName === null) {
        // 旧页同款：没有会话时命令不执行、也不清输入框（这句话还留在用户手里）
        void runCommandLine(null, intent.line)
        return
      }
      setValue('')
      pendingCaret.current = 0
      void runCommandLine(sessionName, intent.line)
      return
    }
    setValue('')
    pendingCaret.current = 0
    if (intent.kind === 'queue') {
      void store.queueOp(queueAddOp(intent.text, intent.placement))
      return
    }
    void store.send(intent.text)
  }, [hideCmds, hideRefs, prefs.sendWhileBusy, running, sessionName, value])

  const interject = useCallback((): void => {
    const text = readInput().text.trim()
    if (text === '') return
    const { alt } = busyPlacements(prefs.sendWhileBusy)
    setValue('')
    pendingCaret.current = 0
    hideRefs()
    hideCmds()
    void store.queueOp(queueAddOp(text, alt))
  }, [hideCmds, hideRefs, prefs.sendWhileBusy, readInput])

  const stop = useCallback((): void => {
    void store.stop()
  }, [])

  const acceptRef = useCallback(
    (index: number): void => {
      const token = refTokenRef.current
      const candidate = refList[index]
      const { text, caret } = readInput()
      hideRefs()
      if (token === null || candidate === undefined) return
      const inserted = insertMention(text, caret, token, candidate)
      if (inserted === undefined) return // 语法表示不了：宁可不插，也别写一个读不回的提及
      pendingCaret.current = inserted.caret
      setValue(inserted.value)
    },
    [hideRefs, readInput, refList],
  )

  const acceptCmd = useCallback(
    (index: number): void => {
      const command = cmdList[index]
      hideCmds()
      if (command === undefined) return
      const completed = completeCommand(command.name)
      pendingCaret.current = completed.caret
      setValue(completed.value)
      textareaRef.current?.focus()
    },
    [cmdList, hideCmds],
  )

  // ── 键盘 ───────────────────────────────────────────────────────────────────
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): void => {
      const intent = composerKeyIntent(event.nativeEvent as unknown as ComposerKeyEvent, {
        composingUntil: composingUntil.current,
        now: Date.now(),
        cmdsOpen: cmdList.length > 0,
        cmdsLength: cmdList.length,
        refsOpen: refList.length > 0,
        refsLength: refList.length,
      })
      switch (intent.kind) {
        case 'ime':
          return
        case 'cmd-move':
          event.preventDefault()
          setCmdIndex((current) => cycleIndex(current, intent.delta, cmdList.length))
          return
        case 'cmd-accept':
          event.preventDefault()
          void acceptCmd(cmdIndex)
          return
        case 'cmd-close':
          event.preventDefault()
          hideCmds()
          return
        case 'ref-move':
          event.preventDefault()
          setRefIndex((current) => cycleIndex(current, intent.delta, refList.length))
          return
        case 'ref-accept':
          event.preventDefault()
          acceptRef(refIndex)
          return
        case 'ref-close':
          event.preventDefault()
          hideRefs()
          return
        case 'send':
          event.preventDefault()
          submit()
          return
        case 'ignore':
        case 'pass':
          return
      }
    },
    [acceptCmd, acceptRef, cmdIndex, cmdList.length, hideCmds, hideRefs, refIndex, refList.length, submit],
  )

  // ── 附件（按钮 / 拖拽 / 粘贴三条入口）─────────────────────────────────────
  const uploadFiles = useCallback(
    async (files: readonly File[]): Promise<void> => {
      let working = false
      for (const file of files) {
        const check = checkAttachment(file)
        if (!check.ok) {
          store.note(check.message)
          continue
        }
        working = true
        setAttaching(true)
        const receipt = await store.uploadFile(file)
        if (receipt === null) continue // 失败文案由 store.uploadFile 给（服务端原话）
        const { text, caret } = readInput()
        const inserted = insertUploadPath(text, caret, receipt.path)
        if (inserted !== undefined) {
          pendingCaret.current = inserted.caret
          setValue(inserted.value)
          store.note(uploadNote(receipt))
        }
      }
      if (working) setAttaching(false)
    },
    [readInput],
  )

  // ── 模型 ───────────────────────────────────────────────────────────────────
  const toggleModelMenu = useCallback((): void => {
    if (modelOpen) {
      closeModelMenu()
      return
    }
    const button = modelButtonRef.current
    setModelStyle(button === null ? null : modelMenuStyleFor(button))
    setModelPane('root')
    setModelQuery('')
    setModelOpen(true)
    void store.loadModels(sessionName ?? undefined)
  }, [closeModelMenu, modelOpen, sessionName])

  const switchModel = useCallback(
    (provider: string, providerName: string, model: string): void => {
      closeModelMenu()
      void store.switchModel(provider, providerName, model)
    },
    [closeModelMenu],
  )

  const modelMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeModelMenu()
        modelButtonRef.current?.focus()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const menu = modelMenuRef.current
        if (menu === null) return
        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
        if (items.length === 0) return
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const active = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = active < 0 ? (delta > 0 ? 0 : items.length - 1) : (active + delta + items.length) % items.length
        items[next]?.focus()
        return
      }
      if (event.key === 'ArrowLeft' && modelPane === 'models') {
        event.preventDefault()
        setModelPane('root')
      }
    },
    [closeModelMenu, modelPane],
  )

  // ── 副作用 ─────────────────────────────────────────────────────────────────
  // 输入框随内容长高（dsh `InputBar.module.css` 的 `.input`：坐底态 min-height 36、hero 态 52，
  // 上限 `--dsh-composer-text-max-height: 336px`）。量内容前把 min-height/height 归零：hero 的 52 下限
  // 否则会喂进 `scrollHeight`，会话态回落时读到 52（真机复现过：base 36 却写 52px）。
  // 放在父层而不是 ComposerView：后者被测试按函数直调（无 hook 契约）。
  useEffect(() => {
    const element = textareaRef.current
    if (element === null) return
    const base = sessionName === null ? 52 : 36
    const prevMin = element.style.minHeight
    element.style.minHeight = '0px'
    element.style.height = '0px'
    const content = element.scrollHeight
    element.style.minHeight = prevMin
    element.style.height = `${String(Math.min(Math.max(content, base), 336))}px`
  }, [value, sessionName])

  // 挂载：焦点只给一次（换会话不抢焦点）；模型目录问一次（旧页启动即 loadModels，空态也要能选）
  useEffect(() => {
    textareaRef.current?.focus()
    void store.loadModels(store.getSnapshot().session?.name)
  }, [])

  // 程序化插入之后把光标放到插入文本之后
  useEffect(() => {
    const caret = pendingCaret.current
    if (caret === null) return
    pendingCaret.current = null
    const element = textareaRef.current
    if (element === null) return
    element.focus()
    element.setSelectionRange(caret, caret)
  }, [value])

  // 换会话：浮层与行内编辑收起；token 估算快照重取（分子属于会话，不能跨会话沿用）
  useEffect(() => {
    setEditingId(null)
    setEditDraft('')
    closeModelMenu()
    hideRefs()
    hideCmds()
    setTokenEstimate(null)
    if (sessionName === null) return
    // 新建会话的文件由 /chat 创建：它还没落盘时 /tokens 必然 404（控制台一片红，像坏了）。
    if (state.freshSession) return
    let alive = true
    void fetchTokenSnapshot(sessionName).then((tokens) => {
      if (alive) setTokenEstimate(tokens)
    })
    return () => {
      alive = false
    }
    // closeModelMenu/hideRefs/hideCmds 是稳定回调（useCallback 空依赖/固定依赖）
  }, [sessionName, state.freshSession, closeModelMenu, hideRefs, hideCmds])

  // 运行态变化（旧页 setRunning 的两个动作）：队列可能被投递/消费 ⇒ 重读一次（服务端投影，页面不自己猜）；
  // 侧栏「运行中」那格也要跟着变 ⇒ 重列会话（revision 未变故而是空转，代价很低）。
  useEffect(() => {
    if (sessionName === null) return
    // 同上：文件还没落盘的瞬间别去问队列（404），等第一帧到达由 store 补读。
    if (!state.freshSession) void store.loadQueue(sessionName)
    void store.loadSessions()
  }, [running, sessionName, state.freshSession])

  // 模型菜单：点外面收起（菜单内的点击不算「外面」）
  useEffect(() => {
    if (!modelOpen) return
    const onDocumentClick = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (modelButtonRef.current?.contains(target) === true) return
      if (modelMenuRef.current?.contains(target) === true) return
      closeModelMenu()
    }
    document.addEventListener('click', onDocumentClick)
    return () => document.removeEventListener('click', onDocumentClick)
  }, [closeModelMenu, modelOpen])

  // 模型菜单：打开/切 pane 之后把焦点放进去（原生 <select> 的键盘习惯，自绘要自己补）
  useEffect(() => {
    if (!modelOpen) return
    if (modelPane === 'models') {
      modelSearchRef.current?.focus()
      return
    }
    modelMenuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus()
  }, [modelOpen, modelPane])

  // 卸载：清掉三个 debounce 计时器（否则回调打在已卸载组件上）
  useEffect(() => {
    return () => {
      if (refTimer.current !== null) clearTimeout(refTimer.current)
      if (cmdTimer.current !== null) clearTimeout(cmdTimer.current)
      if (blurTimer.current !== null) clearTimeout(blurTimer.current)
    }
  }, [])

  // ── 组装 ───────────────────────────────────────────────────────────────────
  const menus: ComposerMenusState = {
    refs: { list: refList, index: refIndex, visible: refList.length > 0 },
    cmds: { list: cmdList, index: cmdIndex, visible: cmdList.length > 0 },
    model: { open: modelOpen, pane: modelPane, query: modelQuery, style: modelStyle },
  }

  const chip: ContextChip | null = buildContextChip({
    events: state.events,
    window: state.contextWindow,
    estimate: tokenEstimate,
  })

  const actions: ComposerViewActions = {
    onValueChange: (next) => {
      setValue(next)
      scheduleMenus()
    },
    onKeyDown,
    onCompositionEnd: () => {
      composingUntil.current = Date.now() + 10
    },
    onCaretChange: scheduleMenus,
    onBlur: () => {
      if (blurTimer.current !== null) clearTimeout(blurTimer.current)
      blurTimer.current = setTimeout(() => {
        blurTimer.current = null
        hideRefs()
        hideCmds()
      }, 150) // 让候选行的 onclick 先跑
    },
    onSubmit: submit,
    onStop: stop,
    onInterject: interject,
    onAttach: () => fileInputRef.current?.click(),
    onFiles: (files) => {
      if (files === null) return
      void uploadFiles(Array.from(files))
      if (fileInputRef.current !== null) fileInputRef.current.value = '' // 同一个文件连传两次也要能触发
    },
    onPaste: (event) => {
      const files = event.clipboardData.files
      if (files.length === 0) return
      event.preventDefault()
      void uploadFiles(Array.from(files))
    },
    onDragOver: (event) => {
      event.preventDefault()
      setDropActive(true)
    },
    onDragLeave: () => {
      setDropActive(false)
    },
    onDrop: (event) => {
      event.preventDefault()
      setDropActive(false)
      const files = event.dataTransfer.files
      if (files.length === 0) return
      void uploadFiles(Array.from(files))
    },
    onToggleQueue: () => setQueueCollapsed((current) => !current),
    onStartQueueEdit: startQueueEdit,
    onDraftChange: setEditDraft,
    onCommitQueueEdit: commitQueueEdit,
    onCancelQueueEdit: cancelQueueEdit,
    onQueueEditKeyDown: queueEditKeyDown,
    onRemoveQueueItem: removeQueueItem,
    onToggleQueuePlacement: toggleQueuePlacement,
    onToggleModelMenu: toggleModelMenu,
    onModelPaneChange: (pane) => setModelPane(pane),
    onModelQueryChange: (query) => setModelQuery(query),
    onSwitchModel: switchModel,
    onManageModels:
      onOpenSettings === undefined
        ? undefined
        : () => {
            closeModelMenu()
            onOpenSettings()
          },
    onModelMenuKeyDown: modelMenuKeyDown,
    onAcceptRef: acceptRef,
    onAcceptCmd: acceptCmd,
  }

  return (
    <ComposerView
      state={{
        value,
        hasSession,
        running,
        prefs,
        queue: queued,
        queueCount,
        contextChip: chip,
        models: state.models,
        currentModel: state.currentModel,
        menus,
        queueCollapsed,
        editingId,
        editDraft,
        dropActive,
        attaching,
      }}
      actions={actions}
      chrome={toolsSlot}
      refs={{
        textarea: textareaRef,
        fileInput: fileInputRef,
        modelButton: modelButtonRef,
        modelMenu: modelMenuRef,
        modelSearch: modelSearchRef,
      }}
    />
  )
}
