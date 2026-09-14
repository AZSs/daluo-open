import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { daluoTools } from '../../src/agent/tools/index.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 真实冒烟（spec/scheduler.md §3.1）：textLoop 接主链后**不误报**。
 *
 * 为何单独冒烟：textLoop 的价值是「重复文本被打破」，代价却是**误报会发出假纠正**
 * （告诉一个正常干活的模型「你在重复输出」）。真实模型多步干活时每轮文本天然不同，
 * 故真实路径上不该出现任何 textLoop 纠正——这条只能真打模型才算数
 * （确定性用例里 mock 的文本是我们自己写的，证明不了真实模型不踩）。
 *
 * 无真实 key（`DALUO_LLM_API_KEY` 未设）时 skip——不入 pre-commit。
 * 跑法：`set -a; source .env; set +a; npm run test:smoke`。
 */
const hasKey = typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe.skipIf(!hasKey)('textLoop 真实冒烟（不误报）', () => {
  it('真实模型多步修 bug → 无「重复输出」假纠正，且真把测试跑绿', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-textloop-smoke-'))
    dirs.push(dir)
    await writeFile(join(dir, 'calc.mjs'), 'export const add = (a, b) => a - b\n')
    await writeFile(join(dir, 'test.mjs'), [
      "import { add } from './calc.mjs'",
      "if (add(2, 3) !== 5) { console.error('FAIL'); process.exit(1) }",
      "console.log('1 passed 0 failed')",
    ].join('\n'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: 'calc.mjs 里的 add 函数有 bug，让 test.mjs 通过（node test.mjs 应输出 1 passed 0 failed）。改完必须真跑测试验证。',
      sessionId: 'smoke-textloop',
      logFile,
      llm: new LlmClient(loadLlmConfig(process.env)),
      decision,
      tools: daluoTools,
      env: { date: '2026-09-14', cwd: dir },
      requireIndependentVerification: false, // 本冒烟只验 textLoop，不掺独立验证子代理（省一次运行）
    })

    const log = await EventLog.restore(logFile)
    const textLoopCorrections = log.snapshot().filter(
      (e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]') && e.content.includes('重复输出'),
    )
    // 真实干活每轮文本不同 → 不该出现 textLoop 纠正（误报 = 用假纠正骚扰模型）
    expect(textLoopCorrections).toHaveLength(0)
    // 真改动落地（不是模型自述「改好了」）——agent 真把 bug 修了
    expect(await readFile(join(dir, 'calc.mjs'), 'utf8')).toContain('a + b')
    expect(result.reply).toBeTruthy()
    await decision.fiber.dispose()
  }, 300_000)
})
