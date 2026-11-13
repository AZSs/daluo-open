/**
 * 演示：60 轮对话 → 触发压缩 → 第一个问题还在不在 → 能不能检索回来。
 * 临时脚本（.scratch 未跟踪），不参与构建、不进测试套件。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { foldSession } from '../../packages/core/src/session/fold.ts'
import { foldToLlmMessages } from '../../packages/core/src/agent/to-llm.ts'
import { compactSession } from '../../packages/core/src/session/compaction.ts'
import { renderHits, searchSessions } from '../../packages/core/src/session/search.ts'

const 暗号 = '紫电青霜'
const dir = await mkdtemp(join(tmpdir(), 'daluo-demo-'))
const logFile = join(dir, 'demo-session.jsonl')

try {
  const log = await EventLog.create(logFile)
  const sessionId = 'demo'
  let seq = 1
  const 追加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId, seq: seq++, ts: '2026-11-03T00:00:00.000Z', ...e } as never)
  }

  await 追加({ type: 'session/created' })

  const 轮数 = 60
  for (let i = 1; i <= 轮数; i += 1) {
    const 提问 = i === 1
      ? `第一个问题：请记住暗号是【${暗号}】，后面我会考你。`
      : `第 ${i} 轮问题：我们继续聊聊第 ${i} 件事。`
    await 追加({ type: 'message/user', content: 提问 })
    await 追加({
      type: 'message/assistant',
      content: [{ type: 'text', text: `第 ${i} 轮回答：收到，这是关于第 ${i} 件事的回应。` }],
    })
  }

  const 压缩前投影 = foldToLlmMessages(foldSession(log.snapshot()))
  const 压缩前文本 = JSON.stringify(压缩前投影)
  console.log(`\n[1] 压缩前`)
  console.log(`    投影消息条数：${压缩前投影.length}`)
  console.log(`    投影里还有第一个问题的原话：${压缩前文本.includes(暗号)}`)
  console.log(`    第一条消息内容：${压缩前投影[0]?.content}`)

  const verdict = await compactSession(log, { keepMessages: 10, force: true })
  const 压缩事件 = log.snapshot().find((e) => e.type === 'compaction/summary')
  console.log(`\n[2] 压缩`)
  console.log(`    verdict：${JSON.stringify(verdict)}`)
  if (压缩事件?.type === 'compaction/summary') {
    console.log(`    keepMessages：${压缩事件.keepMessages}`)
    console.log(`    摘要正文（前 120 字）：${压缩事件.summary.slice(0, 120)}……`)
  }

  const 压缩后投影 = foldToLlmMessages(foldSession(log.snapshot()))
  const 压缩后文本 = JSON.stringify(压缩后投影)
  console.log(`\n[3] 压缩后（模型实际看到的内容）`)
  console.log(`    投影消息条数：${压缩后投影.length}`)
  console.log(`    投影里还有第一个问题的原话：${压缩后文本.includes(暗号)}`)
  console.log(`    第一条消息内容：${压缩后投影[0]?.content}`)

  const 检索 = await searchSessions({ dir, query: 暗号 })
  console.log(`\n[4] 用 session_search 检索「${暗号}」`)
  console.log(renderHits(检索.hits))
  console.log(`    filesScanned=${检索.filesScanned} totalFound=${检索.totalFound}`)
} finally {
  await rm(dir, { recursive: true, force: true })
}
