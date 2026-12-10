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
import { ChatStateStore, chatKeyOf, loadState, stateFilePath } from '../src/state.ts'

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
  /** 真状态存储（重投幂等判据直接读绑定）。 */
  state: ChatStateStore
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
  /** 第一次 sendText 抛这个错（测投递失败传播/队列不中毒）。 */
  sendErrorOnce?: Error
  /** 按调用序号注入 sendText 失败（0 基；undefined = 正常）。 */
  sendErrors?: Array<Error | undefined>
  /** 注入一次 state.put 失败。 */
  statePutErrorOnce?: Error
  /** 自定义 answer 实现（测 ask/answered 与 pending 替换竞态）。 */
  answerImpl?: (session: string, id: string, payload: AskAnswerPayload) => Promise<void>
  /** 自定义 interrupt 实现（测中断失败提示本身的投递失败）。 */
  interruptImpl?: (session: string) => Promise<void>
  /** 自定义 sendText 实现（index = 第几次调用；测迟到 reject 的结算窗口）。 */
  sendImpl?: (input: { receiver: string; content: string }, index: number) => Promise<void>
} = {}): Harness {
  const chats: Harness['chats'] = []
  const sent: Harness['sent'] = []
  const answers: Harness['answers'] = []
  const interrupted: string[] = []
  let emit = (_event: Record<string, unknown>): void => undefined
  const stateFile = options.stateFile ?? stateFilePath(mkdtempSync(join(tmpdir(), 'daluo-popo-bridge-state-')))
  const store = options.state ?? new ChatStateStore(stateFile, { version: 1, chats: {} }, { maxChats: options.maxChats ?? 16 })
  let putFailures = 0
  const bridgeStore = {
    get: (k: string) => store.get(k),
    list: () => store.list(),
    remove: (k: string) => store.remove(k),
    put: async (k: string, binding: Parameters<ChatStateStore['put']>[1]) => {
      if (putFailures === 0 && options.statePutErrorOnce !== undefined) {
        putFailures += 1
        throw options.statePutErrorOnce
      }
      return store.put(k, binding)
    },
  } as ChatStateStore
  let sendCalls = 0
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
      const index = sendCalls
      sendCalls += 1
      if (options.sendImpl !== undefined) return options.sendImpl(input, index)
      const injected = options.sendErrors?.[index]
      if (injected !== undefined) throw injected
      if (index === 0 && options.sendErrorOnce !== undefined) throw options.sendErrorOnce
    },
    state: bridgeStore,
    interrupt: async (session) => {
      if (options.interruptImpl !== undefined) return options.interruptImpl(session)
      interrupted.push(session)
    },
    answer: async (session, id, payload) => {
      if (options.answerImpl !== undefined) return options.answerImpl(session, id, payload)
      answers.push({ session, id, payload })
    },
    ...(options.watch === false ? {} : { watch: (_session, onEvent) => { emit = onEvent; return () => { emit = () => undefined } } }),
    now: (() => {
      let tick = 0
      return () => new Date(1_732_075_200_000 + tick++ * 1000)
    })(),
  })
  return { bridge, chats, sent, answers, interrupted, emit: (event) => emit(event), state: store }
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
    let sendCalls = 0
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


describe('POPO 回复投递失败（GitHub #128）', () => {
  it('★ sendText 抛错 ⇒ reject；同一 messageId 重投只补回复、不重跑模型', async () => {
    const h = harness({ sendErrorOnce: new Error('platform unavailable') })
    const 原事件 = 事件()
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-chat' })).rejects.toThrow('platform unavailable')
    expect(h.bridge.error).toContain('platform unavailable')
    expect(h.sent, '第一次确实尝试过投递').toHaveLength(1)
    expect(h.chats, '模型只跑了一次').toHaveLength(1)

    // 平台重投同一条消息：只补发回复，不能再跑一轮（工具/文件副作用不能重放）。
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-chat' })).resolves.toBeUndefined()
    expect(h.chats, '重投不能重跑 chat').toHaveLength(1)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1]!.content).toBe('好的')

    // 新的 messageId 仍是新消息：队尾 catch 只用于保活，不毒化后续。
    await expect(h.bridge.handleEvent(事件({ data: { notify: '再试一次' } }), { messageId: 'm-next' })).resolves.toBeUndefined()
    expect(h.sent).toHaveLength(3)
    expect(h.chats.map((c) => c.prompt)).toEqual(['你好', '再试一次'])
  })
})


describe('POPO 投递失败的其余路径（GitHub #128 复审）', () => {
  it('★ ask 提示发送失败 ⇒ 回合 reject，不能把 lastError 清空后当成功', async () => {
    let 放行!: () => void
    const h = harness({
      sendErrorOnce: new Error('ask send down'),
      chatImpl: async () => {
        await new Promise<void>((resolve) => { 放行 = resolve })
        return { reply: '最终回复', logFile: 's-1.jsonl' }
      },
    })
    const 原事件 = 事件()
    const 回合 = h.bridge.handleEvent(原事件, { messageId: 'm-ask' })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: '选哪个？', options: [{ label: 'X' }] })
    while (!h.bridge.error.includes('ask send down')) await new Promise((r) => setTimeout(r, 5))
    放行()
    await expect(回合, 'ask 提示没送达 ⇒ 本次处理必须失败').rejects.toThrow('ask send down')
    expect(h.bridge.error).toContain('ask send down')
    expect(h.bridge.pendingCount, '发送失败的 ask 不可回答，pending 必须撤销').toBe(0)

    // 重投同一条消息：补发 ask 提示 + 最终回复，模型不重跑。
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-ask' })).resolves.toBeUndefined()
    expect(h.chats).toHaveLength(1)
    expect(h.sent.map((x) => x.content).some((c) => c.includes('选哪个'))).toBe(true)
    expect(h.sent.at(-1)!.content).toBe('最终回复')
  })

  it('★ answer 回执失败后重投只补回执：ask/answered 抢跑也不清 pending', async () => {
    let 放行!: () => void
    const h = harness({
      sendErrors: [undefined, new Error('ack down'), undefined],
      chatImpl: async () => {
        await new Promise<void>((resolve) => { 放行 = resolve })
        return { reply: '最终回复', logFile: 's-1.jsonl' }
      },
    })
    const 回合 = h.bridge.handleEvent(事件())
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: '选哪个？', options: [{ label: 'X' }] })
    while (h.bridge.pendingCount !== 1) await new Promise((r) => setTimeout(r, 5))

    const 应答事件 = 事件({ data: { notify: '1' } })
    const 应答 = h.bridge.handleEvent(应答事件, { messageId: 'm-answer' })
    // 真实时序：POST /answer 内服务端先 append ask/answered，watcher 可能在本回执之前到。
    h.emit({ type: 'ask/answered', id: 'a1' })
    await expect(应答, '回执投递失败必须上抛').rejects.toThrow('ack down')
    expect(h.answers, '业务应答已经成功').toHaveLength(1)
    expect(h.bridge.pendingCount, '回执没送达时 pending 不能被 ask/answered 抢跑清掉').toBe(1)

    await expect(h.bridge.handleEvent(应答事件, { messageId: 'm-answer' }), '重投只补回执').resolves.toBeUndefined()
    expect(h.answers, '重投不能再次 POST /answer').toHaveLength(1)
    expect(h.bridge.pendingCount).toBe(0)
    放行()
    await 回合
  })

  it('★ /new 回执失败后同 messageId 重投不重复清绑定；新命令仍执行', async () => {
    const h = harness({ sendErrors: [undefined, new Error('new ack down'), undefined, undefined, undefined] })
    const key = chatKeyOf(1, 'u1@example.com')
    await h.bridge.handleEvent(事件(), { messageId: 'm-first' })
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/new' } }), { messageId: 'm-new-1' })).rejects.toThrow('new ack down')
    expect(h.state.get(key), '/new 的副作用已经完成').toBeUndefined()

    await h.bridge.handleEvent(事件({ data: { notify: '新问题' } }), { messageId: 'm-next' })
    const 新绑定 = h.state.get(key)?.logFile
    expect(新绑定).toBeDefined()
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/new' } }), { messageId: 'm-new-1' }), '重投只补回执').resolves.toBeUndefined()
    expect(h.state.get(key)?.logFile, '重投的 /new 不能把新绑定再清一次').toBe(新绑定)

    // 不同 messageId 的 /new 是用户新命令，必须真的执行。
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/new' } }), { messageId: 'm-new-2' })).resolves.toBeUndefined()
    expect(h.state.get(key), '新 /new 命令必须真的清绑定').toBeUndefined()
  })

  it('★ /stop 回执失败后同 messageId 重投不重复中断；新命令仍执行', async () => {
    const h = harness({ sendErrors: [undefined, new Error('stop ack down'), undefined, undefined] })
    await h.bridge.handleEvent(事件(), { messageId: 'm-first' })
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/stop' } }), { messageId: 'm-stop-1' })).rejects.toThrow('stop ack down')
    expect(h.interrupted).toHaveLength(1)
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/stop' } }), { messageId: 'm-stop-1' }), '重投只补回执').resolves.toBeUndefined()
    expect(h.interrupted, '重投不能再次 interrupt').toHaveLength(1)
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/stop' } }), { messageId: 'm-stop-2' })).resolves.toBeUndefined()
    expect(h.interrupted, '不同 messageId 的 /stop 必须真的中断').toHaveLength(2)
  })

  it('★ /stop 成功回执发送失败 ⇒ handleEvent reject，而不是“没中断成功”', async () => {
    const h = harness({ sendErrors: [undefined, new Error('stop ack down')] })
    await h.bridge.handleEvent(事件())
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/stop' } }))).rejects.toThrow('stop ack down')
    expect(h.interrupted).toHaveLength(1)
  })
})


describe('POPO 投递竞态补洞（GitHub #128 再审）', () => {
  it('★ answer 成功回执期间出现新 ask B：不能误删 B 的 pending', async () => {
    let started!: () => void
    const 已开始 = new Promise<void>((resolve) => { started = resolve })
    let 放行!: () => void
    const h = harness({
      answerImpl: async () => {
        started()
        await new Promise<void>((resolve) => { 放行 = resolve })
      },
      chatImpl: async () => {
        await new Promise<void>(() => {})
        return { reply: '', logFile: 's-1.jsonl' }
      },
    })
    const 回合 = h.bridge.handleEvent(事件(), { messageId: 'm-round' })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: 'A?', options: [{ label: 'X' }] })
    while (h.bridge.pendingCount !== 1) await new Promise((r) => setTimeout(r, 5))
    const 应答 = h.bridge.handleEvent(事件({ data: { notify: '1' } }), { messageId: 'm-a' })
    await 已开始
    h.emit({ type: 'ask/requested', id: 'b1', kind: 'question', question: 'B?', options: [{ label: 'Y' }] })
    await new Promise((r) => setTimeout(r, 5))
    放行()
    await 应答
    expect(h.sent.some((x) => x.content.includes('B?')), 'B 的提示已发出').toBe(true)
    expect(h.bridge.pendingCount, 'A 的回执不能把 B 的 pending 删掉').toBe(1)
    void 回合.catch(() => undefined)
  })

  it('★ answer 409 期间出现新 ask B：也只能删 A，不能删 B', async () => {
    let started!: () => void
    const 已开始 = new Promise<void>((resolve) => { started = resolve })
    let 放行!: () => void
    const h = harness({
      answerImpl: async () => {
        started()
        await new Promise<void>((resolve) => { 放行 = resolve })
        throw new Error('already answered')
      },
      chatImpl: async () => {
        await new Promise<void>(() => {})
        return { reply: '', logFile: 's-1.jsonl' }
      },
    })
    const 回合 = h.bridge.handleEvent(事件(), { messageId: 'm-round2' })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: 'A?', options: [{ label: 'X' }] })
    while (h.bridge.pendingCount !== 1) await new Promise((r) => setTimeout(r, 5))
    const 应答 = h.bridge.handleEvent(事件({ data: { notify: '1' } }), { messageId: 'm-a2' })
    await 已开始
    h.emit({ type: 'ask/requested', id: 'b1', kind: 'question', question: 'B?', options: [{ label: 'Y' }] })
    await new Promise((r) => setTimeout(r, 5))
    放行()
    await 应答
    expect(h.bridge.pendingCount, 'A 的 409 失败也不能删 B 的 pending').toBe(1)
    void 回合.catch(() => undefined)
  })

  it('★ chat 成功但 state.put 失败且失败提示发送失败：重投只补提示，不重跑模型', async () => {
    const h = harness({ statePutErrorOnce: new Error('state disk down'), sendErrors: [new Error('notice down')] })
    const 原事件 = 事件()
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-state' })).rejects.toThrow('notice down')
    expect(h.chats, '第一次 chat 真跑过').toHaveLength(1)
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-state' })).resolves.toBeUndefined()
    expect(h.chats, '重投不能重跑 chat（副作用会重放）').toHaveLength(1)
    expect(h.sent).toHaveLength(2)
    expect(h.sent.at(-1)!.content).toContain('处理失败：state disk down')
  })
})


describe('POPO 失败提示本身也发不出（GitHub #128 再审二）', () => {
  it('★ answer 409 + 失败提示发送失败：重投只补提示，不跑 chat', async () => {
    let started!: () => void
    const 已开始 = new Promise<void>((resolve) => { started = resolve })
    let 放行!: () => void
    const h = harness({
      answerImpl: async () => {
        started()
        await new Promise<void>((resolve) => { 放行 = resolve })
        throw new Error('already answered')
      },
      sendErrors: [undefined, new Error('answer notice down'), undefined],
      chatImpl: async () => {
        await new Promise<void>(() => {})
        return { reply: '', logFile: 's-1.jsonl' }
      },
    })
    void h.bridge.handleEvent(事件(), { messageId: 'm-round3' })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: 'A?', options: [{ label: 'X' }] })
    while (h.bridge.pendingCount !== 1) await new Promise((r) => setTimeout(r, 5))
    const 应答事件 = 事件({ data: { notify: '1' } })
    const 应答 = h.bridge.handleEvent(应答事件, { messageId: 'm-answer-fail' })
    await 已开始
    放行()
    await expect(应答).rejects.toThrow('answer notice down')
    const 第一次chats = h.chats.length
    await expect(h.bridge.handleEvent(应答事件, { messageId: 'm-answer-fail' })).resolves.toBeUndefined()
    expect(h.chats, '重投不能把“1”当新消息跑 chat').toHaveLength(第一次chats)
    expect(h.sent.at(-1)!.content).toContain('应答没成功：already answered')
  })

  it('★ /stop 中断失败 + 失败提示发送失败：重投只补提示，不再 interrupt', async () => {
    let interruptCalls = 0
    const h = harness({
      sendErrors: [undefined, new Error('stop notice down'), undefined],
      interruptImpl: async () => {
        interruptCalls += 1
        throw new Error('interrupt down')
      },
    })
    await h.bridge.handleEvent(事件(), { messageId: 'm-first2' })
    const 命令事件 = 事件({ data: { notify: '/stop' } })
    await expect(h.bridge.handleEvent(命令事件, { messageId: 'm-stop-fail' })).rejects.toThrow('stop notice down')
    expect(interruptCalls).toBe(1)
    await expect(h.bridge.handleEvent(命令事件, { messageId: 'm-stop-fail' })).resolves.toBeUndefined()
    expect(interruptCalls, '重投只补失败提示，不能再次 interrupt').toBe(1)
    expect(h.sent.at(-1)!.content).toContain('没中断成功：interrupt down')
  })
})


describe('POPO ask 迟到失败与 /new 后重投（GitHub #128 再审三）', () => {
  it('★ ask 的 sendText 在最终回复等待期间才 reject：回合必须等它并失败', async () => {
    let releaseChat!: () => void
    let rejectAsk!: (error: Error) => void
    let askStarted!: () => void
    const 已开始 = new Promise<void>((resolve) => { askStarted = resolve })
    const h = harness({
      chatImpl: async () => {
        await new Promise<void>((resolve) => { releaseChat = resolve })
        return { reply: '最终回复', logFile: 's-1.jsonl' }
      },
      sendImpl: async (_input, index) => {
        if (index === 0) {
          return await new Promise<void>((_resolve, reject) => {
            rejectAsk = reject
            askStarted()
          })
        }
      },
    })
    const 原事件 = 事件()
    let settled = false
    const 回合 = h.bridge.handleEvent(原事件, { messageId: 'm-late-ask' })
    void 回合.then(() => { settled = true }, () => { settled = true })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: '选哪个？', options: [{ label: 'X' }] })
    await 已开始
    releaseChat()
    await new Promise((r) => setTimeout(r, 30))
    expect(settled, 'ask 的发送 promise 没结算前，回合不能先 resolve').toBe(false)
    rejectAsk(new Error('ask late down'))
    await expect(回合).rejects.toThrow('ask late down')
    expect(h.chats).toHaveLength(1)

    // 同一 messageId 重投：补 ask + 最终回复，不重跑 chat。
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-late-ask' })).resolves.toBeUndefined()
    expect(h.chats).toHaveLength(1)
    expect(h.sent.at(-1)!.content).toBe('最终回复')
  })

  it('★ /new 后旧 messageId 重投：仍只补回复，不重跑 chat', async () => {
    const h = harness({ sendErrors: [new Error('m1 down'), undefined, undefined] })
    const 原事件 = 事件()
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-preserve' })).rejects.toThrow('m1 down')
    expect(h.chats).toHaveLength(1)
    await expect(h.bridge.handleEvent(事件({ data: { notify: '/new' } }), { messageId: 'm-new' })).resolves.toBeUndefined()
    await expect(h.bridge.handleEvent(原事件, { messageId: 'm-preserve' })).resolves.toBeUndefined()
    expect(h.chats, '/new 不能清掉旧 messageId 的待补发回复').toHaveLength(1)
    expect(h.sent.at(-1)!.content).toBe('好的')
  })
})


describe('POPO 投递失败后的新消息不被误当答案（GitHub #128 再审四）', () => {
  it('★ ask 提示失败后下一条无关消息跑 chat，不 POST /answer', async () => {
    let releaseChat!: () => void
    let chatCalls = 0
    const h = harness({
      sendErrorOnce: new Error('ask down'),
      chatImpl: async () => {
        chatCalls += 1
        if (chatCalls === 1) await new Promise<void>((resolve) => { releaseChat = resolve })
        return { reply: chatCalls === 1 ? '最终回复' : 'B回复', logFile: 's-1.jsonl' }
      },
    })
    const 回合 = h.bridge.handleEvent(事件(), { messageId: 'm-askfail' })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: '选哪个？', options: [{ label: 'X' }] })
    while (!h.bridge.error.includes('ask down')) await new Promise((r) => setTimeout(r, 5))
    expect(h.bridge.pendingCount).toBe(0)

    const 新消息 = h.bridge.handleEvent(事件({ data: { notify: '帮我查天气' } }), { messageId: 'm-unrelated' })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.answers, '无关消息不能被当成 ask 的答案').toHaveLength(0)
    releaseChat()
    await expect(回合).rejects.toThrow('ask down')
    await expect(新消息).resolves.toBeUndefined()
    expect(h.chats.map((c) => c.prompt)).toEqual(['你好', '帮我查天气'])
    expect(h.sent.at(-1)!.content).toBe('B回复')
  })

  it('★ answer 待补回执时新消息排队跑 chat，不再次 POST /answer', async () => {
    let releaseChat!: () => void
    let chatCalls = 0
    let startedAnswer!: () => void
    const 已开始 = new Promise<void>((resolve) => { startedAnswer = resolve })
    let h!: Harness
    h = harness({
      sendErrors: [undefined, new Error('ack down'), undefined],
      answerImpl: async (session, id, payload) => {
        startedAnswer()
        h.answers.push({ session, id, payload })
      },
      chatImpl: async () => {
        chatCalls += 1
        if (chatCalls === 1) await new Promise<void>((resolve) => { releaseChat = resolve })
        return { reply: chatCalls === 1 ? '最终回复' : 'B回复', logFile: 's-1.jsonl' }
      },
    })
    const 回合 = h.bridge.handleEvent(事件(), { messageId: 'm-round4' })
    while (h.chats.length === 0) await new Promise((r) => setTimeout(r, 5))
    h.emit({ type: 'ask/requested', id: 'a1', kind: 'question', question: 'A?', options: [{ label: 'X' }] })
    while (h.bridge.pendingCount !== 1) await new Promise((r) => setTimeout(r, 5))
    const 应答 = h.bridge.handleEvent(事件({ data: { notify: '1' } }), { messageId: 'm-a4' })
    await 已开始
    await expect(应答).rejects.toThrow('ack down')
    expect(h.answers).toHaveLength(1)

    const 新消息 = h.bridge.handleEvent(事件({ data: { notify: 'B 新问题' } }), { messageId: 'm-b4' })
    await new Promise((r) => setTimeout(r, 20))
    expect(h.answers, '新消息不能被当成 A 的答案再次 POST /answer').toHaveLength(1)
    releaseChat()
    await 回合
    await expect(新消息).resolves.toBeUndefined()
    expect(h.chats.map((c) => c.prompt)).toEqual(['你好', 'B 新问题'])
    expect(h.sent.at(-1)!.content).toBe('B回复')
  })
})
