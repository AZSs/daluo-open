/**
 * **桌面端的 mod 带**（`X-03` 演进，spec/mods.md）：把 `GET /mods` 拉到的声明式树画在输入框上方。
 *
 * 拉取式：组件挂载时向 server 要一次当前帧（不订阅推送）；树的元素是**纯数据**，
 * 这里只负责「怎么画」，不执行任何 mod 代码（mod 跑在 agent 进程的 vm 里）。
 *
 * 一期只画 `Box` / `Text`（与 TUI 状态带同一套元素）；不认识的元素**不画也不崩**——
 * 校验已经发生在 agent 进程（core 的 `校验树`），这里是最后一道渲染兜底。
 */
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'

import { 请求, JSON_POST } from '../apiHttp.ts'
import { 跑命令动作, 取新open } from '../modCommands.ts'
import { renderMarkdown } from '../markdown.tsx'

export interface ModTextNode {
  type: 'Text'
  text: string
  color?: string
  bold?: boolean
  dimColor?: boolean
  /** 桌面端按 Markdown 渲染（TUI 仍纯文本；缺省 false）。 */
  markdown?: boolean
}

export interface ModBoxNode {
  type: 'Box'
  flexDirection?: 'row' | 'column'
  children: ModTreeNode[]
}

export interface ModProgressNode {
  type: 'Progress'
  label: string
  value?: number
  max?: number
  valueText?: string
}

export interface ModCodeNode {
  type: 'Code'
  source: string
  language?: string
  path?: string
  format?: 'diff'
  wrap?: 'wrap' | 'truncate-end'
}

export interface ModLinkNode {
  type: 'Link'
  href: string
  label?: string
}

export interface ModButtonNode {
  type: 'Button'
  key: string
  label: string
  variant?: 'primary' | 'secondary'
}

export interface ModInputNode {
  type: 'Input'
  key: string
  label?: string
  placeholder?: string
  value?: string
}

export interface ModSelectOption { value: string; label?: string }

export interface ModSelectNode {
  type: 'Select'
  key: string
  options: ModSelectOption[]
  label?: string
  value?: string
}

export interface ModSvgNode {
  type: 'Svg'
  source: string
  alt: string
  width?: number
  height?: number
}

export interface ModRasterNode {
  type: 'Raster'
  cells: string
  columns: number
  rows: number
  alt?: string
}

export interface ModMarkdownNode {
  type: 'Markdown'
  text: string
}

export type ModTreeNode = ModTextNode | ModBoxNode | ModProgressNode | ModCodeNode | ModLinkNode | ModButtonNode | ModInputNode | ModSelectNode | ModSvgNode | ModMarkdownNode | ModRasterNode

export interface ModsFrame {
  revision: number
  items: { id: string; tree: ModTreeNode }[]
  panes: { id: string; tree: ModTreeNode }[]
  /** `$.ui.status` 的常驻状态行（每个 mod 一行）。 */
  status?: string[]
  /** `$.ui.toast` 的未过期提示。 */
  toasts?: string[]
  /** 与 `toasts` 对齐的过期时刻（ms epoch）；web 据此自动重拉，否则 toast 会挂到下次交互。 */
  toastExpiresAt?: number[]
  /** `$.ui.open` 请求：surface 据此切/聚焦「面板」页签。 */
  open?: { id: string; focus: boolean; rows?: number; seq: number; epoch: string }[]
  /** 命令面（AC-30/35）：mod 命令 + CC 命令 md；桌面 Dock 的「命令」页签用它。 */
  commands?: { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[]
  /** `$.prompt.*`（AC-33）：一次性请求，只在 `?prompt=1` 的拉取里出现（读完即清）。 */
  prompt?: { id: string; seq: number; kind: 'fill' | 'submit'; text?: string }[]
  failed: { id: string; reason: string }[]
}

/** 主题 token（TUI 的槽名）→ CSS 变量；认不出的按原样交给 CSS（`#rrggbb` / 颜色名）。 */
const 颜色: Record<string, string> = {
  强调: 'var(--cc-action-primary, #4f7cff)',
  次要: 'var(--cc-text-secondary, #8a8f98)',
  成功: 'var(--cc-color-success, #2f9e44)',
  失败: 'var(--cc-color-danger, #e03131)',
  警告: 'var(--cc-state-waiting, #f08c00)',
}

export type ModEvent = (kind: 'press' | 'submit' | 'select', key: string, value?: string) => void

/** 两个 `useModsFrame` 实例共用：open 请求按 seq 只处理一次。 */
let 已见open序号 = 0
let 已见openEpoch: string | undefined

export function 渲染mod树(tree: ModTreeNode, key?: string, onEvent?: ModEvent): ReactNode {
  if (tree.type === 'Text') {
    // opt-in：mod 显式声明 markdown 才解析（既有纯文本 mod 的显示不变）
    if (tree.markdown === true) {
      return <div key={key} className="md mod-md">{renderMarkdown(tree.text)}</div>
    }
    const style: CSSProperties = {
      ...(tree.color === undefined ? {} : { color: 颜色[tree.color] ?? tree.color }),
      ...(tree.bold === true ? { fontWeight: 600 } : {}),
      ...(tree.dimColor === true ? { opacity: 0.65 } : {}),
      whiteSpace: 'pre-wrap',
    }
    return (
      <span key={key} style={style}>
        {tree.text}
      </span>
    )
  }
  if (tree.type === 'Progress') {
    const 最大 = tree.max ?? 1
    const 比例 = 最大 <= 0 ? 0 : Math.min(1, Math.max(0, (tree.value ?? 0) / 最大))
    return (
      <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <span style={{ whiteSpace: 'pre-wrap' }}>{tree.label}</span>
        <div style={{ flex: '0 0 120px', height: 6, borderRadius: 3, background: 'var(--cc-bg-hover, #e9ecef)', overflow: 'hidden' }}>
          <div style={{ width: `${String(Math.round(比例 * 100))}%`, height: '100%', background: 'var(--cc-action-primary, #4f7cff)' }} />
        </div>
        <span style={{ opacity: 0.7, whiteSpace: 'pre-wrap' }}>{tree.valueText ?? `${String(Math.round(比例 * 100))}%`}</span>
      </div>
    )
  }
  if (tree.type === 'Code') {
    return (
      <div key={key} style={{ fontSize: 12 }}>
        {tree.path === undefined ? null : <div style={{ opacity: 0.6, marginBottom: 2, whiteSpace: 'pre-wrap' }}>{tree.path}</div>}
        <pre
          style={{
            margin: 0,
            padding: 6,
            borderRadius: 4,
            background: 'var(--cc-bg-hover, #f5f6f7)',
            overflowX: 'auto',
            whiteSpace: tree.wrap === 'truncate-end' ? 'pre' : 'pre-wrap',
          }}
        >
          <code>{tree.source}</code>
        </pre>
      </div>
    )
  }
  if (tree.type === 'Svg') {
    // **走 data URL 的 img**：SVG 里即使带 <script>，img 上下文也不执行；比 dangerouslySetInnerHTML 安全。
    // 编码失败（理论上校验层已拒孤立代理）就退回 alt 文本，绝不让一块 mod 把整页渲染打崩。
    let src: string
    try {
      src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(tree.source)}`
    } catch {
      return <span key={key} style={{ fontSize: 12 }}>[图：{tree.alt}]</span>
    }
    return (
      <img
        key={key}
        src={src}
        alt={tree.alt}
        {...(tree.width === undefined ? {} : { width: tree.width })}
        {...(tree.height === undefined ? {} : { height: tree.height })}
        style={{ maxWidth: '100%' }}
      />
    )
  }
  if (tree.type === 'Raster') {
    const 行s: string[] = []
    for (let r = 0; r < tree.rows; r += 1) 行s.push(tree.cells.slice(r * tree.columns, (r + 1) * tree.columns))
    return <pre key={key} style={{ margin: 0, fontSize: 10, lineHeight: 1.05, overflowX: 'auto' }}>{行s.join('\n')}</pre>
  }
  if (tree.type === 'Markdown') {
    // 一期纯文本（不解析 HTML/Markdown 语法）：先保证「不注入」，渲染格式下一刀
    return <div key={key} style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{tree.text}</div>
  }
  if (tree.type === 'Input') {
    return <ModInput key={key} node={tree} {...(onEvent === undefined ? {} : { onEvent })} />
  }
  if (tree.type === 'Select') {
    return <ModSelect key={key} node={tree} {...(onEvent === undefined ? {} : { onEvent })} />
  }
  if (tree.type === 'Button') {
    return (
      <button
        key={key}
        type="button"
        onClick={() => onEvent?.('press', tree.key)}
        style={{
          padding: '2px 10px',
          borderRadius: 4,
          border: '1px solid var(--cc-border, #d0d5dd)',
          background: tree.variant === 'primary' ? 'var(--cc-action-primary, #4f7cff)' : 'transparent',
          color: tree.variant === 'primary' ? '#fff' : 'inherit',
          cursor: 'pointer',
          fontSize: 12,
        }}
      >
        {tree.label}
      </button>
    )
  }
  if (tree.type === 'Link') {
    return (
      <a key={key} href={tree.href} target="_blank" rel="noreferrer" style={{ color: 'var(--cc-text-link, #4f7cff)', whiteSpace: 'pre-wrap' }}>
        {tree.label ?? tree.href}
      </a>
    )
  }
  if (tree.type === 'Box') {
    const style: CSSProperties = {
      display: 'flex',
      flexDirection: tree.flexDirection === 'row' ? 'row' : 'column',
      gap: 4,
      alignItems: 'baseline',
      flexWrap: 'wrap',
    }
    return (
      <div key={key} style={style}>
        {tree.children.map((child, i) => 渲染mod树(child, `${key ?? 'n'}-${String(i)}`, onEvent))}
      </div>
    )
  }
  return null
}

/** 纯视图：给测试与「没有网络也能画」用。 */
/** 受控输入：Enter 提交，值随事件回传（不在宿主缓存，mod 下一次树为准）。 */
function ModInput({ node, onEvent }: { readonly node: ModInputNode; readonly onEvent?: ModEvent }): ReactNode {
  const [值, set值] = useState(node.value ?? '')
  useEffect(() => { set值(node.value ?? '') }, [node.value])
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
      {node.label === undefined ? null : <span>{node.label}</span>}
      <input
        value={值}
        placeholder={node.placeholder ?? ''}
        onChange={(e) => { set值(e.target.value) }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          onEvent?.('submit', node.key, 值)
        }}
        style={{ padding: '2px 6px', borderRadius: 4, border: '1px solid var(--cc-border, #d0d5dd)', fontSize: 12 }}
      />
    </label>
  )
}

function ModSelect({ node, onEvent }: { readonly node: ModSelectNode; readonly onEvent?: ModEvent }): ReactNode {
  const [值, set值] = useState(node.value ?? node.options[0]?.value ?? '')
  /**
   * 只在「当前选择已不在 options」或「mod 显式改了 value」时同步：
   * 不能一看到 options 新引用就重置（那会把用户刚选的拉回第一项）。
   */
  useEffect(() => {
    set值((当前) => {
      if (node.value !== undefined) return node.value
      return node.options.some((o) => o.value === 当前) ? 当前 : (node.options[0]?.value ?? '')
    })
  }, [node.value, node.options])
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
      {node.label === undefined ? null : <span>{node.label}</span>}
      <select
        value={值}
        onChange={(e) => { set值(e.target.value); onEvent?.('select', node.key, e.target.value) }}
        style={{ padding: '2px 6px', borderRadius: 4, border: '1px solid var(--cc-border, #d0d5dd)', fontSize: 12 }}
      >
        {node.options.map((o) => <option key={o.value} value={o.value}>{o.label ?? o.value}</option>)}
      </select>
    </label>
  )
}

/** 输入框上方的**状态带**：只画 `items`（面板在右侧 Dock）。 */
export function ModBandView({
  frame,
  onEvent,
}: {
  readonly frame: ModsFrame | null
  readonly onEvent?: (id: string, kind: 'press' | 'submit' | 'select', key: string, value?: string) => void
}): ReactNode {
  if (frame === null) return null
  const items = frame.items ?? []
  const failed = frame.failed ?? []
  const status = frame.status ?? []
  const toasts = frame.toasts ?? []
  if (items.length === 0 && failed.length === 0 && status.length === 0 && toasts.length === 0) return null
  /** 与 TUI 的 2 行封顶对齐：`⚠` 优先，最多 2 行，其余如实折叠。 */
  const 条目 = [
    ...failed.map((bad) => ({ id: `bad:${bad.id}`, 是坏: true, 坏: bad, 项: undefined as undefined | { id: string; tree: ModTreeNode } })),
    ...items.map((item) => ({ id: item.id, 是坏: false, 坏: undefined as undefined | { id: string; reason: string }, 项: item })),
  ]
  const 显示 = 条目.slice(0, 2)
  return (
    <div className="mod-band" style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 12px' }}>
      {显示.map((e) => e.是坏
        ? <div key={e.id} style={{ fontSize: 12, color: 'var(--cc-color-danger, #e03131)', maxHeight: '1.5em', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>⚠ mod {e.坏?.id} 坏了：{e.坏?.reason}</div>
        : <div key={e.id} style={{ fontSize: 12, maxHeight: '1.5em', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{e.项 === undefined ? null : 渲染mod树(e.项.tree, e.项.id, (kind, key, value) => onEvent?.(e.项!.id, kind, key, value))}</div>)}
      {条目.length > 2 ? <div style={{ fontSize: 12, opacity: 0.7 }}>…另有 {条目.length - 2} 条状态带未显示</div> : null}
      {toasts.slice(0, 1).map((line, i) => (
        <div key={`ts${String(i)}`} style={{ fontSize: 12, color: 'var(--cc-color-accent, #1971c2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {line}
        </div>
      ))}
      {status.slice(0, 1).map((line, i) => (
        <div key={`st${String(i)}`} style={{ fontSize: 12, opacity: 0.85, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {line}
        </div>
      ))}
    </div>
  )
}

/**
 * **右侧 Dock 的 mod 面板**：画 `panes`。与状态带分开，位置由 Dock 决定（桌面=右栏，对齐 wave）。
 * 没有面板时返回 null（Dock 页签据此可空）。
 */
export function ModPaneView({
  frame,
  onEvent,
}: {
  readonly frame: ModsFrame | null
  readonly onEvent?: (id: string, kind: 'press' | 'submit' | 'select', key: string, value?: string) => void
}): ReactNode {
  const panes = frame?.panes ?? []
  if (panes.length === 0) return null
  return (
    <div className="mod-panes" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, maxHeight: '60vh', overflowY: 'auto' }}>
      {panes.map((pane) => (
        <div key={pane.id} style={{ fontSize: 12, border: '1px solid var(--cc-border, #e4e7ec)', borderRadius: 6, padding: 8 }}>
          {渲染mod树(pane.tree, pane.id, (kind, key, value) => onEvent?.(pane.id, kind, key, value))}
        </div>
      ))}
    </div>
  )
}

/** toast 过期后多久重拉：最近一个 expiresAt + 80ms 缓冲，最少 50ms。 */
export function 下次重拉毫秒(过期s: readonly number[], now: number): number {
  return Math.max(50, Math.min(...过期s) - now + 80)
}

/**
 * `/mods` 的拉取器（状态带与 Dock 共用一份协议）。**不做全局单例**：两处各拉各的，
 * 但交互后广播 `daluo:mods-changed`，两边都会重拉，避免状态带停在旧帧。
 */
export function useModsFrame(opts: { prompt?: boolean } = {}): {
  frame: ModsFrame | null
  事件: (id: string, kind: 'press' | 'submit' | 'select', key: string, value?: string) => void
  跑命令: (id: string, name: string, args?: string) => Promise<{ ok: boolean; error?: string }>
} {
  const [frame, setFrame] = useState<ModsFrame | null>(null)
  // 只有一处（状态带）带 `?prompt=1`：请求是读后即清的一次性资源，两处抢会丢
  const 路径 = opts.prompt === true ? '/mods?prompt=1' : '/mods'
  const 拉 = useCallback((): Promise<ModsFrame> => 请求<ModsFrame>(路径), [路径])
  useEffect(() => {
    let 活的 = true
    const 刷新 = (): void => { void 拉().then((f) => { if (活的) setFrame((prev) => (prev !== null && f.revision < prev.revision ? prev : f)) }).catch(() => {}) }
    刷新()
    window.addEventListener('daluo:mods-changed', 刷新)
    return () => { 活的 = false; window.removeEventListener('daluo:mods-changed', 刷新) }
  }, [拉])
  // `$.ui.open`（AC-37）：带 seq 的一次性动作；状态带与 Dock **共用已见序号**，重复拉取不重放。
  useEffect(() => {
    const 批 = 取新open(frame?.open, 已见open序号, 已见openEpoch)
    已见open序号 = 批.已见
    已见openEpoch = 批.epoch
    for (const 请求 of 批.请求s) window.dispatchEvent(new CustomEvent('daluo:mods-open', { detail: 请求 }))
  }, [frame])
  // `$.prompt.*`（AC-33）：转成窗口事件，由持有输入框的组件（ConversationView）应用。
  useEffect(() => {
    for (const req of frame?.prompt ?? []) window.dispatchEvent(new CustomEvent('daluo:mods-prompt', { detail: req }))
  }, [frame])
  // toast 的 TTL 由服务端定时清；桌面端没有推送，必须按最早的 expiresAt 主动重拉一次。
  useEffect(() => {
    const 过期s = frame?.toastExpiresAt ?? []
    if (过期s.length === 0) return
    const 等到 = 下次重拉毫秒(过期s, Date.now())
    let 活的 = true
    const t = setTimeout(() => {
      void 拉().then((f) => { if (活的) setFrame(f) }).catch(() => {})
    }, 等到)
    return () => { 活的 = false; clearTimeout(t) }
  }, [frame, 拉])
  const 事件 = useCallback((id: string, kind: 'press' | 'submit' | 'select', key: string, value?: string): void => {
    void 请求<{ ok: boolean; revision: number; error?: string }>('/mods/event', JSON_POST({ id, kind, key, ...(value === undefined ? {} : { value }) }))
      .then((r) => { if (!r.ok) console.warn(`mod 交互失败：${r.error ?? '未知原因'}`) })
      .catch((e: unknown) => { console.warn(`mod 交互请求失败：${e instanceof Error ? e.message : String(e)}`) })
      .finally(() => { window.dispatchEvent(new Event('daluo:mods-changed')) })
  }, [])
  /**
   * 命令面（AC-32/35）：`kind=command`。失败**带原话返回**（UI 就地显示，不再只 console.warn）；
   * 执行完无论成败都广播 changed，命令页签与状态带都会重拉。
   */
  const 跑命令 = useCallback(async (id: string, name: string, args?: string): Promise<{ ok: boolean; error?: string }> => {
    const 投稿 = async (path: string, body: unknown): Promise<{ ok: boolean; error?: string }> => {
      try {
        const r = await 请求<{ ok: boolean; revision: number; error?: string }>(path, JSON_POST(body))
        return r.ok ? { ok: true } : { ok: false, ...(r.error === undefined ? {} : { error: r.error }) }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
    return 跑命令动作(投稿, () => { window.dispatchEvent(new Event('daluo:mods-changed')) }, id, name, args)
  }, [])
  return { frame, 事件, 跑命令 }
}

/** 输入框上方的状态带容器。 */
export function ModBand(): ReactNode {
  const { frame, 事件 } = useModsFrame({ prompt: true })
  return <ModBandView frame={frame} onEvent={事件} />
}
