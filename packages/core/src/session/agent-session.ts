/**
 * 可嵌入的最小面：会话工厂 + 内存 session + 会话级订阅（spec/embedding-sdk.md，`G9-14`）。
 *
 * 前三条（`G9-03`/`G9-02`/`G9-06`）管的是**进程外**消费（退出码 / 结构化输出 / stdout 卫生），
 * 这一条管**进程内**：让别人把这个 agent 当库装进去，而不是当子进程驱动。
 *
 * **两块，都尽量小**：
 * 1. **内存 session**：`logFile` 省略 ⇒ `memoryLogRef(sessionId)`（`session/log-ref.ts`）——
 *    `EventLog` 只换存储（不落盘、无磁盘身份），`RunInput`/`RunOutput`/`AgentRunner` **一个字都不改**；
 * 2. **会话级订阅**：`subscribe` 订一次、跨多次 run 都收得到——复用 `G9-02` 已落的 `RunInput.onEvent`
 *    接缝，所以收到的那份事件与日志那一行**逐字同源**（不存在第二套编码器）。
 *
 * **不复制装配**：`llm` / `decision` / `tools` 由调用方传入（`assembleTools` 与
 * `assembleDecisionContext` 已在策展面）。daluo 自己那份**全量**装配（凭证链 + 插件 + 技能 + 记忆 +
 * escalate + 确认通道）在 `packages/cli/src/cli-shared.ts` 的 `setupSession`——**属产品决策不是契约**，
 * 在这里再写一份就是第二份装配逻辑（必然与 CLI 漂开）。
 */
import { randomUUID } from 'node:crypto'

import { AgentRunner, type RunInput, type RunOutput } from '../agent/runner.ts'
import type { Tool } from '../agent/tool.ts'
import type { LlmClient } from '../llm/client.ts'
import type { SessionEvent } from './event/schema.ts'
import { isMemoryLogRef, memoryLogRef } from './log-ref.ts'
import { EventLog } from './event-log.ts'
import type { Context } from '@daluo/cordis'

/**
 * `run()` 每次可覆盖的那部分：`prompt`/`sessionId`/`logFile`/`llm`/`decision`/`tools` 由会话固定，
 * `onEvent` 归工厂独占（订阅走 `subscribe`，两条路都开就会打架）。
 */
export type SessionRunOptions = Omit<
  RunInput,
  'prompt' | 'sessionId' | 'logFile' | 'llm' | 'decision' | 'tools' | 'onEvent'
>

export interface CreateAgentSessionOptions {
  /**
   * 日志引用：省略 ⇒ **内存会话**（`memoryLogRef(sessionId)`，不落盘）；给了 ⇒ 文件会话（可续跑）。
   * 要显式指定内存标签用 `memoryLogRef(id)`——别自己拼字符串（前缀是保留命名空间）。
   */
  logFile?: string
  /** 会话 id；省略 ⇒ `s-<uuid>`（同时用作缺省内存标签）。 */
  sessionId?: string
  /**
   * **起始工作目录 = 边界根**（缺省 `process.cwd()`）。`run()` 会自动透传成 `env.cwd`，
   * 于是「按项目落点」的能力全部跟着它：`workflow` 工具的流程注册表
   * （`<cwd>/.daluo/workflows.jsonl`）、技能发现、子代理隔离工作树、git 事实、
   * 权限/沙箱的边界根、系统提示词里那行「工作目录」。
   *
   * **为什么收在这里**：注册表是宿主用 `createWorkflowRegistry({ cwd })` 建的。两边各传一次，
   * 就是「我注册了、模型说找不到」的全部来源。工厂给一次，宿主不必再记住 `run({ env: { cwd } })`。
   * 运行中的 `working-directory/change` 只在这个根**之内**换执行基点，不改变本值。
   */
  cwd?: string
  llm: LlmClient
  /** 决策点基座（cordis context）：插件/hook 挂在这上面。装配由调用方负责（见文件头）。 */
  decision: Context
  /** 注册工具集（tool 循环用；缺省纯文本对话）。 */
  tools?: readonly Tool[]
  /** 每次 `run()` 的缺省参数（`run()` 的 opts 逐项覆盖）。 */
  run?: SessionRunOptions
}

export interface AgentSession {
  readonly sessionId: string
  /** 生产会话时用的日志引用；内存会话下它是**标签**（`memory:<id>`）不是路径，别拿它去 `readFile`。 */
  readonly logFile: string
  /**
   * 起始工作目录（边界根），= `CreateAgentSessionOptions.cwd` 或 `process.cwd()`。
   * 宿主把它**同一个值**交给 `createWorkflowRegistry({ cwd })` 等按项目落点的能力，两处就不会漂。
   * 运行中切目录不改本值（那是 `working-directory/change` 事件里的事）。
   */
  readonly cwd: string
  /** 跑一轮（同一会话可反复调用：内存会话共享 seq，文件会话续历史）。 */
  run(prompt: string, opts?: SessionRunOptions): Promise<RunOutput>
  /** 订「本次进程新写入」的会话事件（跨多次 run）；返回退订函数。 */
  subscribe(listener: (event: SessionEvent) => void): () => void
}

/**
 * 造一个可嵌入的会话。**同步**，且**不在构造时开会话**（不读盘、不建文件）——
 * 日志由 `run()` 经 `EventLog.restore` 惰性打开，与今天 CLI / server 的时序一致。
 */
export function createAgentSession(opts: CreateAgentSessionOptions): AgentSession {
  const sessionId = opts.sessionId ?? `s-${randomUUID()}`
  const logFile = opts.logFile ?? memoryLogRef(sessionId)
  // 一个 cwd 值，三处同源：工厂选项 → 会话只读字段 → 每次 run 的 `env.cwd`。
  // 退路保留 `opts.run.env.cwd`（先有此路、后有本字段），最后才落到 `process.cwd()`。
  const cwd = opts.cwd ?? opts.run?.env?.cwd ?? process.cwd()
  const listeners = new Set<(event: SessionEvent) => void>()

  /**
   * 订阅者扇出（**稳定引用**：内存会话的日志实例只认领一次，`onAppend` 是它——换个新闭包就等于
   * 把订阅者丢了）。订阅者抛错**不影响 run**（隔离语义同 `RunRegistry.subscribe`）：
   * 一个订阅者炸了不该让整轮会话失败。
   */
  const fanout = (event: SessionEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        /* 订阅者自己的错，不外溢到 run */
      }
    }
  }

  /**
   * 内存会话的日志属**这个会话**：每次 run 前把它认领成标签当前指认的那一份 ⇒
   * 本次 run 里 `EventLog.restore(标签)` 一定落到它上面（seq 承接、订阅者跨 run 都收得到）。
   * 文件会话没有这一步——同一路径的同一份日志由磁盘本身指认。
   */
  let memoryLog: EventLog | undefined
  const bindMemoryLog = async (): Promise<void> => {
    if (!isMemoryLogRef(logFile)) return
    memoryLog ??= await EventLog.createInMemory(logFile, { onAppend: fanout })
    EventLog.adoptInMemoryLog(logFile, memoryLog)
  }

  /**
   * **会话级串行队列**（issue #59）：盘上会话并发会被跨进程写者锁拒掉（409），内存会话没有盘上那把锁 ——
   * 同一 `AgentSession` 并发两次 `run()` 会各自 `nextSeq()` 写同一份内存日志（重复 seq / 交错事件）。
   * 两种载体在这里共用一条队列：第二次 run 等第一次结束再开始（不是拒绝——同进程内等待才是对的语义）。
   * 失败不毒化队列（同 annotator 的教训）：前一次抛错也照常跑下一次。
   */
  let 队列: Promise<void> = Promise.resolve()
  const 串行 = <T>(fn: () => Promise<T>): Promise<T> => {
    const 结果 = 队列.then(fn, fn)
    队列 = 结果.then(() => undefined, () => undefined)
    return 结果
  }
  return {
    sessionId,
    logFile,
    cwd,
    run(prompt: string, runOpts: SessionRunOptions = {}): Promise<RunOutput> {
      return 串行(async () => {
      await bindMemoryLog()
      // `env` **逐键合并**（不是整块替换）：`run()` 只给 `date` 之类时，会话的 cwd 不许被吞掉。
      // 显式 `env.cwd` 仍优先——运行中换目录是既有能力（`working-directory/change` 在界内切基点），
      // 会话字段只是缺省值，不夺走逐 run 覆盖权。
      const env = { ...opts.run?.env, ...runOpts.env }
      return new AgentRunner().run({
        ...(opts.run ?? {}),
        ...runOpts,
        env: env.cwd === undefined ? { ...env, cwd } : env,
        // 会话固定的那几项放在展开之后：调用方覆盖不了它们（`SessionRunOptions` 里也已剔除）。
        prompt,
        sessionId,
        logFile,
        llm: opts.llm,
        decision: opts.decision,
        ...(opts.tools !== undefined ? { tools: opts.tools } : {}),
        onEvent: fanout,
      })
      })
    },
    subscribe(listener: (event: SessionEvent) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
