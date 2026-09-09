import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
 * A3 真实冒烟（spec/a3-subagent.md）：真 LLM 主代理在引导下调用 subagent 工具派子代理，
 * 子代理（真实 AgentRunner + read_file 工具）跑独立 session 并回报，主会话落 start/report。
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip——CI/无 .env 自动跳过，不入 pre-commit 依赖。
 * 本地跑：仓库根 set -a; source .env; set +a 后 `npx vitest run test/agent/subagent.smoke.test.ts`。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe.skipIf(!hasKey)('subagent 真实冒烟（主代理自主调 subagent）', () => {
  it('真 LLM 主代理派子代理读文件 → 主 log 记 subagent/start + report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-sub-smoke-'))
    dirs.push(dir)
    const target = join(dir, 'secret.txt')
    await writeFile(target, 'SUBPROBE_SECRET', 'utf8')

    const config = loadLlmConfig(process.env)
    const llm = new LlmClient(config)
    const decision = new Context()
    const logFile = join(dir, 'main.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt:
        `你的环境有 read_file 与 subagent 工具。请调用 subagent 工具派一个子代理，` +
        `让它用 read_file 读取文件 ${target} 并回报内容；你收到子代理结果后，报告子代理读到的内容。`,
      sessionId: 'smoke_main',
      logFile,
      llm,
      decision,
      tools: daluoTools,
      enableSubagent: true, // 主代理装配 subagent；子代理不装配（单层防线）
    })

    // 主会话真的落下了子代理生命周期（非"工具存在但主代理不用"）
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('subagent/start')
    expect(types).toContain('subagent/report')
    const report = log.snapshot().find((e) => e.type === 'subagent/report')
    expect(report?.type === 'subagent/report' ? report.result : null).toBeTruthy()
    // 主回复应引用子代理读到的内容（真实子代理探索成果回主）
    expect(result.reply).toContain('SUBPROBE_SECRET')
    await decision.fiber.dispose()
  }, 120_000)
})
