/**
 * 复现判据（`spec/context-recall-benchmark.md` §4）：60 轮对话 → 压缩 → 原文还能不能检索回来。
 *
 * **刻意不断言「暗号一定不在上下文」**：摘要实现有两类都合法——抽象式（原话折叠掉、靠检索补）
 * 与抽取式（把首轮原句抄进摘要）。2026-11-03 写这份演示时是前者；2026-11-12 复跑已是后者
 * （`〔前文摘要〕` 里就带着那句原话），把「暗号不在」写成断言等于钉死某一种实现。所以契约取
 * 两者共有的那条：**压缩确实让上下文收敛，且原文始终能按关键词从会话日志里捞回**。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { compactSession } from '../../src/session/compaction.ts'
import { renderHits, searchSessions } from '../../src/session/search.ts'
import { FOLDED_NOTE_MARK } from '../../src/session/summary-mark.ts'

const 暗号 = '紫电青霜'
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('复现：60 轮后上下文收敛，原文仍可检索', () => {
  it('压缩把 120 条投影收敛到 11 条，暗号仍能从会话日志里捞回', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-demo-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, 'demo-session.jsonl'))
    const sessionId = 'demo'
    let seq = 1
    const 追加 = async (e: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId, seq: seq++, ts: '2026-11-03T00:00:00.000Z', ...e } as never)
    }

    await 追加({ type: 'session/created' })
    const 轮数 = 60
    for (let i = 1; i <= 轮数; i += 1) {
      // 第一个问题故意写长：关键信息（暗号）落在 800 字摘要窗口之外
      const 提问 = i === 1
        ? `${'这是第一轮的铺垫背景，'.repeat(80)}顺便说一句，请记住暗号是【${暗号}】，后面我会考你。`
        : `第 ${i} 轮问题：我们继续聊聊第 ${i} 件事。`
      await 追加({ type: 'message/user', content: 提问 })
      await 追加({
        type: 'message/assistant',
        content: [{ type: 'text', text: `第 ${i} 轮回答：收到，这是关于第 ${i} 件事的回应。` }],
      })
    }

    // [1] 压缩前：模型看得到第一个问题
    const 压缩前 = foldToLlmMessages(foldSession(log.snapshot()))
    console.log(`\n[1] 压缩前：投影 ${压缩前.length} 条消息；含暗号 = ${JSON.stringify(压缩前).includes(暗号)}`)
    expect(JSON.stringify(压缩前)).toContain(暗号)

    // [2] 触发压缩（保留最近 10 条）
    const verdict = await compactSession(log, { keepMessages: 10, force: true })
    const 事件 = log.snapshot().find((e) => e.type === 'compaction/summary')
    if (事件?.type !== 'compaction/summary') throw new Error('压缩没有提交')
    console.log(`[2] 压缩已提交：keepMessages=${事件.keepMessages}；摘要前 100 字 = ${事件.summary.slice(0, 100)}……`)
    expect(事件.summary.length).toBeGreaterThan(0)
    expect(verdict).toBeDefined()

    // [3] 压缩后：上下文收敛了，但知道自己被折了多少、去哪儿找
    const 压缩后 = foldToLlmMessages(foldSession(log.snapshot()))
    const 首条 = String(压缩后[0]?.content ?? '')
    console.log(`[3] 压缩后：投影 ${压缩后.length} 条（压缩前 ${压缩前.length}）；含暗号 = ${JSON.stringify(压缩后).includes(暗号)}`)
    console.log(`    第一条消息 = ${首条.slice(0, 120)}……`)
    const 标记处 = 首条.indexOf(FOLDED_NOTE_MARK)
    if (标记处 >= 0) console.log(`    边界提示 = ${首条.slice(标记处, 标记处 + 220)}`)
    expect(压缩后.length).toBeLessThan(压缩前.length)   // 上下文真的收敛了
    expect(首条).toContain(FOLDED_NOTE_MARK)            // 但知道自己被折了多少、去哪儿找

    // [4] 检索：原文仍能按关键词捞回来（检索面 = 日志全量，不是模型上下文）
    const 检索 = await searchSessions({ dir, query: 暗号 })
    console.log(`[4] 检索「${暗号}」：\n${renderHits(检索.hits)}`)
    expect(检索.hits.length).toBeGreaterThan(0)
    expect(检索.hits[0]?.snippet).toContain(暗号)
  })
})
