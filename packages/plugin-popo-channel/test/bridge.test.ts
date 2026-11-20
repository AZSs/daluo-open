import { mkdtempSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  EMPTY_REPLY_TEXT,
  UNSUPPORTED_MESSAGE_REPLY,
  PopoBridge,
  extractInbound,
} from '../src/bridge.ts'
import type { ChatTurnResult } from '../src/daluo-client.ts'
import type { PopoEvent } from '../src/popo-crypto.ts'
import { ChatStateStore, loadState, stateFilePath } from '../src/state.ts'

/**
 * 桥（切片 2 的核心）：POPO 事件 → `/chat` → 回复发回原会话；会话映射落盘。
 *
 * 判据钉五件：① 首条不带 logFile、第二条把它传回（会话续跑）；② 非文本消息如实回执且**不跑回合**；
 * ③ 大罗失败 ⇒ 把原因回给用户；④ 空回复有占位文案；⑤ 映射持久化（重启后还能续跑）。
 */

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

async function 临时目录(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-popo-bridge-'))
  dirs.push(dir)
  return dir
}

const 事件 = (over: { eventType?: string; data?: Record<string, unknown> } = {}): PopoEvent => ({
  eventType: over.eventType ?? 'IM_P2P_TO_ROBOT_MSG',
  eventData: {
    sessionId: 'u1@example.com',
    from: 'u1@example.com',
    msgType: 1,
    notify: '你好',
    ...over.data,
  },
})

interface Harness {
  bridge: PopoBridge
  chats: Array<{ prompt: string; logFile?: string }>
  sent: Array<{ receiver: string; content: string }>
}

function harness(options: {
  reply?: string
  error?: Error
  stateFile?: string
  maxChats?: number
} = {}): Harness {
  const chats: Harness['chats'] = []
  const sent: Harness['sent'] = []
  const stateFile = options.stateFile ?? stateFilePath(mkdtempSync(join(tmpdir(), 'daluo-popo-bridge-state-')))
  const store = new ChatStateStore(stateFile, { version: 1, chats: {} }, { maxChats: options.maxChats ?? 16 })
  const bridge = new PopoBridge({
    chat: async (prompt, logFile) => {
      chats.push({ prompt, ...(logFile === undefined ? {} : { logFile }) })
      if (options.error !== undefined) throw options.error
      const result: ChatTurnResult = { reply: options.reply ?? '好的', logFile: 's-1.jsonl' }
      return result
    },
    sendText: async (input) => {
      sent.push({ receiver: input.receiver, content: input.content })
    },
    state: store,
    now: () => new Date('2026-11-20T04:00:00.000Z'),
  })
  return { bridge, chats, sent }
}

describe('extractInbound', () => {
  it('只认两类事件；缺 sessionId / 空文本回 null；富文本数组拼 text 片段', () => {
    expect(extractInbound(事件())).toMatchObject({ chatId: 'u1@example.com', sessionType: 1, sender: 'u1@example.com', text: '你好' })
    expect(extractInbound(事件({ eventType: 'OTHER_EVENT' }))).toBeNull()
    expect(extractInbound(事件({ data: { sessionId: '' } }))).toBeNull()
    expect(extractInbound(事件({ data: { notify: '', content: '', text: '' } }))).toBeNull()
    const 富文本 = 事件({
      data: { notify: undefined, content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }] },
      eventType: 'IM_CHAT_TO_ROBOT_AT_MSG',
    })
    expect(extractInbound(富文本)).toMatchObject({ text: '第一段第二段', sessionType: 3 })
  })
})

describe('桥：会话续跑与回复', () => {
  it('★ 首条不带 logFile，拿到 logFile 后落状态；第二条把它传回', async () => {
    const dir = await 临时目录()
    const file = stateFilePath(dir)
    const h = harness({ stateFile: file })
    await h.bridge.handleEvent(事件())
    expect(h.chats[0]).toEqual({ prompt: '你好' })
    expect(h.sent).toEqual([{ receiver: 'u1@example.com', content: '好的' }])

    await h.bridge.handleEvent(事件({ data: { notify: '继续' } }))
    expect(h.chats[1]).toEqual({ prompt: '继续', logFile: 's-1.jsonl' })

    // 状态文件可读：重启后映射还在（key = sessionType:chatId）
    const 落盘 = loadState(file).state
    expect(落盘.chats['1:u1@example.com']).toMatchObject({ chatId: 'u1@example.com', logFile: 's-1.jsonl', sessionType: 1 })
    const text = await readFile(file, 'utf8')
    expect(text).toContain('s-1.jsonl')
  })

  it('非文本消息：如实回执，且**不跑回合**（chat 零调用）', async () => {
    const h = harness()
    await h.bridge.handleEvent(事件({ data: { msgType: 3 } }))
    expect(h.chats).toHaveLength(0)
    expect(h.sent).toEqual([{ receiver: 'u1@example.com', content: UNSUPPORTED_MESSAGE_REPLY }])
  })

  it('大罗失败 ⇒ 把原因回给用户；空回复 ⇒ 占位文案', async () => {
    const 失败 = harness({ error: new Error('大罗挂了') })
    await 失败.bridge.handleEvent(事件())
    expect(失败.sent[0]!.content).toContain('⚠️ 处理失败：大罗挂了')

    const 空 = harness({ reply: '   ' })
    await 空.bridge.handleEvent(事件())
    expect(空.sent[0]!.content).toBe(EMPTY_REPLY_TEXT)
  })
})

describe('状态文件', () => {
  it('坏文件：按空表处理、告警、**不覆盖**原文件', async () => {
    const dir = await 临时目录()
    const file = stateFilePath(dir)
    await writeFile(file, '{ 不是 json', 'utf8')
    const loaded = loadState(file)
    expect(loaded.state).toEqual({ version: 1, chats: {} })
    expect(loaded.warnings.join('\n')).toContain('按空表处理')
    expect(await readFile(file, 'utf8')).toBe('{ 不是 json')
  })

  it('淘汰：超过 maxChats 时删最久未用的（lastUsed 升序）', async () => {
    const dir = await 临时目录()
    const file = stateFilePath(dir)
    const store = new ChatStateStore(file, { version: 1, chats: {} }, { maxChats: 2 })
    await store.put('1:a', { chatId: 'a', sessionType: 1, logFile: 's-a.jsonl', lastUsed: '2026-11-20T00:00:00.000Z' })
    await store.put('1:b', { chatId: 'b', sessionType: 1, logFile: 's-b.jsonl', lastUsed: '2026-11-20T01:00:00.000Z' })
    await store.put('1:c', { chatId: 'c', sessionType: 1, logFile: 's-c.jsonl', lastUsed: '2026-11-20T02:00:00.000Z' })
    expect(store.list().map((binding) => binding.chatId)).toEqual(['c', 'b'])
    expect(loadState(file).state.chats['1:a']).toBeUndefined()
  })
})
