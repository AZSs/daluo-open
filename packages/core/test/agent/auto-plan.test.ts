import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { AUTO_PLAN_MIN_FILES, countRepoFiles, shouldAutoPlan } from '../../src/agent/auto-plan.ts'

/**
 * auto 档（spec/plan-mode.md 演进节）：**循环开始前**用确定性判据决定是否进计划模式。
 *
 * 为什么不靠「等首次写操作再拦」（实测，探针 11）：大仓库 + 改动型任务，不给 `--plan`，
 * 两次真跑 24 轮/44 次调用 与 31 轮/61 次调用，**两次都从未发生任何改动**——该信号不会出现。
 * 为什么不照抄 Tianshu 的 advisory：本仓实测劝导类五次零效果、机制类立刻生效（kick 3/3）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-autoplan-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个「大」工作区（countRepoFiles 只需数够阈值）。 */
async function bigWorkspace(min = AUTO_PLAN_MIN_FILES + 5): Promise<string> {
  const dir = await tempDir()
  const sub = join(dir, 'src')
  await mkdir(sub, { recursive: true })
  await Promise.all(Array.from({ length: min }, (_, i) => writeFile(join(sub, `f${i}.ts`), 'x', 'utf8')))
  return dir
}

describe('shouldAutoPlan（改动意图 × 工作区规模）', () => {
  it('★ 改动型 prompt + 大工作区 → 该进计划模式', () => {
    expect(shouldAutoPlan({ prompt: '给 execute 工具加一个 code mode 开关', repoFiles: 500 })).toBe(true)
    expect(shouldAutoPlan({ prompt: 'refactor the tool registry', repoFiles: 5000 })).toBe(true)
  })

  it('问题型 prompt → 不进（大工作区也不进）', () => {
    expect(shouldAutoPlan({ prompt: '这个项目的工具注册在哪？', repoFiles: 5000 })).toBe(false)
    expect(shouldAutoPlan({ prompt: 'where is the tool registry defined?', repoFiles: 5000 })).toBe(false)
  })

  it('小工作区 → 不进（改动型 prompt 也不进，防琐碎任务被强加计划）', () => {
    expect(shouldAutoPlan({ prompt: '给 cli.mjs 加 --version', repoFiles: 3 })).toBe(false)
    expect(shouldAutoPlan({ prompt: '给 cli.mjs 加 --version', repoFiles: AUTO_PLAN_MIN_FILES - 1 })).toBe(false)
  })

  it('中英改动动词都识别；边界值按 ≥ 阈值算', () => {
    expect(shouldAutoPlan({ prompt: '修复登录 bug', repoFiles: 500 })).toBe(true)
    expect(shouldAutoPlan({ prompt: 'implement a new flag', repoFiles: 500 })).toBe(true)
    expect(shouldAutoPlan({ prompt: '实现 x', repoFiles: AUTO_PLAN_MIN_FILES })).toBe(true)
    expect(shouldAutoPlan({ prompt: '为什么这样写', repoFiles: 5000 })).toBe(false)
  })
})

describe('countRepoFiles（有界扫描）', () => {
  it('★ 数得到文件；**有界**（超上限即停）；跳过 node_modules/.git/.daluo', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, 'node_modules', 'x'), { recursive: true })
    await mkdir(join(dir, '.git'), { recursive: true })
    await mkdir(join(dir, '.daluo'), { recursive: true })
    for (let i = 0; i < 5; i++) await writeFile(join(dir, 'src', `a${i}.ts`), 'x', 'utf8')
    for (let i = 0; i < 50; i++) await writeFile(join(dir, 'node_modules', 'x', `n${i}.js`), 'x', 'utf8')
    await writeFile(join(dir, '.git', 'HEAD'), 'x', 'utf8')
    await writeFile(join(dir, '.daluo', 'session.jsonl'), 'x', 'utf8')
    expect(await countRepoFiles(dir, 100)).toBe(5) // 只数 src 下 5 个
    expect(await countRepoFiles(dir, 3)).toBe(3) // 有界：到上限即停，不做全量统计
  })

  it('目录不存在 → 0（不抛）', async () => {
    expect(await countRepoFiles(join(await tempDir(), 'nope'), 10)).toBe(0)
  })
})

describe('runner：planMode 档位接线', () => {
  async function runWithMode(mode: 'off' | 'auto' | 'always', prompt: string, dir: string): Promise<{ planStarted: boolean; firstBody: string }> {
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let firstBody = ''
    const fetchMock = (async (_u: string, init: { body?: string }) => {
      if (!firstBody) firstBody = String(init?.body ?? '')
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt, sessionId: 's1', logFile, decision, planMode: mode,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      env: { cwd: dir },
    })
    const log = await EventLog.restore(logFile)
    await decision.fiber.dispose()
    return { planStarted: log.state.planMode, firstBody }
  }

  it('★ auto + 改动型 prompt + 大工作区 → 启动即计划模式（首请求带计划块）', async () => {
    const dir = await bigWorkspace()
    const r = await runWithMode('auto', '给 x 加一个开关', dir)
    expect(r.planStarted).toBe(true)
    expect(r.firstBody).toContain('计划模式')
  }, 30_000)

  it('auto + 问题型 prompt → 不进（零回归）', async () => {
    const dir = await bigWorkspace()
    const r = await runWithMode('auto', '这个项目的工具注册在哪？', dir)
    expect(r.planStarted).toBe(false)
  }, 30_000)

  it('off / always：off 不进，always 无条件进', async () => {
    const dir = await bigWorkspace()
    expect((await runWithMode('off', '给 x 加开关', dir)).planStarted).toBe(false)
    expect((await runWithMode('always', '这是个问题吗？', dir)).planStarted).toBe(true)
  }, 30_000)
})

describe('parsePlanModeEnv（缺省 auto + 非法 fail loud）', () => {
  it('缺省 auto；显式三档透传；非法值 throw', async () => {
    const { parsePlanModeEnv, PLAN_MODE_ENV } = await import('../../src/agent/auto-plan.ts')
    expect(parsePlanModeEnv({})).toBe('auto')
    expect(parsePlanModeEnv({ [PLAN_MODE_ENV]: 'off' })).toBe('off')
    expect(parsePlanModeEnv({ [PLAN_MODE_ENV]: 'always' })).toBe('always')
    expect(() => parsePlanModeEnv({ [PLAN_MODE_ENV]: 'sometimes' })).toThrow(/DALUO_PLAN_MODE/)
  })
})
