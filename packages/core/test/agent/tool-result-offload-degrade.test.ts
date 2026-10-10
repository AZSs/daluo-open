import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_MAX_RESULT_SIZE_CHARS,
  applySingleBudget,
  budgetTurn,
  type ResultBudgetItem,
} from '../../src/agent/tool-result-budget.ts'

/**
 * 工具结果的**旁路产物**落盘失败要**出声**（`spec/side-channel-fail-safe.md`，`G3-32` / `G8-24`）。
 *
 * 兜底语义本片不动（仍然退内联 / 整批退化 A-only —— 那是 `spec/result-budget.md` 的既有决定）；
 * 本片补的是它的**另一半**：降级**不许静默**。故障注入 = 产物根是个**已有文件**
 * （写它下面的东西必 `ENOTDIR`；`mkdir` 它必失败），不 mock 模块。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-offload-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  vi.restoreAllMocks()
})

const bigText = (n: number): string => 'y'.repeat(n)

function 收集warn(): string[] {
  const 袋子: string[] = []
  vi.spyOn(console, 'warn').mockImplementation((...参数: unknown[]) => {
    袋子.push(参数.map((p) => String(p)).join(' '))
  })
  return 袋子
}

describe('工具结果落盘失败的降级必须出声', () => {
  it('★ A 级：产物根不可写 ⇒ 仍退内联（有界、无全量泄漏）且一条 warn', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'not-a-dir')
    await writeFile(blocker, 'x', 'utf8') // 产物根是文件 ⇒ 写它下面的文件必失败

    const full = bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 1000)
    const item: ResultBudgetItem = { toolCallId: 'call_1', toolName: 'bash', output: full }

    const warn = 收集warn()
    await applySingleBudget(item, blocker)

    // 兜底语义不变：退内联（有界），绝不留全量原文、绝不谎称有文件
    expect(String(item.output)).toContain('输出过大')
    expect(String(item.output)).not.toContain('Full output saved to')
    expect(item.rawLen).toBeNull()
    // 但必须出声（修前：静默）
    expect(warn.some((行) => 行.includes('tool-result-offload'))).toBe(true)
    expect(warn.some((行) => 行.includes('[side-channel]'))).toBe(true)
  })

  it('★ 批级：产物根 mkdir 失败 ⇒ 整批退化 A-only 且一条 warn', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'not-a-dir')
    await writeFile(blocker, 'x', 'utf8')

    const warn = 收集warn()
    const outputs = await budgetTurn(
      Array.from({ length: 4 }, (_, i) => ({ toolCallId: `c${i}`, toolName: 'bash', output: bigText(45_000) })),
      blocker,
    )

    for (const o of outputs) {
      expect(String(o).length).toBeLessThan(DEFAULT_MAX_RESULT_SIZE_CHARS + 500)
      expect(String(o)).not.toContain('Full output saved to')
    }
    expect(warn.some((行) => 行.includes('tool-results-root'))).toBe(true)
  })
})
