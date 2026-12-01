/**
 * 桌面 Dock 的「命令」页签（spec/mods.md AC-30 / AC-35）：把 `GET /mods` 的 commands
 * 摊平成可搜索的条目。**纯函数**——列表/筛选/展示文案都能单测，不碰 React。
 */
import type { ModsFrame } from './components/ModBand.tsx'

export interface 命令项 {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly argumentHint?: string
  /** 来自 CC `commands/*.md`：执行时产生的是「填输入框并提交」，需要会话视图。 */
  readonly prompt?: boolean
}

/** 摊平并按 (id, name) 排序：顺序稳定，UI 与测试都不会因 Map 顺序漂。 */
export function 列命令(命令表s: NonNullable<ModsFrame['commands']> | undefined): 命令项[] {
  const 出: 命令项[] = []
  for (const 组 of 命令表s ?? []) {
    for (const [name, meta] of Object.entries(组.commands)) {
      出.push({
        id: 组.id,
        name,
        description: meta.description,
        ...(meta.argumentHint === undefined ? {} : { argumentHint: meta.argumentHint }),
        ...(meta.prompt === true ? { prompt: true } : {}),
      })
    }
  }
  return 出.sort((a, b) => (a.id === b.id ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.id < b.id ? -1 : 1))
}

/** 大小写不敏感的子串筛选（空查询 = 全量）。 */
export function 筛选命令(条目s: readonly 命令项[], query: string): 命令项[] {
  const q = query.trim().toLowerCase()
  if (q === '') return [...条目s]
  return 条目s.filter((c) => `${c.id} ${c.name} ${c.description}`.toLowerCase().includes(q))
}

/** 是否允许在当前视图执行；返回拒绝原因（undefined = 可执行）。 */
export function 命令执行哨兵(c: 命令项, 会话视图: boolean): string | undefined {
  if (c.prompt === true && !会话视图) return '这是提示词命令：需要会话视图（会填进输入框再提交），请切回会话再执行'
  return undefined
}

/** 执行按钮的显示态（AC-44）：禁用/标签/说明全部由这一个判据派生，避免三处内联漂移。 */
export function 命令按钮态(
  c: 命令项,
  会话视图: boolean,
  执行中: boolean,
): { 禁用: boolean; 标签: string; 提示?: string } {
  const 拒绝 = 命令执行哨兵(c, 会话视图)
  if (执行中) return { 禁用: true, 标签: '执行中…' }
  if (拒绝 !== undefined) return { 禁用: true, 标签: '需会话视图', 提示: 拒绝 }
  return { 禁用: false, 标签: '执行' }
}

/** 一行展示：`id · name <hint> — description`（与 TUI `/mods` 同形状）。 */
export function 格式化命令项(c: 命令项): string {
  return `${c.id} · ${c.name}${c.argumentHint === undefined ? '' : ` ${c.argumentHint}`}${c.description === '' ? '' : ` — ${c.description}`}`
}

/** 执行命令的请求体（与 `POST /mods/event` 的校验形状一致）。 */
export interface 命令请求体形状 {
  readonly id: string
  readonly kind: 'command'
  readonly key: string
  readonly value?: string
}

export function 命令请求体(id: string, name: string, args?: string): 命令请求体形状 {
  return { id, kind: 'command', key: name, ...(args === undefined ? {} : { value: args }) }
}

/** 投稿函数：由调用方接真实 `请求('/mods/event', JSON_POST(体))`（测试注入假的）。 */
export type 命令投稿 = (path: string, body: unknown) => Promise<{ ok: boolean; error?: string }>

/**
 * 执行一条命令并归一化结果：**失败必须带原话**（参数超限、命令不存在、run 抛错/超时都走这里），
 * UI 据此就地显示，不再只 `console.warn`（对抗验收 P1-2）。
 */
export async function 执行命令请求(投稿: 命令投稿, id: string, name: string, args?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await 投稿('/mods/event', 命令请求体(id, name, args))
    return r.ok ? { ok: true } : { ok: false, error: r.error ?? '命令执行失败（服务端未给原因）' }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 执行 + **无论成败都广播**（命令可能改了命令面/store）；返回结果供 UI 显示。 */
export async function 跑命令动作(
  投稿: 命令投稿,
  广播: () => void,
  id: string,
  name: string,
  args?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    return await 执行命令请求(投稿, id, name, args)
  } finally {
    广播()
  }
}

/** `$.ui.open`（AC-37）：带 seq 的一次性动作；C 两处拉取器共用已见序号去重。 */
export interface Open请求 {
  readonly id: string
  readonly focus: boolean
  readonly rows?: number
  readonly seq: number
  readonly epoch: string
}

/**
 * 取所有没见过的 open 请求（按 seq 升序）。**两条纪律**（对抗验收 P1）：
 * - 不能只取一条却把已见跳到最大——那会把同批的其它请求永久吞掉；
 * - store 代际（`epoch`）变了（server 重启，seq 从 1 重来）要重置已见，否则新请求永远不触发。
 */
export function 取新open(
  请求s: readonly Open请求[] | undefined,
  已见: number,
  上次epoch?: string,
): { 请求s: Open请求[]; 已见: number; epoch?: string } {
  const 列表 = 请求s ?? []
  if (列表.length === 0) return { 请求s: [], 已见, ...(上次epoch === undefined ? {} : { epoch: 上次epoch }) }
  const epoch = 列表[0]!.epoch
  const 基准 = epoch === 上次epoch ? 已见 : 0
  const 新 = 列表.filter((r) => r.seq > 基准).sort((a, b) => a.seq - b.seq)
  return { 请求s: 新, 已见: 新.length === 0 ? 基准 : Math.max(...新.map((r) => r.seq)), epoch }
}
