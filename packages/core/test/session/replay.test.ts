import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { emptySession, foldEvent, foldSession } from '../../src/session/fold.ts'
import { repairLedgerPathOf } from '../../src/session/storage/jsonl.ts'
import { replayFile, renderSession } from '../../src/session/replay.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'
import type { Tool } from '../../src/agent/tool.ts'
import type { FoldedSession } from '../../src/session/fold.ts'

/**
 * 会话重放验证面（`spec/session-replay.md`，`G3-39`）。
 *
 * 要钉死的性质：
 * 1. **端到端**：一次真 run 写下的每一条，重放都读得回来、逐字相同；盘上重放出的态与
 *    运行时那些对象折出的态**同态**（真数据覆盖，不是两条手写事件）。
 * 2. **只读**：重放不许改被重放的那份日志（torn tail 只报不修）—— 与 `EventLog.restore` 的分野。
 * 3. **确定性**：同一份日志重放两次逐字相同（`renderSession`）。
 * 4. **重放 ≡ 磁盘**：本仓写出的日志，重放再序列化后与磁盘正文逐字一致。
 *
 * 判据钉在**真数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真事件日志（不手写事件、不绕过 dispatch）。
 */

const dirs: string[] = []
const decisions: Context[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-replay-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(decisions.splice(0).map((d) => d.fiber.dispose()))
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const created = (seq: number): SessionEvent => ({
  sessionId: 's1', seq, ts: '2026-10-10T00:00:00.000Z', type: 'session/created',
})
const userMsg = (seq: number, content: string): SessionEvent => ({
  sessionId: 's1', seq, ts: `2026-10-10T00:00:0${seq}.000Z`, type: 'message/user', content,
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/** 假工具：核验只看日志里的工具名 + 结果，不需要真执行。 */
function fakeTool(name: string, output: string): Tool {
  return {
    name,
    description: 'test stub',
    parameters: { type: 'object', properties: {} },
    readOnly: false,
    run: async () => ({ kind: 'success', output }),
  }
}

/** 按调用次数返回预置响应（超出后重复最后一条）。 */
function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
      usage: { prompt_tokens: 11, completion_tokens: 3 },
    }), { status: 200 })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

/** 跑一次**真多轮**会话（工具调用 → 结果 → 文本收尾），返回本次进程新写入的事件（= 运行时对象）。 */
async function realRun(logFile: string): Promise<SessionEvent[]> {
  const decision = new Context()
  decisions.push(decision)
  const written: SessionEvent[] = []
  await new AgentRunner().run({
    prompt: '看看 a.ts',
    sessionId: 's1',
    logFile,
    llm: llmWith([
      { toolCalls: [call('c1', 'read_file', { path: 'a.ts' })] },
      { content: 'a.ts 里是 const a = 1' },
    ]),
    decision,
    tools: [fakeTool('read_file', 'const a = 1')],
    onEvent: (e) => written.push(e),
  })
  return written
}

/** 折运行时对象（不经磁盘）——与「盘上重放」是**两条路**。 */
function foldRuntime(written: readonly SessionEvent[]): FoldedSession {
  return written.reduce(foldEvent, emptySession())
}

describe('端到端：一次真 run 只靠磁盘日志就能完整重建', () => {
  it('★ 重放读出的事件与运行时写入流逐条相同，且盘上折出的态与运行时对象折出的态同态', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const written = await realRun(logFile)
    expect(written.length, '真 run 应当写下若干事件').toBeGreaterThan(3)

    const { events, state } = await replayFile(logFile)

    // ① 流 ≡ 日志：本进程写下的每一条都读得回来，一条不多一条不少（fresh 文件 ⇒ 全等）。
    expect(events).toEqual(written)
    // ② 两条路同态：盘上（JSON 往返 + zod 解析后）折出的态 == 运行时对象折出的态。
    //    这一条才是真值所在——它抓的是「磁盘往返改变了什么」（字段丢失/类型强转/可选字段被剥）。
    expect(state).toEqual(foldRuntime(written))
    // ③ 与既有入口口径一致（restore 也是全量重放）。
    expect(state).toEqual((await EventLog.restore(logFile)).state)
  }, 30_000)

  it('端到端：会话续写（同一文件跑第二轮）后重放仍与运行时同态', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    await realRun(logFile)
    const second = await realRun(logFile)
    expect(second[0]?.seq, '第二轮应当接着上一轮的 seq').toBeGreaterThan(1)

    const { state } = await replayFile(logFile)
    const restored = await EventLog.restore(logFile)
    expect(state).toEqual(restored.state)
    expect(state.messages.length).toBeGreaterThanOrEqual(4)
  }, 30_000)
})

describe('只读纪律：重放不改被重放的那份日志', () => {
  it('★ 正常文件：重放前后字节完全相同，且不产生任何旁路文件', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    await log.append(created(1))
    await log.append(userMsg(2, '问'))

    const before = await readFile(logFile, 'utf8')
    const { events } = await replayFile(logFile)
    // 非空锚：否则「空实现什么都不读 ⇒ 当然什么都没写」会把这条变成**真空真命题**。
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(await readFile(logFile, 'utf8')).toBe(before)
    await expect(stat(repairLedgerPathOf(logFile))).rejects.toThrow()
  })

  it('★ torn tail：只报不修（文件字节不变、无修复账）——restore 会修，是正例对照', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    await log.append(created(1))
    await log.append(userMsg(2, '问'))
    // 末行物理写一半（进程被强杀/断电的形态）
    await appendFile(logFile, '{"sessionId":"s1","seq":3,"ts":"2026-10-10T00:00:0')
    const torn = await readFile(logFile, 'utf8')

    // ① 只报：返回值里带出截断信息
    const { events, truncated } = await replayFile(logFile)
    expect(truncated?.line).toBe(4) // 1-based、含版本头行（头行 1 / created 2 / user 3 / 残行 4）
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    // ② 不修：文件一个字节没动、没有账
    expect(await readFile(logFile, 'utf8')).toBe(torn)
    await expect(stat(repairLedgerPathOf(logFile))).rejects.toThrow()

    // ③ 正例对照：同样这份文件，restore 这条**会写**——证明上面的「没动」不是判据永远为真。
    await EventLog.restore(logFile, { onTruncated: () => undefined })
    expect((await readFile(logFile, 'utf8')).length).toBeLessThan(torn.length)
    expect((await stat(repairLedgerPathOf(logFile))).size).toBeGreaterThan(0)
  })
})

describe('确定性：同一份日志重放两次逐字相同', () => {
  it('★ renderSession 输出逐字相同；state 深比较相等', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    await realRun(logFile)

    const a = await replayFile(logFile)
    const b = await replayFile(logFile)
    expect(a.events.length, '非空锚：免得「两次都是空」在空实现下假过').toBeGreaterThan(3)
    expect(renderSession(a.events)).toBe(renderSession(b.events))
    expect(a.state).toEqual(b.state)
  }, 30_000)

  it('renderSession 只依赖入参（同一批事件两次调用逐字相同，且输出非空、以换行收尾）', () => {
    const events = [created(1), userMsg(2, '问\n多行\n文本')]
    const out = renderSession(events)
    // 先钉住「输出确实有东西」——否则空实现下「两次都是空串」会假过。
    expect(out.trim()).not.toBe('')
    expect(out.endsWith('\n')).toBe(true)
    expect(out).toBe(renderSession([...events]))
  })
})

describe('规范形态：写回再读是稳定态', () => {
  it('★ 真 run 产出的日志：重放 → 规范转写 → 写回新日志 → 再重放，事件与态逐条相同', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    await realRun(logFile)

    const first = await replayFile(logFile)
    expect(first.events.length, '非空锚').toBeGreaterThan(3)
    const canonical = await writeCanonical(dir, renderSession(first.events))
    const second = await replayFile(canonical)
    expect(second.events).toEqual(first.events)
    expect(second.state).toEqual(first.state)
  }, 30_000)

  it('★ 边界：手写（异序键 / 无 $sha256）的日志被**规范化**——规范形态 ≠ 原字节，但自身稳定', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 'hand.jsonl')
    const hand =
      '{"$daluoFormat":1}\n' +
      '{"type":"session/created","ts":"2026-10-10T00:00:00.000Z","seq":1,"sessionId":"s1"}\n' +
      '{"content":"hi","type":"message/user","ts":"2026-10-10T00:00:01.000Z","seq":2,"sessionId":"s1"}\n'
    await writeFile(logFile, hand, 'utf8')

    const { events } = await replayFile(logFile)
    expect(events, '非空锚：边界判据必须建立在「确实读到了东西」上').toHaveLength(2)
    const body = hand.split('\n').filter((l) => l.trim() !== '').slice(1).join('\n')
    // 规范形态 ≠ 原字节（原字节无 $sha256、键序也不同）：别把 renderSession 当「字节恒等」用。
    expect(renderSession(events).trimEnd()).not.toBe(body)
    const again = (await replayFile(await writeCanonical(dir, renderSession(events)))).events
    expect(again).toEqual(events)
  })
})

/** 把文本写成一份日志文件并返回路径（供「规范形态回读」用）。 */
async function writeCanonical(dir: string, text: string): Promise<string> {
  const file = join(dir, `canon-${Math.random().toString(36).slice(2)}.jsonl`)
  await writeFile(file, `{"$daluoFormat":1}\n${text}`, 'utf8')
  return file
}

describe('坏日志 fail loud（不静默给一个"差不多"的态）', () => {
  it('中间行损坏 → throw', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    await log.append(created(1))
    await log.append(userMsg(2, '问'))
    await log.append(userMsg(3, '再问'))
    const lines = (await readFile(logFile, 'utf8')).split('\n')
    lines[2] = '{ 坏行' // 中间行（不是末行）
    await writeFile(logFile, lines.join('\n'), 'utf8')
    await expect(replayFile(logFile)).rejects.toThrow(/corrupt session log/)
  })

  it('末行 JSON 合法但 schema 非法 → throw（那是脏数据，不是崩溃残行）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    await log.append(created(1))
    await appendFile(logFile, '{"sessionId":"s1","seq":2,"ts":"2026-10-10T00:00:01.000Z","type":"mystery/unknown"}\n')
    await expect(replayFile(logFile)).rejects.toThrow()
  })

  it('超版本头 → throw（提示需升级，别去"修"一份健康日志）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    await writeFile(logFile, '{"$daluoFormat":999}\n', 'utf8')
    await expect(replayFile(logFile)).rejects.toThrow(/需升级/)
  })
})

describe('如实报告：未知但标了 ignorable 的事件', () => {
  it('★ 跳过时回调拿到 {type, line, seq}（不静默丢）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    await log.append(created(1))
    await appendFile(
      logFile,
      '{"sessionId":"s1","seq":2,"ts":"2026-10-10T00:00:01.000Z","type":"future/thing","ignorable":true}\n',
    )
    const seen: { type: string; line: number; seq?: number }[] = []
    const { events } = await replayFile(logFile, { onIgnored: (info) => seen.push(info) })
    expect(seen).toEqual([{ file: logFile, line: 3, type: 'future/thing', seq: 2 }])
    expect(events.map((e) => e.seq)).toEqual([1])
  })

  /**
   * ★ 返回值里**默认**带上「跳过了几条」（`G1-04` 自审 L5）：只读诊断入口（`daluo usage` / `ls`）
   * 此前一个回调都没传 ⇒ 「日志比代码新」在任何读侧都看不见，归因整条消失而看起来只是「没断过」。
   */
  it('★ 不传回调 ⇒ 返回值 `ignored` 里仍有那一条（读侧不必记得传回调）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    await log.append(created(1))
    await appendFile(
      logFile,
      '{"sessionId":"s1","seq":2,"ts":"2026-10-10T00:00:01.000Z","type":"future/thing","ignorable":true}\n',
    )
    const { events, ignored } = await replayFile(logFile)
    expect(events.map((e) => e.seq)).toEqual([1])
    expect(ignored).toEqual([{ file: logFile, line: 3, type: 'future/thing', seq: 2 }])
    // 正控：干净日志 ⇒ 空（不是恒真判据）
    const cleanFile = join(dir, 'clean.jsonl')
    await (await EventLog.create(cleanFile)).append(created(1))
    expect((await replayFile(cleanFile)).ignored).toEqual([])
  })
})
