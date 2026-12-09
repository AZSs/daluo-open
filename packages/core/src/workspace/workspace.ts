/**
 * 工作区注册表（spec/workspace.md）：跨项目的「有哪些工作区」真相。
 *
 * **为什么是第三种日志**（既有两种：会话日志、记忆日志）：工作区在多个项目之间共享，
 * 塞进某个会话日志等于拿一个会话当全局状态的宿主（会话删了/没打开就没有列表）；
 * 写成 `workspaces.json` 则出现「可被外部编辑的第二真相」（谁来校验？历史去哪了？）。
 * 故走与会话日志/记忆日志同一套 `restore → fold → append` 闭环（IO 纪律共用 `log-io.ts`）。
 *
 * 契约独立于 SessionEvent 与 MemoryEvent（工作区语义与它们分离，两条契约防线不动）。
 *
 * **并发边界**：串行化分两层——
 * - **同进程**：同一 `file` 必须共享**同一个** `WorkspaceLog` 实例（`MemoryLog` 同款约定），实例内 `chain` 串行；
 * - **跨进程**（issue #40）：`append` 整段（追平磁盘 → 算 seq → 落盘）在 `带锁运行` 的跨进程文件锁内跑。
 *   此前只做了第一层：`daluo workspace add` 是**另一个进程可以并发调**的一次性命令，8 个并发 add 各自
 *   `loadEventLines` 拿末条 seq 再加一，落出 `[1,2,3,4,4,4,5,6]` ——**没有一层报错**，而注册表是真相日志，
 *   seq 单调唯一是「事件身份 = 文件 + seq」的前提。锁内先追平磁盘（重放别的进程刚写的事件）再算 seq。
 */
import { randomBytes } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename } from 'node:path'

import { z } from 'zod'
import { appendEventLine, loadEventLinesRepairing } from '../session/storage/log-io.ts'
import { 带锁运行 } from './file-lock.ts'

/** 跨进程写锁的文件后缀（与注册表同目录：`workspaces.jsonl.lock`）。 */
const 锁后缀 = '.lock'
/** 抢锁等多久算失败（注册表写入是毫秒级；等不到就**如实报错**，不落一条可能撞号的事件）。 */
const 锁等待毫秒 = 5_000

/**
 * 公共骨架。
 *
 * **契约边界（自审发现后写死）**：schema 只管**结构**——这一行能不能解析成一个已知的工作区事件；
 * **值合不合法（空 id / 空 root / 空 title / 空锚点）一律交给 fold 判**，因为 fold 的违规是
 * 「拒应用 + 记 failures」而不是抛错。若把这些检查写在 schema 里，一条手写的 `title: ""` 会让
 * `restore` 直接抛 `corrupt workspace log`——**整个注册表不可读**（磁盘有、内存没有），
 * 正是决策 4 要避免的那个更严重的失败。
 */
const BaseSchema = {
  seq: z.number().int().positive(),
  ts: z.string(),
}

/** 登记一个工作区（幂等：root 已登记时不再写事件——幂等判定在 WorkspaceLog.create，见 spec 决策 2）。 */
const CreatedSchema = z.object({
  ...BaseSchema,
  type: z.literal('workspace/created'),
  workspaceId: z.string(),
  root: z.string(),
  title: z.string(),
})

/** 改名（title 非空且全局唯一——对齐 dsh "unique non-blank title"）。 */
const RenamedSchema = z.object({
  ...BaseSchema,
  type: z.literal('workspace/renamed'),
  workspaceId: z.string(),
  title: z.string(),
})

/** 取消登记。**名字刻意不是 delete**：语义只是摘掉登记项，磁盘文件与会话一律不动（对齐 dsh 原文
 * "Remove one Workspace registration while retaining files and Sessions"）。 */
const UnregisteredSchema = z.object({
  ...BaseSchema,
  type: z.literal('workspace/unregistered'),
  workspaceId: z.string(),
})

/** 在显示顺序里移动（锚点语义，对齐 dsh insertBefore）：`before` 省略 = 移到末尾。 */
const ReorderedSchema = z.object({
  ...BaseSchema,
  type: z.literal('workspace/reordered'),
  workspaceId: z.string(),
  before: z.string().optional(),
})

export const WorkspaceEvent = z.discriminatedUnion('type', [
  CreatedSchema,
  RenamedSchema,
  UnregisteredSchema,
  ReorderedSchema,
])
export type WorkspaceEventType = z.infer<typeof WorkspaceEvent>

/** 一个已登记的工作区。`root` 存的是 **realpath**（判重与存储同一口径）。 */
export interface WorkspaceEntry {
  workspaceId: string
  root: string
  title: string
}

export interface WorkspaceRegistry {
  /** **活跃**工作区，按显示顺序（created 序 + 显式移动）。 */
  workspaces: WorkspaceEntry[]
  /** 墓碑（已注销的）：按 id 可查、**不进列表**——故同 root 重新登记得到**新 id**（spec 决策 1）。 */
  unregistered: WorkspaceEntry[]
  /**
   * 投影期发现并**拒绝应用**的违规（空 = 可信）。与 `FoldedTeam.failures` 同款语义：
   * fold 对**已落盘**事件抛错会让「磁盘有、内存没有」——比事件本身违规更严重，
   * 故拒应用 + 记录（原理见 `../session/fold.ts` 的 failures 注释）。
   */
  failures: string[]
}

export function emptyRegistry(): WorkspaceRegistry {
  return { workspaces: [], unregistered: [], failures: [] }
}

/** 按 root（realpath）找**活跃**工作区——「由会话/目录找工作区」的唯一入口。 */
export function findWorkspaceByRoot(state: WorkspaceRegistry, root: string): WorkspaceEntry | undefined {
  return state.workspaces.find((w) => w.root === root)
}

/** 按 id 找（含墓碑）——稳定引用键查询。 */
export function findWorkspaceById(state: WorkspaceRegistry, workspaceId: string): WorkspaceEntry | undefined {
  return state.workspaces.find((w) => w.workspaceId === workspaceId)
    ?? state.unregistered.find((w) => w.workspaceId === workspaceId)
}

function reject(state: WorkspaceRegistry, reason: string): WorkspaceRegistry {
  state.failures = [...state.failures, reason]
  return state
}

/** 把单个工作区事件折叠进投影（原地变异 state，与 foldEvent/foldMemoryEvent 同款）。 */
export function foldWorkspaceEvent(state: WorkspaceRegistry, event: WorkspaceEventType): WorkspaceRegistry {
  switch (event.type) {
    case 'workspace/created': {
      if (event.workspaceId.trim() === '') return reject(state, 'workspace/created 的 workspaceId 为空')
      if (event.root.trim() === '') return reject(state, 'workspace/created 的 root 为空')
      if (findWorkspaceById(state, event.workspaceId) !== undefined) {
        return reject(state, `workspace/created 的 workspaceId 已存在：${event.workspaceId}`)
      }
      // 只与**活跃**项判重：注销过的 root 允许重新登记（得到新 id，spec 决策 1）
      if (findWorkspaceByRoot(state, event.root) !== undefined) {
        return reject(state, `workspace/created 的 root 已登记：${event.root}`)
      }
      if (event.title.trim() === '') return reject(state, 'workspace/created 的 title 为空')
      if (state.workspaces.some((w) => w.title === event.title)) {
        return reject(state, `workspace/created 的 title 已被占用：${event.title}（可显式传 title 区分）`)
      }
      state.workspaces = [...state.workspaces, { workspaceId: event.workspaceId, root: event.root, title: event.title }]
      return state
    }
    case 'workspace/renamed': {
      const entry = findWorkspaceById(state, event.workspaceId)
      if (entry === undefined || !state.workspaces.includes(entry)) {
        return reject(state, `workspace/renamed 指向未登记或已注销的 id：${event.workspaceId}`)
      }
      if (event.title.trim() === '') return reject(state, 'workspace/renamed 的 title 为空')
      if (state.workspaces.some((w) => w.workspaceId !== event.workspaceId && w.title === event.title)) {
        return reject(state, `workspace/renamed 的 title 已被占用：${event.title}`)
      }
      state.workspaces = state.workspaces.map((w) => w.workspaceId === event.workspaceId ? { ...w, title: event.title } : w)
      return state
    }
    case 'workspace/unregistered': {
      const entry = findWorkspaceById(state, event.workspaceId)
      if (entry === undefined || !state.workspaces.includes(entry)) {
        return reject(state, `workspace/unregistered 指向未登记或已注销的 id：${event.workspaceId}`)
      }
      state.workspaces = state.workspaces.filter((w) => w.workspaceId !== event.workspaceId)
      state.unregistered = [...state.unregistered, entry]
      return state
    }
    case 'workspace/reordered': {
      const entry = findWorkspaceById(state, event.workspaceId)
      if (entry === undefined || !state.workspaces.includes(entry)) {
        return reject(state, `workspace/reordered 指向未登记或已注销的 id：${event.workspaceId}`)
      }
      const rest = state.workspaces.filter((w) => w.workspaceId !== event.workspaceId)
      if (event.before === undefined) {
        state.workspaces = [...rest, entry] // 省略锚点 = 移到末尾
        return state
      }
      if (event.before.trim() === '') return reject(state, 'workspace/reordered 的 before 为空')
      if (event.before === event.workspaceId) return reject(state, 'workspace/reordered 的 before 指向自己')
      const idx = rest.findIndex((w) => w.workspaceId === event.before)
      if (idx < 0) return reject(state, `workspace/reordered 的 before 锚点不存在或已注销：${event.before}`)
      rest.splice(idx, 0, entry)
      state.workspaces = rest
      return state
    }
  }
}

/** 全量重放（确定性纯函数——三原则①）。 */
export function foldWorkspaceRegistry(events: readonly WorkspaceEventType[]): WorkspaceRegistry {
  const state = emptyRegistry()
  for (const event of events) foldWorkspaceEvent(state, event)
  return state
}

export interface WorkspaceCreateResult {
  workspaceId: string
  root: string
  title: string
  /** false = 该 root 已登记，本次是幂等命中（未写事件）。 */
  created: boolean
}

/** `create` 的前置校验：**必须是已存在的目录**（对齐 dsh "over an existing directory"），返回 realpath。 */
async function resolveExistingDir(input: string): Promise<string> {
  let stats
  try {
    stats = await stat(input)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`WorkspaceLog: 目录不存在：${input}`)
    }
    throw error
  }
  if (!stats.isDirectory()) throw new Error(`WorkspaceLog: 不是目录：${input}`)
  // realpath 而非 resolve：macOS 上 /tmp 与 /private/tmp 是同一处，只做字符串比较会**双登记**同一项目
  return realpath(input)
}

function newWorkspaceId(taken: (id: string) => boolean): string {
  for (let i = 0; i < 5; i += 1) {
    const id = `ws-${randomBytes(6).toString('hex')}`
    if (!taken(id)) return id
  }
  throw new Error('WorkspaceLog: 生成 workspaceId 连续冲突（12 字节随机撞 5 次，不可能事件）')
}

/** 从事件 union 里去掉 `seq`/`ts`（`Omit` 不分发到 union 成员上，故手写分发版本）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * WorkspaceLog：注册表的 append→落盘→fold 闭环。
 *
 * 两层串行化：`chain` 管同实例并发；`带锁运行` 管跨进程（issue #40）。`append` 只在
 * `在锁内` 里被调用——它依赖锁内刚做过的「追平磁盘」来确定 seq。
 */
export class WorkspaceLog {
  readonly file: string
  private readonly events: WorkspaceEventType[]
  private current: WorkspaceRegistry
  private chain: Promise<void> = Promise.resolve()
  /**
   * 上一次「我们知道磁盘上」的字节数（写入后与 `restore` 后各更新一次）。
   * 下次写前拿它跟真实 `stat` 比——不等就说明**别的进程写过**，要重放（`追平盘上`）。
   */
  private 已知字节 = 0

  private constructor(file: string, events: WorkspaceEventType[], current: WorkspaceRegistry) {
    this.file = file
    this.events = events
    this.current = current
  }

  /** 从磁盘恢复（不存在 → 空注册表；存在 → 全量重放 fold）。 */
  static async restore(file: string): Promise<WorkspaceLog> {
    // 水位来自这次读快照实际覆盖的字节；读前/读后 stat 都会在追加或残行修复时产生错配。
    let 快照字节 = 0
    const events = await loadEventLinesRepairing(file, (raw) => WorkspaceEvent.parse(raw), {
      label: 'workspace',
      onSnapshot: (bytes) => { 快照字节 = bytes },
    })
    const log = new WorkspaceLog(file, events, foldWorkspaceRegistry(events))
    log.已知字节 = 快照字节
    return log
  }

  /** 当前 fold 态（可丢弃；与全量重放等价——等价测试证明）。 */
  get state(): WorkspaceRegistry {
    return this.current
  }

  /** 全量事件只读视图（供审计/等价测试）。 */
  snapshot(): readonly WorkspaceEventType[] {
    return this.events
  }

  /** 活跃工作区，按显示顺序。 */
  list(): readonly WorkspaceEntry[] {
    return this.current.workspaces
  }

  /** 按 root（realpath，调用方负责规范化）找活跃工作区。 */
  findByRoot(root: string): WorkspaceEntry | undefined {
    return findWorkspaceByRoot(this.current, root)
  }

  /** 登记（幂等）；`title` 缺省取 root 的 basename。目录不存在 → 抛（fail loud，不先登记后校验）。 */
  create(input: { root: string; title?: string }): Promise<WorkspaceCreateResult> {
    const run = this.chain.then(() => this.在锁内(async (): Promise<WorkspaceCreateResult> => {
      const root = await resolveExistingDir(input.root)
      // 幂等判定也在锁内（追平之后）：两个进程同时 add 同一个 root 否则会**双登记**
      const existing = findWorkspaceByRoot(this.current, root)
      if (existing) return { workspaceId: existing.workspaceId, root, title: existing.title, created: false }
      // title 缺省取 basename；空/重名的拒绝交给 append 的试折叠（校验只有一份）
      const title = (input.title ?? basename(root)).trim()
      const workspaceId = newWorkspaceId((id) => findWorkspaceById(this.current, id) !== undefined)
      await this.append({ type: 'workspace/created', workspaceId, root, title })
      return { workspaceId, root, title, created: true }
    }))
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  rename(workspaceId: string, title: string): Promise<void> {
    const run = this.chain.then(() => this.在锁内(async () => {
      // 不在这里判空：空 title 由 fold 拒（append 的试折叠会抛）——校验只有一份实现（自审指出过三处漂移）
      await this.append({ type: 'workspace/renamed', workspaceId, title: title.trim() })
    }))
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  unregister(workspaceId: string): Promise<void> {
    const run = this.chain.then(() => this.在锁内(async () => {
      await this.append({ type: 'workspace/unregistered', workspaceId })
    }))
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  reorder(workspaceId: string, before?: string): Promise<void> {
    const run = this.chain.then(() => this.在锁内(async () => {
      await this.append({
        type: 'workspace/reordered',
        workspaceId,
        ...(before !== undefined ? { before } : {}),
      })
    }))
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * 在**跨进程锁**内跑一段：先追平磁盘，再交给 `fn`（issue #40）。
   *
   * 锁是**等待型互斥**（`带锁运行`：`open('wx')` 独占创建 + pid 三态探活接管陈旧锁 + token 认主释放）。
   * 等满 5s 还抢不到 ⇒ `锁占用错误` **抛出**：宁可让这次 add 失败并回灌原因，也不能落一条可能撞号的 seq。
   * 只包住「读末条 → 算 seq → 追加 → fsync」这段（毫秒级），不包根目录 realpath 之外的耗时操作。
   */
  private 在锁内<T>(fn: () => Promise<T>): Promise<T> {
    return 带锁运行(
      `${this.file}${锁后缀}`,
      async () => {
        await this.追平盘上()
        return fn()
      },
      { 等多久毫秒: 锁等待毫秒, 说明: 'workspace 注册表写入' },
    )
  }

  /**
   * 写前把内存态**追平磁盘**（别的进程可能已经写过）。
   *
   * 只在文件大小与上次已知值不同时才重读：单进程常态下只多一次 `stat`（不重放）；
   * 并发写时才付一次全量重放的代价。不追平的话，本进程按**过期的**末条 seq 加一 ⇒ 撞号，
   * 且 `findByRoot` 看不到别的进程刚登记的项（幂等判定失效）。
   */
  private async 追平盘上(): Promise<void> {
    const 当前 = await stat(this.file).catch(() => undefined)
    if (当前 === undefined || 当前.size === this.已知字节) return
    let 快照字节 = this.已知字节
    const events = await loadEventLinesRepairing(this.file, (raw) => WorkspaceEvent.parse(raw), {
      label: 'workspace',
      onSnapshot: (bytes) => { 快照字节 = bytes },
    })
    this.events.length = 0
    this.events.push(...events)
    this.current = foldWorkspaceRegistry(events)
    this.已知字节 = 快照字节
  }

  /** 写成功后对齐「已知字节」（`appendEventLine` 可能补版本头/补换行，所以重 stat 而不是自己加）。 */
  private async 记下盘上大小(): Promise<void> {
    this.已知字节 = (await stat(this.file).catch(() => undefined))?.size ?? this.已知字节
  }

  /**
   * 补 seq/ts——`seq` 在**锁内**取（`在锁内` 已先追平磁盘），保证与落盘顺序一致且单调。
   * 用**末条 seq + 1** 而不是 `events.length + 1`：日志若被外部写坏留了跳号（1,2,4），
   * 后者会造出重复的 seq（自审实测：新事件 seq=4 与既有 4 撞号）。
   */
  private nextEvent(body: DistributiveOmit<WorkspaceEventType, 'seq' | 'ts'>): WorkspaceEventType {
    const last = this.events[this.events.length - 1]
    return { seq: (last?.seq ?? 0) + 1, ts: new Date().toISOString(), ...body } as WorkspaceEventType
  }

  /** **调用方必须已在 `在锁内`**——seq 的取值依赖锁内刚做过的追平。 */
  private async append(body: DistributiveOmit<WorkspaceEventType, 'seq' | 'ts'>): Promise<void> {
    const event = this.nextEvent(body)
    const parsed = WorkspaceEvent.safeParse(event)
    if (!parsed.success) {
      throw new Error(`WorkspaceLog: 事件 schema 校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`)
    }
    // 语义校验**与 fold 同一份实现**：拿一份克隆试折叠，被拒就在落盘前抛。
    // 否则会出现「事件落盘了、投影却拒应用」——调用方收到成功、注册表没动，是最难查的一类不一致。
    // fold 侧的 reject-and-record 仍然保留：它防的是**绕过本类**的写入（手写日志 / 别的进程 / 类型断言）。
    const trial = foldWorkspaceEvent(structuredClone(this.current), event)
    const reason = trial.failures[this.current.failures.length]
    if (reason !== undefined) throw new Error(`WorkspaceLog: ${reason}`)
    await appendEventLine(this.file, JSON.stringify(event) + '\n')
    this.events.push(event)
    foldWorkspaceEvent(this.current, event)
    await this.记下盘上大小()
  }
}
