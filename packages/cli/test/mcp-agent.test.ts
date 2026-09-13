import { Context } from '@daluo/cordis'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { RUN_AGENT, createRunAgentTool } from '../src/mcp-agent.ts'

/**
 * `run_agent`（MCP 的另一半：把 daluo 当 agent 用）。
 *
 * 这里不跑真会话（那要凭证 + mock LLM，见 mcp-server.test.ts 的 E2E）——本文件锁的是
 * **入参边界**与**暴露语义**这两条不许退让的性质：
 * ① 会话文件必须落在本项目 `.daluo/sessions/` 内（否则外部客户端能让 agent 往任意路径追加写入）；
 * ② `readOnly: false`（会改文件/跑命令）——默认只读收窄必须挡住它，只有 `--all-tools` 才暴露；
 * ③ **凭证惰性**：缺凭证时是「调用时报可读错误」，不是在服务启动时炸（纯工具服务不需要 key）。
 */

const deps = (cwd: string, env: Record<string, string | undefined> = {}) => ({
  cwd,
  env,
  tools: [],
  decision: new Context(),
})

describe('run_agent：入参边界与暴露语义', () => {
  it('是写类工具（readOnly=false）——默认只读收窄必须挡住它', () => {
    const tool = createRunAgentTool(deps('/proj'))
    expect(tool.name).toBe(RUN_AGENT)
    expect(tool.readOnly).toBe(false)
    expect(tool.parameters).toMatchObject({ required: ['prompt'] })
  })

  it('prompt 必填 / 过长 → 直接报错（不白跑一次会话）', async () => {
    const tool = createRunAgentTool(deps('/proj'))
    const empty = await tool.run({})
    expect(empty).toMatchObject({ kind: 'error' })
    expect(empty.kind === 'error' && empty.message).toContain('prompt 必填')

    const tooLong = await tool.run({ prompt: 'x'.repeat(8001) })
    expect(tooLong).toMatchObject({ kind: 'error' })
    expect(tooLong.kind === 'error' && tooLong.message).toContain('过长')
  })

  it('★ session_file 越界（项目外 / 路径穿越）一律拒——白名单先于凭证检查', async () => {
    const cwd = resolve('D:/tmp/proj-a')
    const tool = createRunAgentTool(deps(cwd)) // env 空：若白名单放行，报的会是「缺凭证」
    for (const bad of [
      join(resolve('D:/tmp'), 'other', 's.jsonl'), // 项目外
      join(cwd, '.daluo', 'sessions', '..', '..', 'evil.jsonl'), // 穿越
      join(cwd, 's.jsonl'), // 项目内但不在 sessions/
    ]) {
      const out = await tool.run({ prompt: '干活', session_file: bad })
      expect(out, bad).toMatchObject({ kind: 'error' })
      expect(out.kind === 'error' && out.message, bad).toContain('会话目录')
    }
  })

  it('session_file 合法（sessions/ 内）→ 过白名单，然后才是「缺 LLM 凭证」', async () => {
    const cwd = resolve('D:/tmp/proj-b')
    const tool = createRunAgentTool(deps(cwd))
    const out = await tool.run({ prompt: '干活', session_file: join(cwd, '.daluo', 'sessions', 's-1.jsonl') })
    expect(out).toMatchObject({ kind: 'error' })
    expect(out.kind === 'error' && out.message).toContain('缺 LLM 凭证')
  })

  it('无 session_file → 不校验路径，同样走到凭证检查（惰性：服务启动不因缺 key 而失败）', async () => {
    const tool = createRunAgentTool(deps(resolve('D:/tmp/proj-c')))
    const out = await tool.run({ prompt: '干活' })
    expect(out).toMatchObject({ kind: 'error' })
    expect(out.kind === 'error' && out.message).toContain('DALUO_LLM_BASE_URL')
  })
})
