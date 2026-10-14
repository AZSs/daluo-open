/**
 * **命令流的运行态登记**（`G2-44`，spec/command-stream.md）。
 *
 * **要解决什么**：模型起的命令（bash 工具）在跑的时候，**只有它自己知道发生了什么** ——
 * 输出攒在 `前台执行` 的局部变量里，退出时才一次性交回；页面看到的是一个转圈的卡片，
 * 用户看到一条跑很久的命令时只有两个选择：等，或者把**整个 run** 停掉。
 * 上游（opencode `sandbox-server/src/modules/exec.ts:47-88`，见 `.scratch/agent-gap-research/
 * I-sandbox-stack.md` §C#22）给的是两件事：**边跑边推的输出通道**（按会话分频道）+
 * **单独停某一条**（不是停整个会话）。
 *
 * **形态**：进程内的运行态登记（同 `backgroundRegistry` 的豁免语义：进程死即灭、不进日志、
 * 不参与 fold）—— ①它把「哪条命令在跑、跑了多久、最后 64KiB 输出是什么」变成可查的；
 * ②它把**停这一条**做成一个句柄（`收` 由 `前台执行` 给：收的是**整棵进程树**，`G2-46` 的纪律）；
 * ③订阅者（`/live` 那条过程态通道）拿到的是**增量帧**，不重放历史（重连＝从 `在跑()` 快照接）。
 *
 * **为什么不是又一份「真相」**：命令的**结果**永远以 `tool/result` 事件为准（日志是真相）；
 * 这里只有**过程**：输出尾部、起止时刻、停没停过。所以它可丢、可不完整、进程重来即空。
 */

/** 每条在跑命令保留的输出尾部（字符）。留最新——页面关心的是「现在打到哪儿了」。 */
export const 命令尾部上限 = 64 * 1024
/** 刚结束的命令保留多少个（只为如实回答「这条已经结束了」而不是「没有这条」）。 */
export const 已结束保留条数 = 64

/** 一条命令的开场帧：这条命令在跑（页面据此在卡片上开一块实时区）。 */
export interface 命令起帧 {
  kind: '命令起'
  toolCallId: string
  /** **会话日志文件的绝对路径**（与 `/live`、`/events` 的 `session` 同一个键）。 */
  会话: string
  command: string
  cwd?: string
  at: string
}

/** 一段增量输出。`流` 分开 stdout/stderr —— 合起来就再也分不出「这是错误还是正常输出」。 */
export interface 命令输出帧 {
  kind: '命令输出'
  toolCallId: string
  会话: string
  流: 'stdout' | 'stderr'
  文本: string
  at: string
}

/** 收场帧：命令结束（自然退出 / 被停 / 被转后台——`备注` 说清是哪种）。 */
export interface 命令止帧 {
  kind: '命令止'
  toolCallId: string
  会话: string
  退出码?: number
  /** 谁让它停的（`用户` = 有人单独叫停这条；`超时`/`中断`/`maxBuffer` 各是各的原因）。 */
  停止?: '用户' | '超时' | '中断' | 'maxBuffer'
  备注?: string
  at: string
}

export type 命令帧 = 命令起帧 | 命令输出帧 | 命令止帧

/** 在跑命令的快照（`/live` 首帧用：页面刚连上就先知道「现在有谁在跑」）。 */
export interface 在跑命令 {
  toolCallId: string
  会话: string
  command: string
  cwd?: string
  startedAt: string
  尾部: string
  /** 有人单独叫停过（等待进程真的退出的那一小段时间里它还是「在跑」）。 */
  停过: boolean
}

/** 停不掉的三个理由（**各不相同**，不许折成一个 false：那是运维最恨的那种报错）。 */
export type 停结果 = '已停' | '没有这条' | '已结束'

/** 工具侧只给**自己知道的那部分**帧（`toolCallId`/`会话`/时间由 dispatch 盖）。 */
export type 未盖章帧 =
  | { kind: '命令起'; command: string; cwd?: string }
  | { kind: '命令输出'; 流: 'stdout' | 'stderr'; 文本: string }
  | { kind: '命令止'; 退出码?: number; 停止?: '用户' | '超时' | '中断' | 'maxBuffer'; 备注?: string }

/**
 * **注入给命令类工具的通道**（`input.命令通道`）。三个动作：
 * ①`帧` 报过程；②`登记停` 交出「怎么收掉这一条」的句柄（收的是**整棵进程树**，`G2-46` 那一套）；
 * ③`已停` 问「有人单独叫停过吗」——工具据此把「用户停了」与「超时」分成两句不同的话。
 */
export interface 命令通道 {
  帧(帧: 未盖章帧): void
  登记停(收: () => void): void
  已停(): boolean
}

/** 造一个绑在 `(toolCallId, 会话日志)` 上的通道（dispatch 每次调用建一个）。 */
export function 建命令通道(toolCallId: string, 会话: string, 集: 命令流集 = 命令流()): 命令通道 {
  const 盖章 = (帧: 未盖章帧): 命令帧 => ({ ...帧, toolCallId, 会话, at: new Date().toISOString() })
  return {
    帧: (帧) => { 集.发出(盖章(帧)) },
    登记停: (收) => { 集.登记停(toolCallId, { 会话, 收 }) },
    已停: () => 集.停过(toolCallId),
  }
}

/**
 * 命令流集：**进程内单例**（`命令流()`）。
 *
 * 单例不是偷懒：停这条命令的入口（HTTP 端点）与真正持有子进程的地方（工具）不在同一条调用链上，
 * 与 `/tasks` 读 `backgroundRegistry()` 是同一个形状。
 */
export class 命令流集 {
  readonly #在跑 = new Map<string, 在跑命令>()
  readonly #已结束 = new Map<string, 命令止帧>()
  readonly #停句柄 = new Map<string, { 会话: string; 收: () => void; 停过: boolean }>()
  readonly #订阅者们 = new Set<(帧: 命令帧) => void>()

  /** 发一帧（`命令起` 建条目、`命令输出` 攒尾部、`命令止` 收条目）。 */
  发出(帧: 命令帧): void {
    if (帧.kind === '命令起') {
      this.#在跑.set(帧.toolCallId, { toolCallId: 帧.toolCallId, 会话: 帧.会话, command: 帧.command, ...(帧.cwd !== undefined ? { cwd: 帧.cwd } : {}), startedAt: 帧.at, 尾部: '', 停过: false })
      this.#已结束.delete(帧.toolCallId)
    } else if (帧.kind === '命令输出') {
      const 项 = this.#在跑.get(帧.toolCallId)
      if (项 !== undefined) {
        项.尾部 += 帧.流 === 'stderr' ? `[stderr] ${帧.文本}` : 帧.文本
        if (项.尾部.length > 命令尾部上限) 项.尾部 = 项.尾部.slice(-命令尾部上限)
      }
    } else {
      const 项 = this.#在跑.get(帧.toolCallId)
      if (项 !== undefined && 项.停过) 帧 = { ...帧, 停止: 帧.停止 ?? '用户' }
      this.#在跑.delete(帧.toolCallId)
      this.#停句柄.delete(帧.toolCallId)
      this.#已结束.delete(帧.toolCallId)
      this.#已结束.set(帧.toolCallId, 帧)
      while (this.#已结束.size > 已结束保留条数) this.#已结束.delete(this.#已结束.keys().next().value!)
    }
    for (const 收到 of [...this.#订阅者们]) {
      try { 收到(帧) } catch { /* 一个订阅者炸了不该带走别人（同 文件订阅集 的处置） */ }
    }
  }

  订阅(收到: (帧: 命令帧) => void): () => void {
    this.#订阅者们.add(收到)
    return () => { this.#订阅者们.delete(收到) }
  }

  /** 在跑快照（可按会话过滤：`/live?session=` 只该看到自己那条会话的命令）。 */
  在跑(会话?: string): 在跑命令[] {
    return [...this.#在跑.values()].filter((p) => 会话 === undefined || p.会话 === 会话).map((p) => ({ ...p }))
  }

  /** 登记「怎么收掉这一条」（`前台执行` 给的句柄：收的是整棵进程树）。 */
  登记停(toolCallId: string, 句柄: { 会话: string; 收: () => void }): void {
    this.#停句柄.set(toolCallId, { 会话: 句柄.会话, 收: 句柄.收, 停过: false })
  }

  /**
   * **单独停某一条**（页面上的「停止这条命令」）。三档结果各不相同：
   * `没有这条`（从来没见过 / 早被清出保留窗口）、`已结束`（已经收过场了）、`已停`（这次真的收了）。
   * 给了 `要求会话` 就顺带挡跨会话（同一进程里两个会话的命令不许互相停）。
   */
  停(toolCallId: string, 要求会话?: string): 停结果 {
    const 句柄 = this.#停句柄.get(toolCallId)
    if (句柄 === undefined) return this.#已结束.has(toolCallId) ? '已结束' : '没有这条'
    if (要求会话 !== undefined && 句柄.会话 !== 要求会话) return '没有这条'
    句柄.停过 = true
    const 项 = this.#在跑.get(toolCallId)
    if (项 !== undefined) 项.停过 = true
    try { 句柄.收() } catch { /* 收不动（已经退了）：结果仍按「已停」说，进程侧由 close 那条路如实收场 */ }
    return '已停'
  }

  /** 这条命令是否被**单独**叫停过（工具据此把「用户停了」与「超时」分开说）。 */
  停过(toolCallId: string): boolean {
    return this.#停句柄.get(toolCallId)?.停过 === true
  }

  /** 测试隔离用（进程内单例的 reset，同 `backgroundRegistry().reset()`）。 */
  reset(): void {
    this.#在跑.clear()
    this.#已结束.clear()
    this.#停句柄.clear()
    this.#订阅者们.clear()
  }
}

let 单例: 命令流集 | undefined

/** 进程级单例。 */
export function 命令流(): 命令流集 {
  return (单例 ??= new 命令流集())
}
