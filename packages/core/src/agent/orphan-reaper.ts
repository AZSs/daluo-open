/**
 * 孤儿进程「**下次启动先收尸**」（`G2-47`，spec/orphan-reaper.md）。
 *
 * **要解决什么**：`run_in_background` 起的那些长任务，在 daluo 自己被杀（SIGKILL / 断电 / 强退）之后会
 * 变成孤儿（PPID=1）继续跑 —— 占着端口、CPU、文件锁。`G2-46` 收的是「前台超时/中断」那一类；
 * **父进程被 SIGKILL 这一类的遗留只能在下次启动时收**（当场的我们根本来不及做任何事）。
 *
 * **绝不盲杀**（这是本模块的全部难点）。收尸**只对账本里记过的 pid** 动手，且要**三重对上**才杀：
 * ① 这个 pid 现在还活着；② 它 **PPID=1**（父确实没了 —— 父还在只是说明任务正常跑着，不该我们收）；
 * ③ `命令行` 与 `cwd` 都与**起它时记下的那份**对得上（防 **PID 复用**：pid 被别的进程拿去用了，
 * 照老记录去杀就是误杀）。任一条不过 ⇒ **收手**，记进报告（`保留`/`跳过`），绝不「大概是它」。
 *
 * 账本是**旁路**（`<cwd>/.daluo/processes.jsonl`，append-only）：记不上**不打断**起任务（起任务才是主流程），
 * 收尸失败**不抛**（下次启动再试）。它是「我们起过什么」的备忘，不是真相 —— 缺了它只是不收，不会杀错。
 */
import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, readFile } from 'node:fs/promises'

import { 原子写文件 } from './tools/atomic-write.ts'
import { realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { 读进程信息 } from './proc-info.ts'
import { 杀pid, 进程组宽限毫秒 } from './process-group.ts'
import { safeSideChannel } from '../session/storage/side-channel.ts'

export interface 子进程记录 {
  pid: number
  /** 起它时的命令行（可执行 + 参数，原样；收尸时用它做 PID 复用判定）。 */
  command: string
  /** 起它时的工作目录（收尸时用它做归属判定）。 */
  cwd: string
  startedAt: string
  /** 关联的 taskId（背景任务；报告里点名用）。 */
  taskId?: string
}

export interface 收尸报告 {
  /** 真收掉的（三重判定全过）。 */
  收掉的: { pid: number; command: string; taskId?: string }[]
  /** 记录里的 pid 早就不在了 —— 正常收尾，清账即可。 */
  已消失: number
  /** 收手没动的（带原因），记录**留着**（下次再看）。 */
  保留: { pid: number; 原因: string }[]
  /** 账本读不出来（不存在/为空）时为 true —— 不是错，是「没什么好收的」。 */
  无账本?: boolean
}

/**
 * 两个路径写的是不是**同一个目录**：先各自 `realpathSync` 再比（取不到就退化 `resolve`）。
 *
 * 为什么必须归一：`lsof`/`/proc` 给的是**真身**（macOS 上 `/var/…` → `/private/var/…`），而记录里的
 * cwd 是**产品当时给的写法** —— 只比字符串会把合法归属判成「不属于这个工作区」，于是该收的收不掉
 * （方向是安全的，但等于这条判据废掉）。这与 `G3-43` 会话工作目录那一笔是同一类坑。
 */
function 同目录(a: string, b: string): boolean {
  const 归一 = (p: string): string => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
  return 归一(a) === 归一(b)
}

/** 孤儿账本路径（与 `daluo gc` 的节流书签同层：`<cwd>/.daluo/`）。 */
export function 孤儿账本路径(cwd: string): string {
  return join(cwd, '.daluo', 'processes.jsonl')
}

/** 记一笔「我起了这个 pid」（**fail-soft**：记不上只出声不打断 —— 记账不是主流程）。 */
export async function 记录子进程(cwd: string, 记录: 子进程记录, 报警?: (行: string) => void): Promise<void> {
  const 文件 = 孤儿账本路径(cwd)
  // **旁路纪律**（`spec/side-channel-fail-safe.md`，G3-32）：走 `safeSideChannel` —— 写不进去
  // 只降级 + 出声，绝不打断起任务（记账不是主流程）。
  await safeSideChannel(
    '孤儿账本追加',
    async () => {
      await mkdir(dirname(文件), { recursive: true })
      await appendFile(文件, `${JSON.stringify(记录)}\n`, 'utf8')
    },
    报警 !== undefined ? (行) => 报警(行) : undefined,
  )
}

/** 读账本（坏行**跳过并计数** —— 一行坏字不该把整本账作废）。 */
async function 读账本(文件: string): Promise<{ 记录s: 子进程记录[]; 坏行: number }> {
  let 原文: string
  try {
    原文 = await readFile(文件, 'utf8')
  } catch {
    return { 记录s: [], 坏行: 0 }
  }
  const 记录s: 子进程记录[] = []
  let 坏行 = 0
  for (const 行 of 原文.split('\n')) {
    if (行.trim() === '') continue
    try {
      const v = JSON.parse(行) as 子进程记录
      if (typeof v.pid === 'number' && typeof v.command === 'string' && typeof v.cwd === 'string') 记录s.push(v)
      else 坏行 += 1
    } catch {
      坏行 += 1
    }
  }
  return { 记录s, 坏行 }
}

/**
 * 收一遍尸。**默认真收**（`干跑: true` 只报告）。
 *
 * 判定三条全过才杀（见文件头）；杀法是**先 TERM 再 KILL**（宽限期给进程自己收尾的机会）。
 * 返回值里 `保留` 的那些**留在账本里**，下次启动再看。
 */
/** 一个 pid 现在属于哪个**进程组**（POSIX `ps -o pgid=`；取不到 → `undefined`）。 */
export function 读进程组号(pid: number): number | undefined {
  let 出: string
  try {
    出 = execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 })
  } catch {
    return undefined
  }
  const n = Number(出.trim())
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** 某个进程组里**还活着**的 pid 列表（`ps -Ao pid=,pgid=`；取不到 → `undefined`，调用方据此退化）。 */
export function 组内成员(pgid: number): number[] | undefined {
  let 出: string
  try {
    出 = execFileSync('ps', ['-Ao', 'pid=,pgid='], { encoding: 'utf8', timeout: 5000 })
  } catch {
    return undefined
  }
  const 名单: number[] = []
  for (const 行 of 出.split('\n')) {
    const [pid列, pgid列] = 行.trim().split(/\s+/)
    if (pid列 === undefined || pgid列 === undefined) continue
    if (Number(pgid列) === pgid) 名单.push(Number(pid列))
  }
  return 名单
}

/**
 * 这一批记录能不能按**进程组**收（`2026-12-04` 第三轮对抗）。
 *
 * **安全门**（比功能更要紧）：`pgid` 等于**本进程自己所在的组**时，`kill(-pgid)` 会把 daluo/测试进程一起收掉。
 * 所以只要命中下面任一条就**退回只杀单个 pid**（宁可收不干净，也不许误杀自己）：
 * - 取不到 pgid（非 POSIX / ps 不可用）；
 * - pgid 就是本进程的组；
 * - pgid 等于本进程 pid（自己就是组长）。
 */
export function 安全门(pgid: number | undefined, 自己的组: number | undefined): boolean {
  // **不知道自己属于哪个组时，必须拒绝按组收**（2026-12-04 第四轮对抗打出的洞）：第一版是
  // `自己的组 === undefined || 自己的组 !== pgid` —— 取不到自己的组号就**放行**，而「不知道」正意味着
  // 无法排除「pgid 就是我们自己的组」，那一发 `kill(-pgid)` 会把 daluo/测试进程连同收掉。
  // 安全门的默认值只能是**否**。
  if (pgid === undefined) return false
  if (pgid === process.pid) return false
  if (自己的组 === undefined) return false
  return 自己的组 !== pgid
}

export function 组收安全(pgid: number | undefined): pgid is number {
  return 安全门(pgid, 读进程组号(process.pid))
}

/**
 * 等**整个组**收干净：记录的那个 pid 消失，**且** `pgid` 里没有别的成员了
 * （旧版只看记录 pid 一个，于是「组长死了、组里忽略 TERM 的孙进程还活着」会被当成收掉并清账）。
 */
export function 组收干净(本人没了: boolean, 成员: readonly number[] | undefined, 按组: boolean): boolean {
  if (!本人没了) return false
  // 不能按组验 ⇒ 只能以「本 pid 没了」为准（残余如实记在 spec 里）
  if (!按组) return true
  // 成员查不到（ps 不可用）⇒ 同样退化成「本 pid 没了」：宁可不收，也不许拿不准的消息当收干净
  if (成员 === undefined) return true
  return 成员.length === 0
}

async function 等组退出(pid: number, pgid: number | undefined, 毫秒: number): Promise<boolean> {
  const 截止 = Date.now() + 毫秒
  const 按组 = 组收安全(pgid)
  for (;;) {
    const 本人没了 = 读进程信息(pid) === undefined
    const 成员 = 本人没了 && 按组 && pgid !== undefined ? 组内成员(pgid) : undefined
    if (组收干净(本人没了, 成员, 按组)) return true
    if (Date.now() >= 截止) return false
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** 杀一个**进程组**（安全门在外面把关；这里只负责发信号，清不掉不抛）。 */
function 杀组(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal)
  } catch {
    /* 组已经空了 */
  }
}

export async function 收孤儿(
  cwd: string,
  opts: { 干跑?: boolean; on收?: (行: string) => void } = {},
): Promise<收尸报告> {
  const 文件 = 孤儿账本路径(cwd)
  const { 记录s, 坏行 } = await 读账本(文件)
  const 报告: 收尸报告 = { 收掉的: [], 已消失: 0, 保留: [] }
  if (记录s.length === 0 && 坏行 === 0) 报告.无账本 = true
  const 留下: 子进程记录[] = []
  for (const 记录 of 记录s) {
    const 信息 = 读进程信息(记录.pid)
    if (信息 === undefined) {
      报告.已消失 += 1 // 正常收尾（或早被系统清了）⇒ 清账
      continue
    }
    if (信息.ppid !== 1) {
      报告.保留.push({ pid: 记录.pid, 原因: `父进程还在（ppid=${信息.ppid}）——任务可能正常跑着` })
      留下.push(记录)
      continue
    }
    if (信息.command !== 记录.command) {
      报告.保留.push({ pid: 记录.pid, 原因: `命令行对不上（记录「${记录.command}」，现在「${信息.command}」）——疑似 PID 复用，不动` })
      留下.push(记录)
      continue
    }
    if (信息.cwd !== undefined && !同目录(信息.cwd, 记录.cwd)) {
      报告.保留.push({ pid: 记录.pid, 原因: `工作目录对不上（记录「${记录.cwd}」，现在「${信息.cwd}」）——不属于这个工作区，不动` })
      留下.push(记录)
      continue
    }
    if (opts.干跑 === true) {
      报告.保留.push({ pid: 记录.pid, 原因: '干跑：三条判定都过，只是没动手' })
      留下.push(记录)
      continue
    }
    /**
     * **按进程组收、并 TERM → 宽限 → KILL**（`2026-12-04` 外部审计 `session-truth.md` 第 4 条）：
     * 后台任务是 `detached: true` 起的（`background.ts:141`），记录里的 pid 就是**组长**——只对它
     * `process.kill(pid)` 会留下孙进程（`npm test` 的 worker 树、命令里自己 `&` 的件），它们随即
     * 被 re-parent 到 init，再没有任何一层知道它们。前台/后台的既有纪律见 `process-group.ts:22`。
     *
     * 第二处改正：原来**发完信号就算收掉**（`catch` 里还注释「当成收掉了」）——恰好在这几毫秒里
     * 退掉才是真收掉，忽略 `SIGTERM` 的进程则明明还活着、账却已经删了 ⇒ 下次启动再也不收它，
     * 它会一直占着端口直到机器重启。现在**只认「已经不在」**：KILL 之后仍在就留在账本里并出声。
     */
    // 组号在**杀之前**取：组长一死就查不到了（而我们要等的正是「组里还有没有别人」）
    const pgid = 读进程组号(记录.pid)
    const 按组 = 组收安全(pgid)
    /**
     * **按组时只用 `杀组(pgid)`，不再调 `杀进程组(记录.pid)`**（第四轮对抗打出的第二个洞）：
     * `杀进程组` 内部先 `kill(-pid)` —— 若账本里的 pid 恰好是**我们自己所在组的组长**
     * （detached 失效、账本被手工改坏等异常），那一发就直接打到自己的组，安全门拦得住 `杀组`
     * 却拦不住它。不按组时用 `杀pid`（只发那一个），同样不碰 `-pid`。
     */
    const 发 = (signal: NodeJS.Signals): void => {
      if (按组) 杀组(pgid, signal)
      else 杀pid(记录.pid, signal)
    }
    发('SIGTERM')
    if (!(await 等组退出(记录.pid, pgid, 进程组宽限毫秒))) {
      发('SIGKILL')
      if (!(await 等组退出(记录.pid, pgid, 进程组宽限毫秒))) {
        报告.保留.push({ pid: 记录.pid, 原因: `TERM→KILL 之后仍在（可能被更高权限持有）—— 账留着，下次再收` })
        留下.push(记录)
        continue
      }
    }
    报告.收掉的.push({ pid: 记录.pid, command: 记录.command, ...(记录.taskId !== undefined ? { taskId: 记录.taskId } : {}) })
    opts.on收?.(`[daluo] 收掉上次遗留的孤儿进程 pid ${记录.pid}（${记录.command}${记录.taskId !== undefined ? `，${记录.taskId}` : ''}）`)
    // 从账本里去掉（不留在账上，免得下次再收一遍）
  }
  /**
   * **账本没变化就不写**（`D-04` 期间发现的系统性 flake 根因）。
   *
   * 原来看似无害（「写一遍同样的内容」），实际有两个代价：
   * ① 每次 CLI/serve 启动都多一次「建 tmp + rename」——而测试会在超时清理时 `rm -r` 掉临时目录，
   *    **tmp 文件刚好在那几毫秒里出现 ⇒ `ENOTEMPTY`**（`serve` / `session-setup` / `permission-mode`
   *    三个测试文件先后撞到，全在工作树里刷红，单跑恒绿）；
   * ② 没有 `daluo gc` 时它每次启动都重写整本账，属于白做的 IO。
   *
   * 判定很直接：**收掉的是不是 0 条**（`报告.收掉的` + `已消失` 都不动账本；只有真收掉/真回收才写）。
   */
  const 有变化 = 报告.收掉的.length > 0 || 留下.length !== 记录s.length
  if (opts.干跑 !== true && 有变化) {
    // 清账失败不算错：下次启动会再判一遍（判定是幂等的）—— 同样走旁路 seam，降级 + 出声
    /**
     * **清账必须是原子写**（`U-31`）：原来是 `writeFile`（**就地截断再写**）——
     * 并发读（每条 CLI/serve 启动都读一遍账本，测试也在读）会撞上「文件是空的」那几毫秒；
     * 若进程恰在这一刻崩了，**整本账都没了**（所有 pid 记录丢失 ⇒ 孤儿再也收不到，
     * 而且旧账会被当成空账）。改成同目录 tmp + `rename`：读者要么看到旧账、要么看到新账。
     *
     * 这条是**今天三次提交被拦**里两次的直接成因（`serve.test.ts` 的「活着的不许动」
     * 读到空串而变红，单跑恒绿只因恰好没撞上）。
     */
    await safeSideChannel('孤儿账本清账', async () => {
      await mkdir(dirname(文件), { recursive: true })
      await 原子写文件(文件, 留下.map((r) => `${JSON.stringify(r)}\n`).join(''))
    })
  }
  return 报告
}
