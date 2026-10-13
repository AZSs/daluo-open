/**
 * daluo worktree（`spec/workspace-worktree.md`；`G3-26`）：**并行隔离**的用户入口。
 *
 * 与 `daluo rewind` / `daluo session` 同形态：**本地状态管理，不需要 LLM 凭证**
 * （`run.ts` 里放在凭据引导之前）。引擎在 core（`workspace/worktree.ts`），
 * 这里是薄壳——解析参数 + 人话输出 + 稳定 exit code。
 *
 * **退出码**：**0** 成功；**2** 用法错（名字非法、缺参数、未知子命令）；
 * **1** 操作失败（git 层面：不是仓库、ref 不存在、dirty 拒删、同名冲突……）。
 * 与 rewind 同口径：**用户写错参数 = 2**，环境/状态层面失败 = 1。
 */
import { createWorktree, formatBytes, listWorktrees, removeWorktree, resetWorktree, worktreeDiskUsage, type WorktreeFailure } from '@daluo/core/internal'

import { parseCliArgs } from './args.ts'
import { EXIT } from './exit-codes.ts'

export function worktreeUsage(): string {
  return '用法: daluo worktree <子命令>\n' +
    '      daluo worktree ls [--usage]                    列出 daluo 建的 worktree（并行隔离用）\n' +
    '                                   --usage = 连**占用**一起量（每个隔离根多大 + 合计；大仓会慢，故缺省不量）\n' +
    '      daluo worktree create <name> [--ref <ref>]     建一个隔离工作树（detached，默认从当前 HEAD）\n' +
    '      daluo worktree reset <name> [--ref <ref>]      丢弃该 worktree 里的改动（回到基线）\n' +
    '      daluo worktree remove <name> [--force]         删掉它（有未提交改动时**拒删**，除非 --force）\n' +
    '\n（不带子命令 = ls，最常用的那个。）\n' +
    'worktree 建在 `.daluo/worktrees/<name>`——`.daluo/` 是本仓自己忽略的状态目录，不碰你的分支表。\n'
}

export interface WorktreeCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 工作区根（产品的 process.cwd()；测试注入临时目录）。 */
  cwd: string
}

/** 具名错误 → 退出码：**名字/用法**层面的错是 `EXIT.input`（用户输入），其余（环境/状态）是 `EXIT.error`。 */
function exitCodeOf(failure: WorktreeFailure): number {
  return failure.code === 'invalid-name' ? EXIT.input : EXIT.error
}

/**
 * 跑一次 worktree 子命令。返回进程退出码（见文件头口径）。
 */
export async function runWorktreeCommand(argv: string[], io: WorktreeCommandIO): Promise<number> {
  const { command, positional, options, flags, missingValues } = parseCliArgs(argv, { valueOptions: ['ref'] })
  if (missingValues.size > 0) {
    io.err(`daluo worktree: --${[...missingValues][0]} 后面缺少值`)
    io.err(worktreeUsage())
    return EXIT.input
  }
  const sub = command ?? 'ls'
  if (!['ls', 'create', 'remove', 'reset'].includes(sub)) {
    io.err(`daluo worktree: 不认识的子命令 ${sub}`)
    io.err(worktreeUsage())
    return EXIT.input
  }
  if (sub === 'ls') {
    if (positional.length > 0) {
      io.err(`daluo worktree ls: 不认识的参数 ${positional[0]}`)
      return EXIT.input
    }
  } else if (positional.length === 0 || positional[0] === '') {
    io.err(`daluo worktree ${sub}: 缺 <name>（先用 \`daluo worktree ls\` 看一眼现有的）`)
    io.err(worktreeUsage())
    return EXIT.input
  } else if (positional.length > 1) {
    io.err(`daluo worktree ${sub}: 多余的位置参数 ${positional.slice(1).join(' ')}（只接受一个 <name>）`)
    io.err(worktreeUsage())
    return EXIT.input
  }
  // `--usage` 只跟着 `ls` 用（别处给了就是无用参数 —— 静默忽略会让人以为量过了）
  if (sub !== 'ls' && flags.has('usage')) {
    io.err(`daluo worktree ${sub}: --usage 只跟着 \`ls\` 用（它指的是「连占用一起列」）`)
    io.err(worktreeUsage())
    return EXIT.input
  }
  const ref = options.get('ref')
  if ((sub === 'remove' || sub === 'ls') && ref !== undefined) {
    io.err(`daluo worktree ${sub}: --ref 只跟着 \`create\` / \`reset\` 用（它指的是「从哪个基线开始 / 回到哪个基线」）`)
    io.err(worktreeUsage())
    return EXIT.input
  }

  if (sub === 'ls') {
    const listed = await listWorktrees({ cwd: io.cwd })
    if (!listed.ok) {
      io.err(`daluo worktree: ${listed.message}`)
      return exitCodeOf(listed)
    }
    if (listed.worktrees.length === 0) {
      io.out('（还没有 worktree）')
      io.out('')
      io.out('建一个：daluo worktree create <name>')
      return 0
    }
    for (const w of listed.worktrees) io.out(`${w.name}  ${w.head.slice(0, 12)}  ${w.path}`)
    // **占用一览**（`G3-23` 第四件）：显式 `--usage` 才量 —— 量要递归读目录，大仓里会慢，
    // 不给缺省 `ls` 加这份成本（与「缺省路径行为逐字不变」同一条纪律）。
    if (flags.has('usage')) {
      const usage = await worktreeDiskUsage({ cwd: io.cwd })
      if (!usage.ok) {
        io.err(`daluo worktree ls --usage: ${usage.reason ?? '量不出占用'}`)
        return EXIT.error
      }
      io.out('')
      for (const r of usage.roots) io.out(`占用  ${r.name}  ${formatBytes(r.bytes)}`)
      io.out(`合计  ${formatBytes(usage.totalBytes)}（只算工作树目录本身；git 对象库与父仓共享，不计入）`)
      io.out('清理：daluo worktree remove <name>（有未提交改动时须 --force——它**拒删**，不静默丢工作）')
    }
    return 0
  }

  const name = positional[0]!
  if (sub === 'create') {
    const created = await createWorktree({ cwd: io.cwd, name, ...(ref !== undefined ? { ref } : {}) })
    if (!created.ok) {
      io.err(`daluo worktree create: ${created.message}`)
      return exitCodeOf(created)
    }
    io.out(`已建 ${created.worktree.path}（detached @ ${created.worktree.head.slice(0, 12)}）`)
    io.out('在里面干活不会动你的工作树；想保留成果就在那里 `git switch -c <分支>`。')
    return 0
  }
  if (sub === 'reset') {
    const reset = await resetWorktree({ cwd: io.cwd, name, ...(ref !== undefined ? { ref } : {}) })
    if (!reset.ok) {
      io.err(`daluo worktree reset: ${reset.message}`)
      return exitCodeOf(reset)
    }
    io.out(`已把 ${reset.worktree.name} 退回 ${reset.worktree.head.slice(0, 12)}（该 worktree 内的改动已丢弃；父仓未动）`)
    return 0
  }

  // `--force` 是**布尔 flag**（`parseCliArgs` 把 `--x` 收进 flags，不是 options）
  const removed = await removeWorktree({ cwd: io.cwd, name, force: flags.has('force') })
  if (!removed.ok) {
    io.err(`daluo worktree remove: ${removed.message}`)
    return exitCodeOf(removed)
  }
  io.out(`已删除 ${removed.removed}`)
  return 0
}

/** CLI 入口（run.ts 分发用）。 */
export async function worktreeMain(argv: string[]): Promise<void> {
  const code = await runWorktreeCommand(argv, {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
    cwd: process.cwd(),
  })
  if (code !== 0) process.exit(code)
}
