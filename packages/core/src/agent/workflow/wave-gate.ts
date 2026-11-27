/**
 * 波间门（spec/workflow.md 演进「波间门」，G5-47 第二件）：**主控在波边界自己跑**该波声明的验证命令，
 * 不过就拦住下一波。
 *
 * 判据函数**全部复用既有表**（防漂移）：
 * - 形状：`isVerificationCommand`（`session/scheduler/steps/completion-guard.ts:160-163`）——声明的自由文本
 *   不许直接当 shell 跑（对齐上游 `Tianshu-harness/src/agent/wave-gate.ts:9-10` 的「留痕不执行」）。
 * - 通过：`isGenuinePass`（`:137-139`，与完成门/证据门**同源**）——「否定退出码」与「假绿」自动落进既有语义。
 *   （该函数为三处共用而**已 export**：本仓不把这条 3 行判据复制成第二份——复制即漂移源。
 *   这也是 `completion-guard.ts` 本片唯一的一行改动。）
 *
 * 与**证据门**的分工（本门存在的唯一理由）：证据门读的是「**worker 自己**跑过并通过了真验证」；
 * 本门是「**主控自己**在波边界跑真命令」。若本门也退化成读日志，就与证据门重复。
 */
import { hasUnquotedPipe } from '../command-semantics.ts'
import { isGenuinePass, isVerificationCommand } from '../../session/scheduler/steps/completion-guard.ts'
import type { ToolOutcome } from '../tool.ts'

export interface WaveGateCheck {
  command: string
  status: 'passed' | 'failed' | 'unverifiable'
  detail?: string
  /** unverifiable 且 blocking ⇒ 计入门禁失败（「没验证过 ≠ 验证通过」，对齐上游 `:27-29`）。 */
  blocking?: boolean
}

export interface WaveGateRecord {
  wave: number
  passed: boolean
  checks: WaveGateCheck[]
}

/** 命令执行器：就是**既有 bash 工具**的 `run`（spec/workflow.md：不新造第二套命令执行策略）。 */
export type RunWaveCommand = (command: string) => Promise<ToolOutcome>

/** 单条命令的裁决——判据与完成门同源。 */
export function verdictOf(outcome: ToolOutcome): Omit<WaveGateCheck, 'command'> {
  if (outcome.kind === 'error') {
    // 非零退出、超时被杀、启动失败都落这里：「没验证过 ≠ 验证通过」
    return { status: 'failed', detail: outcome.message }
  }
  if (isGenuinePass(outcome.output, outcome.exitSemantics, outcome.falseGreen)) return { status: 'passed' }
  if (outcome.falseGreen !== undefined) {
    // 跑完了但**没验到东西**（exit 0 + 0 passed）：既不算通过也不算失败（G5-48）——但按「没验证过」拦
    return { status: 'unverifiable', blocking: true, detail: `假绿：${outcome.falseGreen.declaration}` }
  }
  if (outcome.exitSemantics !== undefined) {
    return { status: 'failed', detail: `否定退出码 ${outcome.exitSemantics.code}：${outcome.exitSemantics.label}` }
  }
  return { status: 'failed', detail: '未通过' }
}

/**
 * 评估一个波的门：形状闸 → 真跑 → 不过则**有界复评一次**。
 * `passed = 无 failed ∧ 无 (blocking ∧ 非 passed)`（对齐上游 `:195`）。
 */
export async function evaluateWaveGate(input: {
  wave: number
  commands: readonly string[]
  runCommand: RunWaveCommand
}): Promise<WaveGateRecord> {
  const checks: WaveGateCheck[] = []
  for (const command of input.commands) {
    /**
     * **管道命令与完成门同源拒收**（`U-10` 第四轮审查 P2）：`$?` 只反映末段，
     * `npm test | tail -3` 里测试失败也报 0 —— 完成门已拒收，本门若不拒就是**两套口径**，
     * 而本文件头注自称「与完成门同源」。**这一条不是重复实现，是同一条判据的第二个调用点。**
     */
    if (hasUnquotedPipe(command)) {
      checks.push({
        command,
        status: 'unverifiable',
        detail: '带管道的命令退出码只反映末段（测试失败也可能报 0）——去掉管道再声明，别让 tail/head 替它报码',
      })
      continue
    }
    if (!isVerificationCommand(command)) {
      // 留痕但**不执行**：声明式自由文本不能直接当 shell 跑（上游 `:185-188`）
      checks.push({
        command,
        status: 'unverifiable',
        detail: '非验证形状命令——不执行（声明的自由文本不许当 shell 跑）',
      })
      continue
    }
    const first: WaveGateCheck = { command, ...verdictOf(await input.runCommand(command)) }
    if (first.status === 'passed') {
      checks.push(first)
      continue
    }
    // 自愈复评（**有界一次**）：上游是在**下一次 dispatch** 时复评已存记录（主控可在被拦与重试之间
    // 自己把代码改好，见 `wave-gate.ts:12-13`）；本仓的 workflow 是一次性 foreground run，**没有那个
    // 间隙** ⇒ 退化为「立即重跑一次」，只对 flaky/环境类失败有效（如实记，见 spec 的「边界」）。
    const second: WaveGateCheck = { command, ...verdictOf(await input.runCommand(command)) }
    checks.push(
      second.status === 'passed'
        ? { command, status: 'passed', detail: `复评通过（首次未通过：${first.detail ?? first.status}）` }
        : first,
    )
  }
  return {
    wave: input.wave,
    passed: checks.every((c) => c.status !== 'failed' && !(c.blocking && c.status !== 'passed')),
    checks,
  }
}

/** 渲染门结果（工具汇总 / 拦截理由用）。 */
export function formatWaveGate(record: WaveGateRecord): string[] {
  const lines = [`波间门 (wave ${record.wave + 1}): ${record.passed ? '✅ 通过' : '❌ 未通过'}`]
  for (const c of record.checks) {
    const icon = c.status === 'passed' ? '✅' : c.status === 'failed' ? '❌' : '❓'
    lines.push(`  ${icon} ${c.command}${c.detail ? ` — ${c.detail}` : ''}`)
  }
  return lines
}
