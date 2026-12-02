import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldSession } from '../../src/session/fold.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { EventLog } from '../../src/session/event-log.ts'
import {
  buildCompactionAttachments, compactSession, REINJECT_MAX_FILES, REINJECT_MAX_PER_FILE_CHARS,
  recentTouchedPaths, ruleSummary, 保留条数,
} from '../../src/session/compaction.ts'
import { SUMMARY_INSTRUCTION, summaryRequestMessages } from '../../src/session/compact-prompt.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/** Compaction（spec/compaction.md）：compaction/summary 事件 fold 语义 + LLM 上下文裁剪。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cp-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一轮消息：user + assistant(tool-call) + tool/result。 */
function round(sessionId: string, seq: number, text: string): SessionEvent[] {
  return [
    { sessionId, seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `问题${text}` },
    {
      sessionId, seq: seq + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: `c_${seq}`, toolName: 'bash', input: { command: text } }],
    },
    { sessionId, seq: seq + 2, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: `c_${seq}`, output: `out_${text}` },
  ]
}

describe('G1-53 保留窗口的 token 预算（叠加在条数之上）', () => {
  /** 逐条代价（这里直接给数字：判据只关心「按代价走」的逻辑）。 */
  const 代价 = (n: number, each: number): number[] => Array.from({ length: n }, () => each)

  it('★ 条数与预算**取小**：预算够 ⇒ 按条数；预算不够 ⇒ 提前停', () => {
    expect(保留条数(代价(10, 100), 10, 100_000), '预算很宽 ⇒ 条数说了算').toBe(10)
    expect(保留条数(代价(10, 100), 10, 250), '250 token ⇒ 只装得下 2 条').toBe(2)
    expect(保留条数(代价(10, 100), 10), '不给预算 ⇒ 纯条数口径（今天的行为）').toBe(10)
  })
  it('★ 至少保留最新一条（除非显式 keepMessages=0）：投影里不能没有「当前这一步」', () => {
    expect(保留条数(代价(5, 10_000), 5, 1_000), '最新一条自己就超预算 ⇒ 还是留它').toBe(1)
    expect(保留条数(代价(5, 10_000), 0, 1_000), '显式全折叠 ⇒ 0').toBe(0)
    expect(保留条数([], 5, 1_000), '空历史 ⇒ 0').toBe(0)
  })

  it('★ E2E：大 tool result 在**最近一轮** ⇒ token 预算把保留窗口压到 1 条', async () => {
    const logFile = await tempLogFile()
    const log = await EventLog.create(logFile)
    const sessionId = 's1'
    let seq = 1
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId, seq: seq++, ts: '2026-09-07T00:00:00.000Z', ...e } as never)
    }
    await 追加({ type: 'session/created' })
    // 先来很多小轮（这些会被摘要折掉）
    for (let i = 0; i < 10; i += 1) {
      const 批 = round(sessionId, seq, `小${i}`)
      /**
       * 折叠省下的量必须**明显大于摘要正文 + 边界行**：`V-01` 起边界行还带 `seq a..b` 与
       * 读回参数（多几十字符）。这批小轮原本只比摘要多出几个字符，回收量恰好卡在 0 附近——
       * 文案一长就会被 reclaim 闸以「回收 ≤ 0」拒掉，这条用例就从「测 keepTokens」变成「测闸」。
       * 给工具输出加长是让**被测语义**（保留窗口按 token 预算收缩）有稳定余量。
       */
      const 结果 = 批[2]
      if (结果 !== undefined && 结果.type === 'tool/result') (结果 as { output: string }).output += 'z'.repeat(200)
      for (const e of 批) { seq += 1; await log.append(e) }
    }
    // **最近一轮**是一条 8_000 字符的 tool result（≈2k token）：8_000 **低于** `PRUNE_MIN_CHARS`(8192)
    // ⇒ 分级回收（P0-4 第一阶段保护当前这一步；P1-e 第二阶段也只收 >8192 的）不碰它，
    // 这里走的确实是 keepTokens 的保留窗口逻辑。
    await 追加({ type: 'message/user', content: '跑个大命令' })
    await 追加({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c_big', toolName: 'bash', input: { command: 'big' } }] })
    await 追加({ type: 'tool/result', toolCallId: 'c_big', output: 'y'.repeat(8_000) })
    const 投影前 = foldToLlmMessages(foldSession(log.snapshot()))

    const verdict = await compactSession(log, { keepMessages: 40, keepTokens: 1_500, force: true })
    expect(verdict.committed, '压缩真的提交了').toBe(true)
    const ev = log.snapshot().find((e) => e.type === 'compaction/summary')
    expect(ev, '这是摘要路径（不是裁剪）').toBeDefined()
    if (ev?.type !== 'compaction/summary') throw new Error('unreachable')
    expect(ev.keepMessages, 'token 预算把保留条数压到条数上限以下（巨大结果顶满窗口 ⇒ 只剩 1 条）').toBeLessThan(40)
    expect(ev.shadowedToolCallIds, '最近一轮的 c_big 不该被遮蔽（它在保留窗口里）').not.toContain('c_big')
    const 投影 = foldToLlmMessages(foldSession(log.snapshot()))
    expect(JSON.stringify(投影), '投影仍保留那条巨结果（它在当前这一步）').toContain('yyyyyyyyyyyyyyyyyyyy')
    // 更早的轮次被折成摘要（摘要正文里会带它们的 user 文本，所以用「折叠坐标」而不是「文本消失」来判）
    expect(JSON.stringify(投影)).toContain('本次折叠了')
    expect(JSON.stringify(投影).length, '投影确实变小了').toBeLessThan(JSON.stringify(投影前).length)
  })
})

describe('compaction fold 语义', () => {
  it('fold 遇 compaction/summary → messages 折叠为 [摘要]+保留 N，shadowed toolCalls 清空', () => {
    const sessionId = 's1'
    const events: SessionEvent[] = [{ sessionId, seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' }]
    // 2 轮完整历史（seq 2-7）
    let seq = 2
    for (const r of [round(sessionId, seq, 'A'), round(sessionId, seq + 3, 'B')]) {
      events.push(...r)
      seq += 6
    }
    // 若干纯文本消息（seq 8-9）被摘要
    events.push(
      { sessionId, seq: 8, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '中间问题' },
      { sessionId, seq: 9, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: '中间回答' }] },
    )
    // 最后一条要保留的消息（seq 10）
    events.push(
      { sessionId, seq: 10, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '最近问题' },
    )
    // compaction/summary（seq 11）：折叠到只保留最近 1 条（'最近问题'），遮蔽两轮 tool 结果
    events.push({
      sessionId, seq: 11, ts: '2026-09-07T00:00:00.000Z', type: 'compaction/summary',
      summary: '之前解决了 A 和 B', keepMessages: 1, shadowedToolCallIds: ['c_2', 'c_8'],
    })

    const state = foldSession(events)
    // messages = [摘要] + 保留最近 1 条（'最近问题'）
    expect(state.messages.map((m) => m.role)).toEqual(['assistant', 'user'])
    // 摘要消息含 [前文摘要] 文本（fold 投影产物）
    const all = JSON.stringify(state.messages)
    expect(all).toContain('前文摘要')
    expect(all).toContain('最近问题')
    // 遮蔽的 toolCalls 清空
    expect(state.toolCalls.has('c_2')).toBe(false)
    expect(state.toolCalls.has('c_8')).toBe(false)
  })

  it('compaction 后 foldToLlmMessages 只喂摘要 + 保留轮（LLM 上下文裁剪）', () => {
    const sessionId = 's1'
    const events: SessionEvent[] = [{ sessionId, seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' }]
    let seq = 2
    for (const r of [round(sessionId, seq, 'A'), round(sessionId, seq + 3, 'B')]) {
      events.push(...r)
      seq += 6
    }
    events.push(
      { sessionId, seq: 10, ts: '2026-09-07T00:00:00.000Z', type: 'compaction/summary', summary: '解决A和B', keepMessages: 0, shadowedToolCallIds: ['c_2', 'c_8'] },
    )
    const state = foldSession(events)

    const llmMessages = foldToLlmMessages(state)
    // 只含摘要消息（assistant）+ 可能无 tool（keepMessages 0 → 只摘要）
    expect(llmMessages.length).toBeGreaterThan(0)
    // 不含被遮蔽的 tool result content
    const all = JSON.stringify(llmMessages)
    expect(all).not.toContain('out_A')
    expect(all).not.toContain('out_B')
  })
})

describe('compactSession 触发原语', () => {
  it('真 EventLog append 会话 → compact → 折叠为 [摘要]+保留窗口，遮蔽 toolCalls 清空', async () => {
    const logFile = await tempLogFile()
    const log = await EventLog.create(logFile)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    // 先种够长的历史（G1-32 reclaim 闸：小历史折叠了不省 ⇒ 会被闸拦下）
    let seq = 2
    for (let i = 0; i < 12; i += 1) {
      for (const content of [`第${i}轮：${'b'.repeat(800)}`, `答${i}：${'c'.repeat(800)}`]) {
        await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content })
        seq += 1
      }
    }
    await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '帮我写排序' })
    seq += 1
    await log.append({
      sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'sort' } }],
    })
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: 'c1', output: 'done' })
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '最近的追问' })

    await compactSession(log, { keepMessages: 1 })

    const restored = await EventLog.restore(logFile)
    const msgs = restored.snapshot().map((e) => e.type)
    expect(msgs).toContain('compaction/summary') // 事件已 append
    // 折叠后 messages = [摘要] + 保留最近 1 条
    expect(restored.state.messages.map((m) => m.role)).toEqual(['assistant', 'user'])
    // c1 tool result 被遮蔽（keepMessages 1 只留最后 user，c1 在遮蔽范围）
    expect(restored.state.toolCalls.has('c1')).toBe(false)
  })

  it('ruleSummary 确定性生成摘要', () => {
    const summary = ruleSummary([
      { role: 'user', content: '帮我写排序' },
      { role: 'assistant', content: [{ type: 'text', text: '已实现冒泡' }] },
    ])
    expect(summary).toContain('user: 帮我写排序')
    expect(summary).toContain('assistant: 已实现冒泡')
  })
})

describe('摘要请求从日志装配（`/compact` 那条路，刀17e）', () => {
  /** 种一份「跑过一轮」的日志：`prompt/system`（只在变化时记）+ 一问一答。 */
  async function seed(系统: readonly string[]): Promise<EventLog> {
    const log = await EventLog.create(await tempLogFile())
    let seq = 1
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: 's1', ts: '2026-09-07T00:00:00.000Z', seq, ...e } as SessionEvent)
      seq += 1
    }
    await 追加({ type: 'session/created' })
    for (const content of 系统) await 追加({ type: 'prompt/system', content, tools: [], toolsFingerprint: 'f' })
    await 追加({ type: 'message/user', content: '第一句' })
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: '答完了' }] })
    return log
  }

  it('★ 用**最近一条** `prompt/system` 的正文当 system（不是按同样输入再算一份）+ 全部历史 + 尾部指令', async () => {
    const log = await seed(['旧系统提示', '新系统提示'])
    const messages = summaryRequestMessages(log)
    expect(messages[0], 'system 取的是尾部那条——它才是「这一轮真发出去的那份」').toEqual({ role: 'system', content: '新系统提示' })
    expect(messages[messages.length - 1], '尾部追加的是摘要指令本体').toEqual({ role: 'user', content: SUMMARY_INSTRUCTION })
    const 中段 = messages.slice(1, -1)
    expect(中段.map((m) => m.role), '中间就是 fold 投影（含工具往返，摘要要看到全貌）').toEqual(['user', 'assistant'])
    expect(JSON.stringify(中段)).toContain('第一句')
  })

  it('★ 日志里没有 `prompt/system`（外部导入的会话）⇒ **不编一份出来**，只是不带 system', async () => {
    const log = await seed([])
    const messages = summaryRequestMessages(log)
    expect(messages.some((m) => m.role === 'system'), '没记过就是没有——编一份「看起来像」的 system 是第二真相').toBe(false)
    expect(messages[messages.length - 1]?.role).toBe('user')
  })
})

// ---------------------------------------------------------------------------
// 压缩后重注（P0-2：「谁重新注入 / 谁不重新注入」的显式清单）。
// 压缩会 `toolCalls.delete(shadowed)` + `messages` 替换 ⇒ 模型**丢掉它刚读过的文件正文**。
// 上游锚点：claudecode `compact.ts` 全量路径重建附件（最近读文件 ≤5 个 / 总 50k token / 每文件 5k）。
// 本仓取舍（数值、范围、记账）见 `compaction.ts` 本节头注释与 `spec/compaction.md` 演进节。
// ---------------------------------------------------------------------------

describe('压缩后重注文件附件（P0-2）', () => {
  /** 造一轮：user + assistant(文件类工具 tool-call) + tool/result。 */
  function fileRound(seq: number, path: string, toolName = 'read_file'): SessionEvent[] {
    return [
      { sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `看 ${path}` },
      {
        sessionId: 's1', seq: seq + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: `cf_${seq}`, toolName, input: { path } }],
      },
      { sessionId: 's1', seq: seq + 2, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: `cf_${seq}`, output: `见 ${path}` },
    ]
  }

  async function makeLog(rounds: SessionEvent[][]): Promise<{ log: EventLog; file: string }> {
    const file = await tempLogFile()
    const log = await EventLog.create(file)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    let seq = 2
    // **先种一段真够长的历史**（G1-32 reclaim 闸）：候选必须证明「回收 > 重建热前缀的成本」，
    // 而重注的正文本身会加进摘要里——小历史折叠了不省，会被闸拦下（旧夹具是「压缩无条件发生」，已废）。
    const bulk: SessionEvent[] = []
    for (let i = 0; i < 12; i += 1) {
      bulk.push({ sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `第${i}轮：${'b'.repeat(800)}` })
      bulk.push({
        sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
        content: [{ type: 'text', text: `答${i}：${'c'.repeat(800)}` }],
      })
    }
    for (const r of rounds.length > 0 ? [bulk, ...rounds] : rounds) {
      for (const e of r) {
        await log.append({ ...e, seq } as SessionEvent)
        seq += 1
      }
    }
    return { log, file }
  }

  async function tempDirWith(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  it('★ 压缩后模型仍能看到刚读过的文件正文与路径（此前遮蔽即永久丢）', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const target = join(dir, 'cfg.txt')
    await writeFile(target, 'SECRET-CONFIG-CONTENT', 'utf8')
    const { log, file } = await makeLog([fileRound(2, target)])

    await compactSession(log, { keepMessages: 1, cwd: dir })

    const restored = await EventLog.restore(file)
    const text = JSON.stringify(restored.state.messages)
    expect(text).toContain('SECRET-CONFIG-CONTENT') // ★ 正文回来
    expect(text).toContain(JSON.stringify(target).slice(1, -1)) // 路径也在（JSON 里反斜杠双写；POSIX 恒等）
    // 仍在**摘要那个消息**里（不新增 source、不改 messages 形态）
    expect(restored.state.messages[0]?.role).toBe('assistant')
  })

  it('单文件超限 → 截断并**明说只重注了前 N 字符**（不假装是全文）', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const big = join(dir, 'big.txt')
    await writeFile(big, 'A'.repeat(REINJECT_MAX_PER_FILE_CHARS + 500), 'utf8')
    const { log, file } = await makeLog([fileRound(2, big)])

    await compactSession(log, { keepMessages: 1, cwd: dir })

    const restored = await EventLog.restore(file)
    const text = JSON.stringify(restored.state.messages)
    expect(text).toContain(`只重注前 ${REINJECT_MAX_PER_FILE_CHARS} 字符`)
    expect(text.length).toBeLessThan(REINJECT_MAX_PER_FILE_CHARS + 2_000)
  })

  it('最多重注 N 个文件、同一文件读两次只重注一次（新→旧去重）', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const paths: string[] = []
    for (let i = 0; i < REINJECT_MAX_FILES + 1; i++) {
      const p = join(dir, `f${i}.txt`)
      await writeFile(p, `正文-${i}`, 'utf8')
      paths.push(p)
    }
    // 第一轮重复读第一个文件（验证去重），随后依次读其余
    const rounds = [fileRound(2, paths[0]!), fileRound(5, paths[0]!), ...paths.slice(1).map((p, i) => fileRound(8 + i * 3, p))]
    const { log } = await makeLog(rounds)

    const got = recentTouchedPaths(log)
    expect(got).toHaveLength(REINJECT_MAX_FILES) // 去重后仍受 N 上限
    expect(new Set(got).size).toBe(got.length) // 无重复
    // 新 → 旧：最后读的排最前
    expect(got[0]).toBe(paths[paths.length - 1])
  })

  it('读失败 → **如实记账**（skipped）且压缩仍成功（不成为新故障点）', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const missing = join(dir, 'never-existed.txt')
    const { log, file } = await makeLog([fileRound(2, missing)])

    // 返回值现在是 reclaim 闸的裁决（G1-32）：这里断言「真提交了」，同时**不 throw**（压缩不成为新故障点）
    await expect(compactSession(log, { keepMessages: 1, cwd: dir })).resolves.toMatchObject({ committed: true })

    const restored = await EventLog.restore(file)
    const text = JSON.stringify(restored.state.messages)
    expect(text).toContain('未重注')
    expect(text).toContain('never-existed.txt')
    expect(text).toContain('ENOENT')
  })

  it('总量超限 → 后续文件进 skipped 且如实列出（不静默丢）', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const paths: string[] = []
    for (let i = 0; i < 8; i++) {
      const p = join(dir, `w${i}.txt`)
      await writeFile(p, 'B'.repeat(REINJECT_MAX_PER_FILE_CHARS), 'utf8') // 每个都顶到单文件上限
      paths.push(p)
    }
    const { attachments, skipped } = await buildCompactionAttachments(paths, dir)
    // 每文件 8k、总额 40k ⇒ 最多 5 个进去，其余如实记账
    expect(attachments.length).toBe(5)
    expect(skipped.length).toBe(3)
    expect(skipped[0]?.reason).toContain('超出重注总额度')
  })

  it('只认文件类工具：bash 的 tool-call 不产生重注（防把命令当路径去读）', async () => {
    const { log, file } = await makeLog([round('s1', 2, 'echo hi')])
    // **前置条件必须显式断言**（G1-32 自审）：闸可能拒绝压缩 ⇒ 这时 `messages` 根本没被折叠，
    // 下面那条**负向断言**（不含重注标记）就成了空洞通过——它测的东西不存在了。
    await expect(compactSession(log, { keepMessages: 1 })).resolves.toMatchObject({ committed: true })
    const restored = await EventLog.restore(file)
    expect(JSON.stringify(restored.state.messages)).not.toContain('压缩时重注')
  })

  it('零迁移：没有 attachments 的旧压缩事件照读；摘要前缀不变（折叠坐标是**投影算出来的**，不靠新字段）', () => {
    const folded = foldSession([
      { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' },
      { sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '早先的问题' },
      { sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: '早先的回答' }] },
      { sessionId: 's1', seq: 4, ts: '2026-09-07T00:00:00.000Z', type: 'compaction/summary', summary: '旧摘要', keepMessages: 0, shadowedToolCallIds: [] },
    ])
    const 文本 = (folded.messages[0]!.content as { type: string; text?: string }[])[0]!.text!
    expect(文本.startsWith('[前文摘要] 旧摘要'), '摘要正文仍逐字在首位').toBe(true)
    // 折叠坐标从投影算（老事件不用改），所以这里会多出那一行——见下一条 describe。
    expect(文本, '两条消息全折叠掉 ⇒ 说清是 2 条').toContain('本次折叠了 2 条消息')
  })
/**
 * issue #51：压缩重注（最近读过的文件正文重新注入摘要）此前既不对账工具结果、也不经过权限判定：
 * 一次**被 policy 拒绝**的 `read_file ~/.ssh/id_rsa`（或工作区外路径）会在下一次压缩时被读进摘要并进上下文
 * ——读权限在压缩路径上被降级成无。
 */
describe('压缩重注的权限边界（issue #51）', () => {
  const 拒绝结果 = (seq: number, path: string): SessionEvent[] => [
    { sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `读 ${path}` },
    {
      sessionId: 's1', seq: seq + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: `cr_${seq}`, toolName: 'read_file', input: { path } }],
    },
    {
      sessionId: 's1', seq: seq + 2, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: `cr_${seq}`,
      output: { error: '权限拒绝：路径在允许的工作目录之外', code: 'policy-denied' },
    },
  ]

  it('★ 被 policy 拒绝的 read_file 不进重注清单（成功结果才收）', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const 私钥 = join(dir, 'ghost-rsa')
    await writeFile(私钥, 'SECRET', 'utf8')
    const { log } = await makeLog([拒绝结果(2, 私钥)])
    expect(recentTouchedPaths(log), '拒绝的结果不算「碰过」').not.toContain(私钥)
  })

  it('★ 读失败（`{error}` 结果）同样不进清单', async () => {
    const dir = await tempDirWith('daluo-rj-')
    const 不存在 = join(dir, 'never.txt')
    const 失败: SessionEvent[] = [
      { sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '读' },
      {
        sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: 'cf_2', toolName: 'read_file', input: { path: 不存在 } }],
      },
      { sessionId: 's1', seq: 4, ts: '2026-09-07T00:00:00.000Z', type: 'tool/result', toolCallId: 'cf_2', output: { error: 'ENOENT' } },
    ]
    const { log } = await makeLog([失败])
    expect(recentTouchedPaths(log)).not.toContain(不存在)
  })

  it('★ 工作区外路径不进 attachments（可及根门），且如实记账', async () => {
    const 工作区 = await tempDirWith('daluo-rj-ws-')
    const 外面 = await tempDirWith('daluo-rj-out-')
    const 外部文件 = join(外面, 'outside.txt')
    await writeFile(外部文件, '外部正文', 'utf8')
    const { log, file } = await makeLog([fileRound(2, 外部文件)])

    await expect(compactSession(log, { keepMessages: 1, cwd: 工作区 })).resolves.toMatchObject({ committed: true })
    const restored = await EventLog.restore(file)
    const text = JSON.stringify(restored.state.messages)
    expect(text, '工作区外正文不许进摘要').not.toContain('外部正文')
    expect(text).toContain('未重注')
  })

  it('对照：工作区内成功读过的文件仍照旧重注（可及根 + 成功结果双条件都满足）', async () => {
    const 工作区 = await tempDirWith('daluo-rj-ws-')
    const 文件 = join(工作区, 'inside.txt')
    await writeFile(文件, '区内正文', 'utf8')
    const { log, file } = await makeLog([fileRound(2, 文件)])

    await expect(compactSession(log, { keepMessages: 1, cwd: 工作区 })).resolves.toMatchObject({ committed: true })
    const restored = await EventLog.restore(file)
    expect(JSON.stringify(restored.state.messages)).toContain('区内正文')
  })
})

})

// ---------------------------------------------------------------------------
// 「尾巴可寻址」（`P1-30`，2026-10-21）：压缩后模型看到的只有 `[前文摘要] <正文>` ——
// 不知道折叠掉多少、原文还在不在、该怎么找回。长会话里这会退化成「凭摘要猜」或
// 「把早期结论当新问题重新探索」。修法只加**一行坐标 + 一条指路**，坐标从投影算（零迁移）。
// ---------------------------------------------------------------------------

describe('压缩边界给模型坐标（P1-30 的「尾巴可寻址」）', () => {
  /** 造 n 条纯文本消息（user/assistant 交替），便于精确数折叠条数。 */
  function 纯文本(n: number): SessionEvent[] {
    const events: SessionEvent[] = []
    for (let i = 0; i < n; i += 1) {
      events.push({
        sessionId: 's1', seq: i + 2, ts: '2026-10-21T00:00:00.000Z',
        type: i % 2 === 0 ? 'message/user' : 'message/assistant',
        ...(i % 2 === 0 ? { content: `问题${i}` } : { content: [{ type: 'text', text: `回答${i}` }] }),
      } as SessionEvent)
    }
    return events
  }

  const 摘要文本 = (事件: SessionEvent[]): string => {
    const 态 = foldSession(事件)
    return (态.messages[0]!.content as { type: string; text?: string }[])[0]!.text!
  }

  it('★ 5 条消息保留 2 条 ⇒ 「本次折叠了 3 条」+ 指路（原文在日志里、检索面含本会话）', () => {
    const t = 摘要文本([
      { sessionId: 's1', seq: 1, ts: '2026-10-21T00:00:00.000Z', type: 'session/created' },
      ...纯文本(5),
      { sessionId: 's1', seq: 7, ts: '2026-10-21T00:00:00.000Z', type: 'compaction/summary', summary: '摘要正文', keepMessages: 2, shadowedToolCallIds: [] },
    ])
    expect(t, '折叠条数要准确（5 − 2）').toContain('本次折叠了 3 条消息')
    expect(t, '说清原文没丢、在哪').toContain('原文仍在本会话日志里')
    expect(t, '给出可执行的找回手段').toContain('session_search')
    expect(t, '**检索面这一句是关键**：不说，模型会以为只能搜别的会话').toContain('包含本会话')
  })

  it('★ keepMessages=0（全折叠）⇒ 条数 = 全部消息数；且老/新事件都算得出（无新字段）', () => {
    const t = 摘要文本([
      { sessionId: 's1', seq: 1, ts: '2026-10-21T00:00:00.000Z', type: 'session/created' },
      ...纯文本(4),
      { sessionId: 's1', seq: 6, ts: '2026-10-21T00:00:00.000Z', type: 'compaction/summary', summary: '摘要正文', keepMessages: 0, shadowedToolCallIds: [] },
    ])
    expect(t).toContain('本次折叠了 4 条消息')
  })

  it('★ 连压两次不累积噪音：旧摘要里的坐标被剥掉，只剩最新那一条', () => {
    // 第一次压缩：4 条消息 → 保留 2（折叠 2 条）
    // 第二次压缩：投影 = [摘要] + 2 条 = 3 条 → 保留 1（折叠 2 条）
    const 第一次 = 摘要文本([
      { sessionId: 's1', seq: 1, ts: '2026-10-21T00:00:00.000Z', type: 'session/created' },
      ...纯文本(4),
      { sessionId: 's1', seq: 6, ts: '2026-10-21T00:00:00.000Z', type: 'compaction/summary', summary: '第一段摘要', keepMessages: 2, shadowedToolCallIds: [] },
    ])
    expect(第一次).toContain('本次折叠了 2 条消息')

    // 第二次：把第一次的投影消息原样喂给 `ruleSummary`（下一次压缩正是这么读的）
    const 第二次 = ruleSummary([
      { role: 'assistant', content: [{ type: 'text', text: `[前文摘要] 第一段摘要${第一次.slice(第一次.indexOf('〔压缩边界〕') - 1)}` }] },
      { role: 'user', content: '之后的追问' },
    ])
    expect(第二次, '旧坐标是路标不是内容 —— 不许被搬进新摘要').not.toContain('〔压缩边界〕')
    expect(第二次, '路标后面那句话也不许被搬（否则每压一次多一句）').not.toContain('本次折叠了')
    expect(第二次, '但摘要正文必须搬过来').toContain('第一段摘要')
    expect(第二次).toContain('之后的追问')
  })
})

// ---------------------------------------------------------------------------
// 规则摘要的**内容口径**（2026-10-21）：真实会话里 6/6 次压缩全部产出噪音
// （`summarySource: 'rule'`，摘要 = `assistant: [前文摘要] assistant: [前文摘要] user: 你好 |
// user: [context:date] 当前日期…`）——一次真对话都没进去。根因是三处叠加，各一条判据。
// ---------------------------------------------------------------------------

describe('ruleSummary 取的是真对话，不是 context 块（P1-31 的「200 字符硬切」那半）', () => {
  it('★ 动态 context 块不进摘要（`source: context`）—— 否则首条块把预算全吃掉', () => {
    const 长块 = `[context:skill]\n${'技能说明'.repeat(200)}`
    const s = ruleSummary([
      { role: 'user', content: 长块, source: 'context' },
      { role: 'user', content: '帮我看下压缩逻辑' },
      { role: 'assistant', content: [{ type: 'text', text: '已看完' }] },
    ])
    expect(s, 'context 块不是用户说的话').not.toContain('[context:')
    expect(s, '真对话必须活下来').toContain('帮我看下压缩逻辑')
    expect(s).toContain('assistant: 已看完')
  })

  it('★ 超上限时首尾各取一半（只取头部会丢掉最近说的话，而那通常最相关）', () => {
    const s = ruleSummary([
      { role: 'user', content: `早先:${'A'.repeat(400)}` },
      { role: 'assistant', content: [{ type: 'text', text: `${'B'.repeat(400)}:最近` }] },
    ])
    expect(s, '上限之外只多两个省略号').toContain('…')
    expect(s.length).toBeLessThanOrEqual(820)
    expect(s, '头部保留').toContain('user: 早先')
    expect(s, '尾部保留').toContain(':最近')
    expect(s, '中间那段才是被省掉的').not.toContain(`${'A'.repeat(300)}${'A'.repeat(50)}B`)
  })

  // -------------------------------------------------------------------------
  // `G-2`：摘要是 800 字，但「拼完再整体截」有两个盲区，各一条判据。
  // -------------------------------------------------------------------------

  it('★ 单条长消息不再腰斩：关键信息落在它的中后段也要活下来（`G-2`）', () => {
    // 复刻 2026-11-03 的演示：一条 929 字的长提问，暗号埋在「铺垫 × 100」之后。
    // 三条约束都是变异逼出来的（前三版都假绿，每次原因不同）：
    //  ① 总量必须 > 800，否则整体截断压根不触发；
    //  ② 后续长度必须 > 399，否则 `slice(-399)` 仍会捞到第一条的尾巴；
    //  ③ **条数必须 ≤ 8**，否则会走「均匀采样」分支 —— 采样本身就会把第一条捞回来，
    //     这条判据就变成在测采样、而不是测单条压条了。
    const 铺垫 = '这是第一轮的铺垫背景，'.repeat(100) // 900 字
    const 后续 = { role: 'assistant', content: [{ type: 'text', text: `${'第二轮的长回答，'.repeat(60)}结束` }] }
    const s = ruleSummary([
      { role: 'user', content: `${铺垫}请记住暗号是【紫电青霜】，后面我会考你。` },
      后续,
    ])
    expect(s, '整体截断只保得住这条消息的前 399 字，而暗号在第 720 字之后').toContain('紫电青霜')
    expect(s.length).toBeLessThanOrEqual(820)
  })

  it('★ 条数很多时中段不能整条消失：改成均匀采样，每条都留名额（`G-2`）', () => {
    // 120 条、每条 89 字 ⇒ 总量远超上限。旧行为只保得住首尾两段，中间几十条完全不可见。
    const msgs = Array.from({ length: 120 }, (_, i) => ({
      role: 'user',
      content: `第${i + 1}条：${'过程说明'.repeat(20)}`,
    }))
    const s = ruleSummary(msgs)
    const 命中 = msgs.map((m, i) => (s.includes(`第${i + 1}条：`) ? i : -1)).filter((i) => i >= 0)
    expect(命中.length, '至少得留下几个代表').toBeGreaterThan(3)
    expect(命中[0], '第一条不能丢').toBe(0)
    expect(命中[命中.length - 1], '最后一条不能丢').toBe(msgs.length - 1)
    // 「头尾各半」的形态是两段连续命中 + 中间一个大空洞；采样后相邻命中的间隔应远小于总条数
    const 最大间隔 = Math.max(...命中.slice(1).map((v, i) => v - (命中[i] as number)))
    expect(最大间隔, '中段整条消失会留下一个巨大的空洞').toBeLessThan(msgs.length / 3)
  })

  it('短会话一字不改：没超上限时两刀都不生效（只在上限之上才动）', () => {
    const 入 = [
      { role: 'user' as const, content: '你好' },
      { role: 'assistant' as const, content: [{ type: 'text', text: '你好，我是 daluo' }] },
    ]
    expect(ruleSummary(入)).toBe('user: 你好 | assistant: 你好，我是 daluo')
  })

  it('★ 上一条摘要不再嵌套：剥掉 `[前文摘要]` 并入，摘要里不该再出现该前缀', () => {
    const s = ruleSummary([
      { role: 'assistant', content: [{ type: 'text', text: '[前文摘要] 早先聊过 A' }] },
      { role: 'user', content: '现在聊 B' },
    ])
    expect(s, '层层嵌套会让摘要退化成前缀递归').not.toContain('[前文摘要]')
    expect(s).toContain('早先聊过 A')
    expect(s).toContain('现在聊 B')
  })

  it('★ 确定性：同输入两次逐字相同（规则摘要不许有随机/时间）', () => {
    const 入 = [
      { role: 'user' as const, content: 'x' },
      { role: 'assistant' as const, content: [{ type: 'text', text: 'y' }] },
    ]
    expect(ruleSummary(入)).toBe(ruleSummary(入))
  })

  it('★ 端到端：真 compactSession 的摘要里有真对话、没有 context 块', async () => {
    const log = await EventLog.create(await tempLogFile())
    let seq = 1
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: 's1', ts: '2026-10-21T00:00:00.000Z', seq, ...e } as SessionEvent)
      seq += 1
    }
    await 追加({ type: 'session/created' })
    await 追加({
      type: 'context/injected',
      content: `[context:date]\n当前日期：2026-10-21\n\n[context:skill]\n${'技能说明'.repeat(300)}`,
    })
    await 追加({ type: 'message/user', content: '用户真正说的话' })
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: '助手的回答' }] })
    const 裁决 = await compactSession(log, { keepMessages: 1, force: true })
    expect(裁决.committed).toBe(true)
    const 事件 = [...log.snapshot()].reverse().find((e) => e.type === 'compaction/summary')
    const 摘要 = (事件 as { summary: string }).summary
    expect(摘要, 'context 块每轮重复，压进摘要等于用噪音换掉历史').not.toContain('[context:')
    expect(摘要).toContain('用户真正说的话')
  })
})
