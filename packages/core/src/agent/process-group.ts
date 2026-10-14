/**
 * **前台命令的进程组纪律**（`G2-46`，spec/bash-background.md 演进节）。
 *
 * **实测缺口**（本片开工前的探针）：`bash -c 'sleep 25 & sleep 25'` 以 400ms 超时跑 ——
 * 工具如实报「killed (timeout)」，但**两个 `sleep 25` 都活着、PPID=1**（成了孤儿）。
 * 原因：`execFile` 的超时只对**直接子进程**（那层 shell）发信号，孙进程（`npm test` 的 worker、
 * 命令里自己 `&` 起的后台件）留在原地 —— 它们会一直占着 CPU/端口/文件锁，而**没有任何一层知道**。
 *
 * 口径（与 `background.ts` 的既有做法**同一套**：`detached` + 杀 `-pid` 进程组）：
 * - 进来就 `detached: true`（自成进程组，组长 = 这层 shell）；
 * - **只在超时 / 外部中断时扫组**：`SIGTERM` 全组 → 宽限期后 `SIGKILL` 全组；
 * - **正常退出不动孙子**：命令自己 `&` 起的后台件是有意为之（`npm run dev &`），杀了是毁人家的工作；
 * - 组不存在（已经全退）⇒ 退化直接杀那个 pid；再失败就算了（**清不掉不该把工具结果变成另一种错**）。
 */
import { execFile, execFileSync, type ChildProcess } from 'node:child_process'

/** 宽限期：先 `SIGTERM` 给机会收尾，再 `SIGKILL` 兜底。 */
export const 进程组宽限毫秒 = 250

/** 杀一个**进程组**（组不存在就退化杀那个 pid）；清不掉**不抛**（清不掉不该改变工具结果）。 */
export function 杀进程组(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      /* 已经退干净了 */
    }
  }
}

export interface 前台执行结果 {
  stdout: string
  stderr: string
}

/** 杀一个 pid（清不掉不抛）。 */
export function 杀pid(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  try {
    process.kill(pid, signal)
  } catch {
    /* 已经退干净了 */
  }
}

/**
 * `根pid` 的**子孙** pid 快照（`ps -Ao pid=,ppid=` + 自根向下 BFS）。
 *
 * **为什么必须有这一步**（本片实测）：只杀进程组**不够** —— zsh 的 job control 会把 `cmd &`
 * 起的那件放**另一个进程组**（实测：shell 在 pgid 71927，后台作业在 pgid 71925）⇒ `kill(-shell)` 收不到它。
 * 而一旦那层 shell 先死，孙进程会被 **re-parent 到 init**，PPID 链断掉 ⇒ 想再找它们只能靠**超时那一刻**
 * 的快照。取不到 `ps`（非 POSIX / 被禁）就返回空 —— 那时退化成「只杀组」，如实写在残余里。
 */
export function 子孙pid快照(根pid: number): number[] {
  let 表: string
  try {
    // eslint 无关：这里必须调系统 ps（Node 没有「列子孙」的原生 API）
    表 = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' })
  } catch {
    return []
  }
  const 子们 = new Map<number, number[]>()
  for (const 行 of 表.split('\n')) {
    const [pidS, ppidS] = 行.trim().split(/\s+/)
    const pid = Number(pidS)
    const ppid = Number(ppidS)
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue
    子们.set(ppid, [...(子们.get(ppid) ?? []), pid])
  }
  const 出: number[] = []
  const 队列 = [...(子们.get(根pid) ?? [])]
  while (队列.length > 0) {
    const pid = 队列.shift()!
    出.push(pid)
    队列.push(...(子们.get(pid) ?? []))
  }
  return 出
}

/** 收掉一棵树：先杀组（组长 + 组内成员），再补**快照里的子孙**（job-control 另开组的那些）。 */
function 收掉(pid: number, 子孙s: readonly number[], signal: NodeJS.Signals): void {
  杀进程组(pid, signal)
  for (const p of 子孙s) 杀pid(p, signal)
}

/**
 * 跑一条前台命令（`bash -c` 那一路）并保证**超时/中断时不留孤儿**。
 *
 * 与 `promisify(execFile)` 的差别只有两条：**自己管截止时间**（`execFile` 的 `timeout` 只对直接子进程发信号，
 * 而我们必须在「树还完整」的**那一刻**先做子孙快照），以及超时/中断后的**两段式收树**
 * （`SIGTERM` 全组 + 快照子孙 → 宽限期后 `SIGKILL`）。其余（`maxBuffer` / `env` / `cwd` /
 * 抛出的 error 形状含 `killed`/`code`/`stdout`/`stderr`）与原来一致 —— 上层（bash 工具的退出码语义表、
 * 假绿检测、沙箱收尾）读的就是那套形状。
 */
export function 前台执行(
  file: string,
  args: readonly string[],
  opts: {
    timeoutMs: number
    maxBuffer: number
    env: NodeJS.ProcessEnv
    cwd?: string
    signal?: AbortSignal
    /** 刚起好（拿到 pid）时回调一次 —— 调用方用它把「我起过它」记进孤儿账本（`G2-47`）。 */
    on起?: (pid: number) => void
  },
): Promise<前台执行结果> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    let 我们自己收的 = false
    let 收过 = false
    const 收 = (): void => {
      if (收过 || child.pid === undefined) return
      收过 = true
      我们自己收的 = true
      const pid = child.pid
      const 子孙s = 子孙pid快照(pid)
      收掉(pid, 子孙s, 'SIGTERM')
      const 定时 = setTimeout(() => 收掉(pid, 子孙s, 'SIGKILL'), 进程组宽限毫秒)
      定时.unref?.() // 别因为这条定时器把进程吊着
    }
    const 定时器 = setTimeout(收, opts.timeoutMs)
    定时器.unref?.()
    const 清定时 = (): void => clearTimeout(定时器)
    opts.signal?.addEventListener('abort', 收, { once: true })
    try {
      child = execFile(file, [...args], {
        maxBuffer: opts.maxBuffer,
        env: opts.env,
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
        // 自成进程组：超时/中断时才能先按组收一层（ExecFileOptions 的类型没写 detached，
        // 但它是 spawn 选项、execFile 原样透传）
        detached: true,
      } as import('node:child_process').ExecFileOptions & { detached: boolean },
      (error: import('node:child_process').ExecFileException | null, stdout: string | Buffer, stderr: string | Buffer) => {
        清定时()
        opts.signal?.removeEventListener('abort', 收)
        if (error !== null) {
          // 我们自己收的 ⇒ 补上 `killed`/`signal`（上层据此渲染「killed (timeout)」并**不**把
          // 否定退出码当答案 —— 见 bash 工具的 catch）
          reject(我们自己收的
            ? Object.assign(error, { killed: true, signal: 'SIGTERM', stdout: String(stdout), stderr: String(stderr) })
            : Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }))
          return
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) })
      })
    } catch (error) {
      清定时()
      reject(error)
      return
    }
    if (child.pid !== undefined) opts.on起?.(child.pid)
  })
}
