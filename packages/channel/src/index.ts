/**
 * 渠道契约（`spec/channel.md`，`V-05` 首片）：与 IM 平台无关的**入站/出站形状**，加上路由要用的
 * 三个纯内存原语（会话映射接口、去重窗口、同会话串行）。
 *
 * **零运行时依赖**：本文件不 import 任何 `@daluo/*`，也不 import `node:`（纯内存，可在任意 JS 运行时直跑）。
 * 类型 + 纯函数/类的外形是刻意的：适配器（POPO/飞书/…）与宿主各自实现平台差异，渠道语义只有这一份。
 */

/** 入站：平台适配器负责把自己的事件解析成这个形状。 */
export interface ChannelInbound {
  /** 渠道名（`'popo'` / `'feishu'` / …）。 */
  channel: string
  /** 平台会话 id（私聊/群共用这一个字段）。 */
  conversationId: string
  conversationType: 'direct' | 'group'
  senderId: string
  /** 平台消息 id：**有就用于去重**；平台不提供时留空（不去重，如实记）。 */
  messageId?: string
  text: string
  /** ISO 8601。 */
  receivedAt: string
}

/** 出站：适配器负责投递。 */
export interface ChannelAdapter {
  readonly name: string
  send(to: { conversationId: string; text: string }): Promise<void>
  /**
   * 可选生命周期：`connect`/`close` 幂等由适配器自己保证（POPO 已有重连/实例锁，不在这里重造）。
   * 首片的假渠道与 POPO 发送适配都不需要它们。
   */
  connect?(): Promise<void>
  close?(): void
}

/** 一条会话绑定：这个 `chatKey` 对应哪个大罗会话文件、最近什么时候用过。 */
export interface ChannelBinding {
  /** 大罗会话文件名（宿主 `/chat` 返回的 logFile basename）。 */
  sessionFile: string
  /** ISO 8601（映射实现用它做 LRU/审计）。 */
  lastUsedAt: string
}

/**
 * 会话映射存储（显式注入；**契约不自己碰文件**）。
 *
 * **与 POPO `ChatStateStore` 不直接兼容**：POPO 的字段是 `logFile` / `lastUsed` / `sessionType`，
 * 本契约是 `sessionFile` / `lastUsedAt`，键也带平台自己的 `1:`/`3:` 前缀。迁移需要一个**薄字段适配**
 * （`logFile ↔ sessionFile`、日期字段改名、键用 `keyOf` 保持原格式）；首片**不做**迁移（spec 边界）。
 */
export interface BindingStore {
  get(chatKey: string): ChannelBinding | undefined | Promise<ChannelBinding | undefined>
  put(chatKey: string, binding: ChannelBinding): void | Promise<void>
  /** 可选：删一条绑定（`/new` 用；不实现 = 该渠道没有这个动作）。 */
  remove?(chatKey: string): void | Promise<void>
}

/**
 * **默认**会话键派生：`${conversationType}:${conversationId}`（`direct:`/`group:` 前缀）。
 *
 * 它只是 `ChannelRouter` 的缺省 `keyOf`，**不是与任何平台键格式等价的承诺**：POPO 的键是
 * `1:chatId` / `3:chatId`（数字 sessionType），平台自带键格式时由 `ChannelRouter` 注入 `keyOf`
 * 保留自己的函数（见 `ChannelRouterDeps.keyOf`）。
 */
export function chatKeyOf(
  conversationType: ChannelInbound['conversationType'],
  conversationId: string,
): string {
  return `${conversationType}:${conversationId}`
}

/**
 * 入站去重窗口：**第一次见记下并返回 false，再见返回 true**（调用方据此跳过）。
 *
 * 容量有界：超出后淘汰最早见过的 id。**无 id ⇒ 恒 false**（不去重）——平台不给消息 id 时
 * 假装去重只会吞掉合法的重复发言，如实留给平台/适配器自己的策略。
 */
export class DedupeWindow {
  private readonly 容量: number
  private readonly 见过 = new Set<string>()
  private readonly 顺序: string[] = []

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error(`DedupeWindow 容量须为正整数（收到 ${String(capacity)}）`)
    }
    this.容量 = capacity
  }

  seen(id: string | undefined): boolean {
    if (id === undefined || id === '') return false
    if (this.见过.has(id)) return true
    this.见过.add(id)
    this.顺序.push(id)
    if (this.顺序.length > this.容量) {
      const 旧 = this.顺序.shift()
      if (旧 !== undefined) this.见过.delete(旧)
    }
    return false
  }

  /**
   * 撤销一次登记（GitHub #112）：处理失败时调用，让平台重投可以重试。
   * 无 id / 没登记过是 no-op；同时从淘汰顺序里删掉，避免留下幽灵占位。
   */
  forget(id: string | undefined): void {
    if (id === undefined || id === '') return
    if (!this.见过.delete(id)) return
    const i = this.顺序.indexOf(id)
    if (i >= 0) this.顺序.splice(i, 1)
  }
}

/**
 * 按 key 串行、不同 key 并行（纯内存）。同会话的消息必须按到达顺序处理——并发跑同一会话
 * 会让 `/chat` 的 seq/回合交错。
 *
 * 前一个任务失败**不阻断**后一个（失败语义归调用方：路由仍应继续收消息）。
 */
export class SerialQueues {
  private readonly 尾 = new Map<string, Promise<void>>()

  run<T>(key: string, task: () => Promise<T> | T): Promise<T> {
    const 前 = this.尾.get(key) ?? Promise.resolve()
    const 结果 = 前.then(task, task)
    const 尾 = 结果.then(
      () => undefined,
      () => undefined,
    )
    this.尾.set(key, 尾)
    void 尾.then(() => {
      if (this.尾.get(key) === 尾) this.尾.delete(key)
    })
    return 结果
  }

  /** 当前还有尾的 key 数（观测用）。 */
  get size(): number {
    return this.尾.size
  }
}

/** 宿主注入的「跑一轮」（通常是 agent 的 `/chat`）。 */
export interface ChannelRunInput {
  /** 该会话的大罗会话文件名（稳定映射的产物）。 */
  sessionFile: string
  text: string
  inbound: ChannelInbound
}

export interface ChannelRunOutput {
  /** 回复正文（适配器负责投递）。 */
  reply: string
}

export interface ChannelRouterDeps {
  adapter: ChannelAdapter
  bindings: BindingStore
  run(input: ChannelRunInput): Promise<ChannelRunOutput>
  dedupe?: DedupeWindow
  queues?: SerialQueues
  /**
   * 会话键派生（缺省 `chatKeyOf`）。平台已有自己的键格式时注入它保留原格式——
   * 例如 POPO 的 `1:chatId` / `3:chatId`（数字 sessionType）：
   * `keyOf: (i) => `${i.conversationType === 'group' ? 3 : 1}:${i.conversationId}``。
   */
  keyOf?(inbound: ChannelInbound): string
  /** 新会话的文件名策略（缺省 = 渠道/类型/会话 id 拼成的稳定 basename）。 */
  sessionFileFor?(inbound: ChannelInbound, chatKey: string): string
  /** 时钟注入（测试用；缺省 `new Date().toISOString()`）。 */
  now?(): string
}

export interface ChannelDispatchOptions {
  /**
   * 控制类消息（`/stop` 之类）：**不排队**——回合正跑着也要能立刻执行。
   *
   * **这是调用方的信任边界**：判定由调用方做（它知道哪些命令是控制类），router **不校验**它
   * ——传了 true 就绕过队列。**已知边界**：控制消息与普通消息共用同一个去重窗口，若同一个
   * `messageId` 先作为普通消息进来（然后被标成 control 再投），会被去重吞掉、不再执行。
   */
  isControl?: boolean
}

export type ChannelDispatchResult = 'ok' | 'duplicate'

/**
 * 路由：去重 → 会话映射 → 跑一轮 → 回复发回原会话。同一会话串行、不同会话并行；
 * 控制类消息绕过队列。**不碰文件、不建连接**——存储、运行、发送都由注入面给。
 */
interface 待重发回复 {
  conversationId: string
  text: string
}

/** 发送失败后缓存的回复上限：平台持续不可达时也不能无限增长。 */
const MAX_PENDING_REPLIES = 1_000

export class ChannelRouter {
  private readonly dedupe: DedupeWindow
  private readonly queues: SerialQueues
  private readonly deps: ChannelRouterDeps
  /** messageId → 已成功 run 但尚未送达的回复；重投只重发这一条，不重跑 run。 */
  private readonly 待重发 = new Map<string, 待重发回复>()

  constructor(deps: ChannelRouterDeps) {
    this.deps = deps
    this.dedupe = deps.dedupe ?? new DedupeWindow(1_000)
    this.queues = deps.queues ?? new SerialQueues()
  }

  async dispatch(inbound: ChannelInbound, options: ChannelDispatchOptions = {}): Promise<ChannelDispatchResult> {
    // 去重先于排队：同一条消息在上一轮还没跑完时重复投递，也要立刻判重（不排在后面再吞一次）。
    if (this.dedupe.seen(inbound.messageId)) return 'duplicate'
    const 有id = inbound.messageId !== undefined && inbound.messageId !== ''
    try {
      const 待发 = 有id ? this.待重发.get(inbound.messageId!) : undefined
      if (待发 !== undefined) {
        // run 已经成功，只是上次没送达：只重发，绝不重跑（避免重复回合/重复副作用）。
        await this.deps.adapter.send(待发)
        this.待重发.delete(inbound.messageId!)
        return 'ok'
      }
      const key = this.deps.keyOf?.(inbound) ?? chatKeyOf(inbound.conversationType, inbound.conversationId)
      const 一轮 = (): Promise<void> => this.runOnce(inbound, key)
      // 控制类不排队（用户在回合跑着时要能 /stop）；其余按会话串行。
      if (options.isControl === true) await 一轮()
      else await this.queues.run(key, 一轮)
      return 'ok'
    } catch (错误) {
      // 绑定读/写、run、回复发送等任一步失败 ⇒ 撤销登记，平台按 at-least-once 重投时才能重试。
      this.dedupe.forget(inbound.messageId)
      throw 错误
    }
  }

  private async runOnce(inbound: ChannelInbound, key: string): Promise<void> {
    const now = this.deps.now?.() ?? new Date().toISOString()
    const 既有 = await this.deps.bindings.get(key)
    const sessionFile = 既有?.sessionFile ?? this.deps.sessionFileFor?.(inbound, key) ?? 缺省会话文件(inbound)
    // 绑定在每次使用后刷新 lastUsedAt（宿主/映射实现可据此 LRU）；会话文件名保持不变。
    await this.deps.bindings.put(key, { sessionFile, lastUsedAt: now })
    const { reply } = await this.deps.run({ sessionFile, text: inbound.text, inbound })
    try {
      await this.deps.adapter.send({ conversationId: inbound.conversationId, text: reply })
    } catch (错误) {
      if (inbound.messageId !== undefined && inbound.messageId !== '') this.记待重发(inbound.messageId, { conversationId: inbound.conversationId, text: reply })
      throw 错误
    }
  }

  private 记待重发(id: string, 回复: 待重发回复): void {
    this.待重发.delete(id) // 刷新插入顺序
    this.待重发.set(id, 回复)
    if (this.待重发.size > MAX_PENDING_REPLIES) {
      const 最旧 = this.待重发.keys().next().value
      if (最旧 !== undefined) this.待重发.delete(最旧)
    }
  }
}

/** 缺省会话文件名：同一条会话永远得到同一个 basename（换进程/重启都不漂）。 */
function 缺省会话文件(inbound: ChannelInbound): string {
  const 安全 = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '_')
  return `${安全(inbound.channel)}-${inbound.conversationType}-${安全(inbound.conversationId)}.jsonl`
}
