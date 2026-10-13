import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { headSummaryText } from '../../src/session/branch-summary.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LifecycleUserError, summarizeUpToSession } from '../../src/session/lifecycle.ts'

/**
 * **「摘要到此」**（`TODO.md` 的 `G3-15` 最后一格；上游 claude code / gemini 的 rewind 菜单里
 * 「Summarize up to here」）。
 *
 * 五种粒度里，本仓此前已有四格：只代码（`rewind to <hash>`）、只对话 / 从此摘要
 * （`session fork --at <seq> [--summarize]`）、代码 + 对话（`G3-14` 的 `session revert`）。
 * **缺的是「把前面那段摘成摘要、后面那段原样保留，然后接着走」** —— 长会话里最常用的那格：
 * 背景还在（摘要里），近处原文不动。
 *
 * **落法**（不新造事件类型）：产物是**新会话**（源不动，同 fork 的纪律）——
 * `session/created` + `compaction/summary`（`keepMessages: 0`：此刻还没有消息 ⇒ 投影 = 只有摘要）
 * + **逐条复制源 `[toSeq+1..]`**。于是新会话的 fold 恰好是 `[前文摘要] + 之后的原文`。
 * 前缀里被折叠掉的 tool-call 一并进 `shadowedToolCallIds`（与既有压缩同一套投影纪律）。
 */

const ISO = '2026-10-13T00:00:00.000Z'
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sumup-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 源会话：user/assistant（含一个工具回合）/ user / assistant + 一段 tail 里的工具回合。 */
async function seedSource(dir: string): Promise<string> {
  const file = join(dir, 's-src.jsonl')
  const log = await EventLog.create(file)
  const push = (e: Record<string, unknown>): Promise<void> => log.append(e as never)
  await push({ sessionId: 's-src', seq: 1, ts: ISO, type: 'session/created' })
  await push({ sessionId: 's-src', seq: 2, ts: ISO, type: 'message/user', content: '把 a.txt 改成 v2' })
  await push({ sessionId: 's-src', seq: 3, ts: ISO, type: 'message/assistant', content: [{ type: 'text', text: '先读一下' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.txt' } }] })
  await push({ sessionId: 's-src', seq: 4, ts: ISO, type: 'tool/result', toolCallId: 'c1', output: 'v1' })
  await push({ sessionId: 's-src', seq: 5, ts: ISO, type: 'message/assistant', content: [{ type: 'text', text: '改好了' }] })
  await push({ sessionId: 's-src', seq: 6, ts: ISO, type: 'message/user', content: '再跑一下测试' })
  await push({ sessionId: 's-src', seq: 7, ts: ISO, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c2', toolName: 'bash', input: { command: 'npm test' } }] })
  await push({ sessionId: 's-src', seq: 8, ts: ISO, type: 'tool/result', toolCallId: 'c2', output: 'ok' })
  await push({ sessionId: 's-src', seq: 9, ts: ISO, type: 'message/assistant', content: [{ type: 'text', text: '测试过了' }] })
  return file
}

describe('摘要到此（G3-15 最后一格）', () => {
  it('★ 新会话 = [前文摘要] + 源 [toSeq+1..] 的原文（seq 从 1 连续、源逐字节未变）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const 源字节 = await readFile(source, 'utf8')
    const newFile = join(dir, 's-sum.jsonl')

    const r = await summarizeUpToSession({ sourceFile: source, upToSeq: 5, newFile })
    expect(r.summaryChars).toBeGreaterThan(0)
    expect(r.keptMessages).toBeGreaterThan(0)

    const 新 = await EventLog.restore(newFile)
    expect(新.snapshot().map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6])
    const heads = 新.snapshot()
    expect(heads[1]!.type).toBe('compaction/summary')
    // ★ 投影：摘要在前、之后的原文原样在后
    const msgs = 新.state.messages
    expect(JSON.stringify(msgs[0]!.content)).toContain('[前文摘要]')
    expect(msgs.map((m) => JSON.stringify(m.content)).join('\n')).toContain('再跑一下测试')
    expect(msgs.map((m) => JSON.stringify(m.content)).join('\n')).toContain('测试过了')
    // 前缀的**原始事件**不进新会话（它们已经被摘要替代）——按事件断言，避免与「摘要文本里提到过」混淆
    const 新事件 = JSON.stringify(新.snapshot().filter((e) => e.type !== 'compaction/summary'))
    expect(新事件).not.toContain('"把 a.txt 改成 v2"') // 前缀那条 user 原文不再是事件
    expect(新事件).not.toContain('"c1"') // 前缀那个 tool-call 也不再是事件
    expect(await readFile(source, 'utf8')).toBe(源字节) // ★ 源不动
  })

  it('★ 摘要文本 = **前缀**的确定性渲染（含用户/助手/工具名；不含 tail 内容）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const events = (await EventLog.restore(source)).snapshot()

    const text = headSummaryText(events, 5)
    expect(text).toContain('用户：把 a.txt 改成 v2')
    expect(text).toContain('助手：改好了')
    expect(text).toContain('调用工具：read_file')
    expect(text).not.toContain('再跑一下测试') // tail 不属于这段
    expect(headSummaryText(events, 5)).toBe(text) // 纯函数（同输入同输出）
  })

  it('★ tail 的工具调用与结果**配对保留**（不是孤儿；也不被上次的 shadowed 连带清掉）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const newFile = join(dir, 's-sum.jsonl')
    await summarizeUpToSession({ sourceFile: source, upToSeq: 5, newFile })

    const 新 = await EventLog.restore(newFile)
    expect(新.state.toolCalls.get('c2')?.output).toBe('ok') // tail 那一对留着
    expect(新.state.toolCalls.has('c1')).toBe(false) // 前缀那个被摘要替代
    const compaction = 新.snapshot()[1]!
    expect(compaction.type === 'compaction/summary' && compaction.shadowedToolCallIds).toEqual(['c1'])
    // 「导入/摘要之后真能用」：折出的请求里工具调用有配对结果
    const msgs = foldToLlmMessages(新.state) as unknown as { role: string }[]
    expect(msgs.some((m) => m.role === 'tool')).toBe(true)
  })

  it('★ 出处如实记在事件上（摘的是哪份源的哪一段）——审计要的', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const newFile = join(dir, 's-sum.jsonl')
    await summarizeUpToSession({ sourceFile: source, upToSeq: 5, newFile })

    const compaction = (await EventLog.restore(newFile)).snapshot()[1]!
    expect(compaction.type === 'compaction/summary' && compaction.summarizedSource).toEqual({
      sessionId: 's-src', file: 's-src.jsonl', upToSeq: 5,
    })
  })

  it('★ toSeq 不在回合边界 / 越界 ⇒ 拒（列出锚点），且**没造出新会话文件**', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const newFile = join(dir, 's-sum.jsonl')

    const err = await summarizeUpToSession({ sourceFile: source, upToSeq: 7, newFile })
      .then(() => undefined, (e: unknown) => e as Error) // seq 7 是「工具正在跑」
    expect(err).toBeInstanceOf(LifecycleUserError)
    expect(err?.message).toContain('锚点')
    await expect(readFile(newFile, 'utf8')).rejects.toThrow()

    const 越界 = await summarizeUpToSession({ sourceFile: source, upToSeq: 99, newFile })
      .then(() => undefined, (e: unknown) => e as Error)
    expect(越界).toBeInstanceOf(LifecycleUserError)
    expect(越界?.message).toContain('越界')
  })

  it('★ 前缀里没有可摘要的对话（--to 太靠前）⇒ 拒（不硬安一条空摘要）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const err = await summarizeUpToSession({ sourceFile: source, upToSeq: 1, newFile: join(dir, 'x.jsonl') })
      .then(() => undefined, (e: unknown) => e as Error)
    expect(err).toBeInstanceOf(LifecycleUserError)
    expect(err?.message).toContain('可摘要')
  })
})
