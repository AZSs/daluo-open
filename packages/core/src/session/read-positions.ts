/**
 * **会话读位**（`D-17`，`spec/web-desktop-shell.md` 决策 23）：记住「这条会话我读到哪儿了」。
 *
 * ## 为什么不进事件日志
 *
 * 原则 1 说会话真相 = 事件日志，而**读位不是会话真相**：它不参与 `fold`、不驱动任何决策，
 * 而且**变化极快**（滚动就变）。把它写进日志会让日志里塞满 UI 噪声，压缩/重放/导出都被拖累。
 *
 * 判据是仓库自己的那条：**能不能从日志重放重建**？能的是派生缓存，不能的才是运行态/真相。
 * 读位两者都不是 —— 它是**用户界面偏好**，所以放**服务端的独立小文件**（`read-positions.json`），
 * 与 `window-state` 同一档：存在服务端（换机器/换载体跟着走，这是用户定的），但不进真相。
 *
 * ## 为什么上限是 200 条
 *
 * 每个会话一条，不清会无限长；而用户会回看的会话是有限的。超上限时**丢最久没读的**那条
 * （按 `at` 排序），不是丢「插入最早的」——后者会把刚开过的新会话挤掉。
 */
import { readFileSync } from 'node:fs'

import { 原子写文件 } from '../agent/tools/atomic-write.ts'

/** 一条读位：`seq` = 视口顶端那条消息的 seq；`visible` = 当时露出的回合数。 */
export interface 读位 {
  readonly seq: number
  readonly visible: number
  /** 最后更新时间（ISO）；用于超上限时淘汰最久没读的。 */
  readonly at: string
}

export interface 读位表 {
  readonly sessions: Readonly<Record<string, 读位>>
}

export const 读位上限 = 200

export const 空读位表: 读位表 = { sessions: {} }

/** 解析持久化内容：读不懂就当空表（**不许拿半个表去恢复滚动位置**）。 */
export function 解析读位(raw: string | undefined): 读位表 {
  if (raw === undefined || raw.trim() === '') return 空读位表
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return 空读位表
  }
  const 源 = (typeof v === 'object' && v !== null ? v : {}) as { sessions?: unknown }
  if (typeof 源.sessions !== 'object' || 源.sessions === null) return 空读位表
  const 出: Record<string, 读位> = {}
  for (const [k, 值] of Object.entries(源.sessions as Record<string, unknown>)) {
    if (typeof 值 !== 'object' || 值 === null) continue
    const r = 值 as { seq?: unknown; visible?: unknown; at?: unknown }
    if (typeof r.seq !== 'number' || !Number.isFinite(r.seq) || r.seq < 0) continue
    if (typeof r.visible !== 'number' || !Number.isFinite(r.visible) || r.visible < 1) continue
    出[k] = { seq: Math.floor(r.seq), visible: Math.floor(r.visible), at: typeof r.at === 'string' ? r.at : '' }
  }
  return { sessions: 出 }
}

export function 序列化读位(表: 读位表): string {
  return `${JSON.stringify({ sessions: 表.sessions }, null, 2)}\n`
}

export function 取读位(表: 读位表, 会话: string): 读位 | undefined {
  return 表.sessions[会话]
}

/**
 * 记一条读位。超上限时淘汰 `at` 最旧的那条（`at` 相等/为空时按字典序兜底，保证确定性）。
 */
export function 记读位(表: 读位表, 会话: string, 位: { seq: number; visible: number }, 上限 = 读位上限): 读位表 {
  const 条目 = 会话.trim()
  if (条目 === '') return 表
  const 新: Record<string, 读位> = {
    ...表.sessions,
    [条目]: { seq: Math.max(0, Math.floor(位.seq)), visible: Math.max(1, Math.floor(位.visible)), at: new Date().toISOString() },
  }
  const 键们 = Object.keys(新)
  if (键们.length <= 上限) return { sessions: 新 }
  const 该丢 = 键们
    .sort((a, b) => {
      const A = 新[a]!.at
      const B = 新[b]!.at
      if (A === B) return a < b ? -1 : 1
      return A < B ? -1 : 1
    })
    .slice(0, 键们.length - 上限)
  for (const k of 该丢) delete 新[k]
  return { sessions: 新 }
}

/** 读位文件（放在配置目录旁边，与会话日志分开）。 */
export function 读位文件(配置目录: string): string {
  return `${配置目录}/read-positions.json`
}

export function 读读位(路径: string): 读位表 {
  try {
    return 解析读位(readFileSync(路径, 'utf8'))
  } catch {
    return 空读位表
  }
}

export async function 写读位(路径: string, 表: 读位表): Promise<void> {
  await 原子写文件(路径, 序列化读位(表))
}
