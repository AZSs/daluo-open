/**
 * `/subtask`：把当前对话派给**后台 fork**（`X-04`，spec/subtask.md）。
 *
 * **为什么要它**：主会话里问「另外那条路会怎样」时，唯一不污染主线的办法是**分叉**——但目前要先
 * `/exit`、再 `daluo session fork`、再 `daluo chat --resume`，三步且会中断手头的事。`/subtask` 把这
 * 三步压成一行，并且**原会话一个字都不动**。
 *
 * **三条纪律**：
 * 1. **fork 是唯一真相路径**：新会话由 `forkSession` 复制当前前缀得到（事件日志即真相），
 *    本模块不自己拼事件、不开第二份状态。所以「子任务的进度/结果」用 `daluo log` 或
 *    `daluo chat --resume <file>` 都能看——不需要额外读面。
 * 2. **进程内运行态**（豁免语义）：这里的登记表只是「本进程里谁还在跑」，进程死即灭；
 *    它**不是**会话真相（不用来 fold，也不落盘）。重启后列表为空是**对的**——
 *    子任务的产物仍在它自己的会话日志里。
 * 3. **失败要能看见**：后台跑挂了不能静默；`结局` 里留一句话，`列()` 会显示它。
 */
import type { AgentRunner, RunInput, RunOutput } from '@daluo/core'
import { EventLog, forkSession, selfContainedBoundaries } from '@daluo/core/internal'

/** 一条子任务的运行态（**进程内**，不是会话真相）。 */
export interface 子任务 {
  id: string
  /** 新会话的 id（= fork 出来的那份日志对应的会话）。 */
  会话: string
  /** 新会话的日志文件**绝对路径**（`daluo chat --resume` 直接吃它）。 */
  文件: string
  /** 派过去的那句话。 */
  提示: string
  状态: 'running' | 'done' | 'failed' | 'stopped'
  起于: string
  /** 收场时的一句话（失败原因 / 回复首行的摘要）。 */
  结局?: string
}

export interface SubtaskDeps {
  /** 源会话日志（**当前**正在聊的那份）。 */
  logFile: string
  /** 工作目录（fork 出来的新会话要落在同一个 workspace 的 sessions 目录下）。 */
  cwd: string
  /** 造新会话日志路径（注入：判据不该碰真 `.daluo/sessions`）。 */
  造新文件: (cwd: string, ts: number) => string
  /**
   * fork（注入：判据用假实现；生产走 `forkSession`）。
   *
   * **必须带 `atSeq`**（第一轮审查 P1）：源会话此刻可能停在**未闭合的 tool-call** 上（用户刚 Ctrl-C
   * 就敲 `/subtask`）。那样 fork 出来的会话续跑首轮会被 `unknown-outcome` 闸拒，而我们会把它记成
   * 「已完成」——对用户撒谎。所以调用方先算出最后一个**自包含锚点**，算不出就如实报错。
   */
  fork: (input: { sourceFile: string; newFile: string; atSeq: number }) => Promise<{ sessionId: string }>
  /** 跑一轮（注入：判据用假 runner；生产是 `new AgentRunner().run`）。 */
  跑: (input: { prompt: string; sessionId: string; logFile: string; signal: AbortSignal }) => Promise<{ reply: string; stopReason?: string }>
  /** 算出**最后一个自包含锚点**（注入：判据给固定值；生产用 `selfContainedBoundaries`）。 */
  算锚点: (file: string) => Promise<number>
  /** 现在（注入：判据要确定性的 `起于`）。 */
  now?: () => string
  /** id 生成（注入：判据要确定性的 id）。 */
  新id?: () => string
}

/** `列()` 的一行（渲染成文本：命令回执是给人看的，不返回结构）。 */
function 渲染行(t: 子任务): string {
  const 状态 = t.状态 === 'running' ? '运行中' : t.状态 === 'done' ? '已完成' : t.状态 === 'failed' ? '失败' : '已停止'
  const 尾巴 = t.结局 === undefined ? '' : ` — ${t.结局}`
  return `${t.id} [${状态}] ${t.提示.slice(0, 40)}${t.提示.length > 40 ? '…' : ''} → ${t.会话}${尾巴}`
}

export function createSubtaskBoard(deps: SubtaskDeps) {
  const 表 = new Map<string, 子任务>()
  const 中断s = new Map<string, AbortController>()
  const now = deps.now ?? ((): string => new Date().toISOString())
  let 序号 = 0
  const 新id = deps.新id ?? ((): string => `st-${String((序号 += 1))}`)

  /**
   * 起一条子任务。**同步返回 id 与去向**（后台跑），调用方不必等它跑完。
   *
   * 顺序刻意如此：**先 fork 再跑**——fork 失败（源日志坏了 / 目标已存在）就什么都不该发生，
   * 而不是「先起了个 run 再发现没有会话」（那会留下一条半截日志）。
   */
  async function 起(提示: string): Promise<子任务> {
    const id = 新id()
    const ts = Date.now()
    const 文件 = deps.造新文件(deps.cwd, ts)
    const atSeq = await deps.算锚点(deps.logFile)
    const { sessionId } = await deps.fork({ sourceFile: deps.logFile, newFile: 文件, atSeq })
    const 任务: 子任务 = {
      id, 会话: sessionId, 文件, 提示, 状态: 'running', 起于: now(),
    }
    表.set(id, 任务)
    const 中断 = new AbortController()
    中断s.set(id, 中断)
    // **不 await**：这就是「后台」。
    void deps.跑({ prompt: 提示, sessionId, logFile: 文件, signal: 中断.signal }).then(
      (r) => {
        const 任务现在 = 表.get(id)
        if (任务现在 === undefined) return
        /**
         * **成功分支也要看 abort**（第一轮审查 P0）：真 runner 被 abort 时是**正常 resolve**
         * （走的是「优雅停」而不是抛），只在成功分支判「done」会把一次被叫停的任务记成「已完成」，
         * 结局还会是半截回复或「（空回复）」——那是对用户撒谎。
         */
        if (中断.signal.aborted) {
          表.set(id, { ...任务现在, 状态: 'stopped', 结局: '被叫停（日志照旧留着）' })
          return
        }
        /**
         * **非正常停止要说出来**（第一轮审查 P1）：`budget` / `waiting` / `unknown-outcome` /
         * `compaction-failed` / `plan-unconverged` 都不是「做完了」。只写「已完成」会让用户以为
         * 结果完整——而 `unknown-outcome` 甚至是**一个事件都没跑**。
         */
        const 停因 = r.stopReason === undefined || r.stopReason === 'end' ? '' : `（停止原因：${r.stopReason}）`
        表.set(id, { ...任务现在, 状态: 'done', 结局: `${首行(r.reply)}${停因}` })
      },
      (e: unknown) => {
        const 任务现在 = 表.get(id)
        if (任务现在 === undefined) return
        表.set(id, { ...任务现在, 状态: 中断.signal.aborted ? 'stopped' : 'failed', 结局: 一句话(e) })
      },
    )
    return 任务
  }

  function 列(): string {
    if (表.size === 0) return '（本进程没有派过子任务；`/subtask <要它做的事>` 起一条）'
    return [...表.values()].map(渲染行).join('\n')
  }

  /** 停一条。**返回可读结论**（停不了也要说清为什么，别静默）。 */
  function 停(id: string): string {
    const 任务 = 表.get(id)
    if (任务 === undefined) return `没有子任务 ${id}（用 /subtask list 看）`
    if (任务.状态 !== 'running') return `子任务 ${id} 已经是「${任务.状态}」，没有可停的`
    const 中断 = 中断s.get(id)
    if (中断 === undefined) return `子任务 ${id} 没有中断通道（不该发生：登记表与中断表是一起写的）`
    中断.abort()
    return `已请求停止子任务 ${id}（它的会话日志照旧留着，可以 --resume 接着看）`
  }

  /** 收尾：把还在跑的停掉（进程退出前调，避免「说有后台任务其实早没了」）。 */
  function 收尾(): void {
    for (const 中断 of 中断s.values()) 中断.abort()
  }

  return { 起, 列, 停, 收尾 }
}

function 首行(text: string): string {
  const 行 = text.split('\n').map((l) => l.trim()).find((l) => l !== '')
  if (行 === undefined) return '（空回复）'
  return 行.length > 60 ? `${行.slice(0, 60)}…` : 行
}

function 一句话(e: unknown): string {
  const 原 = e instanceof Error ? e.message : String(e)
  return 原.length > 120 ? `${原.slice(0, 120)}…` : 原
}

/** 生产接线：真 fork + 真 runner（`chat.ts` 用它；判据注入假的）。 */
export function 生产子任务依赖(input: {
  cwd: string
  logFile: string
  runner: Pick<AgentRunner, 'run'>
  /** 其余 run 入参（llm/decision/tools/budget/...）由装配方给——这里只补 prompt/sessionId/logFile/signal。 */
  其余入参: Omit<RunInput, 'prompt' | 'sessionId' | 'logFile' | 'signal'>
  造新文件: (cwd: string, ts: number) => string
}): SubtaskDeps {
  return {
    cwd: input.cwd,
    logFile: input.logFile,
    造新文件: input.造新文件,
    /**
     * 最后一个**自包含锚点**：`selfContainedBoundaries` 来自生命周期模块（与 `forkSession` 的
     * 「completed-turn prefix」同源）。一个都没有（会话里还没跑完过任何回合）⇒ **如实报错**，
     * 不倒回「复制整份」——那会复制出半截 tool-call。
     */
    算锚点: async (file) => {
      const events = (await EventLog.restore(file)).snapshot()
      const 边界 = selfContainedBoundaries(events)
      const 末 = 边界[边界.length - 1]
      if (末 === undefined) {
        throw new Error('现在还没有一个**跑完的回合**可分叉（至少先完成一轮对话）——`/subtask` 不复制半截工具调用')
      }
      return 末
    },
    fork: async ({ sourceFile, newFile, atSeq }) => {
      const log = await forkSession({ sourceFile, newFile, atSeq })
      // 新会话的 sessionId 从 fork 出来的日志里读（`forkSession` 重写过它，不能猜）
      const 首 = log.snapshot()[0]
      return { sessionId: 首?.sessionId ?? newFile }
    },
    跑: async (p) => {
      const r: RunOutput = await input.runner.run({
        ...input.其余入参,
        prompt: p.prompt,
        sessionId: p.sessionId,
        logFile: p.logFile,
        signal: p.signal,
      })
      return { reply: r.reply, ...(r.stopReason === undefined ? {} : { stopReason: r.stopReason }) }
    },
  }
}
