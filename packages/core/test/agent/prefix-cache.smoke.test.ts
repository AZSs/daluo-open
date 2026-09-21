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
 * **真 key 的缓存命中判据**（spec/llm-transport.md 缓存节）——对齐 dsh
 * `agent-loop/tests/request-cache.e2e.ts`：「第一条之后每次请求 `cacheReadTokens > 0`」。
 *
 * 为什么要有它：mock 判据只能证明「前缀字节没变」（那已由 `prefix-cache.test.ts` 钉住），
 * **能不能真换到缓存命中，只有真 provider 说了算**——同一个 mock 判据在「provider 不做前缀缓存」
 * 或「网关不认这套消息形状」时都会绿，而真实收益是 0。dsh 把这条放在 key-gated 的 E2E 里，
 * 我们放在冒烟档（`npm run test:smoke`；无 key 自动 skip，不进 pre-commit）。
 *
 * 实测参考（2026-09-21，exampleai → deepseek-v4-flash）：一次工具往返的第二轮
 * `prompt=15055 / cached=14848`（98.6%）；前缀中间改一个词 ⇒ `cached=0`。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

describe.skipIf(!hasKey)('前缀缓存 真实冒烟', () => {
  it('★ 工具往返的第二轮必须命中缓存（cachedTokens > 0），且日志里如实记下', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cachesmoke-'))
    try {
      const file = join(dir, 'data.txt')
      await writeFile(file, '名字是 ALICE\n', 'utf8')
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const llm = new LlmClient(loadLlmConfig(process.env))
      try {
        await new AgentRunner().run({
          // 必须真的调工具：只有这样才会有「同一前缀 + 尾部追加」的第二轮（缓存命中的前提）
          prompt: `用 read_file 读 ${file}，然后用一句话告诉我里面的名字。`,
          sessionId: 's1', logFile, llm, decision,
          env: { cwd: dir },
          tools: [readFileTool],
        })
      } finally {
        await decision.fiber.dispose()
      }

      const log = await EventLog.restore(logFile)
      const 轮次 = log.snapshot()
        .filter((e) => e.type === 'message/assistant' && e.usage !== undefined)
        .map((e) => e as { seq: number; usage: { promptTokens: number; cachedTokens?: number } })
      expect(轮次.length, '这次冒烟要至少两轮（否则没有「第二条之后」可判）').toBeGreaterThanOrEqual(2)
      const 次轮 = 轮次[1]!
      expect(
        次轮.usage.cachedTokens ?? 0,
        `第二轮必须吃到前缀缓存（实际 prompt=${次轮.usage.promptTokens} cached=${次轮.usage.cachedTokens ?? 0}）；`
        + '为 0 说明前缀不再逐字节稳定（或该 provider/网关不做前缀缓存）',
      ).toBeGreaterThan(0)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 180_000)
})
