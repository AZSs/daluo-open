import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import {
  assertRequestRebuildable,
  rebuildMessagesFromLog,
  requestInvariantViolation,
} from '../../src/agent/request-invariant.ts'
import { LlmClient, type ChatMessage } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { eventChecksum } from '../../src/session/storage/jsonl.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'

/**
 * **请求不变式检查**（spec/llm-transport.md 演进3；对齐 dsh `agent-loop/src/invariant.ts`）。
 *
 * 为什么要有这组判据：本仓此前的缓存判据**全都**是「按同一份内存态再算一遍」（`prefix-cache.test.ts`
 * 那 4 条也一样）——它们对「状态本身被就地改过」不敏感（`freezeMessage` 只挡住一部分形状）。
 * 所以这里要的是**另一条独立的证据链**：每次请求拿一份**全新 restore 的日志**重建，再与真发出去的比。
 *
 * 三层判据（先红后绿，**没有恒真的断言**）：
 * ① 纯函数：相等 ⇒ `undefined`；改一条 ⇒ 报出「第 N 条」；少一条 ⇒ 报「条数不一致」；
 * ② **端到端**：mock LLM 真跑一轮（含工具往返 + 动态上下文块已进日志），拿**记录下来的真发出去的消息**
 *    调 `assertRequestRebuildable` 必须通过 —— 这就是「请求可从日志重建」的直接证据；
 * ③ **反例/变异**：把 `sent` 改一处 ⇒ 必须抛；再加一条**端到端非恒真**证据：插件在 `before/request`
 *    改写 messages（内存态分叉，`freeze` 管不到「拷贝一份改」）⇒ 开关打开时 run 抛、关掉时不抛。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-invariant-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/**
 * 记录每次真请求（messages）的 mock LLM；`script` 按请求序号给答复。
 * `onRequest` 在**这一轮请求正要发出去的那一刻**回调（日志此刻的状态 = 这一轮该发的样子）——
 * 不变式检查必须在**当时**比，事后比没用（日志会继续长，后来的事件不是那一轮的输入）。
 */
function recordingLlm(
  script: (n: number) => Record<string, unknown>,
  onRequest?: (messages: ChatMessage[]) => Promise<void>,
): {
  llm: LlmClient
  requests: { messages: ChatMessage[] }[]
} {
  const requests: { messages: ChatMessage[] }[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    requests.push({ messages: body.messages })
    await onRequest?.(body.messages)
    return new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: script(requests.length) }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), requests }
}

/** 一次工具往返的脚本：第 1 次要求调工具，之后给文本。 */
const toolThenText = (n: number): Record<string, unknown> =>
  n === 1
    ? { role: 'assistant', content: '先看一眼', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } }] }
    : { role: 'assistant', content: '看完了' }

const readFileTool = {
  name: 'read_file',
  description: 'r',
  parameters: { type: 'object' },
  readOnly: true,
  async run() { return { kind: 'success' as const, output: 'hi' } },
}

describe('① 纯函数 requestInvariantViolation（相等/改一条/少一条）', () => {
  const 基准: ChatMessage[] = [
    { role: 'user', content: '看下 a.txt' },
    { role: 'assistant', content: '先看一眼', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '"hi"' },
  ]

  it('★ 逐条相同 ⇒ undefined（含 tool_calls 那种嵌套形状，不是只比字符串消息）', () => {
    expect(requestInvariantViolation(基准, structuredClone(基准))).toBeUndefined()
  })

  it('★ 改一条 ⇒ 报出「第 N 条不一致」，且给出两侧内容（N 是入参序列内的 1-based 序号）', () => {
    const 改过 = structuredClone(基准)
    const 第一条 = 改过[0] as { role: 'user'; content: string }
    第一条.content = '看下 b.txt' // 只动第 1 条的一个字
    const v = requestInvariantViolation(基准, 改过)
    expect(v).toBeDefined()
    expect(v).toMatch(/第 1 条消息不一致/)
    expect(v, '两侧内容都要在句子里（否则拿到违规也查不出差在哪）').toContain('看下 b.txt')
    expect(v).toContain('看下 a.txt')
  })

  it('★ 少一条 ⇒ 报「条数不一致」（不静默当成前缀比过）', () => {
    const v = requestInvariantViolation(基准, 基准.slice(0, 2))
    expect(v).toBeDefined()
    expect(v).toMatch(/条数不一致/)
    expect(v).toMatch(/3 条/)
    expect(v).toMatch(/2 条/)
  })

  it('内容相同但**条数更多**的也算违规（多出来那侧要指明）', () => {
    const v = requestInvariantViolation(基准, [...基准, { role: 'user', content: '凭空多出来的一条' }])
    expect(v).toMatch(/条数不一致/)
    expect(v).toContain('日志独立重建的')
    expect(v).toContain('凭空多出来的一条')
  })
})

describe('② 端到端：真发出去的消息必须能从日志独立重建', () => {
  it('★ 工具往返一轮 + 块已进日志 ⇒ 每次真请求都通过 assertRequestRebuildable', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'hi\n', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    /** 每次请求**当场**的比对结果（sent 是真发出去的那一份，rebuilt 是同一刻从日志独立重建的）。 */
    const 现场: { sent: ChatMessage[]; rebuilt: readonly ChatMessage[] }[] = []
    const 违规: string[] = []
    const { llm, requests } = recordingLlm(toolThenText, async (messages) => {
      const sent = messages.slice(1) // 去掉静态 system（它不在 fold 投影里，走 prompt/system 事件）
      try {
        await assertRequestRebuildable({ file: logFile, sent }) // 生产走的就是这条
      } catch (error) {
        违规.push(String(error))
      }
      现场.push({ sent, rebuilt: await rebuildMessagesFromLog(logFile) })
    })
    try {
      await new AgentRunner().run({
        prompt: '读一下 a.txt', sessionId: 's1', logFile, llm, decision,
        env: { cwd: dir },
        invariants: true, // 开关打开：这一轮 run 里每次请求都跑过独立重建
        tools: [readFileTool],
      })
    } finally {
      await decision.fiber.dispose()
    }
    expect(requests.length, '这条判据要两次以上请求才有意义（工具往返）').toBeGreaterThanOrEqual(2)
    expect(现场.length, '每次请求都当场比过（不是只比最后一次）').toBe(requests.length)
    expect(违规, '每次真发出去的消息都必须能从日志独立重建（这是直接证据）').toEqual([])

    // 正向对照①：动态上下文块**真的在**发出去的消息里（否则下面的严格比对量的是空集）
    const 第一次 = requests[0]!.messages
    expect(第一次.some((m) => typeof m.content === 'string' && m.content.includes('[context:')), 'context 块在场').toBe(true)
    // 正向对照②：块**也**在日志（`context/injected`）里 —— 决策 7 之后不必剥它，这条就是那个收益的判据
    const 日志原文 = await readFile(logFile, 'utf8')
    expect(日志原文).toContain('"type":"context/injected"')

    // 最后那一轮（工具往返之后）：逐条相同，且**含** in-log 的工具往返
    const 末轮 = 现场.at(-1)!
    expect(末轮.sent).toEqual(末轮.rebuilt)
    expect(末轮.sent.some((m) => m.role === 'tool'), '工具往返那一轮在场').toBe(true)
    // 反过来也要成立（对称）：把「剥掉块」的那一份当 sent ⇒ **必须报差异**，
    // 因为块本来就在重建结果里 —— 这条钉住「严格比对（不剥块）是决策 7 换来的，不是漏剥」。
    const 剥了块 = 末轮.sent.filter((m) => !(typeof m.content === 'string' && m.content.includes('[context:')))
    expect(requestInvariantViolation(剥了块, 末轮.rebuilt), '剥掉块应当报差异（块在重建结果里）').toBeDefined()
  })
})

describe('③ 接线：比对读的是**日志文件**，不是活跃内存态', () => {
  it('★ 磁盘日志在飞行中被改动 ⇒ 独立重建当场报差异；开关关着则无人察觉', async () => {
    // 为什么要有这条：②/④ 分别钉住「模块读磁盘」与「端到端能重建」，但**接线本身**如果退回
    // 「按同一份活跃内存态再算一遍」，两边都还是绿的（实测：把 request-step 的调用换成
    // `foldToLlmMessages(log.state, …)` 的变异体，本文件 8 条**全绿**）。
    // 触发条件要用「内存态与磁盘分叉」：这里在第 1 轮真发出去之后**等长**改掉磁盘上的 user 消息
    // （内存态不动）。等长 ⇒ dev/ino/size 不变 ⇒ 活跃 EventLog 的 append 身份校验照过，
    // 不会因为「文件被外部替换」而拒（否则这条会因别的原因绿，判据就白写了）。
    const 探 = async (invariants: boolean): Promise<{ 抛了吗: boolean; 消息: string; 请求数: number }> => {
      const dir = await tempDir()
      await writeFile(join(dir, 'a.txt'), 'hi\n', 'utf8')
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      let 已改 = false
      const { llm, requests } = recordingLlm(toolThenText, async () => {
        if (已改) return // 只改一次（第 1 轮之后）
        已改 = true
        const 原文 = await readFile(logFile, 'utf8')
        expect(原文, '自检：要改的那条 user 消息在磁盘上').toContain('读一下 a.txt')
        // 等长替换 + **重算 $sha256**：存储层校验和负责拦“不会重算校验和的篡改”；
        // 这条不变式判据要测的是更下一层——**连校验和都对、但磁盘仍与活跃内存分叉**时能不能发现。
        // （只改内容不改校验和 ⇒ 会先被存储层拦住，测不到本模块；这是 G3-07 落地后的层级反应。）
        const lines = 原文.split('\n')
        const index = lines.findIndex((line) => line.includes('读一下 a.txt'))
        expect(index, '自检：找到目标事件行').toBeGreaterThanOrEqual(0)
        const raw = JSON.parse(lines[index]!) as Record<string, unknown> & { content?: unknown }
        raw['content'] = '读一下 b.txt'
        const { $sha256: _ignored, ...event } = raw
        raw['$sha256'] = eventChecksum(event as never)
        lines[index] = JSON.stringify(raw)
        await writeFile(logFile, lines.join('\n'), 'utf8') // 等长替换
      })
      let 抛了吗 = false
      let 消息 = ''
      try {
        await new AgentRunner().run({
          prompt: '读一下 a.txt', sessionId: 's1', logFile, llm, decision,
          env: { cwd: dir }, tools: [readFileTool], ...(invariants ? { invariants: true } : {}),
        })
      } catch (error) {
        抛了吗 = true
        消息 = String(error)
      } finally {
        await decision.fiber.dispose()
      }
      return { 抛了吗, 消息, 请求数: requests.length }
    }

    const 关 = await 探(false)
    expect(关.抛了吗, '阴性对照：开关关着 ⇒ 磁盘被改动无人察觉（正是要修的那类静默分叉）').toBe(false)
    expect(关.请求数, '两轮（工具往返）').toBeGreaterThanOrEqual(2)

    const 开 = await 探(true)
    expect(开.抛了吗, '开关打开 ⇒ 第 2 轮出发前用磁盘重建，当场发现分叉').toBe(true)
    expect(开.消息).toMatch(/请求不变式违规/)
    expect(开.消息, '报的就是被改掉的那条').toMatch(/第 1 条消息不一致/)
  })
})

describe('④ 反例/变异：这条判据不是恒真', () => {
  it('★ 活跃内存态**不能给自己背书**：就地改 fold 态 ⇒ 旧判据看不见、独立重建报差异', async () => {
    // 这是本机制唯一不可替代的那条性质，也是「6 条旧判据全是按同一份状态再算一遍」的缺口所在。
    // 实证（本机跑过）：`log.state.messages` **没有冻结**（`freezeMessage` 冻的是 `foldToLlmMessages`
    // 的**输出**，不是 fold 态本身）⇒ `state.messages[0].content = …` 就地改是能成功的。
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const log = await EventLog.create(logFile)
    const ev = (o: Record<string, unknown>, seq: number): Promise<void> =>
      log.append({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...o } as never)
    await ev({ type: 'session/created' }, 1)
    await ev({ type: 'message/user', content: '原文' }, 2)

    // 失效形态：**状态先被就地改脏，再按这份脏状态构建请求**（模型看到的就是脏的）
    const 脏 = await EventLog.restore(logFile)
    ;(脏.state.messages[0] as { role: 'user'; content: string }).content = '被就地改过'
    const sent = [...foldToLlmMessages(脏.state)] // 这一刻「真发出去」的那一份

    // 旧判据（按同一份状态再算一遍）：两边都从同一份脏状态算 ⇒ **看不见**（这就是缺口）
    expect(
      requestInvariantViolation(sent, foldToLlmMessages(脏.state)),
      '同一份状态再算一遍看不见就地改（如实钉住缺口，不是替它辩护）',
    ).toBeUndefined()

    // 新判据（从**磁盘**独立重建）：当场报差异
    await expect(assertRequestRebuildable({ file: logFile, sent })).rejects.toThrow(/第 1 条消息不一致/)
    expect(JSON.stringify(await rebuildMessagesFromLog(logFile)), '独立重建给的是磁盘上的原文').toContain('原文')
  })

  it('★ 把 sent 改一处 ⇒ 必须抛（带第 N 条 + 两侧内容的精确 diff）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    // 手写一份最小日志（不靠 run 的时序）：`rebuildMessagesFromLog` 的产物就是这里的 sent 该有的样子
    const log = await EventLog.create(logFile)
    const ev = (o: Record<string, unknown>, seq: number): Promise<void> =>
      log.append({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...o } as never)
    await ev({ type: 'session/created' }, 1)
    await ev({ type: 'message/user', content: '你好' }, 2)
    await ev({ type: 'context/injected', content: '[context:date]\n当前日期：2026-09-21' }, 3)
    const sent = [...(await rebuildMessagesFromLog(logFile))]
    expect(sent.length, '自检：这份日志折出 2 条（与 sent 条数一致时下面才量得到内容差异）').toBe(2)
    // 阳性对照：原样那一份必过（先证明这条判据在正常情况下是绿的，否则下面的红可能只是「一直红」）
    await expect(assertRequestRebuildable({ file: logFile, sent })).resolves.toBeUndefined()

    const 改过 = structuredClone(sent)
    ;(改过[0] as { role: 'user'; content: string }).content = '你好（我偷偷改了）'
    await expect(assertRequestRebuildable({ file: logFile, sent: 改过 })).rejects.toThrow(/第 1 条消息不一致/)

    const 少一条 = sent.slice(0, -1)
    await expect(assertRequestRebuildable({ file: logFile, sent: 少一条 })).rejects.toThrow(/条数不一致/)
    // 失败形态是**抛**，不是静默/warn：错误信息里要带日志路径（否则不知道查哪份日志）
    await expect(assertRequestRebuildable({ file: logFile, sent: 改过 })).rejects.toThrow(logFile)
  })

  it('★ 端到端非恒真：插件在 before/request 改写 messages ⇒ 开=抛、关=静默放行', async () => {
    // 这是「活跃内存态给自己背书」的真实形态：插件拷贝一份改掉（`freezeMessage` 管不到拷贝），
    // 内存态与日志分叉。旧判据（按同一份状态再算一遍）**看不见**它；独立重建看得见。
    const 跑 = async (invariants: boolean): Promise<{ 抛了吗: boolean; 请求数: number }> => {
      const dir = await tempDir()
      const decision = new Context()
      // 往第 1 条 user 消息尾部塞一句日志里没有的话（拷贝后改，不是就地改）
      decision.on('before/request', (req) => ({
        ...req,
        messages: req.messages.map((m, i) => (i === 1 ? { ...m, content: `${String(m.content)}（插件偷偷加的）` } : m)),
      }))
      const { llm, requests } = recordingLlm(() => ({ role: 'assistant', content: '好' }))
      let 抛了吗 = false
      try {
        await new AgentRunner().run({
          prompt: '你好', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
          env: { cwd: dir }, tools: [], ...(invariants ? { invariants: true } : {}),
        })
      } catch (error) {
        抛了吗 = true
        expect(String(error), '抛的是不变式违规，不是别的错').toMatch(/请求不变式违规/)
        expect(String(error), '要指明差在第几条').toMatch(/第 1 条消息不一致/)
      } finally {
        await decision.fiber.dispose()
      }
      return { 抛了吗, 请求数: requests.length }
    }

    expect(await 跑(false), '阴性对照：开关关着时这一轮照跑（分叉静默通过——正是要修的那类）')
      .toEqual({ 抛了吗: false, 请求数: 1 })
    expect(await 跑(true), '开关打开 ⇒ 出门前就被拦住（连 LLM 都没调到）')
      .toEqual({ 抛了吗: true, 请求数: 0 })
  })
})
