import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { Icon } from '../icons.tsx'
import { slashCommands } from '../data.ts'
import { 合并斜杠 } from '../commands.ts'
import { 上下文档位, 解析上下文百分比 } from '../ctxUsage.ts'
import { 追加路径 } from '../dropPaths.ts'
import { 用外点与Esc关闭 } from '../useDismissPopover.ts'
import { fetchRefs, fetchSkills, type RefCandidate, type SkillMenuItem } from '../sessionInput.ts'
import { composePrompt, refLabel, type MentionRef } from '../composerMentions.ts'
import { fetchModels, setModel as 切换模型API, type ModelsData } from '../api.ts'
import { runShellCommand, 本机命令错误结果, type ShellResult } from '../shellApi.ts'
import { 解析目标命令 } from '../goalCommand.ts'
import { 上传附件, 可以发送, 图片发送提示, 图片引用, 图片占位文本, 是图片附件, 格式化字节, 粘贴文件名, 新附件ID, 附件引用, type 附件项 } from '../attachments.ts'

interface ComposerProps {
  readonly value: string
  readonly onChange: (value: string) => void
  /** 发送（正文已把引用并进去；`composePrompt` 保证 `@path` 留在消息里）。 */
  /** 发送：正文 + 随这句附的图（`images` 只带上传响应里的相对路径；服务端自己认类型/尺寸）。 */
  readonly onSend: (text: string, images?: readonly { readonly path: string }[]) => void
  readonly contextLabel: string
  /** 绝对量（帧 08 ⑥）：`620k / 1M`；缺省不画（没有分母就不编）。 */
  readonly 绝对量?: string
  readonly empty?: boolean
  /** 运行中：发送键变 ■ 停止，Enter 改为入队。 */
  readonly busy?: boolean
  readonly onStop?: () => void
  /** 运行中 Enter：把当前草稿入队（`op:'add'`，默认 queued）。 */
  readonly onQueue?: (text: string) => void
  /** 运行中 ⌘/Ctrl+Enter：把排队项全部改档为插话发送（`op:'steer'`）。 */
  readonly onInterjectAll?: () => void
  /** 会话权限档（undefined = 跟随缺省档）；传了才显示切换 chip。 */
  readonly profile?: 'read-only' | 'workspace' | 'danger-full'
  /** 切档：由页面写 `policy/profile`（危险档的二次确认在输入卡里做）。 */
  readonly onProfile?: (profile: 'read-only' | 'workspace' | 'danger-full') => void
  /** 会话日志名：`/models?session=` 用它取当前模型的图片输入能力（新会话不传 = 取默认模型）。 */
  readonly session?: string | undefined
  /** 计划模式开关（模块 18）：当前状态由 `/thread` 的 planMode 投影给。 */
  readonly planMode?: boolean
  /** 跑中禁用（plan/mode 每次请求装配时读一次，跑中切会让同一 run 前后判据不一致）。 */
  readonly planDisabled?: boolean
  readonly onTogglePlan?: () => void
}

/** 输入卡暴露给视图的投递入口：拖拽/粘贴都从这进（附件状态只在输入卡里，视图不另存一份）。 */
export interface ComposerHandle {
  readonly addFiles: (files: readonly File[]) => void
  /**
   * **把绝对路径插进输入框**（`D-10`，桌面拖入用）。受控组件的 `value` 在父组件手里，
   * 所以这里通过 `onChange` 追加 —— 不另存一份文本状态（两份文本必然漂）。
   */
  readonly addPaths: (paths: readonly string[]) => void
}

type Menu =
  | { readonly kind: 'mention'; readonly query: string }
  | { readonly kind: 'slash'; readonly query: string }

/**
 * 上下文用量的**环形图**（2026-11-20 用户口径：`ctx 0%` 那行文字改成圆圈环形图）。
 *
 * 环按百分比画弧（`stroke-dasharray`/`offset`，不引图表库）；中心是读数，鼠标悬停给完整文案。
 * 读数解析不出（`ctx —`）时画空环 + 「—」——不猜百分比。
 */
function ContextRing({ label, 绝对量 }: { readonly label: string; readonly 绝对量?: string }) {
  const 百分比 = 解析上下文百分比(label)
  const 档 = 上下文档位(百分比)
  const 半径 = 9.5
  const 周长 = 2 * Math.PI * 半径
  const 进度 = 百分比 === null ? 0 : 百分比 / 100
  // 帧 10：上下文环与权限档同步三档 —— 正常档用中性色（它是读数，不是品牌强调色）
  const 颜色 = 档 === 'danger' ? 'var(--red)' : 档 === 'warn' ? 'var(--amber)' : 'var(--text-3)'
  return (
    <button
      className={`ctx-ring ${档}${绝对量 === undefined ? '' : ' with-abs'}`}
      title={`上下文用量：${label.replace(/^ctx\s*/u, '')}${绝对量 === undefined ? '' : `（${绝对量}）`}（环形图；≥80% 提醒、≥90% 危险）`}
      aria-label={`上下文用量 ${label}`}
    >
      <span className="ctx-ring-wrap">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r={半径} fill="none" stroke="var(--border-strong)" strokeWidth="2" opacity="0.55" />
          <circle
            cx="11"
            cy="11"
            r={半径}
            fill="none"
            stroke={颜色}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={周长}
            strokeDashoffset={周长 * (1 - 进度)}
            transform="rotate(-90 12 12)"
            style={{ transition: 'stroke-dashoffset .2s ease, stroke .2s ease' }}
          />
        </svg>
        {/* 读数放在**圆圈内部**（用户口径）；没有读数就只画空环，不再在旁边补一根横线 */}
        {百分比 === null ? null : <span className="ctx-pct">{`${String(Math.round(百分比))}%`}</span>}
      </span>
      {绝对量 === undefined ? null : <span className="ctx-abs">{绝对量}</span>}
    </button>
  )
}

/** 执行环境菜单（纯展示）：明确本机可用、远端未支持，避免“本机”看起来像死按钮。 */
export function 执行环境菜单() {
  return (
    <div className="menu env-pick-menu" role="menu" aria-label="执行环境">
      <div className="menu-head">执行环境</div>
      <div className="menu-item sel" role="menuitem" aria-current="true">
        <Icon name="folder" className="sm" /> 本地机 <span className="key">✓</span>
      </div>
      <div className="menu-item" role="menuitem" aria-disabled="true" title="大罗只在本机执行">
        <Icon name="browser" className="sm" /> 远端执行 <span className="key">未支持</span>
      </div>
      <div className="menu-head" style={{ borderTop: '1px solid var(--border)', paddingTop: '6px' }}>
        执行环境 = 大罗进程所在机器；远端/沙箱切换未实现
      </div>
    </div>
  )
}

/** 输入卡：多行自适应 + 附件/引用 chips + `@`/`/` 菜单 + 模型选择 + 发送/停止。 */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { value, onChange, onSend, contextLabel, 绝对量, empty = false, busy = false, onStop, onQueue, onInterjectAll, profile, onProfile, session, planMode = false, planDisabled = false, onTogglePlan },
  ref,
) {
  const envWrap = useRef<HTMLSpanElement>(null)
  const profileWrap = useRef<HTMLSpanElement>(null)
  const modelWrap = useRef<HTMLSpanElement>(null)
  const mentionMenu = useRef<HTMLDivElement>(null)
  const slashMenu = useRef<HTMLDivElement>(null)
  const 关环境菜单 = useCallback(() => { setEnvMenu(false) }, [])
  const 关权限菜单 = useCallback(() => { setProfileMenu(false) }, [])
  const 关模型菜单 = useCallback(() => { setModelMenu(false) }, [])
  const 关候选菜单 = useCallback(() => { setMenu(null) }, [])
  const [envMenu, setEnvMenu] = useState(false)
  const [profileMenu, setProfileMenu] = useState(false)
  const [确认危险, set确认危险] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const [附件, set附件] = useState<readonly 附件项[]>([])
  /** `!` 本机命令的最近一次结果（只在输入卡里显示；不进会话日志，模型看不到）。 */
  const [本机命令结果, set本机命令结果] = useState<ShellResult | null>(null)
  const [本机命令中, set本机命令中] = useState(false)
  const [refs, setRefs] = useState<readonly MentionRef[]>([])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [menuIndex, setMenuIndex] = useState(0)
  // `@` 候选来自服务端 `GET /refs?query=`（真遍历工作区，不再用 data.ts 的演示数据）。
  const [candidates, setCandidates] = useState<readonly RefCandidate[]>([])
  const [refsTruncated, setRefsTruncated] = useState(false)
  const [refsError, setRefsError] = useState<string | null>(null)
  const [refsLoading, setRefsLoading] = useState(false)
  const [model, setModel] = useState('')
  const [modelMenu, setModelMenu] = useState(false)
  /** `/models` 的真实读数：当前模型 + 按供应商分组（`groups`）+ 平铺清单。 */
  const [模型数据, set模型数据] = useState<ModelsData | null>(null)
  const [模型搜索, set模型搜索] = useState('')
  const [模型错误, set模型错误] = useState<string | null>(null)
  const [模型切换中, set模型切换中] = useState(false)
  /** 当前模型的图片输入能力（undefined = 还没取到/取失败：不拦，避免没依据的拒绝）。 */
  const [图片能力, set图片能力] = useState<{ readonly name: string; readonly vision: boolean } | undefined>(undefined)
  /** 发送时被图片闸拦下的一句话（主句 + 一行说明）；下一次发送/移除图片即清。 */
  const [输入提示, set输入提示] = useState<{ readonly text: string; readonly hint: string } | null>(null)

  useEffect(() => {
    let 取消 = false
    fetchModels(session)
      .then((models) => {
        if (取消) return
        set模型数据(models)
        setModel(models.current)
        set图片能力({ name: models.current, vision: models.currentVision })
      })
      .catch(() => {
        if (!取消) set图片能力(undefined)
      })
    return () => {
      取消 = true
    }
  }, [session])

  useEffect(() => {
    if (图片发送提示(附件, 图片能力?.vision ?? null) === null) set输入提示(null)
  }, [附件, 图片能力])

  // 弹层关闭：点空白区 / Esc（四个选择器的弹层共用一套口径；同时只允许一个弹层开着）
  用外点与Esc关闭({ 打开: envMenu, 关闭: 关环境菜单, 容器: envWrap })
  用外点与Esc关闭({ 打开: profileMenu, 关闭: 关权限菜单, 容器: profileWrap })
  用外点与Esc关闭({ 打开: modelMenu, 关闭: 关模型菜单, 容器: modelWrap })
  用外点与Esc关闭({ 打开: menu?.kind === 'mention', 关闭: 关候选菜单, 容器: mentionMenu })
  用外点与Esc关闭({ 打开: menu?.kind === 'slash', 关闭: 关候选菜单, 容器: slashMenu })

  const focus = (): void => {
    textarea.current?.focus()
  }

  /** 每个文件一件芯片：先 `uploading`，POST 回来再分「可读 / 非文本」；失败留在原地（不静默丢）。 */
  const 添加文件 = (files: readonly File[]): void => {
    for (const file of files) {
      const id = 新附件ID()
      set附件((current) => [...current, { id, name: file.name, state: 'uploading', mediaType: file.type }])
      void 上传附件(file)
        .then((result) => {
          set附件((current) => current.map((item) => (item.id === id ? { ...item, name: result.name, state: 'ok', result } : item)))
        })
        .catch((error: unknown) => {
          set附件((current) =>
            current.map((item) => (item.id === id ? { ...item, state: 'failed', error: error instanceof Error ? error.message : String(error) } : item)),
          )
        })
    }
  }

  useImperativeHandle(ref, () => ({ addFiles: 添加文件, addPaths: (paths: readonly string[]) => { onChange(追加路径(value, paths)) } }))

  useEffect(() => {
    const el = textarea.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${String(Math.min(el.scrollHeight, 220))}px`
  }, [value])

  const mentionList = menu?.kind === 'mention' ? candidates : []
  /**
   * 技能命令（`GET /skills`）：与静态表合并成 `/` 菜单。静态表优先（同名以产品命令为准），
   * 技能只补名字与一行描述——选中后插入 `/name `，服务端再统一改写成提示词。
   */
  const [技能命令, set技能命令] = useState<readonly SkillMenuItem[]>([])
  useEffect(() => {
    let alive = true
    void fetchSkills()
      .then((r) => { if (alive) set技能命令(r.skills) })
      .catch(() => { /* 补全失败不影响输入；服务端改写仍然生效 */ })
    return () => { alive = false }
  }, [])
  const 全部斜杠 = 合并斜杠(slashCommands, 技能命令)
  const slashList = menu?.kind === 'slash' ? 全部斜杠.filter((item) => item.name.includes(menu.query)) : []
  const canSend = 可以发送(value, refs, 附件)
  const 失败附件 = 附件.filter((item) => item.state === 'failed')

  // 菜单打开期间按输入串查候选：120ms 防抖 + 只认最后一次（过期的响应直接丢）。
  useEffect(() => {
    if (menu?.kind !== 'mention') return
    const query = menu.query
    let alive = true
    setRefsLoading(true)
    const timer = setTimeout(() => {
      void fetchRefs(query)
        .then((data) => {
          if (!alive) return
          setCandidates(data.candidates)
          setRefsTruncated(data.truncated)
          setRefsError(null)
        })
        .catch((error: unknown) => {
          if (!alive) return
          setCandidates([])
          setRefsTruncated(false)
          setRefsError(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          if (alive) setRefsLoading(false)
        })
    }, 120)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [menu])

  const insertMention = (candidate: RefCandidate): void => {
    const ref: MentionRef = { path: candidate.path, kind: candidate.kind }
    setRefs((current) => (current.some((item) => item.path === ref.path) ? current : [...current, ref]))
    onChange(value.replace(/@([^\s@]*)$/, ''))
    setMenu(null)
    focus()
  }

  const insertSlash = (name: string): void => {
    onChange(`${name} `)
    setMenu(null)
    focus()
  }

  const handleChange = (next: string): void => {
    onChange(next)
    const mention = /@([^\s@]*)$/.exec(next)
    if (mention !== null) {
      setMenu({ kind: 'mention', query: mention[1] ?? '' })
      setMenuIndex(0)
      return
    }
    if (next.startsWith('/') && !next.includes(' ')) {
      setMenu({ kind: 'slash', query: next.slice(1) })
      setMenuIndex(0)
      return
    }
    setMenu(null)
  }

  /** 图片闸（2026-11-05 用户裁定）：当前模型没声明图片输入 ⇒ 发送那一刻直接提示，不发、也不清掉草稿。 */
  const 图片被拦 = (): boolean => {
    const 提示 = 图片发送提示(附件, 图片能力?.vision ?? null)
    if (提示 === null) return false
    set输入提示({ text: 提示, hint: '换一个声明了图片输入的模型，或先把图片移除。' })
    return true
  }

  /** 切模型：写服务端（带 session = 只改本会话；不带 = 改新会话默认），成功后再拉一次 `/models`。 */
  const 切模型 = async (名称: string): Promise<void> => {
    if (名称 === model || 模型切换中) return
    set模型切换中(true)
    set模型错误(null)
    try {
      await 切换模型API(名称, session)
      const models = await fetchModels(session)
      set模型数据(models)
      setModel(models.current)
      set图片能力({ name: models.current, vision: models.currentVision })
      setModelMenu(false)
      set模型搜索('')
    } catch (error) {
      set模型错误(error instanceof Error ? error.message : String(error))
    } finally {
      set模型切换中(false)
    }
  }

  /** `!` 本机命令：不进模型、不进会话日志；结果只在输入卡里给一张卡（spec/web-shell.md）。 */
  const 跑本机命令 = async (原文: string): Promise<void> => {
    const 命令 = 原文.trimStart().slice(1).trim()
    if (命令 === '') {
      set本机命令结果(本机命令错误结果('', '用法：`!<命令>`（例：`!git status`）'))
      return
    }
    set本机命令中(true)
    set本机命令结果(null)
    try {
      set本机命令结果(await runShellCommand(命令))
      onChange('')
      setRefs([])
    } catch (error) {
      set本机命令结果(本机命令错误结果(命令, error instanceof Error ? error.message : String(error)))
    } finally {
      set本机命令中(false)
    }
  }

  const 发送 = (): void => {
    if (本机命令中) return
    // 只认**第一个非空白字符**是 `!`：`!` 之后原样交给 shell（与 TUI 刀21 的口径一致）
    if (value.trimStart().startsWith('!')) {
      void 跑本机命令(value)
      return
    }
    if (图片被拦()) return
    const 图 = 图片引用(附件)
    const 正文 = composePrompt(value, [...refs, ...附件引用(附件)])
    // 只发图、没打字：正文给一句占位（`/chat` 要非空 prompt；图本身走 `images`，不进正文）
    onSend(正文.trim() === '' && 图.length > 0 ? 图片占位文本(附件) : 正文, 图.length === 0 ? undefined : 图)
    setRefs([])
    set附件([])
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (menu !== null) {
      const list = menu.kind === 'mention' ? mentionList : slashList
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setMenuIndex((index) => (list.length === 0 ? 0 : (index + 1) % list.length))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setMenuIndex((index) => (list.length === 0 ? 0 : (index - 1 + list.length) % list.length))
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenu(null)
        return
      }
      if (event.key === 'Enter' || (event.key === 'Tab' && menu.kind === 'slash')) {
        if (list.length === 0) return
        event.preventDefault()
        if (menu.kind === 'mention') {
          const picked = mentionList[menuIndex] ?? mentionList[0]
          if (picked !== undefined) insertMention(picked)
        } else {
          const picked = slashList[menuIndex] ?? slashList[0]
          if (picked !== undefined) insertSlash(picked.name)
        }
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      onInterjectAll?.()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (busy) {
        if (图片被拦()) return
        // 排队通道只存文本（`POST /queue` 的契约）——运行中带图排队会把图静默丢掉，所以**明确拒绝**：
        // 要么等这一轮结束再发，要么先移除图片。不假装排上了。
        if (图片引用(附件).length > 0) {
          set输入提示({ text: '运行中不能排队带图', hint: '等这一轮结束再发；或先把图片移除。' })
          return
        }
        // `/goal` 是客户端拦截的命令（不发给模型）：跑中排队它，下一轮会被当聊天发出去。
        // 目标写入口本身跑中也 409，所以这里直接拒绝，不假装排上了。
        if (解析目标命令(value) !== null) {
          set输入提示({ text: '运行中不能改目标', hint: '等这一轮结束再发；或先停止当前回合。' })
          return
        }
        if (value.trim() !== '' || refs.length > 0 || 附件.length > 0) {
          onQueue?.(composePrompt(value, [...refs, ...附件引用(附件)]))
          setRefs([])
          set附件([])
        }
        return
      }
      if (canSend) 发送()
    }
  }

  return (
    <div className={empty ? 'composer empty-composer' : 'composer'}>
      {/* 帧 09：跑起来时输入卡顶沿走一条 2px 进度线 —— 比在卡下另印一行「运行中」更像「在动」 */}
      {busy ? <div className="prog" aria-hidden="true" /> : null}
      {/* 帧 08 ⑤：计划模式是「这个会话此刻的权限开关」，开启时标记上移到输入卡右上 */}
      {planMode ? (
        <div className="composer-top">
          <span className="mode-badge plan">
            <Icon name="plan" className="sm" />
            计划模式{planDisabled ? ' · 跑中不能切' : ''}
          </span>
        </div>
      ) : null}
      {refs.length > 0 || 附件.length > 0 ? (
        <div className="chips">
          {refs.map((ref) => (
            <span className="att" key={`ref-${ref.path}`}>
              <span className="g">@</span>
              <span className="att-path">{refLabel(ref)}</span>
              <button
                className="x"
                title="移除引用"
                onClick={() => {
                  setRefs((current) => current.filter((item) => item.path !== ref.path))
                }}
              >
                ✕
              </button>
            </span>
          ))}
          {附件.map((item) => {
            const 结果 = item.result
            const 是文本 = 结果?.textLike ?? true
            const 状态类 = item.state === 'uploading' ? ' uploading' : item.state === 'failed' ? ' failed' : ''
            return (
              <span className={`att${状态类}`} key={item.id} title={结果?.path ?? item.name}>
                {结果 !== undefined && !结果.textLike ? (
                  <img className="thumb" src={`/file/raw?path=${encodeURIComponent(结果.path)}`} alt="" />
                ) : (
                  <span className="g">▤</span>
                )}
                <span className="att-name">{item.name}</span>
                {结果 === undefined ? null : <span className="att-size">{格式化字节(结果.bytes)}</span>}
                {item.state === 'uploading' ? (
                  <span className="att-tag muted">上传中</span>
                ) : item.state === 'failed' ? (
                  <span className="att-tag bad">失败</span>
                ) : 是文本 ? (
                  <span className="att-tag ok">可读</span>
                ) : 是图片附件(item) ? (
                  <span className="att-tag muted">图片</span>
                ) : (
                  <span className="att-tag warn">非文本 · 只落盘</span>
                )}
                {item.state === 'uploading' ? <span className="spinner" /> : null}
                <button
                  className="x"
                  title="移除附件（只去掉本次输入里的引用；已上传的文件仍在 .daluo/uploads/，删除要走审批）"
                  onClick={() => {
                    set附件((current) => current.filter((entry) => entry.id !== item.id))
                  }}
                >
                  ✕
                </button>
              </span>
            )
          })}
        </div>
      ) : null}

      {menu?.kind === 'mention' ? (
        <div className="menu" ref={mentionMenu}>
          <div className="menu-head">
            <span>引用文件 · 工作区 daluo</span>
            <span style={{ marginLeft: 'auto' }}>↑↓ 选择 · Enter 插入 · Esc 关闭</span>
          </div>
          {mentionList.map((candidate, index) => (
            <button
              className={index === menuIndex ? 'menu-item sel' : 'menu-item'}
              key={`${candidate.kind}-${candidate.path}`}
              onMouseDown={(event) => {
                event.preventDefault()
                insertMention(candidate)
              }}
            >
              <span className="g">{candidate.kind === 'directory' ? '◻' : '▤'}</span>
              <span className="path">{refLabel(candidate)}</span>
              {candidate.kind === 'directory' ? <span className="key">目录</span> : null}
            </button>
          ))}
          {refsError !== null ? <div className="menu-item empty">候选取不到：{refsError}</div> : null}
          {refsError === null && mentionList.length === 0 && !refsLoading ? <div className="menu-item empty">没有匹配的路径</div> : null}
          {refsLoading ? <div className="menu-item empty">查工作区…</div> : null}
          {refsTruncated ? <div className="menu-foot">结果可能被截断（遍历到 5 万条上限就停）——先打几个字符收窄</div> : null}
        </div>
      ) : null}

      {menu?.kind === 'slash' ? (
        <div className="menu" ref={slashMenu}>
          <div className="menu-head">
            <span>技能与指令</span>
            <span style={{ marginLeft: 'auto' }}>Tab 补全 · Enter 执行 · Esc 关闭</span>
          </div>
          {slashList.map((command, index) => (
            <button
              className={index === menuIndex ? 'menu-item sel' : 'menu-item'}
              key={command.name}
              onMouseDown={(event) => {
                event.preventDefault()
                insertSlash(command.name)
              }}
            >
              <span className="g">›</span>
              {command.name} {command.desc}
              <span className="key">{command.scope}</span>
            </button>
          ))}
          {slashList.length === 0 ? <div className="menu-item">没有匹配的指令</div> : null}
        </div>
      ) : null}

      <input
        ref={filePicker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          添加文件(files)
        }}
      />

      <textarea
        data-dsh-part="composer-input"
        ref={textarea}
        rows={1}
        value={value}
        placeholder="发消息或创建任务，/ 调用指令，@ 文件或对话"
        onChange={(event) => {
          handleChange(event.target.value)
        }}
        onKeyDown={handleKeyDown}
        onPaste={(event) => {
          // 剪贴板图片：命名后走同一个 /upload（不是第二套通道；图片仍是「只落盘、模型读不到」）。
          const 图片 = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'))
          if (图片.length === 0) return
          event.preventDefault()
          const now = new Date()
          添加文件(图片.map((file, index) => new File([file], 粘贴文件名(now, index), { type: file.type })))
        }}
      />

      {本机命令结果 === null ? null : (
        <div className={本机命令结果.ok ? 'shell-result ok' : 'shell-result err'}>
          <div className="shell-head">
            <span className="shell-prompt">$</span>
            <code className="shell-cmd">{本机命令结果.command === '' ? '（空命令）' : 本机命令结果.command}</code>
            <span className="shell-state">
              {本机命令结果.error !== undefined
                ? 本机命令结果.error
                : 本机命令结果.ok
                  ? `完成 ${(本机命令结果.durationMs / 1000).toFixed(1)}s`
                  : `退出码 ${String(本机命令结果.exitCode ?? '—')}`}
            </span>
            <span className="grow" />
            <span className="shell-note">本机命令 · 不进会话日志（模型看不到）</span>
            <button className="shell-x" title="收起" aria-label="收起本机命令结果" onClick={() => { set本机命令结果(null) }}>✕</button>
          </div>
          {(() => {
            const 输出 = [本机命令结果.stdout, 本机命令结果.stderr].filter((段) => 段 !== '').join('')
            if (输出 === '') return 本机命令结果.error === undefined ? <div className="shell-empty">（无输出）</div> : null
            return <pre className="shell-out">{本机命令结果.truncated ? `${输出}
…（输出已截断）` : 输出}</pre>
          })()}
        </div>
      )}

      {输入提示 === null ? null : (
        <div className="att-error">
          <div className="att-error-title">
            <b>{输入提示.text}</b>
          </div>
          <div className="att-error-line dim">{输入提示.hint}</div>
        </div>
      )}

      {失败附件.length === 0 ? null : (
        <div className="att-error">
          <div className="att-error-title">
            <b>上传被拒：</b>
            {失败附件[0]?.error}
          </div>
          {失败附件.slice(1).map((item) => (
            <div className="att-error-line" key={item.id}>
              {item.name}：{item.error}
            </div>
          ))}
          <div className="att-error-line dim">大文件请直接放进工作区再用 @ 引用（cp 一次，没有中间层）；空文件不上传。</div>
        </div>
      )}

      <div className="composer-bar">
        {/*
          **一个 `+` 收掉四个入口**（2026-12-07，用户口径「参考图那样，底栏只有一行」）。
          原来常驻四枚 `+ @ ! /`：三个字符按钮换来的信息量不如占位文案里的一句话
          （要用了直接敲），却把底栏挤成两排、还让发送键夹在中间。
          附件仍需一个真按钮（要开文件选择器，敲不出来）。
        */}
        <button
          className="tool-btn plus"
          title="添加附件（也可以把文件拖进来，或直接粘贴截图）"
          aria-label="添加附件"
          onClick={() => {
            filePicker.current?.click()
          }}
        >
          <Icon name="plus" />
        </button>
        <span className="grow" />
        {busy ? (
          <button className="stop" title="停止" aria-label="停止" onClick={() => onStop?.()}>
            <Icon name="stop" />
          </button>
        ) : (
          <button className="send" title="发送" aria-label="发送" disabled={!canSend} onClick={发送}>
            <Icon name="send" />
          </button>
        )}
        <div className="composer-foot">
          <span style={{ position: 'relative' }} ref={envWrap}>
            <button
              type="button"
              className="foot-env"
              title="执行环境（大罗只在本机执行）"
              aria-expanded={envMenu}
              onClick={() => {
                setEnvMenu((open) => !open)
                setProfileMenu(false)
                setModelMenu(false)
                setMenu(null)
              }}
            >
              <Icon name="folder" className="sm" /> 本机
            </button>
            {envMenu ? <执行环境菜单 /> : null}
          </span>
        {onProfile === undefined ? null : (
          <span style={{ position: 'relative' }} ref={profileWrap}>
            <button
              className={profile === 'danger-full' ? 'model-chip profile-chip danger' : profile === 'workspace' ? 'model-chip profile-chip warn' : 'model-chip profile-chip'}
              title="切换这个会话的权限档（写 policy/profile，下一轮生效）"
              onClick={() => {
                setProfileMenu((open) => !open)
                setEnvMenu(false)
                setModelMenu(false)
                setMenu(null)
              }}
            >
              <Icon name="shield" className="sm" />
              {profile === undefined ? '缺省档' : 档名[profile]}
            </button>
            {profileMenu ? (
              <div className="menu" style={{ position: 'absolute', bottom: '36px', right: 0, width: '300px', marginBottom: 0 }}>
                <div className="menu-head">会话权限档 · 只影响这个会话</div>
                {(['read-only', 'workspace', 'danger-full'] as const).map((value) => (
                  <button
                    className={value === profile ? 'menu-item sel' : value === 'danger-full' ? 'menu-item mi-danger' : 'menu-item'}
                    key={value}
                    onClick={() => {
                      setProfileMenu(false)
                      if (value === profile) return
                      if (value === 'danger-full') {
                        set确认危险(true)
                        return
                      }
                      onProfile(value)
                    }}
                  >
                    <Icon name="shield" className="sm" />
                    {档名[value]}
                    <span className="key">{档说明[value]}</span>
                    {value === profile ? <Icon name="check" className="sm" /> : null}
                  </button>
                ))}
                <div className="menu-head" style={{ borderTop: '1px solid var(--border)', paddingTop: '6px' }}>
                  切档写进事件日志，下一轮请求生效
                </div>
              </div>
            ) : null}
          </span>
        )}
        <ContextRing label={contextLabel} 绝对量={绝对量} />
        <button
          className={planMode === true ? 'plan-toggle on' : 'plan-toggle'}
          type="button"
          title={planDisabled === true ? '运行中不能切计划模式：等这一轮结束' : '计划模式：只读探索，不写文件'}
          disabled={planDisabled === true}
          onClick={onTogglePlan}
        >
          <Icon name="palette" className="sm" /> 计划模式
        </button>
        <span style={{ position: 'relative' }} ref={modelWrap}>
          <button
            className="model-chip"
            title="选择模型"
            onClick={() => {
              setModelMenu((open) => !open)
              setEnvMenu(false)
              setProfileMenu(false)
              setMenu(null)
            }}
          >
            {model}
          </button>
          {modelMenu ? (() => {
            const 查询 = 模型搜索.trim().toLowerCase()
            const 分组s = (模型数据?.groups ?? [])
              .map((group) => ({
                ...group,
                models: group.models.filter((item) => 查询 === ''
                  || item.name.toLowerCase().includes(查询)
                  || group.name.toLowerCase().includes(查询)),
              }))
              .filter((group) => group.models.length > 0)
            const 已知 = new Set((模型数据?.groups ?? []).flatMap((group) => group.models.map((item) => item.name)))
            const 其它 = (模型数据?.models ?? [])
              .filter((name) => !已知.has(name))
              .filter((name) => 查询 === '' || name.toLowerCase().includes(查询))
            const 无结果 = 分组s.length === 0 && 其它.length === 0
            return (
              <div className="menu model-menu">
                <div className="menu-head">选择模型{模型切换中 ? ' · 切换中…' : ''}</div>
                <input
                  className="model-search"
                  placeholder="搜索模型或供应商…"
                  value={模型搜索}
                  autoFocus
                  onChange={(event) => { set模型搜索(event.target.value) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') { event.preventDefault(); setModelMenu(false) }
                  }}
                />
                {模型错误 === null ? null : <div className="model-error">{模型错误}</div>}
                {模型数据 === null ? <div className="model-note">读取模型列表…</div> : null}
                <div className="model-list">
                  {分组s.map((group) => (
                    <div className="model-group" key={group.id}>
                      <div className="model-group-head">
                        {group.name}
                        {group.active ? <span className="model-group-tag">当前供应商</span> : null}
                      </div>
                      {group.models.map((item) => {
                        const 上下文 = item.contextWindowTokens === undefined ? '' : `${String(item.contextWindowTokens)} 上下文`
                        return (
                          <button
                            className={item.name === model ? 'menu-item model-row sel' : 'menu-item model-row'}
                            key={`${group.id}/${item.name}`}
                            disabled={模型切换中}
                            onClick={() => { void 切模型(item.name) }}
                          >
                            <span className="g">{item.name === model ? '●' : '○'}</span>
                            <span className="model-row-main">
                              <span className="model-name">{item.name}</span>
                              <span className="model-provider">{group.name}</span>
                            </span>
                            <span className="key">{item.name === model ? (上下文 === '' ? '当前' : `当前 · ${上下文}`) : 上下文}</span>
                          </button>
                        )
                      })}
                    </div>
                  ))}
                  {其它.length === 0 ? null : (
                    <div className="model-group">
                      <div className="model-group-head">其它</div>
                      {其它.map((name) => (
                        <button
                          className={name === model ? 'menu-item model-row sel' : 'menu-item model-row'}
                          key={`other/${name}`}
                          disabled={模型切换中}
                          onClick={() => { void 切模型(name) }}
                        >
                          <span className="g">{name === model ? '●' : '○'}</span>
                          <span className="model-row-main"><span className="model-name">{name}</span></span>
                          {name === model ? <span className="key">当前</span> : null}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {无结果 && 模型数据 !== null ? <div className="model-note">没有匹配的模型。</div> : null}
              </div>
            )
          })() : null}
        </span>
        </div>
      </div>
      {确认危险 ? (
        <div className="modal-mask" role="dialog" aria-modal="true" data-dsh-part="dialog">
          <div className="modal">
            <h3><span className="g" style={{ color: 'var(--red)' }}>⚠</span> 切到「完全放开」？</h3>
            <p>这个会话不再限制路径，也不再跑 Guardian 审查：写文件、跑命令都会直接执行。风险和它造成的一切由你自己兜。</p>
            <div className="modal-actions">
              <button className="btn" onClick={() => { set确认危险(false) }}>取消</button>
              <button className="btn danger" onClick={() => { set确认危险(false); onProfile?.('danger-full') }}>确认切换</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
})

const 档名 = { 'read-only': '只读', workspace: '工作区可写', 'danger-full': '完全放开' } as const
const 档说明 = {
  'read-only': '只能读',
  workspace: '工作区内可写',
  'danger-full': '不限路径 · 不审查',
} as const
