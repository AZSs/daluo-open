/**
 * daluo workspace（spec/workspace.md）：工作区注册表的 CLI 面（add / ls / rename / move / remove）。
 *
 * 与 `daluo ls` 同组：**本地状态管理，不需要 LLM 凭证**（故在 run.ts 里放在凭据引导之前）。
 * 纯逻辑（参数解析 / 目标解析 / 行格式化）与 IO 壳分离——测试喂 argv + 假输出 + 临时注册表文件，不碰真 HOME。
 */
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

import { WorkspaceLog, globalWorkspaceRegistryFile } from '@daluo/core/internal'
import type { WorkspaceEntry } from '@daluo/core/internal'

import { parseCliArgs } from './args.ts'
import { EXIT } from './exit-codes.ts'

export function workspaceUsage(): string {
  return '用法: daluo workspace <子命令>\n' +
    '      daluo workspace add <目录> [--title <名字>]    登记一个**已存在**的目录（同目录重复登记是幂等的）\n' +
    '      daluo workspace ls                             列已登记的工作区（按显示顺序）\n' +
    '      daluo workspace rename <目标> <名字>           改名（名字须非空且唯一）\n' +
    '      daluo workspace move <目标> [--before <目标>]  移动显示顺序（省略 --before = 移到末尾）\n' +
    '      daluo workspace remove <目标>                  取消登记（**磁盘文件与会话一律不动**）\n' +
    '\n目标 = workspaceId（ws-…）或目录路径\n'
}

export interface WorkspaceCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 注册表文件（产品走 `globalWorkspaceRegistryFile()`；测试注入临时路径）。 */
  file: string
  /** 解析相对目录用（产品的 process.cwd()）。 */
  cwd: string
}

/** 目标解析：先按 workspaceId 在**活跃**项里找，再按路径原样比，最后按 realpath 比。 */
export async function resolveWorkspaceTarget(log: WorkspaceLog, ref: string): Promise<WorkspaceEntry | undefined> {
  const byId = log.list().find((w) => w.workspaceId === ref)
  if (byId !== undefined) return byId
  const byRaw = log.list().find((w) => w.root === ref)
  if (byRaw !== undefined) return byRaw
  try {
    const real = await realpath(ref)
    return log.list().find((w) => w.root === real)
  } catch {
    return undefined // 路径不存在 → 只能按上面的比法命中
  }
}

/** 列表行（纯函数，便于测格式）。 */
export function formatWorkspaceList(list: readonly WorkspaceEntry[]): string[] {
  if (list.length === 0) return ['无已登记的工作区。用 `daluo workspace add <目录>` 登记第一个。']
  return list.map((w, i) => `${i + 1}.  ${w.title}  ${w.root}  ${w.workspaceId}`)
}

/**
 * 跑一条 workspace 子命令。返回进程退出码（0 成功；2 用法/未找到/注册表不可读；1 被注册表拒绝）。
 * 产物：`out` 正常输出，`err` 错误输出。
 */
export async function runWorkspaceCommand(argv: string[], io: WorkspaceCommandIO): Promise<number> {
  // 参数解析走仓库统一的 parseCliArgs（spec/b1-cli.md flag 语义）：未知 --flag 是布尔、不吞位置参数；
  // 本命令的两个带值选项显式注入，不另起第二套解析器（此前私有的一份把任何 --x 的下一个参数都吃掉）
  const { command: sub, positional, options, missingValues } = parseCliArgs(argv, { valueOptions: ['title', 'before'] })
  if (sub === undefined) {
    io.err(workspaceUsage())
    return EXIT.input
  }
  let log: WorkspaceLog
  try {
    log = await WorkspaceLog.restore(io.file)
  } catch (error) {
    // 注册表本身读不了（中间行损坏 / 超版本）→ 一行可读错误 + exit 42，不是原始堆栈
    // （本地状态命令不该让用户看 Node stack——spec 判据 11）
    io.err(`daluo workspace: 注册表读取失败：${error instanceof Error ? error.message : String(error)}`)
    return EXIT.input
  }
  try {
    switch (sub) {
      case 'add': {
        const target = positional[0]
        if (target === undefined) {
          io.err('daluo workspace add: 缺目录\n' + workspaceUsage())
          return EXIT.input
        }
        const title = options.get('title')
        if (title === '' || missingValues.has('title')) {
          // 显式给的空值**不能**静默改写成「未传」——用户以为改了名（spec 自审 1e，与 move --before 缺值对称）
          io.err('daluo workspace add: --title 缺值')
          return EXIT.input
        }
        const result = await log.create({
          root: resolve(io.cwd, target),
          ...(title !== undefined ? { title } : {}),
        })
        io.out(result.created
          ? `已登记：${result.title}  ${result.root}  (${result.workspaceId})`
          : `已登记过（幂等命中）：${result.title}  ${result.root}  (${result.workspaceId})`)
        if (!result.created && title !== undefined && title !== result.title) {
          // 幂等命中时 title 不生效（核心层不为此改名是有意的——spec 决策 2），但不能无声吞掉：
          // 命中且传入不同 title 须给出 rename 出路，否则用户以为改名成功了
          io.out(`（--title "${title}" 未生效；改名用 \`daluo workspace rename <目标> "${title}"\`）`)
        }
        return 0
      }
      case 'ls': {
        for (const line of formatWorkspaceList(log.list())) io.out(line)
        return 0
      }
      case 'rename': {
        const ref = positional[0]
        const title = positional[1]
        if (ref === undefined || title === undefined) {
          io.err('daluo workspace rename: 用法 `daluo workspace rename <目标> <名字>`')
          return EXIT.input
        }
        const entry = await resolveWorkspaceTarget(log, ref)
        if (entry === undefined) {
          io.err(`daluo workspace rename: 找不到目标 ${ref}（先 \`daluo workspace ls\` 看已登记的）`)
          return EXIT.input
        }
        await log.rename(entry.workspaceId, title)
        io.out(`已改名：${entry.title} → ${title}  (${entry.workspaceId})`)
        return 0
      }
      case 'move': {
        const ref = positional[0]
        if (ref === undefined) {
          io.err('daluo workspace move: 用法 `daluo workspace move <目标> [--before <目标>]`')
          return EXIT.input
        }
        const entry = await resolveWorkspaceTarget(log, ref)
        if (entry === undefined) {
          io.err(`daluo workspace move: 找不到目标 ${ref}`)
          return EXIT.input
        }
        if (missingValues.has('before')) {
          // `--before` 后面没跟值：**不能**静默当成「移到末尾」（spec：「锚点为空则拒」）
          io.err('daluo workspace move: `--before` 缺值（要移到末尾就整个省略 --before）')
          return EXIT.input
        }
        const beforeRef = options.get('before')
        let before: string | undefined
        if (beforeRef !== undefined) {
          const anchor = await resolveWorkspaceTarget(log, beforeRef)
          if (anchor === undefined) {
            io.err(`daluo workspace move: 找不到锚点 ${beforeRef}`)
            return EXIT.input
          }
          before = anchor.workspaceId
        }
        await log.reorder(entry.workspaceId, before)
        io.out(`已移动：${entry.title}${before === undefined ? ' 到末尾' : ` 到 ${beforeRef} 之前`}`)
        return 0
      }
      case 'remove': {
        const ref = positional[0]
        if (ref === undefined) {
          io.err('daluo workspace remove: 用法 `daluo workspace remove <目标>`')
          return EXIT.input
        }
        const entry = await resolveWorkspaceTarget(log, ref)
        if (entry === undefined) {
          io.err(`daluo workspace remove: 找不到目标 ${ref}`)
          return EXIT.input
        }
        await log.unregister(entry.workspaceId)
        io.out(`已取消登记：${entry.title}  ${entry.root}（磁盘文件与会话未改动）`)
        return 0
      }
      default: {
        io.err(`daluo workspace: 未知子命令 ${sub}\n${workspaceUsage()}`)
        return EXIT.input
      }
    }
  } catch (error) {
    // 被注册表拒绝（重名 / 空名 / 目录不存在 / 已注销…）→ 可读一行，不抛栈
    io.err(`daluo workspace: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

/** 产品入口：接 process 的流与真实注册表路径。 */
export async function workspaceMain(argv: string[]): Promise<void> {
  const code = await runWorkspaceCommand(argv, {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
    file: globalWorkspaceRegistryFile(),
    cwd: process.cwd(),
  })
  if (code !== 0) process.exit(code)
}
