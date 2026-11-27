/**
 * **定时提醒**（`D-16`，`spec/web-desktop-shell.md` 决策 25）：到点**只提醒、不自动跑**。
 *
 * ## 为什么不做成 `inbox/queued`
 *
 * 用户 2026-11-27 定：到点**只提醒，不自动跑**。而 `inbox/queued` 的语义是「排给会话的一句用户输入」——
 * 投递之后模型就开跑一轮，那正是被否掉的行为。提醒要的是**让人看见**，不是**让模型开工**。
 *
 * ## 为什么不进事件日志
 *
 * 提醒是**产品级调度意图**，不是会话领域态：它不参与 `fold`、不驱动决策、也不需要从会话日志重放重建。
 * 与 `read-positions` 同一档 —— 存服务端独立小文件（跨重启存活），但不占日志。
 * 判据仍是仓库那条：**能不能从日志重放重建**？提醒不能也不需要，所以它不该冒充会话真相。
 *
 * ## 一次提醒的生命周期
 *
 * `待发`（at 未到）→ `已到`（可以提醒了）→ `已确认`（用户看到了，`firedAt` 落盘）。
 * **错过的时间点只提醒一次**：开机时若发现已过期但未确认，仍然报出来（总比永远不提醒好），
 * 但**不按分钟补发**——补发一串会让"提醒"变成噪声。
 */
import { readFileSync } from 'node:fs'

import { 原子写文件 } from '../agent/tools/atomic-write.ts'

export interface 提醒 {
  readonly id: string
  /** ISO 时间；到点后可以提醒。 */
  readonly at: string
  readonly text: string
  /** 关联会话（可为空 = 全局提醒）。 */
  readonly session?: string
  /** 用户确认看到的时间；有值就不再提醒。 */
  readonly firedAt?: string
}

export interface 提醒表 {
  readonly reminders: readonly 提醒[]
}

export const 提醒上限 = 200
export const 空提醒表: 提醒表 = { reminders: [] }

const 是串 = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** 解析持久化内容：坏输入当空表（不许拿半个表去提醒）。 */
export function 解析提醒(raw: string | undefined): 提醒表 {
  if (raw === undefined || raw.trim() === '') return 空提醒表
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return 空提醒表
  }
  const 源 = (typeof v === 'object' && v !== null ? v : {}) as { reminders?: unknown }
  if (!Array.isArray(源.reminders)) return 空提醒表
  const 出: 提醒[] = []
  for (const 条 of 源.reminders) {
    if (typeof 条 !== 'object' || 条 === null) continue
    const r = 条 as { id?: unknown; at?: unknown; text?: unknown; session?: unknown; firedAt?: unknown }
    if (!是串(r.id) || !是串(r.at) || !是串(r.text)) continue
    if (Number.isNaN(Date.parse(r.at))) continue
    出.push({
      id: r.id.trim(),
      at: r.at,
      text: r.text,
      ...(是串(r.session) ? { session: r.session } : {}),
      ...(是串(r.firedAt) ? { firedAt: r.firedAt } : {}),
    })
  }
  return { reminders: 出 }
}

export function 序列化提醒(表: 提醒表): string {
  return `${JSON.stringify({ reminders: 表.reminders }, null, 2)}\n`
}

/** 加一条：`id` 重复就**覆盖**（同一件事改时间）；超上限丢**最早到点**的那条（最没用了）。 */
export function 加提醒(表: 提醒表, 条: 提醒, 上限 = 提醒上限): 提醒表 {
  const id = 条.id.trim()
  if (id === '' || 条.text.trim() === '' || Number.isNaN(Date.parse(条.at))) return 表
  const 剩下 = 表.reminders.filter((r) => r.id !== id)
  const 新 = [...剩下, { ...条, id, text: 条.text }].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  return { reminders: 新.slice(Math.max(0, 新.length - 上限)) }
}

export function 删提醒(表: 提醒表, id: string): 提醒表 {
  return { reminders: 表.reminders.filter((r) => r.id !== id) }
}

/** 确认看到（`firedAt` 落盘后不再提醒）。 */
export function 确认提醒(表: 提醒表, id: string, 现在: Date): 提醒表 {
  return {
    reminders: 表.reminders.map((r) => (r.id === id ? { ...r, firedAt: 现在.toISOString() } : r)),
  }
}

/**
 * **该提醒的**：到点且未确认。错过的时间点**只提醒一次**（不按分钟补发）。
 * `现在` 由调用方注入 —— 判据不依赖真实时钟。
 */
export function 该提醒(表: 提醒表, 现在: Date): 提醒[] {
  const 毫秒 = 现在.getTime()
  return 表.reminders.filter((r) => r.firedAt === undefined && Date.parse(r.at) <= 毫秒)
}

export function 提醒文件(配置目录: string): string {
  return `${配置目录}/reminders.json`
}

export function 读提醒(路径: string): 提醒表 {
  try {
    return 解析提醒(readFileSync(路径, 'utf8'))
  } catch {
    return 空提醒表
  }
}

export async function 写提醒(路径: string, 表: 提醒表): Promise<void> {
  await 原子写文件(路径, 序列化提醒(表))
}
