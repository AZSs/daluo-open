/**
 * **事故复盘语料**的可机验判定（体例见 `spec/postmortem.md`；来源 `G8-20` / `G10-11`）。
 *
 * 只做一件事：让 `postmortem/NNNN-*.md` 这批**失败叙事**不能腐烂 —— 六段齐全、编号连续、
 * **每条时间线恰带一个证据标记**，且标记**逐条可机验**（日志 seq 真在文件里 / 提交真在历史里 /
 * 文件行号真在界内 / 「证据缺失」真写了理由）。
 *
 * 为什么允许「证据缺失」：本仓尚未发布，早期真跑的原始日志没留档；硬要求 seq 只会逼人**编一个**。
 * 缺证据就说缺，并给次佳证据 —— 与「缺账不当 0」同一条纪律。
 *
 * 判定做成**导出纯函数**（判据直接调它，不重复实现一遍解析）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** 固定六段（顺序无关，但**必须都在**）。 */
export const 六段 = ['Executive summary', 'Impact', 'Timeline', 'Root cause', 'Guardrails added', 'Lessons'] as const

/** 复盘目录（仓根相对）。 */
export const 复盘目录 = 'postmortem'

export type 违规类型 = '语料为空' | '编号不连续' | '缺段' | '时间线无证据' | '时间线多个证据' | '证据不可验' | '空理由'

export interface 违规 {
  kind: 违规类型
  detail: string
}

/** 一条时间线上的证据标记。 */
export interface 证据标记 {
  /** `log` / `commit` / `file` 三类可验证据，加一类「缺失」。 */
  kind: 'log' | 'commit' | 'file' | '缺失'
  /** 标记正文（`缺失` 时是理由）。 */
  payload: string
  /** 它在文件里的行号（1 基）。 */
  line: number
}

/** 抽一个文件里的全部证据标记（含行号）。 */
export function 抽标记(文本: string): 证据标记[] {
  const 出: 证据标记[] = []
  const 正则 = /\[证据: (log|commit|file) ([^\]]+)\]|\[证据缺失: ([^\]]*)\]/g
  文本.split('\n').forEach((行, i) => {
    for (const m of 行.matchAll(正则)) {
      if (m[1] !== undefined && m[2] !== undefined) 出.push({ kind: m[1] as 'log' | 'commit' | 'file', payload: m[2].trim(), line: i + 1 })
      else if (m[3] !== undefined) 出.push({ kind: '缺失', payload: m[3].trim(), line: i + 1 })
    }
  })
  return 出
}

/** 取某一节（`## <名>` 到下一个 `## `）的正文行（含行号）。 */
export function 取节(文本: string, 名: string): { 行号: number; 文本: string }[] {
  const 行们 = 文本.split('\n')
  const 起 = 行们.findIndex((l) => l.trim() === `## ${名}`)
  if (起 < 0) return []
  const 出: { 行号: number; 文本: string }[] = []
  for (let i = 起 + 1; i < 行们.length; i += 1) {
    if (行们[i]!.startsWith('## ')) break
    出.push({ 行号: i + 1, 文本: 行们[i]! })
  }
  return 出
}

/** 验一条证据（真读盘 / 真问 git）。返回 `undefined` = 通过，否则是不通过的原因。 */
export function 验证据(仓根: string, 标: 证据标记): string | undefined {
  if (标.kind === '缺失') return 标.payload.length >= 4 ? undefined : '「证据缺失」的理由不得为空（写清为什么拿不到）'
  if (标.kind === 'commit') {
    try {
      execFileSync('git', ['-C', 仓根, 'cat-file', '-e', `${标.payload}^{commit}`], { stdio: 'ignore' })
      return undefined
    } catch {
      return `提交 ${标.payload} 在 git 历史里找不到（不许编 hash）`
    }
  }
  if (标.kind === 'log') {
    const 切 = 标.payload.lastIndexOf('#')
    if (切 < 0) return `日志证据要写成 <path>#<seq>：${标.payload}`
    const 相对 = 标.payload.slice(0, 切)
    const seq = 标.payload.slice(切 + 1)
    const 全 = join(仓根, 相对)
    if (!existsSync(全)) return `日志文件不在仓里：${相对}（证据日志要拷进 postmortem/logs/）`
    const 文 = readFileSync(全, 'utf8')
    return 文.includes(`"seq":${seq}`) || 文.includes(`"seq": ${seq}`) ? undefined : `${相对} 里没有 seq=${seq} 这一行`
  }
  const 切 = 标.payload.lastIndexOf(':')
  if (切 < 0) return `文件证据要写成 <path>:<line>：${标.payload}`
  const 相对 = 标.payload.slice(0, 切)
  const n = Number(标.payload.slice(切 + 1))
  const 全 = join(仓根, 相对)
  if (!existsSync(全)) return `文件不在仓里：${相对}`
  if (!Number.isInteger(n) || n < 1) return `行号不是正整数：${标.payload}`
  return readFileSync(全, 'utf8').split('\n').length >= n ? undefined : `${相对} 没有第 ${n} 行`
}

/**
 * 判定：给定仓根，逐篇核。空 = 过。
 * `验` 可注入（判据用它验「坏证据必被抓住」）；缺省是真读盘 + 真问 git。
 */
export function evaluatePostmortems(仓根: string, 验: (标: 证据标记) => string | undefined = (标) => 验证据(仓根, 标)): 违规[] {
  const 出: 违规[] = []
  const 目录 = join(仓根, 复盘目录)
  if (!existsSync(目录)) return [{ kind: '语料为空', detail: `没有 ${复盘目录}/ 目录 —— 体例立了却没有一篇复盘` }]
  const 文件 = readdirSync(目录).filter((f) => /^\d{4}-.+\.md$/.test(f)).sort()
  if (文件.length === 0) return [{ kind: '语料为空', detail: `${复盘目录}/ 下一篇 NNNN-*.md 都没有` }]
  文件.forEach((f, i) => {
    const n = Number(f.slice(0, 4))
    if (n !== i + 1) 出.push({ kind: '编号不连续', detail: `${复盘目录}/${f}：编号应从 ${String(i + 1).padStart(4, '0')} 起连续（现在读到 ${n}）` })
  })
  for (const f of 文件) {
    const 文 = readFileSync(join(目录, f), 'utf8')
    const 段名 = 文.split('\n').filter((l) => /^## /.test(l)).map((l) => l.trim().slice(3).trim())
    for (const 段 of 六段) {
      if (!段名.includes(段)) 出.push({ kind: '缺段', detail: `${复盘目录}/${f}：缺「## ${段}」这一节` })
    }
    const 时间线 = 取节(文, 'Timeline').filter((l) => l.文本.startsWith('- '))
    if (时间线.length === 0) 出.push({ kind: '时间线无证据', detail: `${复盘目录}/${f}：Timeline 里一条列表项都没有` })
    for (const l of 时间线) {
      const 标们 = 抽标记(l.文本)
      if (标们.length === 0) 出.push({ kind: '时间线无证据', detail: `${复盘目录}/${f}:${l.行号}：这条时间线没有证据标记` })
      else if (标们.length > 1) 出.push({ kind: '时间线多个证据', detail: `${复盘目录}/${f}:${l.行号}：一条时间线带了 ${标们.length} 个证据标记（恰好一个）` })
      else {
        const 因 = 验({ ...标们[0]!, line: l.行号 })
        if (因 !== undefined) 出.push({ kind: 标们[0]!.kind === '缺失' ? '空理由' : '证据不可验', detail: `${复盘目录}/${f}:${l.行号}：${因}` })
      }
    }
    for (const 节 of ['Executive summary', 'Impact', 'Root cause', 'Guardrails added', 'Lessons']) {
      for (const l of 取节(文, 节)) {
        for (const 标 of 抽标记(l.文本)) {
          const 因 = 验({ ...标, line: l.行号 })
          if (因 !== undefined) 出.push({ kind: 标.kind === '缺失' ? '空理由' : '证据不可验', detail: `${复盘目录}/${f}:${l.行号}：${因}` })
        }
      }
    }
  }
  return 出
}
