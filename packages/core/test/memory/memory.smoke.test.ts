import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { rememberTool, recallTool } from '../../src/agent/tools/memory.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'
import { MemoryLog } from '../../src/memory/memory.ts'

/**
 * A4 真实冒烟（spec/a4-memory.md）：跨会话持久记忆——会话1（真 LLM）remember 约定，
 * 进程重启后会话2（新 MemoryLog.restore 同一 memory 文件）recall 引用。
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip，不入 pre-commit 依赖。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe.skipIf(!hasKey)('记忆真实冒烟（跨会话持久）', () => {
  it('会话1 remember 约定 → 会话2 recall 引用（非聊天历史重放）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-smoke-'))
    dirs.push(dir)
    const memoryFile = join(dir, 'memory.jsonl')
    const config = loadLlmConfig(process.env)
    const llm = new LlmClient(config)

    // 会话 1：引导 agent 用 remember 记录一条约定
    const store1 = await MemoryLog.restore(memoryFile)
    const d1 = new Context()
    await new AgentRunner().run({
      prompt:
        '调用 remember 工具记录一条项目约定：key=smoke-cmd，content=SMOKE_PROBE_VALUE。记完简短确认即可。',
      sessionId: 'mem-s1',
      logFile: join(dir, 's1.jsonl'),
      llm,
      decision: d1,
      tools: [rememberTool({ projects: store1 }), recallTool({ projects: store1 })],
    })
    await d1.fiber.dispose()

    // 模拟进程重启：全新 MemoryLog.restore（同一 memory 文件）——跨会话持久层在磁盘
    const store2 = await MemoryLog.restore(memoryFile)
    expect(store2.state.facts.get('smoke-cmd')?.content).toBe('SMOKE_PROBE_VALUE')

    // 会话 2：引导 agent 先 recall 再引用
    const d2 = new Context()
    const result = await new AgentRunner().run({
      prompt: '先调用 recall 工具检索 query=smoke 的项目约定，然后报告你查询到的内容。',
      sessionId: 'mem-s2',
      logFile: join(dir, 's2.jsonl'),
      llm,
      decision: d2,
      tools: [rememberTool({ projects: store2 }), recallTool({ projects: store2 })],
    })
    await d2.fiber.dispose()

    expect(result.reply).toContain('SMOKE_PROBE_VALUE')
  }, 180_000)
})
