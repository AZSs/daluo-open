import { mkdtempSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  EMPTY_REPLY_TEXT,
  UNSUPPORTED_MESSAGE_REPLY,
  PopoBridge,
  extractInbound,
  formatAskPrompt,
  newSessionName,
  parseAsk,
  parseCommand,
  pickAskAnswer,
  type AskAnswerPayload,
  type PendingAsk,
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
  answers: Array<{ session: string; id: string; payload: AskAnswerPayload }>
  interrupted: string[]
  /** 触发一次「回合中途的事件」。 */
  emit: (event: Record<string, unknown>) => void
}

function harness(options: {
  reply?: string
  error?: Error
  stateFile?: string
  maxChats?: number
  /** 返回给 /chat 的 logFile（缺省 s-1.jsonl；测「先起名再跑」时可对齐传入名）。 */
  返回logFile?: string
  /** 关掉事件订阅（测不需要审批的路径）。 */
  watch?: boolean
  /** 自定义 chat 实现（测迟到回复/代际竞态时自己控制落定时机）。 */
  chatImpl?: (prompt: string, logFile?: string) => Promise<ChatTurnResult>
  /** 自定义状态存储（测 remove 落盘窗口）。 */
  state?: ChatStateStore
} = {}): Harness {
  const chats: Harness['chats'] = []
  const sent: Harness['sent'] = []
  const answers: Harness['answers'] = []
  const interrupted: string[] = []
  let emit = (_event: Record<string, unknown>): void => undefined
  const stateFile = options.stateFile ?? stateFilePath(mkdtempSync(join(tmpdir(), 'daluo-popo-bridge-state-')))
  const store = options.state ?? new ChatStateStore(stateFile, { version: 1, chats: {} }, { maxChats: options.maxChats ?? 16 })
  const bridge = new PopoBridge({
    chat: async (prompt, logFile) => {
      chats.push({ prompt, ...(logFile === undefined ? {} : { logFile }) })
      if (options.chatImpl !== undefined) return options.chatImpl(prompt, logFile)
      if (options.error !== undefined) throw options.error
      // 真服务端把传入的 logFile 原样（basename）返回；这里照此模拟，便于断言「先起名再跑」。
      const result: ChatTurnResult = { reply: options.reply ?? '好的', logFile: options.返回logFile ?? logFile ?? 's-1.jsonl' }
      return result
    },
    sendText: async (input) => {
      sent.push({ receiver: input.receiver, content: input.content })
    },
    state: store,
    interrupt: async (session) => {
      interrupted.push(session)
    },
    answer: async (session, id, payload) => {
      answers.push({ session, id, payload })
    },
    ...(options.watch === false ? {} : { watch: (_session, onEvent) => { emit = onEvent; return () => { emit = () => undefined } } }),
    now: (() => {
      let tick = 0
      return () => new Date(1_732_075_200_000 + tick++ * 1000)
    })(),
  })
  return { bridge, chats, sent, answers, interrupted, emit: (event) => emit(event) }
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
    // 首条：桥**先起名再跑**（这样回合刚开始就能订阅事件流），名字形如 s-popo-<hash>-<ts>.jsonl
    const 名字 = h.chats[0]!.logFile
    expect(名字).toMatch(/^s-popo-[0-9a-f]{8}-\d+\.jsonl$/)
    expect(newSessionName('1:u1@example.com', 0)).toMatch(/^s-popo-[0-9a-f]{8}-0\.jsonl$/)
    expect(h.sent).toEqual([{ receiver: 'u1@example.com', content: '好的' }])

    await h.bridge.handleEvent(事件({ data: { notify: '继续' } }))
    expect(h.chats[1]).toEqual({ prompt: '继续', logFile: 名字 })

    // 状态文件可读：重启后映射还在（key = sessionType:chatId）
    const 落盘 = loadState(file).state
    expect(落盘.chats['1:u1@example.com']).toMatchObject({ chatId: 'u1@example.com', logFile: 名字, sessionType: 1 })
    const text = await readFile(file, 'utf8')
    expect(text).toContain(String(名字))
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

describe('会话指令（只认已知命令）', () => {
  it('parseCommand：只认列表里的四个；绝对路径 / 普通文本不是命令', () => {
    expect(parseCommand('/new')).toBe('/new')
    expect(parseCommand('  /HELP  ')).toBe('/help')
    expect(parseCommand('/status extra')).toBe('/status')
    expect(parseCommand('/Users/zhangzhi/x')).toBeNull()
    expect(parseCommand('你好')).toBeNull()
  })

  it('newSessionName：同一 POPO 会话名稳定、带时间戳；形如 s-popo-<hash>-<ts>.jsonl', () => {
    const a = newSessionName('1:u1@example.com', 1000)
    const b = newSessionName('1:u1@example.com', 2000)
    expect(a).toMatch(/^s-popo-[0-9a-f]{8}-1000\.jsonl$/)
    expect(a.split('-')[1]).toBe(b.split('-')[1])
    expect(a).not.toBe(b)
  })

  it('★ #150 旧回合 pending 时 /new：迟到完成不得恢复旧绑定，下一条开新会话', async () => {
    const dir = await 临时目录()
    const file = stateFilePath(dir)
    let 放行旧回合!: (result: ChatTurnResult) => void
    let 第几轮 = 0
    const h = harness({
      stateFile: file,
      watch: false,
      chatImpl: async (prompt, logFile) => {
        第几轮++
        if (第几轮 === 1) return new Promise<ChatTurnResult>((resolve) => { 放行旧回合 = resolve })
        return { reply: '新回复', logFile: logFile ?? 's-new.jsonl' }
      },
    })
    const 旧回合 = h.bridge.handleEvent(事件())
    await vi.waitFor(() => expect(h.chats).toHaveLength(1))
    const 旧候选 = h.chats[0]!.logFile
    expect(旧候选).toBeDefined()
    await h.bridge.handleEvent(事件({ data: { notify: '/new' } }))
    expect(loadState(file).state.chats['1:u1@example.com']).toBeUndefined()
    放行旧回合({ reply: '旧回复', logFile: 's-old.jsonl' })
    await 旧回合
    expect(loadState(file).state.chats['1:u1@example.com'], '/new 之后旧回合不得把绑定写回来').toBeUndefined()

    await h.bridge.handleEvent(事件({ data: { notify: '新问题' } }))
    expect(h.chats).toHaveLength(2)
    expect(h.chats[1]!.logFile, '下一条消息必须创建新的大罗会话').not.toBe(旧候选)
    expect(loadState(file).state.chats['1:u1@example.com']?.logFile).toBe(h.chats[1]!.logFile)
  })

  it('★ #150 /new 的 remove 尚未落盘时，新消息也不得续用旧绑定', async () => {
    const dir = await 临时目录()
    const file = stateFilePath(dir)
    class 延迟删除Store extends ChatStateStore {
      override async remove(key: string): Promise<void> {
        await new Promise((r) => setTimeout(r, 30))
        return super.remove(key)
      }
    }
    const store = new 延迟删除Store(file, { version: 1, chats: {} })
    await store.put('1:u1@example.com', { chatId: 'u1@example.com', sessionType: 1, logFile: 's-old.jsonl', lastUsed: '2024-11-20T00:00:00.000Z' })
    const h = harness({ stateFile: file, state: store, watch: false })
    const newCmd = h.bridge.handleEvent(事件({ data: { notify: '/new' } }))
    const newMsg = h.bridge.handleEvent(事件({ data: { notify: '新问题' } }))
    await newCmd
    await newMsg
    expect(h.chats).toHaveLength(1)
    expect(h.chats[0]!.logFile, '新消息不能续用 s-old.jsonl').not.toBe('s-old.jsonl')
  })

  it('★ #150 /new 后旧 watcher 的迟到 ask 不得吞掉下一条新问题', async () => {
    const dir = await 临时目录()
    let 放行!: (result: ChatTurnResult) => void
    let 第几轮 = 0
    const h = harness({
      stateFile: stateFilePath(dir),
      chatImpl: async (_prompt, logFile) => {
        第几轮++
        if (第几轮 === 1) return new Promise<ChatTurnResult>((resolve) => { 放行 = resolve })
        return { reply: '新会话回复', logFile: logFile ?? 's-new.jsonl' }
      },
    })
    const 旧回合 = h.bridge.handleEvent(事件())
    await vi.waitFor(() => expect(h.chats).toHaveLength(1))
    await h.bridge.handleEvent(事件({ data: { notify: '/new' } }))
    // /new 之后旧 watcher 迟到推来一条 ask/requested
    h.emit({ type: 'ask/requested', id: 'ask-old', kind: 'permission', question: '旧会话确认？', permissionOptions: [{ optionId: 'allow-once', label: '允许一次' }] })
    const 新问题 = h.bridge.handleEvent(事件({ data: { notify: '这是新问题' } }))
    放行({ reply: '旧回复', logFile: 's-old.jsonl' })
    await 旧回合
    await 新问题
    expect(h.chats, '新问题必须真的跑一轮，不能被旧 ask 当应答吞掉').toHaveLength(2)
    expect(h.chats[1]!.prompt).toBe('这是新问题')
    expect(h.bridge.pendingCount).toBe(0)
  })

  it('/new 清掉映射（下一条消息换新会话）；/help /status 有回执；/stop 走 interrupt', async () => {
    const dir = await 临时目录()
    const h = harness({ stateFile: stateFilePath(dir) })
    await h.bridge.handleEvent(事件())
    const 第一会话 = h.chats[0]!.logFile
    expect(loadState(stateFilePath(dir)).state.chats['1:u1@example.com']?.logFile).toBe(第一会话)

    await h.bridge.handleEvent(事件({ data: { notify: '/help' } }))
    expect(h.sent.at(-1)!.content).toContain('/new')

    await h.bridge.handleEvent(事件({ data: { notify: '/status' } }))
    expect(h.sent.at(-1)!.content).toContain(第一会话)

    await h.bridge.handleEvent(事件({ data: { notify: '/stop' } }))
    expect(h.interrupted).toEqual([第一会话])

    await h.bridge.handleEvent(事件({ data: { notify: '/new' } }))
    expect(h.sent.at(-1)!.content).toContain('已开新会话')
    expect(loadState(stateFilePath(dir)).state.chats['1:u1@example.com']).toBeUndefined()

    await h.bridge.handleEvent(事件({ data: { notify: '新问题' } }))
    expect(h.chats).toHaveLength(2)
    expect(h.chats[1]!.logFile).not.toBe(第一会话)
  })
})

describe('审批/提问转发', () => {
  it('parseAsk：permission 带 label/optionId；question 带 options label；非 ask 事件回 null', () => {
    const permission = parseAsk({
      type: 'ask/requested',
      id: 'ask-1',
      kind: 'permission',
      question: '允许执行 bash？',
      permissionOptions: [
        { optionId: 'allow-once', label: '允许一次' },
        { optionId: 'deny', label: '拒绝' },
      ],
    })
    expect(permission).toMatchObject({ id: 'ask-1', kind: 'permission', options: ['允许一次', '拒绝'], optionIds: ['allow-once', 'deny'] })

    const question = parseAsk({ type: 'ask/requested', id: 'ask-2', kind: 'question', question: '选哪个？', options: [{ label: '甲' }, { label: '乙' }] })
    expect(question).toMatchObject({ kind: 'question', options: ['甲', '乙'] })
    expect(parseAsk({ type: 'message/user' })).toBeNull()
    expect(parseAsk({ type: 'ask/requested', id: '' })).toBeNull()
  })

  it('pickAskAnswer：编号优先；允许/拒绝映射 allow-once/deny；权限确认对自由文本不猜', () => {
    const 权限: PendingAsk = {
      session: 's.jsonl', chatId: 'u1', id: 'ask-1', kind: 'permission', question: '允许？',
      options: ['允许一次', '拒绝'], optionIds: ['allow-once', 'deny'],
    }
    expect(pickAskAnswer(权限, '1')).toEqual({ optionId: 'allow-once' })
    expect(pickAskAnswer(权限, '2')).toEqual({ optionId: 'deny' })
    expect(pickAskAnswer(权限, '允许')).toEqual({ optionId: 'allow-once' })
    expect(pickAskAnswer(权限, '拒绝')).toEqual({ optionId: 'deny' })
    expect(pickAskAnswer(权限, '随便')).toBeUndefined()

    const 提问: PendingAsk = { session: 's.jsonl', chatId: 'u1', id: 'ask-2', kind: 'question', question: '选哪个？', options: ['甲', '乙'], optionIds: [] }
    expect(pickAskAnswer(提问, '2')).toEqual({ answer: '乙', selected: ['乙'] })
    expect(pickAskAnswer(提问, '乙')).toEqual({ answer: '乙', selected: ['乙'] })
    expect(pickAskAnswer(提问, '都不是')).toEqual({ answer: '都不是' })

    expect(formatAskPrompt(权限)).toContain('【需要你确认】')
    expect(formatAskPrompt(权限)).toContain('1) 允许一次')
  })

  it('★ 回合中 ask/requested → 推 POPO；用户回「1」→ /answer(optionId) 且**不排队等回合**；回合结束后发最终回复', async () => {
    const dir = await 临时目录()
    const store = new ChatStateStore(stateFilePath(dir), { version: 1, chats: {} })
    const sent: Array<{ receiver: string; content: string }> = []
    const answers: Array<{ session: string; id: string; payload: AskAnswerPayload }> = []
    let emit: (event: Record<string, unknown>) => void = () => undefined
    let 本会话 = ''
    let resolveChat: ((result: ChatTurnResult) => void) | undefined
    const chatPromise = new Promise<ChatTurnResult>((resolve) => {
      resolveChat = resolve
    })
    const bridge = new PopoBridge({
      chat: async (_prompt, logFile) => {
        本会话 = logFile ?? ''
        return chatPromise
      },
      sendText: async (input) => {
        sent.push({ receiver: input.receiver, content: input.content })
      },
      state: store,
      interrupt: async () => undefined,
      answer: async (session, id, payload) => {
        answers.push({ session, id, payload })
      },
      watch: (_session, onEvent) => {
        emit = onEvent
        return () => {
          emit = () => undefined
        }
      },
    })

    const run = bridge.handleEvent(事件({ data: { notify: '删掉临时文件' } }))
    await vi.waitFor(() => expect(本会话).not.toBe(''))
    emit({
      type: 'ask/requested',
      id: 'ask-1',
      kind: 'permission',
      question: '要执行 bash 吗？',
      permissionOptions: [{ optionId: 'allow-once', label: '允许一次' }, { optionId: 'deny', label: '拒绝' }],
    })
    await vi.waitFor(() => expect(sent.some((item) => item.content.includes('要执行 bash 吗'))).toBe(true))

    // 应答不进串行队列：chatPromise 还没 resolve，这条也得能立刻处理
    await bridge.handleEvent(事件({ data: { notify: '1' } }))
    expect(answers).toEqual([{ session: 本会话, id: 'ask-1', payload: { optionId: 'allow-once' } }])
    expect(sent.at(-1)!.content).toContain('回合继续')

    resolveChat?.({ reply: '搞定', logFile: 本会话 })
    await run
    expect(sent.at(-1)!.content).toBe('搞定')
    expect(bridge.pendingCount).toBe(0)
  })
})
