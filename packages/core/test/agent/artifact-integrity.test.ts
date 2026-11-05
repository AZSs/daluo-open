import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { bashTool, readFileTool } from '../../src/agent/tools/index.ts'
import { 侧车路径 } from '../../src/agent/tool-result-budget.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 工件**完整性校验**（`G2-34` 第四格 + `G2-36`，spec/result-budget.md 演进节）。
 *
 * 缺口：溢出产物（`<id>.txt`）被**外部改写 / 截断**时，`read_file` 读到的是一份「看起来正常的另一份内容」，
 * 而**没有任何一层知道**。落盘时记一份指纹侧车、读时比一次，才能把「损坏」**明说**出来。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-artifact-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

/** 跑一轮：先让 bash 吐一段超预算的大输出（落盘），再读它的产物。 */
async function 跑一轮(cwd: string): Promise<{ log: EventLog; 产物目录: string }> {
  let i = 0
  // 120 000 字符：**稳稳超过 50_000 的单结果限额**（会落盘），又**低于 `MAX_READ_BYTES`(256KB)**
  // ——这样「整读」这条路走得通，判据才能直接看 read_file 的结论（大产物走 offset/limit 那条也验：
  // 校验读的是整份文件、不随切片跳过 —— 见 spec）。
  const responses = [
    { toolCalls: [call('big', 'bash', { command: `node -e "process.stdout.write('y'.repeat(120000))"` })] },
    { toolCalls: [call('r1', 'read_file', { path: join(cwd, '.daluo', 'tool-results', 's1', 'big.txt') })] },
    { content: '读完了' },
  ]
  const fetchMock = (async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  const decision = new Context()
  const logFile = join(cwd, 's.jsonl')
  await new AgentRunner().run({
    prompt: '跑个大输出再读它', sessionId: 's1', logFile, llm, decision, tools: [bashTool, readFileTool],
    env: { cwd }, toolResultsDir: join(cwd, '.daluo', 'tool-results'), requireGoalCompletion: false,
  })
  await decision.fiber.dispose()
  return { log: await EventLog.restore(logFile), 产物目录: join(cwd, '.daluo', 'tool-results', 's1') }
}

describe.skipIf(!有可用POSIX壳()) ('工件的完整性校验（G2-34 / G2-36）', () => {
  it('★ 落盘时留指纹侧车；没被动的产物读得回来（指纹对得上）', async () => {
    const cwd = await tempDir()
    const { 产物目录 } = await 跑一轮(cwd)
    const 文件s = (await readdir(产物目录)).sort()
    expect(文件s.some((f) => f.endsWith('.txt')), `产物目录里该有溢出件：${文件s.join(',')}`).toBe(true)
    expect(文件s).toContain('big.txt.meta.json')
    const 侧车 = JSON.parse(await readFile(join(产物目录, 'big.txt.meta.json'), 'utf8')) as { sha256: string; bytes: number }
    expect(侧车.sha256).toMatch(/^[0-9a-f]{16}$/)
    expect(侧车.bytes).toBe((await stat(join(产物目录, 'big.txt'))).size)
  })

  it('★ 产物被**改写** ⇒ read_file 明说「工件损坏」+ 指路（不拿脏字节当依据）', async () => {
    const cwd = await tempDir()
    const { 产物目录 } = await 跑一轮(cwd)
    const 产物 = join(产物目录, 'big.txt')
    await writeFile(产物, `${await readFile(产物, 'utf8')}\n被追加的一行\n`, 'utf8')
    const r = await readFileTool.run({ path: 产物 }, new AbortController().signal)
    expect(r.kind).toBe('error')
    const 文案 = String((r as { message?: unknown }).message ?? '')
    expect(文案).toContain('工件损坏')
    expect(文案, '要说清「现在是哪一份、记的是哪一份」').toContain('指纹对不上')
    expect(文案, '要给下一步').toContain('重跑')
  })

  it('★ 产物被**截断** ⇒ 同样报损坏（不是「文件短了就少读几行」）', async () => {
    const cwd = await tempDir()
    const { 产物目录 } = await 跑一轮(cwd)
    const 产物 = join(产物目录, 'big.txt')
    const 原文 = await readFile(产物, 'utf8')
    await writeFile(产物, 原文.slice(0, Math.floor(原文.length / 2)), 'utf8')
    const r = await readFileTool.run({ path: 产物 }, new AbortController().signal)
    expect(r.kind).toBe('error')
    expect(String((r as { message?: unknown }).message)).toContain('工件损坏')
  })

  it('★ **切片读**也验（校验读的是整份文件、不随 offset/limit 跳过）——大产物那条路', async () => {
    const cwd = await tempDir()
    const { 产物目录 } = await 跑一轮(cwd)
    const 产物 = join(产物目录, 'big.txt')
    // 人为撑过 256KB（`MAX_READ_BYTES`）⇒ 只能切片读；再篡改 ⇒ 切片读也必须报损坏
    const 原文 = await readFile(产物, 'utf8')
    await writeFile(产物, `${原文}${'z'.repeat(300_000)}`, 'utf8')
    const r = await readFileTool.run({ path: 产物, offset: 1, limit: 3 }, new AbortController().signal)
    expect(r.kind, '切片读不许绕过校验').toBe('error')
    expect(String((r as { message?: unknown }).message)).toContain('工件损坏')
  })

  it('★ 侧车不在（老产物 / 普通文件）⇒ 照旧读，不报错（这条判据只对**有指纹**的生效）', async () => {
    const cwd = await tempDir()
    const { 产物目录 } = await 跑一轮(cwd)
    const 产物 = join(产物目录, 'big.txt')
    await rm(侧车路径(产物), { force: true })
    const r = await readFileTool.run({ path: 产物 }, new AbortController().signal)
    expect(r.kind).toBe('success')
    // 正控：普通文件本来就没有侧车
    const 普通 = join(cwd, 'plain.txt')
    await writeFile(普通, '普通内容\n', 'utf8')
    expect((await readFileTool.run({ path: 普通 }, new AbortController().signal)).kind).toBe('success')
  })
})
