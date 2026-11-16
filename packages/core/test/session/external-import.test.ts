import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { EventLog } from '../../src/session/event-log.ts'
import {
  externalEntriesDigest, importExternalSession, parseExternalSession,
} from '../../src/session/external-import.ts'
import { LifecycleUserError } from '../../src/session/lifecycle.ts'

/**
 * **协议化外部会话导入**（`TODO.md` 的 `G3-06`；上游 `F§2A6#6`：sirius
 * `session/external-import.ts` + `claude-import.ts` + `codex-import.ts` —— **双源扫描 / 去重 / resync / 分源统计**）。
 *
 * **本仓要解决的真问题**：换到 daluo 的人手里有别的 harness 的历史（Claude Code 的
 * `~/.claude/projects/<slug>/<uuid>.jsonl`、Codex 的 `~/.codex/sessions/.../rollout-*.jsonl`），
 * 那些对话**进不了 daluo** ⇒ 只能重讲一遍背景，或者干脆放弃历史。
 *
 * **三条纪律（都进判据）**：
 * ① **保真而不假装完整**：映射得出的对话骨架（user / assistant / tool-call / tool-result）进日志，
 * 映射不了的条目**按类型计数如实报出**（`skipped`）——「导入成功」不代表「都在里面了」；
 * ② **去重 + resync 靠源身份与游标**，不靠猜内容：目标会话里记一条 `session/imported`
 * （文件 + 格式 + 已导入条目数 + **digest**）；再导入时**逐条校验已导入前缀未变**——变了就 fail loud，
 * 既不静默重复导入，也不把「源被改写」当成新内容；
 * ③ **导入进来要真能用**：目标是**合法会话**（`EventLog.restore` 可读、请求可重建、工具调用有配对结果）
 * ——不是「看起来像对话的一段文本」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-import-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const TS = '2026-10-13T00:00:00.000Z'

/** Claude Code 的会话行（**合成夹具**：形状照真样本，内容是我们自己的）。 */
function claudeLines(): string[] {
  return [
    JSON.stringify({ type: 'mode', sessionId: 'c-sess', mode: 'default' }),
    JSON.stringify({
      type: 'user', sessionId: 'c-sess', uuid: 'u1', parentUuid: null, timestamp: TS, messageId: 'm1',
      message: { role: 'user', content: '把 a.txt 改成 v2' }, cwd: '/x', userType: 'external', version: '1.0.0',
    }),
    JSON.stringify({
      type: 'assistant', sessionId: 'c-sess', uuid: 'a1', parentUuid: 'u1', timestamp: TS, messageId: 'm2',
      message: { role: 'assistant', content: [
        { type: 'text', text: '我先读一下' },
        { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/x/a.txt' } },
      ] },
    }),
    JSON.stringify({
      type: 'user', sessionId: 'c-sess', uuid: 'u2', parentUuid: 'a1', timestamp: TS,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'v1' }] },
      toolUseResult: 'v1',
    }),
    JSON.stringify({
      type: 'assistant', sessionId: 'c-sess', uuid: 'a2', parentUuid: 'u2', timestamp: TS,
      message: { role: 'assistant', content: [{ type: 'text', text: '改好了' }] },
    }),
    JSON.stringify({ type: 'file-history-snapshot', sessionId: 'c-sess', snapshot: { a: 1 } }),
  ]
}

/** Codex rollout 的行（**合成夹具**：形状照真样本）。 */
function codexLines(): string[] {
  return [
    JSON.stringify({ timestamp: TS, ordinal: 1, type: 'session_meta', payload: { id: 'x-sess', cwd: '/x' } }),
    JSON.stringify({ timestamp: TS, ordinal: 2, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '把 a.txt 改成 v2' }] } }),
    JSON.stringify({ timestamp: TS, ordinal: 3, type: 'event_msg', payload: { type: 'task_started' } }),
    JSON.stringify({ timestamp: TS, ordinal: 4, type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '想想' }] } }),
    JSON.stringify({ timestamp: TS, ordinal: 5, type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":"cat a.txt"}', call_id: 'call_1' } }),
    JSON.stringify({ timestamp: TS, ordinal: 6, type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: 'v1' } }),
    JSON.stringify({ timestamp: TS, ordinal: 7, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '改好了' }] } }),
  ]
}

async function writeSource(dir: string, name: string, lines: readonly string[]): Promise<string> {
  const file = join(dir, name)
  await writeFile(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

const kindsOf = (skipped: readonly { kind: string; count: number }[]): Record<string, number> =>
  Object.fromEntries(skipped.map((s) => [s.kind, s.count]))

describe('外部会话解析：两种源，映射 + 如实记账（G3-06）', () => {
  it('★ Claude Code：user / assistant（含 tool_use）/ tool_result 都映射，别的**按类型计数**', () => {
    const p = parseExternalSession(claudeLines().join('\n'))
    expect(p.format).toBe('claude')
    expect(p.sourceSessionId).toBe('c-sess')
    expect(p.entries).toEqual([
      { type: 'message/user', content: '把 a.txt 改成 v2' },
      { type: 'message/assistant', content: [
        { type: 'text', text: '我先读一下' },
        { type: 'tool-call', toolCallId: 'toolu_1', toolName: 'Read', input: { file_path: '/x/a.txt' } },
      ] },
      { type: 'tool/result', toolCallId: 'toolu_1', output: 'v1' },
      { type: 'message/assistant', content: [{ type: 'text', text: '改好了' }] },
    ])
    expect(kindsOf(p.skipped)).toEqual({ mode: 1, 'file-history-snapshot': 1 })
  })

  it('★ Codex：function_call / function_call_output 映射；reasoning 与事件类**跳过并计数**', () => {
    const p = parseExternalSession(codexLines().join('\n'))
    expect(p.format).toBe('codex')
    expect(p.sourceSessionId).toBe('x-sess')
    expect(p.entries).toEqual([
      { type: 'message/user', content: '把 a.txt 改成 v2' },
      { type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'call_1', toolName: 'shell', input: { command: 'cat a.txt' } }] },
      { type: 'tool/result', toolCallId: 'call_1', output: 'v1' },
      { type: 'message/assistant', content: [{ type: 'text', text: '改好了' }] },
    ])
    expect(kindsOf(p.skipped)).toEqual({ session_meta: 1, event_msg: 1, reasoning: 1 })
  })

  it('★ 孤儿的 tool_result（源里没有对应调用）⇒ 跳过并计数（写进日志会被拒收）', () => {
    const lines = [
      JSON.stringify({ type: 'assistant', sessionId: 'c', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: '嗯' }] } }),
      JSON.stringify({ type: 'user', sessionId: 'c', uuid: 'u2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'never-seen', content: 'x' }] } }),
    ]
    const p = parseExternalSession(lines.join('\n'))
    expect(p.entries).toEqual([{ type: 'message/assistant', content: [{ type: 'text', text: '嗯' }] }])
    expect(kindsOf(p.skipped)['orphan-tool-result']).toBe(1)
  })

  it('识别不出格式 ⇒ fail loud（不猜）', () => {
    expect(() => parseExternalSession('{"hello":"world"}')).toThrow(/识别不出|无法识别/)
  })
})

describe('导入进目标会话：真能用 + 去重 / resync', () => {
  it('★ 导入后目标是**合法会话**：可 restore、请求可重建、工具调用有配对结果', async () => {
    const dir = await tempDir()
    const source = await writeSource(dir, 'c.jsonl', claudeLines())
    const target = join(dir, 's-import.jsonl')

    const r = await importExternalSession({ sourceFile: source, targetFile: target })
    expect(r.created).toBe(true)
    expect(r.imported).toBe(4)
    expect(r.format).toBe('claude')

    const log = await EventLog.restore(target)
    expect(log.state.sessionId).toBeDefined()
    const msgs = foldToLlmMessages(log.state) as unknown as { role: string; tool_calls?: { id: string }[] }[]
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(log.state.toolCalls.get('toolu_1')?.output).toBe('v1')
    expect(log.state.importedFrom).toEqual({
      file: basename(source), format: 'claude', sessionId: 'c-sess', entries: 4, digest: r.digest,
    })
  })

  it('★ 去重：同一份源再导入一次 ⇒ **新增 0**、目标文件逐字节不变', async () => {
    const dir = await tempDir()
    const source = await writeSource(dir, 'x.jsonl', codexLines())
    const target = join(dir, 's-import.jsonl')
    await importExternalSession({ sourceFile: source, targetFile: target })
    const 之前 = await readFile(target, 'utf8')

    const 第二次 = await importExternalSession({ sourceFile: source, targetFile: target })

    expect(第二次.imported).toBe(0)
    expect(第二次.created).toBe(false)
    expect(await readFile(target, 'utf8')).toBe(之前)
  })

  it('★ resync：源追加了新对话 ⇒ 只追加新增（seq 续、旧的不重复）', async () => {
    const dir = await tempDir()
    const lines = claudeLines()
    const source = await writeSource(dir, 'c.jsonl', lines)
    const target = join(dir, 's-import.jsonl')
    await importExternalSession({ sourceFile: source, targetFile: target })

    await writeSource(dir, 'c.jsonl', [...lines,
      JSON.stringify({ type: 'user', sessionId: 'c-sess', uuid: 'u3', timestamp: TS, message: { role: 'user', content: '再改回去' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'c-sess', uuid: 'a3', timestamp: TS, message: { role: 'assistant', content: [{ type: 'text', text: '改回 v1 了' }] } }),
    ])
    const 第二次 = await importExternalSession({ sourceFile: source, targetFile: target })

    expect(第二次.imported).toBe(2)
    const log = await EventLog.restore(target)
    expect(log.snapshot().filter((e) => e.type === 'message/user')).toHaveLength(2)
    expect(log.state.messages.at(-1)!.content).toEqual([{ type: 'text', text: '改回 v1 了' }])
    expect(log.state.importedFrom?.entries).toBe(6)
  })

  it('★ 源被改写（已导入前缀变了）⇒ fail loud，且**目标未动**', async () => {
    const dir = await tempDir()
    const lines = claudeLines()
    const source = await writeSource(dir, 'c.jsonl', lines)
    const target = join(dir, 's-import.jsonl')
    await importExternalSession({ sourceFile: source, targetFile: target })
    const 之前 = await readFile(target, 'utf8')

    await writeSource(dir, 'c.jsonl', lines.map((l) => l.replace('把 a.txt 改成 v2', '把 b.txt 删掉')))
    const err = await importExternalSession({ sourceFile: source, targetFile: target })
      .then(() => undefined, (e: unknown) => e as Error)

    expect(err).toBeInstanceOf(LifecycleUserError)
    expect(err?.message).toContain('已导入')
    expect(await readFile(target, 'utf8')).toBe(之前)
  })

  it('目标不是导入来的会话 ⇒ fail loud（不往别人的会话里塞历史）', async () => {
    const dir = await tempDir()
    const source = await writeSource(dir, 'c.jsonl', claudeLines())
    const target = join(dir, 's-native.jsonl')
    const log = await EventLog.create(target)
    await log.append({ sessionId: 's-native', seq: 1, ts: TS, type: 'session/created' })

    const err = await importExternalSession({ sourceFile: source, targetFile: target })
      .then(() => undefined, (e: unknown) => e as Error)
    expect(err).toBeInstanceOf(LifecycleUserError)
    expect(err?.message).toContain('不是导入来的')
  })

  it('digest：同内容同值、内容一变就变（游标校验靠它）', () => {
    const a = [{ type: 'message/user' as const, content: 'x' }]
    expect(externalEntriesDigest(a)).toBe(externalEntriesDigest([...a]))
    expect(externalEntriesDigest(a)).not.toBe(externalEntriesDigest([{ type: 'message/user' as const, content: 'y' }]))
  })
})

/**
 * 本仓**表达不了**的调用形状：按原因计数跳过，而不是让整份导入炸掉（issue #17 / #18）。
 *
 * 背景：`toolCallId` / `toolName` 非空、一条调用一条结果，这三条现在都在 schema 与写侧拦着。
 * 外部源不受我们控制（可能有缺 id 的 `tool_use`、重复的结果块），若照着映射，`appendEvents` 会
 * 把**整批**拒掉——一次脏块 = 一整份历史进不来。纪律①（映射不了就记账）在这里的落地就是：
 * 跳过的**逐类计数**，且剩下的部分必须是**能 restore 的合法会话**（纪律③）。
 */
describe('导入：表达不了的调用形状按原因计数跳过（issue #17 / #18）', () => {
  it('★ 缺 id / 缺 name / 同消息重复 id / 重复结果 —— 四类各自记账，导入的会话仍可 restore', async () => {
    const 块 = (toolUseId: unknown, name: unknown) => ({ type: 'tool_use', id: toolUseId, name, input: {} })
    const 结果块 = (id: string, content: string) => ({ type: 'tool_result', tool_use_id: id, content })
    const lines = [
      // 一条正常的调用（对照组），外加三种表达不了的调用形状
      JSON.stringify({
        type: 'assistant', sessionId: 'c', uuid: 'a1', timestamp: TS,
        message: { role: 'assistant', content: [
          块('toolu_1', 'Read'),
          块(undefined, 'Read'),        // 缺 id
          块('toolu_2', ''),            // 缺 name
          块('toolu_1', 'Read'),        // 同一条消息里重复 id
        ] },
      }),
      // 两条结果给同一个调用（第二条是重复）+ 一条给被跳过的调用（孤儿）
      JSON.stringify({
        type: 'user', sessionId: 'c', uuid: 'u1', timestamp: TS,
        message: { role: 'user', content: [结果块('toolu_1', 'v1'), 结果块('toolu_1', 'v2'), 结果块('toolu_2', 'x')] },
      }),
    ]
    const 解析 = parseExternalSession(lines.join('\n'))
    expect(kindsOf(解析.skipped)).toEqual({
      'incomplete-tool-call': 2, // 缺 id + 缺 name
      'duplicate-tool-call': 1, // 同消息重复 id
      'duplicate-tool-result': 1, // 第二条 v2
      'orphan-tool-result': 1, // 给 toolu_2 的那条（它的调用被跳过）
    })
    // 阳性前提：正常那次调用与它的**第一条**结果都映射出来了
    expect(解析.entries).toEqual([
      { type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'toolu_1', toolName: 'Read', input: {} }] },
      { type: 'tool/result', toolCallId: 'toolu_1', output: 'v1' },
    ])

    // 纪律③：写出来的目标是**合法会话**——能 restore，且投影里就是第一条结果
    // （先验这一组：若跳过的去重缺失，这里会直接红在 restore/fold，而不是红在账目对不上）
    const dir = await tempDir()
    const source = await writeSource(dir, 'c.jsonl', lines)
    const target = join(dir, 's-import.jsonl')
    const 导入 = await importExternalSession({ sourceFile: source, targetFile: target })
    const log = await EventLog.restore(target)
    expect(log.snapshot().filter((e) => e.type === 'tool/result')).toHaveLength(1)
    expect(log.state.toolCalls.get('toolu_1')?.output).toBe('v1')
    expect(log.state.importedFrom?.entries).toBe(2)
    expect(kindsOf(导入.skipped), '跳过的事实要随**返回值**如实报出（`session/imported` 只落 entries/digest）')
      .toEqual(kindsOf(解析.skipped))
  })

  it('Codex：缺 name 的 function_call 计数跳过；同调用第二条 output 也计数跳过', async () => {
    const lines = [
      JSON.stringify({ timestamp: TS, ordinal: 1, type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{}', call_id: 'call_1' } }),
      JSON.stringify({ timestamp: TS, ordinal: 2, type: 'response_item', payload: { type: 'function_call', arguments: '{}', call_id: 'call_2' } }),
      JSON.stringify({ timestamp: TS, ordinal: 3, type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: 'v1' } }),
      JSON.stringify({ timestamp: TS, ordinal: 4, type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: 'v2' } }),
    ]
    const p = parseExternalSession(lines.join('\n'))
    expect(kindsOf(p.skipped)).toEqual({
      'incomplete-tool-call': 1,
      // call_2 的调用被跳过 ⇒ 它没有结果块，这里没有孤儿；重复的是 call_1 的第二条 output
      'duplicate-tool-result': 1,
    })
    expect(p.entries).toEqual([
      { type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'call_1', toolName: 'shell', input: {} }] },
      { type: 'tool/result', toolCallId: 'call_1', output: 'v1' },
    ])
  })
})
