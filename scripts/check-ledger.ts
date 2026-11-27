/**
 * **账本自洽闸**（`G10-42`）：盯着 `TODO.md`（+ `归档条目文件`，见下）的条目清单与 `spec/agent-parity-roadmap.md` 的基线三处声明一致。
 *
 * **为什么要它**：本仓对每个**注册表**都有双向穷尽守卫（旋钮 / 写盘点 / 盲区 / 闸自己…），
 * 唯独**账本本身没有闸** —— 而账本恰恰是最容易漂的东西。实测两次同类事故：
 * ① `G10-39` 被计入总数却**没落到 `TODO.md`**（口径 493 / 实算 492）；
 * ② 新加的 `G8-30` **撞号**（成本那半边早就用过它）—— 两处都是「只有照法重算才会现形」。
 *
 * **五条判定（全部按行重算，不认声称的数字）**：
 * - **P1 id 唯一**：条目行（`- [ ] **<ID> …` / `- [x] …`）的 id 不许重复；
 * - **P2 基线自洽**：`总条目` = G 行数 + S 行数；`已完成` = 勾选的 G + S + P0 行数；
 * - **P3 工作流表自洽**：①..⑦ 每行的「条目数」= 它列出的各族行数之和；`合计` = 各行之和；
 * - **P4 主题分布表自洽**：每行的条目数 = 该族在 `TODO.md` 里的行数。
 * - **P5 复核表自洽**（2026-10-22 加）：`spec/agent-parity-roadmap.md` 的「P1 族全族复核」四张定性表——
 *   ① 每张表**表内行数 = 标题声明的条数**（`### 已实现（N 条）`）；② 四数之和 = `TODO.md` 的 P1 条目数；
 *   ③ 每个 P1 编号**恰好一次判决**（无缺无重）。`| P1-84/85 之外的…` 那行是横切说明，不算独立条目。
 *
 * **P5 抓不到什么（如实记）**：编号与标题的**语义**对应抓不到——表里写 `| P1-34 静态/动态 prompt 分块 |`
 * 而 `TODO.md` 的 P1-34 是「分项 prompt 预算与定向截断」，编号存在、行数也对，机械判据看不出这是**错位一行**。
 * 那条只能人看（2026-10-22 就真出过一次：34/35/36 整体错位，P1-34 因此整整一天没有判决）。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const TODO = 'TODO.md'
const ROADMAP = 'spec/agent-parity-roadmap.md'

/**
 * **归档条目文件**（受检面 = 活跃账本 + 这些文件）。
 *
 * 为什么要扩：`TODO.md` 已把 2026-10 及更早的已完成条目搬进归档（974KB → 445KB）。归档**不是删除**——
 * 总条目数、各族条数、勾选数必须和搬之前逐字段相等。若闸只扫 `TODO.md`，搬走的条目就从受检面里消失，
 * 「少了一条」与「搬走了」在计数上无法区分（这正是 `P1` 唯一性判据最怕的形态：受检面缩小后恒绿）。
 *
 * **必须是显式清单，不许用 `TODO-archive/*.md` 通配**：那个目录里还有叙述式落地记录
 * （`2026-09.md` / `2026-10.md` / `2026-11.md`），它们正文里也散落着 `- [x] **G…` 的行，
 * glob 进来会重复计数并触发 P1 唯一性假红。只有「条目清单」文体的文件才登记在这里。
 */
const 归档条目文件 = [
  'TODO-archive/items-until-2026-10.md',
  /**
   * **旧账本备份**（2026-11-25）：`TODO.md` 被改成「向前看的活跃队列」后，773 条 G/S 条目整体搬到
   * 这里（**逐字节搬运，行号不变**——docs 站的 `TODO.md:NNN` 摘录校验因此仍然成立，只是路径换成了这个文件）。
   * 它进受检面是因为**总数/勾选数必须与 roadmap 的声明继续自洽**：只扫新的 TODO.md 会让 773 条凭空消失，
   * 而「搬走了」与「少了一条」在计数上无法区分（正是本闸存在的理由）。
   */
  'TODO-archive/2026-11-legacy-ledger.md',
] as const

/** 条目行：`- [ ] **<ID> …` / `- [x] **<ID> …`（id = `**` 之后到第一个空白）。 */
const 条目行 = /^- \[([ x])\] \*\*([A-Za-z0-9]+-[A-Za-z0-9]+)\b/u

/** 扫描面下限（实测：G 族 500+ 条、S 批 7 条）。**口径是全量（活跃 `TODO.md` + 归档条目文件）**。 */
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

/** `U-NN` 编号（表格行 `| \`U-13\` | …` 与段落 `### \`U-13\` …` 两种载体）。 */
const U表格行 = /^\| `(U-\d+)` \|/gmu
const U段落行 = /^### `(U-\d+)`/gmu

/**
 * **P6：`U-NN` 编号唯一**（2026-11-27 加，`U-21` 收口时补的闸）。
 *
 * **为什么必须有它**：`TODO.md` 里有两种 id 载体 —— 老条目是 `- [ ] **G10-39** …`（**P1 已覆盖**），
 * 而「按主题追加的能力条」是表格行 `| \`U-13\` | …` + 段落 `### \`U-13\` …`（**P1 完全不看**）。
 * 同一工作树里两个会话各自挑号时，撞车**必然发生**且**没有任何一层会报**：
 * 实测 2026-11-27 一天里撞了两次（`U-11` 两条、`U-20` 两条），`check:ledger` 全绿。
 * 与 `G10-39`/`G8-30` 那两次事故同一形状：**只有照法重算才会现形**。
 */
export function 校验U编号(todo: string): 违规[] {
  const 违规s: 违规[] = []
  const 计 = (re: RegExp): Map<string, number> => {
    const m = new Map<string, number>()
    for (const x of todo.matchAll(re)) {
      const id = x[1]!
      m.set(id, (m.get(id) ?? 0) + 1)
    }
    return m
  }
  const 表格 = 计(U表格行)
  const 段落 = 计(U段落行)
  for (const [id, n] of 表格) {
    if (n > 1) 违规s.push({ kind: 'duplicate-id', detail: `\`${id}\` 在条目表里出现 ${n} 次（编号撞车 —— 挑号前先扫一遍已用的 U 号）` })
  }
  // 表格有、段落无（或反之）⇒ 清单与正文对不上：留着会让「这条到底做没做」两头都能自证
  for (const id of 表格.keys()) {
    if (!段落.has(id)) 违规s.push({ kind: 'missing-declaration', detail: `\`${id}\` 在条目表里但**没有对应章节**（表与正文对不上）` })
  }
  for (const id of 段落.keys()) {
    if (!表格.has(id)) 违规s.push({ kind: 'missing-declaration', detail: `\`${id}\` 有章节但**不在条目表里**（正文与表对不上）` })
  }
  return 违规s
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

/** 复核表的四类判决（名字必须与 `### <名>（N 条…）` 的开头逐字一致）。 */
export const 复核四类 = ['已实现', '部分实现', '真未实现', '待人工判断'] as const

export interface 复核小节 {
  标题: string
  /** 标题里声明的条数；`实测驳回` 这类非判决小节没有。 */
  声称?: number
  ids: string[]
}

/**
 * 切出「P1 族全族复核」里的各小节（只认 `## ` 之前的部分）。
 *
 * 表格行只认 `| P1-<数字> …`：`| P1-84/85 之外的「会话级热切」|` 是**横切说明**不是条目
 * （它后面紧跟 `/`，所以 `(?![/\d])` 把它挡掉），否则 P1-84 会被数两次。
 */
export function 复核小节们(路线图: string): 复核小节[] {
  const 起 = 路线图.indexOf('## P1 族全族复核')
  if (起 < 0) return []
  const 小节们: 复核小节[] = []
  for (const 行 of 路线图.slice(起).split('\n').slice(1)) {
    if (/^## /u.test(行)) break
    const 头 = /^### (.+)$/u.exec(行)
    if (头 !== null) {
      const 原 = 头[1]!.trim()
      const 名 = (复核四类 as readonly string[]).find((k) => 原.startsWith(k))
      const 数 = /^### [^（]*（(\d+) 条/u.exec(行)
      小节们.push({ 标题: 名 ?? 原, ...(数 === null ? {} : { 声称: Number(数[1]) }), ids: [] })
      continue
    }
    const 条目 = /^\| (P1-\d+)(?![/\d]) /u.exec(行)
    const 末 = 小节们[小节们.length - 1]
    if (条目 !== null && 末 !== undefined) 末.ids.push(条目[1]!)
  }
  return 小节们
}

/**
 * 校验「P1 族全族复核」四张定性表自洽（`P5`）。
 *
 * 为什么要有：2026-10-21 那次事故是**表头数字与表内行数对不上**（声称 `52 / 24 / 3 / 2`，
 * 「部分」那张表实际 29 行），当时靠人手重算才发现。**数量自洽 ≠ 每条都判了**——
 * 「某个编号在四张表里一行都没有」也要当场现形，否则读完这节会以为 85 条都有实况。
 *
 * `TODO.md` 里没有 P1 条目时不做判定（复核表本身也就没有核对对象；闸的扫描面跟着条目走）。
 */
export function 校验复核表(todo: string, 路线图: string): 违规[] {
  const p1ids = new Set<string>()
  for (const line of todo.split('\n')) {
    const m = 条目行.exec(line)
    if (m === null) continue
    const id = (m as unknown as [string, string, string])[2]
    if (id.startsWith('P1-')) p1ids.add(id)
  }
  if (p1ids.size === 0) return []

  const 违规s: 违规[] = []
  const 小节们 = 复核小节们(路线图)
  const 判决 = new Map<string, string>()
  let 声明合计 = 0
  for (const 类 of 复核四类) {
    const 表 = 小节们.find((s) => s.标题 === 类)
    if (表 === undefined) {
      违规s.push({ kind: 'missing-declaration', detail: `复核节里没找到「### ${类}」这张表` })
      continue
    }
    if (表.声称 === undefined) {
      违规s.push({ kind: 'missing-declaration', detail: `「### ${类}」的标题没写条数（「（N 条）」）` })
      continue
    }
    声明合计 += 表.声称
    if (表.声称 !== 表.ids.length) {
      违规s.push({ kind: 'count-mismatch', detail: `复核「${类}」标题声称 ${表.声称} 条，表内实有 ${表.ids.length} 行` })
    }
    for (const id of 表.ids) {
      const 旧 = 判决.get(id)
      if (旧 !== undefined) {
        const 位置 = 旧 === 类 ? `「${类}」表里` : `「${旧}」与「${类}」里`
        违规s.push({ kind: 'duplicate-id', detail: `复核表里 ${id} 在${位置}判了两次 —— 每个编号只能有一次判决` })
      } else {
        判决.set(id, 类)
      }
      if (!p1ids.has(id)) {
        违规s.push({ kind: 'count-mismatch', detail: `复核表里有 ${id}，但 TODO.md 没有这条 —— 编号写错或条目已删` })
      }
    }
  }
  if (声明合计 !== p1ids.size) {
    违规s.push({ kind: 'count-mismatch', detail: `复核表四张表的声明数之和 ${声明合计} ≠ TODO.md 的 P1 条目数 ${p1ids.size}` })
  }
  const 缺 = [...p1ids].filter((id) => !判决.has(id)).sort()
  if (缺.length > 0) {
    违规s.push({ kind: 'missing-declaration', detail: `TODO 的 P1 条目没有复核判决：${缺.join('、')}（数量自洽 ≠ 每条都判了）` })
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
  // ③ 复核表：声明数对不上 / 有条目没判决 / 同一编号判两次，都必须报
  const 两条 = '- [ ] **P1-01 a**\n- [ ] **P1-02 b**\n'
  const 复核图 = (声称一: number, 额外: string): string =>
    '## P1 族全族复核\n'
    + `### 已实现（${声称一} 条）\n| P1-01 a | x |\n`
    + `### 部分实现（0 条）\n### 真未实现（0 条）\n### 待人工判断（0 条）\n${额外}`
  if (校验复核表(两条, 复核图(2, '')).length === 0) return '自检失败：复核表声明数不符没被抓到'
  if (!校验复核表(两条, 复核图(1, '')).some((v) => v.detail.includes('没有复核判决'))) {
    return '自检失败：复核表漏判一条没被抓到'
  }
  if (!校验复核表(两条, `${复核图(1, '')}| P1-01 又来一次 | x |\n`).some((v) => v.kind === 'duplicate-id')) {
    return '自检失败：复核表里同一编号判两次没被抓到'
  }
  // ④ U 编号：撞车 / 表有段无 / 段有表无，三种都必须报（合法样本必须不红）
  if (校验U编号('| `U-1` | a |\n| `U-1` | b |\n\n### `U-1` x\n').filter((v) => v.kind === 'duplicate-id').length === 0) {
    return '自检失败：U 编号撞车没被抓到'
  }
  if (!校验U编号('| `U-1` | a |\n').some((v) => v.detail.includes('没有对应章节'))) {
    return '自检失败：U 条目表里有、正文没章节，没被抓到'
  }
  if (!校验U编号('### `U-1` x\n').some((v) => v.detail.includes('不在条目表里'))) {
    return '自检失败：U 有章节却不在条目表里，没被抓到'
  }
  if (校验U编号('| `U-1` | a |\n\n### `U-1` x\n| `U-2` | b |\n\n### `U-2` y\n').length !== 0) {
    return '自检失败：合法的 U 编号样本被误报（闸只会制造噪声）'
  }
  // **一条账目多段推进**是仓库惯例（`U-02` 下面挂四段阶段记录）⇒ 段落重复**不许**报
  if (校验U编号('| `U-1` | a |\n\n### `U-1` 阶段1\n### `U-1` 阶段2\n').length !== 0) {
    return '自检失败：一条账目的多段推进记录被误报成编号撞车（`U-02` 上真出过这个假红）'
  }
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
  // 受检面 = 活跃账本 + 归档条目文件（见 `归档条目文件` 的注释：归档不是删除，计数必须对得上）
  const 账本文本 = [todo, ...归档条目文件.map((f) => readFileSync(join(根, f), 'utf8'))].join('\n')
  const 计数 = 重算账本(账本文本)
  const 条目总数 = Object.values(计数.族).reduce((a, b) => a + b, 0) + 计数.S
  const 勾选总数 = Object.values(计数.族勾选).reduce((a, b) => a + b, 0) + 计数.S勾选 + 计数.P0勾选
  if (条目总数 < MIN_条目 || 勾选总数 < MIN_勾选) {
    console.error(`✗ 闸门失效：只重算出 ${条目总数} 条条目 / ${勾选总数} 条勾选（下限 ${MIN_条目} / ${MIN_勾选}）——扫描面塌陷`)
    process.exit(2)
  }
  const 违规s = [...校验声明(计数, 路线图), ...校验复核表(todo, 路线图), ...校验U编号(todo)]
  if (违规s.length > 0) {
    console.error(`✗ TODO 账本自洽闸失败：${违规s.length} 处\n`)
    for (const v of 违规s) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error('\n处理：改条目就重算数字；挑新 id 前先按行扫已用的；表格与清单必须同口径。')
    process.exit(1)
  }
  const p1条数 = 复核小节们(路线图).filter((s) => (复核四类 as readonly string[]).includes(s.标题)).reduce((n, s) => n + s.ids.length, 0)
  console.log(`✓ TODO 账本自洽：${条目总数} 条 / 勾选 ${勾选总数}（基线、七条工作流、主题分布三处声明都与按行重算一致；P1 复核表 ${p1条数} 行判决逐条对上）`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
