/**
 * TUI 的**文件预览面**（GitHub issue #89 的 TUI 部分）：模型 `open_file` 请求 → 右侧非模态预览栏。
 *
 * **为什么是侧栏而不是全屏模态**：issue 的验收要求「打开预览后输入区仍可打字」——模态层会把输入区一起
 * 顶掉（刀16 的取舍）。所以预览占消息区右半、与对话并列；输入区/状态栏完全不动，`Esc` 关闭时消息区的
 * 滚动状态**从未被改过**（自然回到原视口）。
 *
 * 纯逻辑（窗口/行号/高亮/二进制判定）都在这里；`use预览` 只做「订阅界面请求流 + 读文件 + 状态」，
 * 渲染交给 `frame.ts`（右侧 Box）与 `app.ts` 的一行接线。
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { useEffect, useRef, useState } from 'react'

import { 界面请求流 } from '@daluo/core/internal'

import { clipToWidth } from './text-width.ts'

/** 单次预览读取上限（超过只显示前一段并如实说）。 */
export const 预览最大字节 = 512 * 1024

export interface 预览数据 {
  readonly path: string
  readonly lines: readonly string[]
  /** 1-based 目标行（模型请求带的行号；不在文件范围内就只打开文件）。 */
  readonly 目标行?: number
  /** 首个可见行（0-based）。 */
  readonly 顶部: number
  /** 非空 = 为什么没有正文（二进制/非 UTF-8/读不到/超大截断之外的说明）。 */
  readonly 提示?: string
  readonly 字节?: number
}

/** 预览栏与左栏宽度：预览占内容宽 ~45%，左右各留最小可用宽度；极窄终端退回 0（不画预览）。 */
export function 预览布局(内容宽: number): { 预览宽: number; 左宽: number } {
  const 预览宽 = Math.max(24, Math.min(72, Math.floor(内容宽 * 0.45)))
  const 左宽 = 内容宽 - 预览宽 // 分隔符 `│ ` 已算进预览宽
  if (左宽 < 24) return { 预览宽: 0, 左宽: 内容宽 }
  return { 预览宽, 左宽 }
}

/** 打开时把目标行放到窗口中段（0-based 顶部）。 */
export function 首屏顶部(目标行: number | undefined, 内容行数: number, 高: number): number {
  const 视 = Math.max(1, 高 - 1) // 标题行之外的可视行
  if (目标行 === undefined || 目标行 <= 1) return 0
  const 顶 = Math.max(0, 目标行 - 1 - Math.floor(视 / 2))
  return Math.min(顶, Math.max(0, 内容行数 - 视))
}

/** 滚动预览（delta = 行，正 = 往下看更晚的行）；clamp 在 [0, 行数-视] 。 */
export function 滚动预览(数据: 预览数据, delta: number, 高: number): 预览数据 {
  const 视 = Math.max(1, 高 - 1)
  const 上限 = Math.max(0, 数据.lines.length - 视)
  const 顶 = Math.min(上限, Math.max(0, 数据.顶部 + delta))
  return 顶 === 数据.顶部 ? 数据 : { ...数据, 顶部: 顶 }
}

export interface 预览行 {
  readonly text: string
  /** 目标行（用强调色画）。 */
  readonly 目标: boolean
}

/** 预览栏的每一行（标题 + 带行号的正文 + 补空）；宽度含分隔符 `│ ` 两列。 */
export function 预览行s(数据: 预览数据, 高: number, 宽: number): 预览行[] {
  const 文本宽 = Math.max(1, 宽 - 2)
  const 标题 = `文件 ${basename(数据.path)}${数据.目标行 === undefined ? '' : `:${String(数据.目标行)}`}（Esc 关闭 · PgUp/PgDn 滚动）`
  const 行s: 预览行[] = [{ text: clipToWidth(标题, 文本宽), 目标: false }]
  if (数据.提示 !== undefined && 数据.lines.length === 0) {
    行s.push({ text: clipToWidth(数据.提示, 文本宽), 目标: false })
  } else {
    const 视 = Math.max(0, 高 - 1)
    for (let i = 0; i < 视; i += 1) {
      const 序号 = 数据.顶部 + i
      const 原文 = 数据.lines[序号]
      if (原文 === undefined) { 行s.push({ text: '', 目标: false }); continue }
      行s.push({
        text: clipToWidth(`${String(序号 + 1).padStart(4, ' ')}│ ${原文}`, 文本宽),
        目标: 数据.目标行 === 序号 + 1,
      })
    }
    if (数据.提示 !== undefined) 行s.push({ text: clipToWidth(数据.提示, 文本宽), 目标: false })
  }
  return 行s.slice(0, Math.max(0, 高))
}

/** 读一个文件给预览：二进制/非 UTF-8/超大/读不到都**如实说**，不假装能看。 */
export async function 读预览(path: string): Promise<预览数据> {
  try {
    const 字节 = await readFile(path)
    const 截断 = 字节.length > 预览最大字节
    const 段 = 截断 ? 字节.subarray(0, 预览最大字节) : 字节
    if (段.includes(0)) return { path, lines: [], 顶部: 0, 提示: '二进制文件不预览（可用系统应用打开）', 字节: 字节.length }
    const 文本 = 段.toString('utf8')
    if (!Buffer.from(文本, 'utf8').equals(段)) {
      return { path, lines: [], 顶部: 0, 提示: '非 UTF-8 文本不内嵌预览', 字节: 字节.length }
    }
    const lines = 文本.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    return {
      path,
      lines,
      顶部: 0,
      字节: 字节.length,
      ...(截断 ? { 提示: `文件较大：只显示前 ${String(预览最大字节 / 1024)}KB` } : {}),
    }
  } catch (error) {
    return { path, lines: [], 顶部: 0, 提示: `读不到：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** TUI 里一份预览的会话态（打开/关闭/滚动 + 视图）。 */
export interface 预览会话 {
  readonly 数据: 预览数据 | null
  打开(path: string, line?: number): Promise<void>
  关闭(): void
  滚动(delta: number): void
  视图(高: number, 内容宽: number): { 行s: 预览行[]; 预览宽: number; 左宽: number } | null
}

/**
 * 订阅界面请求流并维护预览态（模型请求只认**当前会话**；会话文件对不上就不弹）。
 * `高` 走 ref：打开时按当时的面板高度算首屏，不因 resize 重建订阅。
 */
export function use预览(input: { 会话文件: string; 高: number }): 预览会话 {
  const [数据, set数据] = useState<预览数据 | null>(null)
  const 高ref = useRef(input.高)
  高ref.current = input.高
  const 会话ref = useRef(input.会话文件)
  会话ref.current = input.会话文件
  useEffect(() => {
    const 退订 = 界面请求流().订阅((req) => {
      const 当前 = 会话ref.current
      if (当前 !== '' && req.会话 !== 当前 && !req.会话.endsWith(`/${当前}`)) return
      void 读预览(req.path).then((d) => set数据({ ...d, ...(req.line === undefined ? {} : { 目标行: req.line }) }))
    })
    return 退订
  }, [])
  return {
    数据,
    打开: async (path, line) => {
      const d = await 读预览(path)
      const 高 = Math.max(3, 高ref.current)
      set数据({ ...d, ...(line === undefined ? {} : { 目标行: line }), 顶部: 首屏顶部(line, d.lines.length, 高) })
    },
    关闭: () => { set数据(null) },
    滚动: (delta) => { set数据((d) => (d === null ? d : 滚动预览(d, delta, Math.max(3, 高ref.current)))) },
    视图: (高, 内容宽) => {
      if (数据 === null) return null
      const { 预览宽, 左宽 } = 预览布局(内容宽)
      if (预览宽 === 0) return null
      return { 行s: 预览行s(数据, 高, 预览宽), 预览宽, 左宽 }
    },
  }
}
