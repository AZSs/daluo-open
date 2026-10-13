import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { loadLlmConfig } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * B3 真实冒烟（spec/b3-server.md）：外部真 fetch POST /chat → 真 LLM agent 会话 → reply 非空。
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip。本地：仓库根 `set -a; source .env; set +a` 后跑。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe.skipIf(!hasKey)('server 真实冒烟（外部可调）', () => {
  it('POST /chat 真 LLM → 200 reply 非空，会话落盘', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-srv-smoke-'))
    dirs.push(dir)
    const llm = new LlmClient(loadLlmConfig(process.env))
    const server = createDaluoServer({ llm, cwd: dir })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address() as AddressInfo
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${server.launchToken}`,
        },
        body: JSON.stringify({ prompt: '用一句话回答：1+1=? 只答数字', sessionId: 'srv_smoke' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { reply: string; logFile: string }
      expect(body.reply.trim()).toBeTruthy()
      // wire 形态：logFile 返回会话文件名（basename），续跑原样传回
      expect(body.logFile).toMatch(/^s-\d+\.jsonl$/)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  }, 120_000)
})
