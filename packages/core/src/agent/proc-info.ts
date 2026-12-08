/**
 * 读一个 pid 的**事实**（`G2-47`，spec/orphan-reaper.md）：父 pid / 命令行 / 当前目录。
 *
 * 用途只有一个：把「这条记录说的进程」与「这个 pid 现在真的是谁」**对上**——
 * 收孤儿最怕的是 **PID 复用**（pid 被别的进程拿去用了，我们还照着老记录去杀它）。
 *
 * 实现按平台分：Linux 走 `/proc`（无子进程、最快）；macOS 走 `ps`（ppid/command）+ `lsof`（cwd）。
 * 都取不到就返回 `undefined` —— 调用方据此**收手**（宁可不收，也不盲杀），如实写在残留里。
 * 非 POSIX（win32）不假装支持。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, readlinkSync } from 'node:fs'

export interface 进程信息 {
  pid: number
  /** 父 pid；`1` = 它的父已经没了（孤儿）。 */
  ppid: number
  /** 命令行（原样，不 trim 内部空白）。 */
  command: string
  /** 当前工作目录（取不到就不给 —— 那一条判据就退化成「不比 cwd」）。 */
  cwd?: string
}

function 跑(命令: string, 参数: string[]): string | undefined {
  try {
    return execFileSync(命令, 参数, { encoding: 'utf8', timeout: 3000 })
  } catch {
    return undefined
  }
}

/** Linux：`/proc/<pid>` 三个文件就够（没有子进程、没有外部命令）。 */
function 读Linux(pid: number): 进程信息 | undefined {
  let stat: string
  let cmdline: string
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
  } catch {
    return undefined // 进程不在了（或 /proc 不可读）
  }
  // `pid (comm) state ppid …`：comm 可能含空格与括号 ⇒ 取**最后一个 `)`** 之后再切
  const 右 = stat.lastIndexOf(')')
  const 尾巴 = 右 >= 0 ? stat.slice(右 + 2).trim().split(/\s+/) : []
  const ppid = Number(尾巴[1])
  if (!Number.isInteger(ppid)) return undefined
  const command = cmdline.split('\0').filter((s) => s !== '').join(' ')
  let cwd: string | undefined
  try {
    cwd = readlinkSync(`/proc/${pid}/cwd`)
  } catch {
    cwd = undefined // 别的用户的进程 / 已退出
  }
  return { pid, ppid, command, ...(cwd !== undefined ? { cwd } : {}) }
}

/** macOS：`ps` 拿 ppid/command，`lsof` 拿 cwd（BSD ps 没有 cwd 关键字 —— 实测 `ps: cwd: keyword not found`）。 */
function 读Darwin(pid: number): 进程信息 | undefined {
  const 行 = 跑('ps', ['-o', 'pid=,ppid=,command=', '-p', String(pid)])
  if (行 === undefined) return undefined
  const 第一行 = 行.split('\n').find((l) => l.trim() !== '')
  if (第一行 === undefined) return undefined
  const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(第一行)
  if (m === null) return undefined
  const 出 = 跑('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
  const cwd = 出?.split('\n').find((l) => l.startsWith('n'))?.slice(1)
  return {
    pid: Number(m[1]), ppid: Number(m[2]), command: m[3]!.trim(),
    ...(cwd !== undefined && cwd !== '' ? { cwd } : {}),
  }
}

/**
 * 进程**启动标识**（跨平台字符串）：同一个 pid 被复用后这个值会变。
 * Linux 取 `/proc/<pid>/stat` 的 starttime（第 22 字段，自 boot 起的 clock ticks）；
 * macOS 取 `ps -o lstart=`。取不到 ⇒ `undefined`（调用方据此不接管，宁可等）。
 */
export function 进程启动标识(pid: number): string | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return undefined
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const 右 = stat.lastIndexOf(')')
      const 尾巴 = 右 >= 0 ? stat.slice(右 + 2).trim().split(/\s+/) : []
      const starttime = 尾巴[19]
      return starttime === undefined ? undefined : `linux:${starttime}`
    } catch {
      return undefined
    }
  }
  if (process.platform === 'darwin') {
    const 行 = 跑('ps', ['-o', 'lstart=', '-p', String(pid)])
    const 值 = 行?.split('\n').map((l) => l.trim()).find((l) => l !== '')
    return 值 === undefined || 值 === '' ? undefined : `darwin:${值}`
  }
  return undefined
}

/** 读 pid 的事实；不支持的平台 / 取不到 ⇒ `undefined`（调用方据此收手）。 */
export function 读进程信息(pid: number): 进程信息 | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return undefined
  if (process.platform === 'linux') return 读Linux(pid)
  if (process.platform === 'darwin') return 读Darwin(pid)
  return undefined
}

/**
 * 进程存活**三态**（`G2-56` 修正）：只有 `dead` 才能当陈旧锁接管。
 *
 * `process.kill(pid, 0)` 是探活的最小原语：成功 ⇒ alive；`ESRCH` ⇒ dead；
 * **`EPERM` ⇒ alive**（进程存在，只是没权限发信号——绝不能当死）；其它错误 / 不支持的平台 ⇒ unknown。
 * 之前 `file-lock` 把 `读进程信息` 的 `undefined`（`ps` 取不到，可能是 EPERM）当死，
 * 会把**活锁**误判成陈旧锁接管；这里把「判活失败」与「确定死亡」分开。
 */
export function 进程状态(pid: number): 'alive' | 'dead' | 'unknown' {
  if (!Number.isInteger(pid) || pid <= 0) return 'unknown'
  try {
    process.kill(pid, 0)
    return 'alive'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return 'dead'
    if (code === 'EPERM') return 'alive'
    return 'unknown'
  }
}
