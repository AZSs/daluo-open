/**
 * **对抗审查台账**（`U-28`）：把「改了大模块就得请敌对视角」从**记忆力**变成**闸**。
 *
 * **为什么需要它**：这不是假想的疏漏，而是**本项目一小时内真实发生两次**的记忆失灵：
 * - `U-26` 那 6 条修复，我只做了自己的探针 + 变异，**没请 Claude Code** —— 用户问「有跑对抗吗」才发现；
 * - 补跑（`U-27`）后第一轮结论是「仍需修改」，第一条**是我自己引入的回归**
 *   （`read_file` 在 cap 边界丢一个换行，破坏 `U-24` 刚修好的逐字节往返）。
 *
 * 两次的形态一样：**「变异全红」听起来很扎实，但它只证明「判据与代码同步」，
 * 证明不了「这次改动与旧契约不冲突」**。这件事靠自觉守不住（`CLAUDE.md` 已为同类纪律写过这条）。
 *
 * **判据（可机检的部分）**：自上个发布标签以来，凡是动过 `必做面`（工具核心 / 调度器 / 事件契约 /
 * runner / policy / 沙箱）的文件，**必须**在台账里被某条记录覆盖，且该记录声明了审查轮次 ≥1。
 * 没覆盖 ⇒ `exit 1`。台账读不出 / 条目低于下限 ⇒ `exit 2`（不与「抓住人」同码）。
 *
 * **不能机检的部分，如实记**：这条闸只能保证「你写了记录」，保证不了「你真的做了审查」。
 * 所以记录里要求 `rounds` / `findings` / `evidence`（提问文件路径或提交哈希）——**让人一眼能复核**，
 * 而不是靠一句「审过了」。
 */
import { matchGlob } from '../packages/core/src/agent/tools/grep-glob.ts'

/** 台账文件（仓根相对）。 */
export const 台账路径 = 'spec/adversarial-log.json'

/**
 * **必做面**：动了这些路径就必须有对抗审查记录。
 *
 * 取舍标准是「**改错的代价 > 审查的成本**」，不是「所有代码」：
 * - 工具核心：模型每次都调，错一次就是一整轮白跑；
 * - 调度器 / 事件契约：改错的后果是**整个会话状态**不对（不是一条命令不对）；
 * - `runner` / `policy` / 沙箱：权限与执行边界，改错是**安全**问题。
 *
 * **明确不在面内**：文档、spec、测试自身、TUI/Web 皮肤（产品层，视觉问题肉眼可见）、
 * `scripts/check-*.ts`（闸自己，它的正确性由 `check:gates` 的真跑红保证，不是靠对抗审查）。
 */
export const 必做面: readonly string[] = [
  'packages/core/src/agent/tools/*.ts',
  'packages/core/src/agent/background.ts',
  'packages/core/src/agent/process-group.ts',
  'packages/core/src/agent/command-semantics.ts',
  'packages/core/src/agent/env-scrub.ts',
  'packages/core/src/agent/runner.ts',
  'packages/core/src/agent/policy.ts',
  'packages/core/src/agent/tool-dispatch.ts',
  'packages/core/src/agent/sandbox.ts',
  'packages/core/src/session/event/schema.ts',
  'packages/core/src/session/scheduler/**/*.ts',
  'packages/core/src/net/*.ts',
]

export interface 台账条目 {
  /** 稳定 id（`U-10` 这类账本编号，或 `adversarial-<n>`）。 */
  id: string
  /** ISO 日期（只到天即可：`2026-11-27`）。 */
  date: string
  /** 覆盖范围：仓根相对的 glob（与 `matchGlob` 同方言）。 */
  scope: string[]
  /** 真跑了几轮敌对审查（≥1）。 */
  rounds: number
  /** 挖出多少条（可以为 0：审查做了、没挖到，也是结论）。 */
  findings: number
  /** 修掉多少条。 */
  fixed: number
  /**
   * `pass` = 审完没有阻塞项；`fixed` = 有缺陷且已修；
   * **`baseline` = 闸上线前就存在的变更，本会话没审过 —— 如实挂着，不算审查**。
   *
   * 为什么要有 `baseline` 而不是「假装审了」：台账一旦允许把「没审」写成「审了 1 轮」，
   * 它就退化成一张自我安慰的表。`baseline` 让缺口**可见**（闸会打印有几条），
   * 而不是让缺口**消失**。日后谁做那块代码，就该把它从 baseline 升级成真记录。
   */
  verdict: 'pass' | 'fixed' | 'baseline'
  /** 可复核的证据：提问文件路径 / 提交哈希 / 「用户未见缺陷」这类明确结论。 */
  evidence: string
}

export interface 台账 {
  version: 1
  entries: 台账条目[]
}

/** 是否落在必做面。 */
export function 在必做面(路径: string): boolean {
  return 必做面.some((g) => matchGlob(路径, g))
}

/** 某文件是否被某条记录覆盖。 */
export function 被覆盖(路径: string, 条: 台账条目): boolean {
  return 条.scope.some((g) => matchGlob(路径, g))
}

export interface 违规 {
  kind: 'uncovered' | 'bad-entry' | 'empty-log'
  detail: string
}

/** 校验台账结构（纯函数，便于判据直测）。 */
export function 校验台账(台账: 台账): 违规[] {
  const 出: 违规[] = []
  if (!Array.isArray(台账.entries) || 台账.entries.length === 0) {
    return [{ kind: 'empty-log', detail: `${台账路径} 没有条目 —— 空集上的「全被覆盖」是真命题，不是检查通过` }]
  }
  const ids = new Set<string>()
  for (const [i, e] of 台账.entries.entries()) {
    const 位 = `第 ${String(i + 1)} 条（${e.id || '(无 id)'}）`
    if (typeof e.id !== 'string' || e.id.trim() === '') 出.push({ kind: 'bad-entry', detail: `${位} 缺 id` })
    else if (ids.has(e.id)) 出.push({ kind: 'bad-entry', detail: `${位} id 重复（台账要能按 id 引用）` })
    else ids.add(e.id)
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(e.date))) 出.push({ kind: 'bad-entry', detail: `${位} 的 date 要写成 YYYY-MM-DD` })
    if (!Array.isArray(e.scope) || e.scope.length === 0) 出.push({ kind: 'bad-entry', detail: `${位} 缺 scope（覆盖哪些路径）` })
    if (e.verdict === 'baseline') {
      if (e.rounds !== 0) 出.push({ kind: 'bad-entry', detail: `${位} 是 baseline，rounds 必须是 0（基线没审过，不许写成审过）` })
    } else if (!Number.isInteger(e.rounds) || e.rounds < 1) {
      出.push({ kind: 'bad-entry', detail: `${位} 的 rounds 必须是 ≥1 的整数 —— **「审了 0 轮」不是审查**（真没审就标 baseline）` })
    }
    if (!Number.isInteger(e.findings) || e.findings < 0) 出.push({ kind: 'bad-entry', detail: `${位} 的 findings 必须是非负整数` })
    if (!Number.isInteger(e.fixed) || e.fixed < 0) 出.push({ kind: 'bad-entry', detail: `${位} 的 fixed 必须是非负整数` })
    if (e.fixed > e.findings) 出.push({ kind: 'bad-entry', detail: `${位} 的 fixed(${String(e.fixed)}) > findings(${String(e.findings)}) —— 修得比发现的多` })
    if (e.verdict !== 'pass' && e.verdict !== 'fixed' && e.verdict !== 'baseline') {
      出.push({ kind: 'bad-entry', detail: `${位} 的 verdict 只能是 pass / fixed / baseline` })
    }
    if (typeof e.evidence !== 'string' || e.evidence.trim() === '') {
      出.push({ kind: 'bad-entry', detail: `${位} 缺 evidence —— 要能复核（提问文件路径 / 提交哈希 / 明确结论），不接受「审过了」` })
    }
  }
  return 出
}

/** 校验「必做面上的变更是否都被覆盖」。 */
export function 校验覆盖(变更文件: readonly string[], 台账: 台账): 违规[] {
  const 缺: string[] = []
  for (const f of 变更文件) {
    if (!在必做面(f)) continue
    if (!台账.entries.some((e) => 被覆盖(f, e))) 缺.push(f)
  }
  return 缺.length === 0
    ? []
    : [{
      kind: 'uncovered',
      detail: `这些**必做面**文件改过，但台账里没有任何一条覆盖它们：\n${缺.map((f) => `  · ${f}`).join('\n')}\n`
        + `改了大模块就要请敌对视角（npm run adversarial:prompt 会给出该跑的命令），审完把记录写进 ${台账路径}`
        + '（rounds 是真的审查轮次，不是填个 1 就算）。',
    }]
}

/**
 * 条目总数下限：**空集上的「全被覆盖」是真命题**（本仓所有闸都有这条）。
 * 定 10 而不是条目的精确数：它是「台账没被清空」的底线，不是「覆盖率」的度量。
 */
export const MIN_条目 = 10
