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
import { interpretNonZeroExit } from './command-semantics.ts'
import { 记录子进程 } from './orphan-reaper.ts'

/** 输出缓冲上限（超限截断尾部，保留最新——轮询关心最新进展）。 */
export const BACKGROUND_MAX_BUFFER_CHARS = 256 * 1024

/**
 * bash 后台任务的**执行态**（来源词表之一）。注意与其它来源的用词差异：
 * 这里「停了」叫 `stopped`、「失败」叫 `error`——统一映射见 `agent/task-status.ts`。
 */
export type BackgroundTaskStatus = 'running' | 'completed' | 'stopped' | 'error'

export interface BackgroundTask {
  taskId: string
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

export class BackgroundRegistry {
  private readonly tasks = new Map<string, BackgroundTask>()
  private readonly children = new Map<string, ChildProcess>()
  private seq = 0

  /** 启动后台任务（同步返回 taskId，进程异步跑）。 */
  spawn(command: string, opts: { cwd?: string; launch?: BackgroundLaunch } = {}): { taskId: string } {
    this.seq += 1
    const taskId = `task-${this.seq}`
    const task: BackgroundTask = { taskId, command, status: 'running', output: '', startedAt: new Date().toISOString() }
    this.tasks.set(taskId, task)

    const launch = opts.launch
    const child = spawn(launch?.command ?? defaultShell(), [...(launch?.args ?? []), '-c', command], {
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      // **子进程环境脱敏**（S-07；与前台 bash 同一份实现）：后台任务同样是模型起的命令
      env: scrubbedParentEnv(),
      detached: true, // 独立进程组——stop 时杀整个进程组（含孙进程：npm/test 构建树）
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
    launch?: BackgroundLaunch
  }): { taskId: string } {
    this.seq += 1
    const taskId = `task-${this.seq}`
    const task: BackgroundTask = {
      taskId, command: input.command, status: 'running', output: input.累计 ?? '', startedAt: new Date().toISOString(),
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

    const append = (chunk: Buffer): void => {
      // 持续滑动窗口：超限截断尾部（保留最新）——轮询关心最新进展，不能满后冻结丢弃后续
      task.output += chunk.toString()
      if (task.output.length > BACKGROUND_MAX_BUFFER_CHARS) {
        task.output = task.output.slice(-BACKGROUND_MAX_BUFFER_CHARS)
        task.truncated = true
      }
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (err) => {
      // spawn 失败（ENOENT 等）只发 error 不发 close——必须在此清理，否则 children/profile 泄漏。
      if (task.status === 'running') {
        task.status = 'error'
        task.output += `\n[启动失败] ${err.message}`
      }
      this.children.delete(taskId)
      if (opts.launch?.profilePath) void unlink(opts.launch.profilePath).catch(() => {})
    })
    child.on('close', (code, signal) => {
      if (task.status === 'running') {
        // 自然退出（非 stop 打断）
        // 退出码不是布尔（G2-20）：表内命令的 1 是「答案是否定」而非失败——**前台修好的语义
        // 在后台必须同款**，否则同一个 `grep` 前台成功、后台报「失败」（同一笔里两套判据=漂移）。
        const verdict =
          code !== null && code !== 0 ? interpretNonZeroExit(opts.command, code) : ({ class: 'failure' } as const)
        task.status = code === 0 || verdict.class === 'negative' ? 'completed' : 'error'
        if (verdict.class === 'negative') task.exitLabel = verdict.label
        task.exitCode = code ?? undefined
        if (signal) task.output += `\n[信号退出 ${signal}]`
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

  /** 停止运行中任务（杀整个进程组，含孙进程）；非运行中/不存在 → stopped:false。 */
  stop(taskId: string): { stopped: boolean } {
    const task = this.tasks.get(taskId)
    const child = this.children.get(taskId)
    if (!task || task.status !== 'running' || !child) return { stopped: false }
    task.status = 'stopped'
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGTERM') // 杀进程组（detached 组长 + 孙进程）
      } catch {
        child.kill('SIGTERM') // 进程组已不存在 → 退化直接杀
      }
    }
    return { stopped: true }
  }

  list(): BackgroundTask[] {
    return [...this.tasks.values()]
  }

  /**
   * 清掉**已结束**的任务条目（页面「清空」的落点；运行中的不进）。
   *
   * 为什么 registry 需要这个：后台任务是进程内运行态（原则①豁免），没有 TTL、也不进日志——
   * 进程活多久，条目就攒多久。页面把「已结束 14」清掉后，数字要真的降下来（只清 UI 等于假清）。
   *
   * @returns 清掉的条数（= 页面可据以显示「已清空 N 条」）。
   */
  clearFinished(): number {
    let removed = 0
    for (const [taskId, task] of this.tasks) {
      if (task.status === 'running') continue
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
