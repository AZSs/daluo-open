import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'

/**
 * 真实冒烟（上下文静态/动态分层，spec/a2-plan-goal.md 演进3）：
 * 用真实 key 验证「分层静态 system（core+行为模块）+ 动态 context 块（extraSystem → user 侧）」组装后
 * 在真实会话跑通——动态块的会话指令被模型读到并遵守（末尾回显标记），且未被塞进 system 造成异常。
 * 无 key 时整组 skip（同其它 smoke）。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

describe.skipIf(!hasKey)('静态/动态上下文分层 真实冒烟', () => {
  it('动态块指令被模型读到（末尾回显 CTX_OK_99），用 read_file 读真实文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-ctxsmoke-'))
    try {
      const file = join(dir, 'data.txt')
      await writeFile(file, '名字是 ALICE', 'utf8')
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const llm = new LlmClient(loadLlmConfig(process.env))
      const runner = new AgentRunner()

      const result = await runner.run({
        prompt: `用 read_file 读 ${file} 并告诉我里面的名字，用中文回答。`,
        sessionId: 's1', logFile, llm, decision,
        tools: [readFileTool],
        // 动态 context 块：要求末尾回显标记（证明块抵达模型）+ 只用 read_file
        extraSystem: '本次会话指令：回答末尾必须原样包含 CTX_OK_99；读文件必须用 read_file。',
      })

      // ① 动态块被模型读到并遵守（末尾回显标记）
      expect(result.reply).toContain('CTX_OK_99')
      // ② 用 read_file（系统指引的绝对路径/先读引导在真实链路生效）
      const log = await EventLog.restore(logFile)
      const toolNames = log.snapshot()
        .filter((e) => e.type === 'tool/result')
        .map((e) => {
          if (e.type !== 'tool/result') return ''
          const entry = log.state.toolCalls.get(e.toolCallId) as { toolName?: string } | undefined
          return entry?.toolName ?? ''
        })
      expect(toolNames).toContain('read_file')
      // ③ reply 涉及文件内容（read_file 结果真正被用上）
      expect(result.reply).toMatch(/ALICE|Alice|爱丽丝/)
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 180_000)
})
