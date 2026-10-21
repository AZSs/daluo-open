import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@daluo/cordis'
import { afterEach, describe, expect, it } from 'vitest'

import { RUN_AGENT, createRunAgentTool, runAgentCompactBudget } from '../src/mcp-agent.ts'

/**
 * `run_agent`（MCP 的另一半：把 daluo 当 agent 用）。
 *
 * 这里不跑真会话（那要凭证 + mock LLM，见 mcp-server.test.ts 的 E2E）——本文件锁的是
 * **入参边界**与**暴露语义**这两条不许退让的性质：
 * ① 会话文件必须落在本项目 `.daluo/sessions/` 内（否则外部客户端能让 agent 往任意路径追加写入）；
 * ② `readOnly: false`（会改文件/跑命令）——默认只读收窄必须挡住它，只有 `--all-tools` 才暴露；
 * ③ **凭证惰性**：缺凭证时是「调用时报可读错误」，不是在服务启动时炸（纯工具服务不需要 key）。
 */

/**
 * 项目目录一律用临时目录。
 *
 * **此前的写法是个真 bug**：fixture 写成 `resolve('D:/tmp/proj-a')`——在 Windows 上那是绝对路径，
 * 但在 macOS/Linux 上 `resolve` 把它并到**进程 cwd** 下 ⇒ 变成仓库里的相对路径 `./D:/tmp/proj-a`，
 * 而 `createRunAgentTool` 会 mkdir 会话目录 ⇒ **每次跑测试都在工作目录里造出一棵 `D:/` 树**
 * （2026-09-16 在仓库根发现被重建的 `D:` 才顺着查出来）。这里这些路径只是「某个 cwd」，
 * 与 Windows 路径语义无关，所以正解是临时目录。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})
async function tempProject(name: string): Promise<string> {
  const root = dirs.length > 0 ? dirs[0]! : await (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mcp-agent-'))
    dirs.push(dir)
    return dir
  })()
  return join(root, name)
}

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
    const cwd = await tempProject('proj-a')
    const tool = createRunAgentTool(deps(cwd)) // env 空：若白名单放行，报的会是「缺凭证」
    for (const bad of [
      join(dirname(cwd), 'other', 's.jsonl'), // 项目外
      join(cwd, '.daluo', 'sessions', '..', '..', 'evil.jsonl'), // 穿越
      join(cwd, 's.jsonl'), // 项目内但不在 sessions/
    ]) {
      const out = await tool.run({ prompt: '干活', session_file: bad })
      expect(out, bad).toMatchObject({ kind: 'error' })
      expect(out.kind === 'error' && out.message, bad).toContain('会话目录')
    }
  })

  it('session_file 合法（sessions/ 内）→ 过白名单，然后才是「缺 LLM 凭证」', async () => {
    const cwd = await tempProject('proj-b')
    const tool = createRunAgentTool(deps(cwd))
    const out = await tool.run({ prompt: '干活', session_file: join(cwd, '.daluo', 'sessions', 's-1.jsonl') })
    expect(out).toMatchObject({ kind: 'error' })
    expect(out.kind === 'error' && out.message).toContain('缺 LLM 凭证')
  })

  it('无 session_file → 不校验路径，同样走到凭证检查（惰性：服务启动不因缺 key 而失败）', async () => {
    const tool = createRunAgentTool(deps(await tempProject('proj-c')))
    const out = await tool.run({ prompt: '干活' })
    expect(out).toMatchObject({ kind: 'error' })
    expect(out.kind === 'error' && out.message).toContain('DALUO_LLM_BASE_URL')
  })
})

/**
 * 压缩预算接线（spec/compaction.md「窗口改由客户声明」）：**所有入口一律经 `sessionCompactBudget`**，
 * 不得直用 `SESSION_COMPACT_BUDGET` 兜底——此前 mcp-agent 恒用 128k，客户声明的 1M 窗口被静默忽略。
 */
describe('run_agent：压缩预算随客户声明的窗口缩放', () => {
  const CRED = {
    DALUO_LLM_BASE_URL: 'https://x/v1',
    DALUO_LLM_API_KEY: 'k',
    DALUO_LLM_MODEL: 'm',
  }

  it('★ 声明 1M 窗口 → 预算随窗口缩放（不再恒为 128k 兜底）', () => {
    // 期望值写全返回面：漏一个字段就等于「产品入口没交出去」（`P1-29` 的教训）
    expect(runAgentCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000' }))
      .toEqual({
        contextWindowTokens: 1_000_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
        keepMessages: 40, keepTokens: 20_000, enableLlmSummary: false,
      })
  })

  it('★ DALUO_SESSION_KEEP_MESSAGES 覆盖保留条数（压缩策略旋钮）', () => {
    expect(runAgentCompactBudget({
      ...CRED,
      DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000',
      DALUO_SESSION_KEEP_MESSAGES: '12',
    })).toEqual({
      contextWindowTokens: 1_000_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
      keepMessages: 12, keepTokens: 20_000, enableLlmSummary: false,
    })
  })

  it('未声明窗口 → 保守兜底 128k（不替客户猜一个值）', () => {
    expect(runAgentCompactBudget(CRED))
      .toEqual({
        contextWindowTokens: 128_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
        keepMessages: 40, keepTokens: 20_000, enableLlmSummary: false,
      })
  })
})
