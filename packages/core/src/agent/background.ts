/**
 * 后台任务 registry（spec/bash-background.md）：bash run_in_background + task_stop 的承载；**查询统一走 `task_list`**（2026-09-13）。
 * **进程内运行态（原则①豁免）**——进程死即灭、不需冷恢复，不进事件日志、不参与 fold/snapshot/compaction。
 * 模块级单例（进程级共享，对齐 sandbox 的 platformSandboxKind 模块级 cached 先例）+ reset 供测试隔离。
 * taskId 进程级递增唯一（task-1/task-2/…，非 Date.now 防同毫秒撞号）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { unlink } from 'node:fs/promises'
import { defaultShell } from './tools/shell.ts'
import { scrubbedParentEnv } from './env-scrub.ts'
import { currentHost } from './host-scope.ts'
import { interpretNonZeroExit } from './command-semantics.ts'
import { 记录子进程 } from './orphan-reaper.ts'
import { 杀pid, 杀进程组, 子孙pid快照, 进程组宽限毫秒 } from './process-group.ts'
import { StringDecoder } from 'node:string_decoder'

/** 输出缓冲上限（超限截断尾部，保留最新——轮询关心最新进展）。 */
export const BACKGROUND_MAX_BUFFER_CHARS = 256 * 1024

/**
 * bash 后台任务的**执行态**（来源词表之一）。注意与其它来源的用词差异：
 * 这里「停了」叫 `stopped`、「失败」叫 `error`——统一映射见 `agent/task-status.ts`。
 */
export type BackgroundTaskStatus = 'running' | 'completed' | 'stopped' | 'error'

export interface BackgroundTask {
  taskId: string
  /**
   * **哪个 host 起的**（`D-18` 多窗口）：一个进程里可以有多个 host（每窗口一份）。
   * 收尾必须**只停自己的** —— 否则关掉窗口 A 会把窗口 B 正在跑的长任务杀掉（实测过）。
   * 进程内单 host（CLI / 单窗口）时它是 `undefined`，行为与从前一致。
   */
  owner?: string
  /** 起它的时候跑的那条命令（**原样**，不脱敏不截断——页面/工具都要据此认出「这是哪件事」）。 */
  command: string
  status: BackgroundTaskStatus
  /** 累积的 stdout/stderr（有界，超限截断尾部）。 */
  output: string
  /** 自然退出时的 exit code（stop 杀掉时无）。 */
  exitCode?: number
  /**
   * 否定退出码的人话标签（G2-20）：`grep` 无匹配一类**不是失败**——前台/后台同一张语义表
   * （`command-semantics.ts`）；不写进 `status`（词表只有四个态），由渲染层附在状态后面。
   */
  exitLabel?: string
  /** 输出超限截断过（task_list 渲染时提示）。 */
  truncated?: boolean
  startedAt: string
  /**
   * **归属**（`N-01`）：这条任务是从哪个会话 / 哪个工作区起的。
   * 后台任务是**进程内共享**的（服务器一个进程跑多个会话），没有归属就没法把「完成通知」只发给它该去的地方
   * ——那会把 A 会话的命令文本漏进 B 会话的上下文。
   */
  sessionId?: string
  cwd?: string
}

/**
 * 拼「起它的那条命令行」（账本里记它、收尸时与 `ps` 的 `command` 比对）。
 * 只做空格拼接 —— 与 `ps -o command=` 的形状一致即可（那是同一条 argv 的两种打印）。
 */
function 命令行(可执行: string, 参数: readonly string[]): string {
  return [可执行, ...参数].join(' ')
}

/** 沙箱启动参数（bash 工具把 sandboxLaunch 结果透传进来；undefined = 平台默认 shell）。 */
export interface BackgroundLaunch {
  command: string
  args: string[]
  profilePath?: string
}

/** 收尾读数（issue #48）：`pending` = 收尾时仍在跑的任务数；`stopped` = 其中真发出终止的。 */
export interface BackgroundShutdown {
  pending: number
  stopped: number
}

/**
 * 放掉一个子进程对事件循环的持有。
 *
 * **为什么 `child.unref()` 不够**：一个 `spawn(..., { stdio: 'pipe' })` 的子进程在父进程里占**三个**
 * libuv 句柄 —— 进程 handle（等退出）与两条 stdio 管道（socket）。`ChildProcess.unref()` 只管第一个，
 * 管道仍是 ref 着的 ⇒ 只调它、进程照样被吊住（issue #48 的实测就是这么来的）。
 * 管道运行时是 `net.Socket` / `Pipe`，都有 `unref`，但 `Readable` 的类型面上没有它 ⇒ 这里按能力探测。
 */
function 释放句柄(child: ChildProcess): void {
  child.unref()
  for (const 流 of [child.stdout, child.stderr] as unknown as ({ unref?: () => void } | null)[]) 流?.unref?.()
}

export class BackgroundRegistry {
  private readonly tasks = new Map<string, BackgroundTask>()
  private readonly children = new Map<string, ChildProcess>()
  private seq = 0
  /** stop 已请求、等进程退出（issue #57）：宽限期内状态仍是 running，exit 后落 stopped。 */
  private readonly 停中 = new Set<string>()
  /** TERM→KILL 的升级定时器（exit 先到则取消）。 */
  private readonly 强杀表 = new Map<string, ReturnType<typeof setTimeout>>()

  /** 启动后台任务（同步返回 taskId，进程异步跑）。 */
  spawn(command: string, opts: {
    cwd?: string
    sessionId?: string
    /** 归属（见 `BackgroundTask.owner`）：收尾 / 列表都按它收窄。 */
    owner?: string
    launch?: BackgroundLaunch
    /**
     * **给人和模型看的**那条命令（缺省 = `command`）。
     *
     * 为什么要分开（`N-01` 第一轮审查 H1）：`bash` 工具为了 `S-01` 会在真正执行的命令前面加一段
     * shell 快照 prelude（`[ -r ... ] && . ...`），但**用户写的是后一半**。通知/`task_list` 里显示带 prelude
     * 的整串，模型会以为「我起的是这条」——而它既不是用户输入，也不是能复现的命令文本。
     */
    displayCommand?: string
  } = {}): { taskId: string } {
    this.seq += 1
    const taskId = `task-${this.seq}`
    const task: BackgroundTask = {
      taskId, command: opts.displayCommand ?? command, status: 'running', output: '', startedAt: new Date().toISOString(),
      ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
      // **归属在唯一一处取**：显式给了用它，否则从当前 host 作用域取（`D-18`）。
      // 放在 spawn 里而不是让每个调用方传 —— 否则总有人忘（第一版就是这样漏的）。
      ...((opts.owner ?? currentHost()) !== undefined ? { owner: opts.owner ?? currentHost() } : {}),
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    }
    this.tasks.set(taskId, task)

    const launch = opts.launch
    const child = spawn(launch?.command ?? defaultShell(), [...(launch?.args ?? []), '-c', command], {
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      // **子进程环境脱敏**（S-07；与前台 bash 同一份实现）：后台任务同样是模型起的命令
      env: scrubbedParentEnv(),
      /**
       * **stdin 必须 `ignore`**（`U-10` 第三轮审查 P2）：不设 stdio 时 Node 给 stdin 开**管道**，
       * 管道永不关闭 ⇒ 后台跑 `cat` 这类读 stdin 的命令**永远等不到 EOF**（实测 600ms 后仍 running，
       * 而前台同命令立即返回）。前台用的是 `['ignore','pipe','pipe']`，后台要对齐；
       * stdout/stderr 显式 `pipe`（`接上` 靠它们收输出）。
       */
      stdio: ['ignore', 'pipe', 'pipe'],
      /**
       * **独立进程组——但 Windows 除外**（`U-41`，2026-12-06）：`detached: true` 在 Windows 会以
       * `DETACHED_PROCESS` 起子进程，**控制台程序**（`powershell.exe`、WSL 的 `bash.exe`）的
       * stdout/stderr 在管道上**恒为空**（命令真跑、退出码真回、就是没有输出）⇒ 后台任务永远
       * 「跑着但没输出」。Windows 收树走 `taskkill /T`（见 `杀进程组`），不需要进程组。
       * 判据：`packages/core/test/agent/shell-output.test.ts`。
       */
      detached: process.platform !== 'win32',
      ...(process.platform === 'win32' ? { windowsHide: true } : {}),
    })
    this.接上(task, child, { command, cwd: opts.cwd, launch })
    return { taskId }
  }

  /**
   * **接管一个已经在跑的 child**（`G2-18`，spec/bash-background.md 演进节）：前台命令超时之后，
   * 那棵树**不杀**，改由后台继续收输出与状态 —— 于是「跑不完的命令」不再等于「丢掉这次运行」。
   *
   * 与 `spawn` 共用同一条接线（`接上`）：输出累计（有界）、退出码语义、孤儿账本一笔。
   */
  adopt(input: {
    command: string
    child: ChildProcess
    /** 超时前前台已经收到的输出（会并进任务输出头部）。 */
    累计?: string
    cwd?: string
    sessionId?: string
    launch?: BackgroundLaunch
    /** 归属（见 `BackgroundTask.owner`）；缺省从当前 host 作用域取。 */
    owner?: string
  }): { taskId: string } {
    this.seq += 1
    const taskId = `task-${this.seq}`
    const task: BackgroundTask = {
      taskId, command: input.command, status: 'running', output: input.累计 ?? '', startedAt: new Date().toISOString(),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      // **adopt 也要归属**（审查 P0-1）：前台超时续跑走这条路；漏了它 ⇒ 任务变成「无归属」
      // ⇒ 另一个窗口看得见、还停得掉（跨窗口串味）。
      ...((input.owner ?? currentHost()) !== undefined ? { owner: input.owner ?? currentHost() } : {}),
    }
    this.tasks.set(taskId, task)
    this.接上(task, input.child, { command: input.command, ...(input.cwd !== undefined ? { cwd: input.cwd } : {}), ...(input.launch !== undefined ? { launch: input.launch } : {}), 已退出: input.child.exitCode !== null || input.child.signalCode !== null })
    return { taskId }
  }

  /**
   * 接线：输出累计（有界滑动窗口）+ spawn 失败 + 退出（退出码语义，与前台同一张表）+ 孤儿账本一笔。
   * `spawn` 与 `adopt` 共用 —— 两处各写一遍必然漂（G2-20 那次的教训：前台修好的语义后台没跟上）。
   */
  private 接上(
    task: BackgroundTask,
    child: ChildProcess,
    opts: { command: string; cwd?: string; launch?: BackgroundLaunch; 已退出?: boolean },
  ): void {
    const taskId = task.taskId
    this.children.set(taskId, child)

    /**
     * **按流式解码**（`U-10`）：与前台 `process-group.ts` 同一条理由 —— `chunk.toString()` 在每个 chunk
     * 边界独立解码，多字节字符被切开时两边都变成 U+FFFD（静默数据损坏）。
     */
    const 解码器 = new StringDecoder('utf8')
    const 错误解码器 = new StringDecoder('utf8')
    /**
     * **stderr 单独攒一份**（`U-10` 第二轮审查 P1）：退出码语义判定要「这条命令的 stderr」才能分清
     * 「否定答案」与「命令真错了」（`git diff` 的 `error: Could not access 'HEAD'`）。
     * 第一版把 `task.output`（**整段累积输出，含之前的 stdout**）当 stderr 传进去 ⇒
     * 任何前文里出现过 `error:` 的行都会把**正常的否定答案**翻成失败，而且**前后台不一致**
     * （前台传 `e.stderr`，后台传合并输出）。这里与 stdout 分开累计（同样滑动窗口）。
     */
    let stderr累计 = ''
    /**
     * **见过的硬错样本**（P1-B）：`stderr累计` 是滑动窗口，长输出会把早期的
     * `fatal:` / `error:` 裁掉 ⇒ 判定就看不见真错了（同一命令前台判 error、后台判完成）。
     * 所以一旦命中就**留住第一条**，判定时永远带着它。
     */
    let 硬错样本 = ''
    const append = (chunk: Buffer): void => {
      // 持续滑动窗口：超限截断尾部（保留最新）——轮询关心最新进展，不能满后冻结丢弃后续
      task.output += 解码器.write(chunk)
      if (task.output.length > BACKGROUND_MAX_BUFFER_CHARS) {
        task.output = task.output.slice(-BACKGROUND_MAX_BUFFER_CHARS)
        task.truncated = true
      }
    }
    const appendErr = (chunk: Buffer): void => {
      const 文本 = 错误解码器.write(chunk)
      /**
       * **stderr 也要进 `output`**（P1-A，我上一版引入的回归）：`task.ts` / `task-list.ts` /
       * `background-notice.ts` 都靠 `output` 给模型看错误原因，只进判定缓冲的话
       * 纯 stderr 失败会显示「(无输出)」—— 比不判还坏。
       */
      task.output += 文本
      if (task.output.length > BACKGROUND_MAX_BUFFER_CHARS) {
        task.output = task.output.slice(-BACKGROUND_MAX_BUFFER_CHARS)
        task.truncated = true
      }
      stderr累计 += 文本
      if (硬错样本 === '') {
        const m = /^(?:fatal|error):.*$/mu.exec(文本)
        if (m !== null) 硬错样本 = m[0]
      }
      if (stderr累计.length > BACKGROUND_MAX_BUFFER_CHARS) {
        stderr累计 = stderr累计.slice(-BACKGROUND_MAX_BUFFER_CHARS)
      }
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', appendErr)
    /**
     * 清「stop 进行中」这笔账。
     *
     * **它不再取消 SIGKILL 定时器**（`U-10`，2026-11-27 真机探针）：`close` 只说明**组长**退了，
     * 而忽略/延迟 SIGTERM 的孙进程可能还活着 —— 那个定时器正是补刀它们的**唯一**手段。
     * 第一版在这里 `clearTimeout`，于是「补刀」在最需要它的场景里永远不触发
     * （真机：`task_stop` 报 stopped、孙进程 PPID=1 无限循环）。
     * 定时器现在**自己在触发后清账**（见 `stop()`）。
     */
    const 清Stop账 = (): boolean => this.停中.delete(taskId)
    child.on('error', (err) => {
      // spawn 失败（ENOENT 等）只发 error 不发 close——必须在此清理，否则 children/profile 泄漏。
      清Stop账()
      if (task.status === 'running') {
        task.status = 'error'
        task.output += `\n[启动失败] ${err.message}`
      }
      this.children.delete(taskId)
      if (opts.launch?.profilePath) void unlink(opts.launch.profilePath).catch(() => {})
    })
    child.on('close', (code, signal) => {
      const 是stop杀的 = 清Stop账()
      if (task.status === 'running') {
        if (是stop杀的) {
          // **进程真退出了才落 stopped**（issue #57）：这是 stop() 的唯一终态写入点。
          task.status = 'stopped'
          if (signal) task.output += `\n[信号退出 ${signal}]`
        } else {
          // 自然退出（非 stop 打断）
          // 退出码不是布尔（G2-20）：表内命令的 1 是「答案是否定」而非失败——**前台修好的语义
          // 在后台必须同款**，否则同一个 `grep` 前台成功、后台报「失败」（同一笔里两套判据=漂移）。
          const verdict =
            code !== null && code !== 0
              ? interpretNonZeroExit(opts.command, code, 硬错样本 === '' ? stderr累计 : `${硬错样本}\n${stderr累计}`)
              : ({ class: 'failure' } as const)
          task.status = code === 0 || verdict.class === 'negative' ? 'completed' : 'error'
          if (verdict.class === 'negative') task.exitLabel = verdict.label
          task.exitCode = code ?? undefined
          if (signal) task.output += `\n[信号退出 ${signal}]`
        }
      }
      this.children.delete(taskId)
      if (opts.launch?.profilePath) void unlink(opts.launch.profilePath).catch(() => {})
    })

    // **留下「我起过它」这一笔**（`G2-47`，spec/orphan-reaper.md）：daluo 自己被 SIGKILL 之后，
    // 这个后台任务会变成 PPID=1 的孤儿 —— 下次启动只有靠这本账才认得出「它是我们的」。
    // **fail-soft**：记不上不影响起任务（账本是备忘，不是真相）。
    if (child.pid !== undefined && opts.cwd !== undefined) {
      void 记录子进程(opts.cwd, {
        pid: child.pid,
        command: 命令行(opts.launch?.command ?? defaultShell(), [...(opts.launch?.args ?? []), '-c', opts.command]),
        cwd: opts.cwd,
        startedAt: task.startedAt,
        taskId,
      }, (行) => process.stderr.write(`${行}\n`))
    }
  }

  get(taskId: string): BackgroundTask | undefined {
    return this.tasks.get(taskId)
  }

  /**
   * **等这些任务出现终态**（`task_wait` 用，`P2` 回合让出）：返回时已到终态或超时/中断。
   * 进程内 25ms 轮询——**不是模型轮询**（零 LLM 调用、零工具往返）；registry 是进程内运行态
   * （原则①豁免），不落日志。
   */
  async waitFor(taskIds: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<{ done: BackgroundTask[]; pending: BackgroundTask[] }> {
    const 截止 = Date.now() + Math.max(0, timeoutMs)
    const 取样 = (): { done: BackgroundTask[]; pending: BackgroundTask[] } => {
      const 目标 = taskIds.map((id) => this.tasks.get(id)).filter((t): t is BackgroundTask => t !== undefined)
      return { done: 目标.filter((t) => t.status !== 'running'), pending: 目标.filter((t) => t.status === 'running') }
    }
    for (;;) {
      const s = 取样()
      if (s.pending.length === 0 || Date.now() >= 截止 || signal?.aborted === true) return s
      await new Promise<void>((r) => setTimeout(r, 25))
    }
  }

  /**
   * 停止运行中任务（杀整个进程组，含孙进程）；非运行中/不存在 → stopped:false。
   *
   * **不先置 stopped**（issue #57）：忽略/延迟 TERM 的进程还活着时 `task_list` 却显示「已停止」= 状态撒谎，
   * 而后台槽位按 status 计数 ⇒ 可能出现「显示 0 个在跑、实际还在跑」。
   * 对齐前台 `process-group.ts`：`SIGTERM` → 宽限（`进程组宽限毫秒`）→ `SIGKILL`；
   * `stopped` 由退出事件（`close`）在确认进程真没了之后再落定。
   *
   * **两处曾经漏掉、2026-11-27 真机探针抓出来的**（`U-10`）：
   * ① **没给子孙拍快照**：job control 会把 `cmd &` 起的进程放进**另一个进程组**，`kill(-pgid)` 收不到它；
   *   组长一死孙进程 re-parent 到 init、PPID 链断掉 ⇒ 只有这一刻的快照能找回来（前台早有这道，后台没有）。
   * ② **SIGKILL 兜底依赖已被清掉的账本**：`close` 回调会 `children.delete(taskId)`，而组长往往**先于**
   *   TERM-immune 的孙进程退出 ⇒ 定时器里 `children.get()` 拿到 undefined 就 `return`，
   *   **SIGKILL 永远发不出去**。真机复现：`task_stop` 返回 `{stopped:true}`、`task_list` 显示 stopped，
   *   而忽略 TERM 的孙进程以 PPID=1 活着。
   * 现在：快照在杀之前取，SIGKILL 用「当下捕获的 pid + 快照」无条件补刀（与前台 `收()` 同一口径）。
   */
  stop(taskId: string): { stopped: boolean } {
    const task = this.tasks.get(taskId)
    const child = this.children.get(taskId)
    if (!task || task.status !== 'running' || !child) return { stopped: false }
    if (this.停中.has(taskId)) return { stopped: true } // 幂等：重复 stop 不重复排 KILL
    this.停中.add(taskId)
    const pid = child.pid
    // **杀之前**拍快照（见上面 ①）：杀完组长之后 PPID 链就断了
    const 子孙s = pid === undefined ? [] : 子孙pid快照(pid)
    const 发 = (信号: NodeJS.Signals): void => {
      if (pid !== undefined) 杀进程组(pid, 信号)
      else child.kill(信号)
      for (const p of 子孙s) 杀pid(p, 信号)
    }
    发('SIGTERM')
    const 定时 = setTimeout(() => {
      this.强杀表.delete(taskId) // 自清账（`清Stop账` 已不再替它取消）
      // **不看 `this.children`**（见上面 ②）：那个账本在 close 时就没了，而补刀恰恰要在这之后
      if (pid !== undefined) 杀进程组(pid, 'SIGKILL')
      for (const p of 子孙s) 杀pid(p, 'SIGKILL')
    }, 进程组宽限毫秒)
    定时.unref?.()
    this.强杀表.set(taskId, 定时)
    return { stopped: true }
  }

  /**
   * 列出任务。`owner` 给了就**只列那一个 host 的**（`D-18` 多窗口：窗口只看到自己的活）；
   * 不给就是全部（CLI / 单窗口的既有行为）。
   */
  list(opts: { owner?: string } = {}): BackgroundTask[] {
    const 全 = [...this.tasks.values()]
    if (opts.owner === undefined) return 全
    /**
     * **无归属的任务两边都看得见**（`D-18`）：它们不是任何 host 起的（例如测试里直接 `spawn`，
     * 或将来别的调用方没进作用域）。把它们藏起来会让「明明起了却看不到」变成一个哑谜；
     * 归谁的都没有，所以谁也都能看见。
     */
    return 全.filter((t) => t.owner === opts.owner || t.owner === undefined)
  }

  /** 此刻仍在跑的任务数（**只读**）：`run` 收尾把它外化进结构化输出（issue #48）。 */
  runningCount(): number {
    let n = 0
    for (const task of this.tasks.values()) if (task.status === 'running') n += 1
    return n
  }

  /**
   * **收尾：终止所有仍在跑的后台任务，并放掉它们对本进程生命周期的持有**（GitHub issue #48，
   * `spec/bash-background.md` 决策 8）。
   *
   * **要解决什么**：后台任务是进程内运行态（豁免条款：进程死即灭、不承诺跨进程续跑），可它的子进程是
   * `detached: true` + 管道 stdio 起的**活句柄** —— 只要它们在，Node 的事件循环就不空。于是 `daluo run`
   * 把结果打完、日志落完、结构化输出写完，**进程仍不退出**，一直吊到最长那条后台命令自然结束
   * （实测：`duration_ms=118ms` 的 run 墙钟 **60388ms**，尾巴 = 后台 `sleep 60`）。后果不只是墙钟：
   * 外部按预算留了余量的硬超时一旦 SIGKILL，收尾那一步（补丁 / 会话导出）被跳过 —— 「停得下来」
   * 的收益当场作废。
   *
   * **做法**（等价于逐个 `task_stop`，与 `task_stop` 走同一段 `stop()`）：
   * ① 对每个运行中任务发 SIGTERM 收整个进程组；
   * ② 宽限期后对还在的进程组补 SIGKILL —— 有的进程会挂空 SIGTERM。定时器 **unref**：它没有资格
   *    为本该退出的进程续命；本进程若已先退，这一步自然不发生（那时子进程成了孤儿，归 `G2-47`
   *    「下次启动收尸」）。
   * ③ `unref()` 子进程与两条 stdio 管道 —— **这一条才是「不再被吊住」的保证**：即使某个子进程一时
   *    死不掉，也不会把本进程钉在这里。
   *
   * 幂等（再调一次 `pending=0`）。返回值是**收尾前**的读数，供入口外化给宿主（「这次停止有没有留下尾巴」）。
   */
  /**
   * 收尾：停掉**在跑的**后台任务。
   *
   * **`owner` 给了就只停那一个 host 的**（`D-18`）：多窗口下关窗口 A 不许杀掉窗口 B 正在跑的活
   * （实测过：不加归属时 `A.close()` 会把全体任务变 `stopped`）。
   */
  shutdown(opts: { owner?: string } = {}): BackgroundShutdown {
    /**
     * 收尾的收窄口径与 `list` **一致**：自己的 + **无归属的**。
     * 无归属的既然谁也都能看见，就由**先关的那个 host** 收走（否则它会一直挂着，把进程吊住）。
     */
    const 在跑 = [...this.tasks.values()].filter(
      (t) => t.status === 'running' && (opts.owner === undefined || t.owner === opts.owner || t.owner === undefined),
    )
    const 组: number[] = []
    /** 幸存到收尾的**子孙**快照（`U-10`：job control 另开组的那些 `kill(-pgid)` 收不到）。 */
    const 孙们: number[] = []
    for (const task of 在跑) {
      const child = this.children.get(task.taskId)
      if (child?.pid === undefined) continue
      组.push(child.pid)
      孙们.push(...子孙pid快照(child.pid))
    }
    let stopped = 0
    for (const task of 在跑) if (this.stop(task.taskId).stopped) stopped += 1
    /**
     * **句柄释放也只碰自己的**（审查 P2）：原来对**全体** children 释放句柄 ——
     * A 的关闭会去 `unref` B 的子进程与管道（不杀进程，但动别人的句柄）。
     */
    const 自己的id = new Set(在跑.map((t) => t.taskId))
    if (自己的id.size > 0) {
      if (组.length > 0 || 孙们.length > 0) {
        setTimeout(() => {
          for (const pid of 组) 杀进程组(pid, 'SIGKILL')
          for (const pid of 孙们) 杀pid(pid, 'SIGKILL')
        }, 进程组宽限毫秒).unref?.()
      }
      for (const [taskId, child] of this.children) {
        if (自己的id.has(taskId)) 释放句柄(child)
      }
    }
    return { pending: 在跑.length, stopped }
  }

  /**
   * 清掉**已结束**的任务条目（页面「清空」的落点；运行中的不进）。
   *
   * 为什么 registry 需要这个：后台任务是进程内运行态（原则①豁免），没有 TTL、也不进日志——
   * 进程活多久，条目就攒多久。页面把「已结束 14」清掉后，数字要真的降下来（只清 UI 等于假清）。
   *
   * @returns 清掉的条数（= 页面可据以显示「已清空 N 条」）。
   */
  clearFinished(opts: { owner?: string } = {}): number {
    let removed = 0
    for (const [taskId, task] of this.tasks) {
      if (task.status === 'running') continue
      /**
       * **按归属收窄**（审查 P1）：一个窗口点「清空」不许删掉另一个窗口的已完成条目 ——
       * 那不只是"看不见"：完成通知是在**下一次请求边界**注入的，被清掉就**静默丢结果**。
       * 口径与 `list` / `shutdown` 一致：自己的 + 无归属的。
       */
      if (opts.owner !== undefined && task.owner !== opts.owner && task.owner !== undefined) continue
      this.tasks.delete(taskId)
      this.children.delete(taskId)
      removed += 1
    }
    return removed
  }
}

let singleton: BackgroundRegistry | undefined

/** 进程级单例（进程内所有会话共享；进程死即灭——豁免语义）。 */
export function backgroundRegistry(): BackgroundRegistry {
  if (!singleton) singleton = new BackgroundRegistry()
  return singleton
}

/** 重置单例（测试隔离用）。 */
export function resetBackgroundRegistry(): void {
  singleton = undefined
}
