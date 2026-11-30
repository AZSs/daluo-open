/**
 * **桌面端的 mod 带**（`X-03` 演进，spec/mods.md）：把 `GET /mods` 拉到的声明式树画在输入框上方。
 *
 * 拉取式：组件挂载时向 server 要一次当前帧（不订阅推送）；树的元素是**纯数据**，
 * 这里只负责「怎么画」，不执行任何 mod 代码（mod 跑在 agent 进程的 vm 里）。
 *
 * 一期只画 `Box` / `Text`（与 TUI 状态带同一套元素）；不认识的元素**不画也不崩**——
 * 校验已经发生在 agent 进程（core 的 `校验树`），这里是最后一道渲染兜底。
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'

import { 请求, JSON_POST } from '../apiHttp.ts'

export interface ModTextNode {
  type: 'Text'
  text: string
  color?: string
  bold?: boolean
  dimColor?: boolean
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

export type ModTreeNode = ModTextNode | ModBoxNode | ModProgressNode | ModCodeNode | ModLinkNode | ModButtonNode

export interface ModsFrame {
  revision: number
  items: { id: string; tree: ModTreeNode }[]
  panes: { id: string; tree: ModTreeNode }[]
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

export function 渲染mod树(tree: ModTreeNode, key?: string, onEvent?: (kind: 'press', key: string) => void): ReactNode {
  if (tree.type === 'Text') {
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
export function ModBandView({
  frame,
  onEvent,
}: {
  readonly frame: ModsFrame | null
  readonly onEvent?: (id: string, kind: 'press', key: string) => void
}): ReactNode {
  if (frame === null) return null
  const items = frame.items ?? []
  const panes = frame.panes ?? []
  const failed = frame.failed ?? []
  if (items.length === 0 && panes.length === 0 && failed.length === 0) return null
  return (
    <div className="mod-band" style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 12px' }}>
      {panes.map((pane) => (
        <div key={pane.id} style={{ fontSize: 12, border: '1px solid var(--cc-border, #e4e7ec)', borderRadius: 6, padding: 6 }}>
          {渲染mod树(pane.tree, pane.id, (kind, key) => onEvent?.(pane.id, kind, key))}
        </div>
      ))}
      {items.map((item) => (
        <div key={item.id} style={{ fontSize: 12 }}>
          {渲染mod树(item.tree, item.id, (kind, key) => onEvent?.(item.id, kind, key))}
        </div>
      ))}
      {failed.map((bad) => (
        <div key={bad.id} style={{ fontSize: 12, color: 'var(--cc-color-danger, #e03131)' }}>
          ⚠ mod {bad.id} 坏了：{bad.reason}
        </div>
      ))}
    </div>
  )
}

/** 容器：挂载时拉一次 `/mods`；失败不拖垮页面（mod 带不是会话主面）。 */
export function ModBand(): ReactNode {
  const [frame, setFrame] = useState<ModsFrame | null>(null)
  const 拉 = (): Promise<ModsFrame> => 请求<ModsFrame>('/mods')
  useEffect(() => {
    let 活的 = true
    void 拉()
      .then((f) => { if (活的) setFrame(f) })
      .catch(() => { /* 没有 server / 未登录：当作没有 mod */ })
    return () => { 活的 = false }
  }, [])
  const 事件 = (id: string, kind: 'press', key: string): void => {
    void 请求<{ ok: boolean; revision: number; error?: string }>('/mods/event', JSON_POST({ id, kind, key }))
      .then((r) => { if (!r.ok) console.warn(`mod 交互失败：${r.error ?? '未知原因'}`) })
      .then(() => 拉())
      .then((f) => setFrame(f))
      .catch((e: unknown) => {
        // 交互失败不拖垮页面；给一条诊断，下一次拉取会回到服务端的真实状态
        console.warn(`mod 交互请求失败：${e instanceof Error ? e.message : String(e)}`)
      })
  }
  return <ModBandView frame={frame} onEvent={事件} />
}
