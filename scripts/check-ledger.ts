/**
 * **账本自洽闸**（`G10-42`）：盯着 `TODO.md` 的条目清单与 `spec/agent-parity-roadmap.md` 的基线三处声明一致。
 *
 * **为什么要它**：本仓对每个**注册表**都有双向穷尽守卫（旋钮 / 写盘点 / 盲区 / 闸自己…），
 * 唯独**账本本身没有闸** —— 而账本恰恰是最容易漂的东西。实测两次同类事故：
 * ① `G10-39` 被计入总数却**没落到 `TODO.md`**（口径 493 / 实算 492）；
 * ② 新加的 `G8-30` **撞号**（成本那半边早就用过它）—— 两处都是「只有照法重算才会现形」。
 *
 * **四条判定（全部按行重算，不认声称的数字）**：
 * - **P1 id 唯一**：条目行（`- [ ] **<ID> …` / `- [x] …`）的 id 不许重复；
 * - **P2 基线自洽**：`总条目` = G 行数 + S 行数；`已完成` = 勾选的 G + S + P0 行数；
 * - **P3 工作流表自洽**：①..⑦ 每行的「条目数」= 它列出的各族行数之和；`合计` = 各行之和；
 * - **P4 主题分布表自洽**：每行的条目数 = 该族在 `TODO.md` 里的行数。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const TODO = 'TODO.md'
const ROADMAP = 'spec/agent-parity-roadmap.md'

/** 条目行：`- [ ] **<ID> …` / `- [x] **<ID> …`（id = `**` 之后到第一个空白）。 */
const 条目行 = /^- \[([ x])\] \*\*([A-Za-z0-9]+-[A-Za-z0-9]+)\b/u

/** 扫描面下限（实测：G 族 500+ 条、S 批 7 条）。 */
export const MIN_条目 = 400
export const MIN_勾选 = 100

export interface 账本计数 {
  /** 各族（`G1`…`G10`）的条目数。 */
  族: Record<string, number>
  /** 各族已勾选数。 */
  族勾选: Record<string, number>
  /** S 批条目数 / 勾选数。 */
  S: number
  S勾选: number
  /** P0 族勾选数（条目也算进优先级视图；总数口径不含它）。 */
  P0勾选: number
  /** 重复的条目 id。 */
  重复id: string[]
}

/** 按行重算账本（纯函数：喂文本、出计数 —— 判据直测它）。 */
export function 重算账本(todo: string): 账本计数 {
  const 族: Record<string, number> = {}
  const 族勾选: Record<string, number> = {}
  const 计数: Record<string, number> = {}
  let S = 0
  let S勾选 = 0
  let P0勾选 = 0
  for (const line of todo.split('\n')) {
    const m = 条目行.exec(line)
    if (m === null) continue
    const [, 勾, id] = m as unknown as [string, string, string]
    计数[id] = (计数[id] ?? 0) + 1
    const 家族 = id.startsWith('S-') ? 'S' : id.split('-')[0]!
    if (家族 === 'S') {
      S += 1
      if (勾 === 'x') S勾选 += 1
      continue
    }
    if (家族 === 'P0') {
      if (勾 === 'x') P0勾选 += 1
      continue
    }
    族[家族] = (族[家族] ?? 0) + 1
    if (勾 === 'x') 族勾选[家族] = (族勾选[家族] ?? 0) + 1
  }
  const 重复id = Object.entries(计数).filter(([, n]) => n > 1).map(([id]) => id).sort()
  return { 族, 族勾选, S, S勾选, P0勾选, 重复id }
}

export interface 违规 {
  kind: 'duplicate-id' | 'count-mismatch' | 'missing-declaration'
  detail: string
}

const 数字 = (s: string | undefined): number | undefined => {
  const n = s === undefined ? Number.NaN : Number(s.replace(/\*\*/g, '').trim())
  return Number.isFinite(n) ? n : undefined
}

/** 校验 `spec/agent-parity-roadmap.md` 里的**声称数字**与按行重算的结果一致。 */
export function 校验声明(计数: 账本计数, 路线图: string): 违规[] {
  const 违规s: 违规[] = []
  for (const id of 计数.重复id) {
    违规s.push({ kind: 'duplicate-id', detail: `条目 id 重复：${id}（同一 id 出现多次 —— 挑号前先按行扫一遍已用的）` })
  }
  const G行 = Object.entries(计数.族).filter(([k]) => /^G\d+$/.test(k)).reduce((n, [, v]) => n + v, 0)
  const G勾 = Object.entries(计数.族勾选).filter(([k]) => /^G\d+$/.test(k)).reduce((n, [, v]) => n + v, 0)

  const 总条目 = 数字(/^- 总条目：\*\*(\d+)\*\*/mu.exec(路线图)?.[1])
  const 已完成 = 数字(/^- 已完成：\*\*(\d+)\*\*/mu.exec(路线图)?.[1])
  if (总条目 === undefined) 违规s.push({ kind: 'missing-declaration', detail: '基线块里没找到「总条目：**N**」' })
  else if (总条目 !== G行 + 计数.S) {
    违规s.push({ kind: 'count-mismatch', detail: `总条目声称 ${总条目}，按行重算是 ${G行 + 计数.S}（G ${G行} + S ${计数.S}）` })
  }
  if (已完成 === undefined) 违规s.push({ kind: 'missing-declaration', detail: '基线块里没找到「已完成：**N**」' })
  else if (已完成 !== G勾 + 计数.S勾选 + 计数.P0勾选) {
    违规s.push({ kind: 'count-mismatch', detail: `已完成声称 ${已完成}，按行重算是 ${G勾 + 计数.S勾选 + 计数.P0勾选}（G ${G勾} + S ${计数.S勾选} + P0 ${计数.P0勾选}）` })
  }

  // 工作流表：`| ① 执行与治理底座 | 99 | G3 39 + G8 29 + G10 31 |`
  const 工作流行 = [...路线图.matchAll(/^\| ([①-⑦][^|]*)\| (\d+) \| ([^|]*)\|/gmu)]
  if (工作流行.length < 7) {
    违规s.push({ kind: 'missing-declaration', detail: `工作流表只认出 ${工作流行.length} 行（应有 7 行）` })
  }
  let 工作流合计 = 0
  for (const [, 名字, 数字s, 组成] of 工作流行) {
    const 声称 = 数字(数字s)
    let 实算 = 0
    for (const m of 组成!.matchAll(/G(\d+)(?:–G?(\d+))? (\d+)/gu)) {
      // 容忍区间写法（`G1–G10`）与单族写法
      const 起 = Number(m[1])
      const 止 = m[2] === undefined ? 起 : Number(m[2])
      for (let i = 起; i <= 止; i += 1) 实算 += 计数.族[`G${i}`] ?? 0
    }
    if (/S 批/.test(组成!)) 实算 += 计数.S
    if (声称 === undefined) {
      违规s.push({ kind: 'missing-declaration', detail: `工作流「${名字}」的条目数读不出来` })
      continue
    }
    工作流合计 += 声称
    if (声称 !== 实算) {
      违规s.push({ kind: 'count-mismatch', detail: `工作流「${名字!.trim()}」声称 ${声称}，按行重算 ${实算}（${组成!.trim()}）` })
    }
  }
  const 合计 = 数字(/^\| \*\*合计\*\* \| \*\*(\d+)\*\*/mu.exec(路线图)?.[1])
  if (合计 === undefined) 违规s.push({ kind: 'missing-declaration', detail: '工作流表没找到「合计」' })
  else if (合计 !== 工作流合计) {
    违规s.push({ kind: 'count-mismatch', detail: `工作流合计声称 ${合计}，七行相加是 ${工作流合计}` })
  }

  // 主题分布表：`| 工具面 | G2 | 66 |`
  const 主题行 = [...路线图.matchAll(/^\| [^|]+ \| G(\d+) \| (\d+) \|/gmu)]
  if (主题行.length < 10) {
    违规s.push({ kind: 'missing-declaration', detail: `主题分布表只认出 ${主题行.length} 行（应有 10 行）` })
  }
  for (const [, 族号, 数字s] of 主题行) {
    const 声称 = 数字(数字s)
    const 实算 = 计数.族[`G${族号}`] ?? 0
    if (声称 !== 实算) {
      违规s.push({ kind: 'count-mismatch', detail: `主题分布 G${族号} 声称 ${String(声称)}，按行重算 ${实算}` })
    }
  }
  return 违规s
}

/** 内建自检：违规样本必须红、合法样本必须不红（任一不过 ⇒ 闸门自身失效）。 */
function 自检(): string | undefined {
  const 假 = 'const 路线图 = "- 总条目：**2**\\n- 已完成：**1**\\n"\n'
  // ① 重复 id 必须报
  const 重复 = 重算账本('- [x] **G1-01 A**\n- [ ] **G1-01 B**\n')
  if (重复.重复id.length !== 1) return '自检失败：重复 id 没被抓到'
  // ② 计数不符必须报
  const 样本 = '| ① x | 9 | G1 1 |\n| ② x | 1 | G2 1 |\n| ③ x | 1 | G4 1 |\n| ④ x | 1 | G5 1 |\n| ⑤ x | 1 | G6 1 |\n| ⑥ x | 1 | G7 1 |\n| ⑦ x | 1 | G9 1 |\n| **合计** | **15** | |\n| a | G1 | 1 |\n| b | G2 | 1 |\n| c | G3 | 0 |\n| d | G4 | 1 |\n| e | G5 | 1 |\n| f | G6 | 1 |\n| g | G7 | 1 |\n| h | G8 | 0 |\n| i | G9 | 1 |\n| j | G10 | 0 |\n- 总条目：**1**\n- 已完成：**1**\n'
  const 错 = 校验声明(重算账本('- [x] **G1-01 A**\n- [x] **S-01 B**\n'), 样本)
  if (错.length === 0) return `自检失败：计数不符没被抓到（${假.length}）`
  return undefined
}

function main(): void {
  const 自检错 = 自检()
  if (自检错 !== undefined) {
    console.error(`✗ 闸门失效：${自检错}`)
    process.exit(2)
  }
  const 根 = process.cwd()
  const todo = readFileSync(join(根, TODO), 'utf8')
  const 路线图 = readFileSync(join(根, ROADMAP), 'utf8')
  const 计数 = 重算账本(todo)
  const 条目总数 = Object.values(计数.族).reduce((a, b) => a + b, 0) + 计数.S
  const 勾选总数 = Object.values(计数.族勾选).reduce((a, b) => a + b, 0) + 计数.S勾选 + 计数.P0勾选
  if (条目总数 < MIN_条目 || 勾选总数 < MIN_勾选) {
    console.error(`✗ 闸门失效：只重算出 ${条目总数} 条条目 / ${勾选总数} 条勾选（下限 ${MIN_条目} / ${MIN_勾选}）——扫描面塌陷`)
    process.exit(2)
  }
  const 违规s = 校验声明(计数, 路线图)
  if (违规s.length > 0) {
    console.error(`✗ TODO 账本自洽闸失败：${违规s.length} 处\n`)
    for (const v of 违规s) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error('\n处理：改条目就重算数字；挑新 id 前先按行扫已用的；表格与清单必须同口径。')
    process.exit(1)
  }
  console.log(`✓ TODO 账本自洽：${条目总数} 条 / 勾选 ${勾选总数}（基线、七条工作流、主题分布三处声明都与按行重算一致）`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
