import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { FileSystemSkillProvider } from '../../src/skill/fs-provider.ts'

/**
 * **技能从磁盘到请求的整串**（`TODO.md` 的 `G10-22`：关键域不能只有 mock 单测）。
 *
 * 此前技能有 registry 单测、工具单测（`skill-tool.test.ts` 直接调工具）、以及「候选面」的判据
 * （`skills-portability.test.ts`）——但**没有一条判据把整串串起来**：
 * **磁盘上的技能目录 → 真 `FileSystemSkillProvider` → 真 `AgentRunner` 的候选列表 → 模型真的调 `skill` 工具
 * → 磁盘正文进工具结果 → 落进会话日志**。这条链上任何一环断掉（发现路径、候选注入、工具装配、
 * 正文读取、结果落盘），单测都不会红。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-skill-loop-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

describe('技能真闭环（G10-22：磁盘 → 候选 → 真调用 → 正文 → 日志）', () => {
  it('★ 技能放磁盘上、真 runner 跑：候选进请求，模型调 skill 工具后**正文真的回来**并落日志', async () => {
    const cwd = await tempDir()
    const skillDir = join(cwd, '.daluo', 'skills', 'hello')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      ['---', 'name: hello', 'description: 打招呼技能', '---', '请说「你好」。', ''].join('\n'),
      'utf8',
    )

    const 请求 = vi.fn<(body: { messages: { role: string; content?: unknown }[] }) => void>()
    let 轮 = 0
    const fetchMock = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content?: unknown }[] }
      请求(body)
      轮 += 1
      const message = 轮 === 1
        ? {
            role: 'assistant', content: null, reasoning_content: '先加载技能',
            tool_calls: [call('s1', 'skill', { name: 'hello' })].map((tc) => ({
              id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments },
            })),
          }
        : { role: 'assistant', content: '技能用完了' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 轮 === 1 ? 'tool_calls' : 'stop', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    // ★ 真 provider：从**磁盘**发现技能（不是手搓候选表）
    const skills = new SkillRegistry()
    skills.registerProvider(new FileSystemSkillProvider({ cwd }))

    const logFile = join(cwd, 's.jsonl')
    await new AgentRunner().run({
      prompt: '用一下 hello 技能', sessionId: 's1', logFile, llm, decision: new Context(),
      skills, env: { cwd },
    })

    // ① 候选面：第一次请求里就有技能清单（名字 + 描述，来自磁盘 frontmatter）
    const 首次 = JSON.stringify(请求.mock.calls[0]![0].messages)
    expect(首次, '技能候选进了请求').toContain('hello')
    expect(首次).toContain('打招呼技能')
    expect(首次, '候选面只给名字与描述，不给正文').not.toContain('请说「你好」。')
    // ② 真调用：模型调 skill 工具后，**磁盘正文本体**回到工具结果里
    const 第二次 = JSON.stringify(请求.mock.calls[1]![0].messages)
    expect(第二次, '调用之后正文才进上下文').toContain('请说「你好」。')
    // ③ 落盘：整串都进了会话日志（可重放）
    const log = await EventLog.restore(logFile)
    const out = log.snapshot().find((e) => e.type === 'tool/result')
    expect(out?.type === 'tool/result' ? String(out.output) : '').toContain('请说「你好」。')
  })
})
