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
 * workflow 真实冒烟（spec/workflow.md）：真 LLM 主代理在引导下调用 workflow 工具声明 DAG，
 * node 复用子代理（真实 AgentRunner + read_file）跑独立 session，主会话落 workflow/start + subagent/start|report + workflow/end。
 * 无真实 key（DALUO_LLM_API_KEY 未设）时整组 skip——CI/无 .env 自动跳过，不入 pre-commit 依赖。
 */
const hasKey =
  typeof process.env.DALUO_LLM_API_KEY === 'string' && process.env.DALUO_LLM_API_KEY.length > 0

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe.skipIf(!hasKey)('workflow 真实冒烟（主代理自主调 workflow）', () => {
  it('真 LLM 主代理用 workflow 声明 DAG 跑子代理读文件 → 主 log 记 workflow/start + end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-smoke-'))
    dirs.push(dir)
    const target = join(dir, 'secret.txt')
    await writeFile(target, 'WFPROBE_SECRET', 'utf8')

    const config = loadLlmConfig(process.env)
    const llm = new LlmClient(config)
    const decision = new Context()
    const logFile = join(dir, 'main.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt:
        `你的环境有 read_file 与 workflow 工具。请用 workflow 工具声明一个 DAG（含 1 个 node），` +
        `该 node 用 read_file 读取文件 ${target} 并回报内容；你收到 workflow 结果后，报告读到的内容。`,
      sessionId: 'smoke_main',
      logFile,
      llm,
      decision,
      tools: daluoTools,
      enableWorkflow: true, // 主代理装配 workflow；node 子代理不装配（单层防线）
    })

    // 主会话真的落下了 workflow 生命周期（非"工具存在但主代理不用"）
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('workflow/start')
    expect(types).toContain('workflow/end')
    expect(types).toContain('subagent/start')
    expect(types).toContain('subagent/report')
    // 主回复应引用 workflow node 读到的内容（真实编排成果回主）
    expect(result.reply).toContain('WFPROBE_SECRET')
    await decision.fiber.dispose()
  }, 120_000)
})
