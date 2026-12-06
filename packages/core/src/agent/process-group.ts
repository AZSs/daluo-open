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
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

/** 宽限期：先 `SIGTERM` 给机会收尾，再 `SIGKILL` 兜底。 */
export const 进程组宽限毫秒 = 250

/** 杀一个**进程组**（组不存在就退化杀那个 pid）；清不掉**不抛**（清不掉不该改变工具结果）。 */
export function 杀进程组(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  /**
   * **Windows 没有进程组**（`process.kill(-pid)` 直接抛）：只能靠 `taskkill /T` 连子树一起收。
   * 第一版这里只有 POSIX 分支 ⇒ Windows 上「超时收整棵树」是**空操作**，`powershell.exe`
   * 派生的子进程会留在系统里（`T-03` 第二轮审查 P1）。同步派发，不等结果（`taskkill` 很快）。
   */
  if (process.platform === 'win32') {
    try {
      const 强制 = signal === 'SIGKILL' ? ['/F'] : []
      // `spawnSync` 而不是 `exec`：这里在超时收尾路径上，不该等回调也不该抛。
      spawnSync('taskkill', ['/PID', String(pid), '/T', ...强制], { stdio: 'ignore', timeout: 5_000 })
      return
    } catch {
      /* 已经退干净了 */
    }
  }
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
  /**
   * 超时那一刻**交给后台接管**了（`G2-18`，spec/bash-background.md 演进节）：进程**还活着**，
   * 输出由后台任务继续收 —— 调用方据此回给模型 taskId 与查输出的方式。
   */
  已转后台?: { taskId: string }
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
    /**
     * 刚起好（拿到 pid）时回调一次。两个消费方：
     * ①孤儿账本（`G2-47`，用 `pid` 记「我起过它」）；②**单独停这一条**（`G2-44`：把 `收` 交出去，
     * 让「停某一条命令」与「超时收树」走**同一段代码** —— 两套收树逻辑迟早会有一套漏掉孙子进程）。
     */
    on起?: (info: { pid: number; 收: () => void; 收过: () => boolean }) => void
    /**
     * 边跑边推（`G2-44`）：每收到一块就回调一次（stdout/stderr 分开）。
     * **与 `交接超时` 正交**：交接出去之后后台 registry 自己接着收（它有自己的输出回调）。
     */
    on块?: (块: { 流: 'stdout' | 'stderr'; 文本: string }) => void
    /**
     * 到点了但**先别杀**（`G2-18`）：把 `child` 交给后台接管；返回 taskId = 已接管（不再收树），
     * 返回 undefined/缺省 = 按 `G2-46` 收树（原行为）。
     */
    交接超时?: (child: ChildProcess, 累计输出: string) => string | undefined
  },
): Promise<前台执行结果> {
  return new Promise((resolve, reject) => {
    // 用 `spawn` 自己收流（不是 `execFile`）：转后台时要把**已经收到的那部分输出**一起交出去，
    // 而 `execFile` 的输出只在退出时才给（`G2-18` 的硬前置）。
    const child = spawn(file, [...args], {
      env: opts.env,
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      /**
       * **Windows 上不许 `detached`**（`U-41`，2026-12-06 用户报障「stdout/stderr 恒为空」）。
       *
       * `detached: true` 在 Windows 走 `DETACHED_PROCESS`，**控制台程序**在这种进程里拿不到可用的
       * std 句柄：实测 `powershell.exe -Command 'Write-Output hello'`、
       * `C:\Windows\System32\bash.exe -c 'printf ok'`（WSL 的 bash）**输出全空** ——
       * 而命令真跑了、退出码真回、重定向写的文件内容也对。原生 `node.exe` 与 Git 的 MSYS bash
       * 不受影响，所以这个洞只在「PATH 落到 WSL bash」或「用 powershell 工具」时露出来 ——
       * 打包好的桌面端从 Explorer 起，PATH 里 `C:\Windows\system32` 在 Git 前面，
       * 于是**两条 shell 工具同时变瞎**（模型只能靠读文件、看退出码猜）。
       *
       * 而 Windows 收树**压根不靠进程组**：{@link 杀进程组} 在 win32 走 `taskkill /PID <pid> /T`
       * （按父链遍历，与 detached 无关）。detached 在这里一分钱好处没有，只有这个副作用。
       * `windowsHide` 顺手把「命令一闪一个黑框」也去掉（`DETACHED_PROCESS` 会新开一个 console）。
       */
      detached: process.platform !== 'win32',
      ...(process.platform === 'win32' ? { windowsHide: true } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let 收过 = false
    let 我们自己收的 = false
    let 已交接 = false
    let 完了 = false
    const 收 = (): void => {
      if (收过 || child.pid === undefined) return
      收过 = true
      我们自己收的 = true
      const pid = child.pid
      const 子孙s = 子孙pid快照(pid)
      收掉(pid, 子孙s, 'SIGTERM')
      const 定时 = setTimeout(() => 收掉(pid, 子孙s, 'SIGKILL'), 进程组宽限毫秒)
      定时.unref?.()
    }
    const 累计 = (): string => (stderr === '' ? stdout : `${stdout}\n[stderr]\n${stderr}`)
    const 定时器 = setTimeout(() => {
      // ① 能交接就交接（进程活着、输出继续由后台收）；② 交不出去才收树（G2-46）
      const taskId = opts.交接超时?.(child, 累计())
      if (taskId !== undefined) {
        已交接 = true
        if (!完了) resolve({ stdout, stderr, 已转后台: { taskId } })
        return
      }
      收()
    }, opts.timeoutMs)
    定时器.unref?.()
    const 清定时 = (): void => clearTimeout(定时器)
    /**
     * **按流式解码**（`U-10`，2026-11-27 真机探针）：`chunk.toString()` 在每个 chunk 边界独立解码，
     * 一个多字节字符（CJK 3 字节 / emoji 4 字节）**被切在两个 chunk 之间时两边都解成 U+FFFD** ——
     * 静默数据损坏（实测：900k 个 CJK 字符的输出里出现 70 个替换符）。
     * `StringDecoder` 会把不完整的多字节尾巴**留到下一个 chunk**，这是它存在的全部理由。
     */
    const stdout解码 = new StringDecoder('utf8')
    const stderr解码 = new StringDecoder('utf8')
    child.stdout?.on('data', (chunk: Buffer) => {
      const 文本 = stdout解码.write(chunk)
      stdout += 文本
      opts.on块?.({ 流: 'stdout', 文本 })
      if (stdout.length + stderr.length > opts.maxBuffer) {
        清定时()
        收()
        if (!完了) reject(Object.assign(new Error('stdout maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout, stderr }))
        完了 = true
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const 文本 = stderr解码.write(chunk)
      stderr += 文本
      opts.on块?.({ 流: 'stderr', 文本 })
      if (stdout.length + stderr.length > opts.maxBuffer) {
        清定时()
        收()
        if (!完了) reject(Object.assign(new Error('stderr maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout, stderr }))
        完了 = true
      }
    })
    child.on('error', (error) => {
      清定时()
      if (完了) return
      完了 = true
      reject(Object.assign(error, { stdout, stderr }))
    })
    child.on('close', (code, signal) => {
      清定时()
      opts.signal?.removeEventListener('abort', 收)
      if (完了) return
      完了 = true
      if (已交接) return // 交接后的收尾归后台 registry（它也会看到同一个 close）
      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }
      // 形状对齐 `execFile` 的 error（上层读 killed / code / signal / stdout / stderr）
      const error = Object.assign(new Error(`Command failed: ${file} ${args.join(' ')}`), {
        code, signal, killed: 我们自己收的, stdout, stderr,
      })
      reject(error)
    })
    opts.signal?.addEventListener('abort', 收, { once: true })
    if (child.pid !== undefined) opts.on起?.({ pid: child.pid, 收, 收过: () => 收过 })
  })
}
