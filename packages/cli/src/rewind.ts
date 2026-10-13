/**
 * daluo rewind（`spec/workspace-rewind.md`；P0-8 第三片）：**文件时间线**的用户入口。
 *
 * 与 `daluo session` / `daluo workspace` 同形态：**本地状态管理，不需要 LLM 凭证**
 * （run.ts 里放在凭据引导之前）。引擎在 core（`workspace/snapshot.ts` + 自动打点在 dispatch），
 * 这里是薄壳——解析参数 + 人话输出 + 稳定 exit code。
 */
import { listCheckpoints, restoreCheckpoint, snapshotCost } from '@daluo/core/internal'

import { parseCliArgs } from './args.ts'
import { EXIT } from './exit-codes.ts'

export function rewindUsage(): string {
  return '用法: daluo rewind <子命令>\n' +
    '      daluo rewind ls                         列出本工作区的文件快照（新 → 旧）\n' +
    '      daluo rewind to <hash>                  回到某个快照（整树）\n' +
    '      daluo rewind to <hash> --path <p>       只恢复那一个路径（其余改动保留）\n' +
    '\n（不带子命令 = ls，最常用的那个。）\n' +
    '快照是**影子 git 仓库**（`.daluo/snapshots/`）——不碰你的 `.git`。\n' +
    'agent 每次改文件**之前**都会自动打一个点（`DALUO_SNAPSHOT=off` 可关）。\n' +
    '**代价**：每次打点都在影子仓库里提交一次 —— 大仓里会占磁盘、也可能拖慢；`ls` 会报出当前条数与体积。\n'
}

export interface RewindCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 工作区根（产品的 process.cwd()；测试注入临时目录）。 */
  cwd: string
}

/** 字节数人话（KB/MB/GB 一位小数；够看量级就行）。 */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`
}

/** 短 hash（够辨认、不占屏）。 */
const short = (hash: string): string => hash.slice(0, 12)

/**
 * 跑一次 rewind。返回进程退出码：**0** 成功；**2** 用法/用户错误（无快照、参数配错）；
 * **1** 回退操作本身失败（git 层面——可能是 hash 不存在，也可能是环境问题，故不冒充用法错误）。
 */
export async function runRewindCommand(argv: string[], io: RewindCommandIO): Promise<number> {
  // 子命令形状是**本仓 CLI 的既定形态**：`parseCliArgs` 把 `argv[0]` **原样**当 `command`
  // （连 `--to` 也会被它当成命令名）——所以选项必须落在子命令之后，不能写成 `daluo rewind --to x`。
  const { command, positional, options, missingValues } = parseCliArgs(argv, { valueOptions: ['path'] })
  if (missingValues.size > 0) {
    io.err(`daluo rewind: --${[...missingValues][0]} 后面缺少值`)
    io.err(rewindUsage())
    return EXIT.input
  }
  if (command === undefined || command === 'ls') {
    if (command === 'ls' && positional.length > 0) {
      io.err(`daluo rewind ls: 不认识的参数 ${positional[0]}`)
      return EXIT.input
    }
  } else if (command !== 'to') {
    io.err(`daluo rewind: 不认识的子命令 ${command}`)
    io.err(rewindUsage())
    return EXIT.input
  }

  const to = command === 'to' ? positional[0] : undefined
  const path = options.get('path')
  if (command === 'to' && (to === undefined || to === '')) {
    io.err('daluo rewind to: 缺 <hash>（先用 `daluo rewind ls` 看一眼可用的快照）')
    io.err(rewindUsage())
    return EXIT.input
  }
  if (command === 'to' && positional.length > 1) {
    io.err(`daluo rewind to: 多余的位置参数 ${positional.slice(1).join(' ')}（只接受一个 <hash>）`)
    io.err(rewindUsage())
    return EXIT.input
  }
  if (path !== undefined && to === undefined) {
    io.err('daluo rewind: --path 只能跟着 `to <hash>` 用（它指的是「那个快照里的哪个文件」）')
    io.err(rewindUsage())
    return EXIT.input
  }

  // 无子命令（或 ls）= 列表（缺省动作，最常用）
  if (to === undefined) {
    const listed = await listCheckpoints({ cwd: io.cwd })
    if (!listed.ok) {
      io.err(`daluo rewind: 还没有快照（${listed.reason ?? '影子仓库不存在'}）`)
      return EXIT.input
    }
    if (listed.checkpoints.length === 0) {
      io.out('（还没有快照）')
      return 0
    }
    // 有会话位置就一并显示（`G3-14`）：用户据此挑「回到第几条消息」——
    // 没位置的（本片之前打的旧快照）**不编一个**，如实留空。
    for (const c of listed.checkpoints) {
      io.out(`${short(c.hash)}  ${c.ts}  ${c.label}${c.seq !== undefined ? `  ← 会话 seq ${c.seq}` : ''}`)
    }
    io.out('')
    io.out('回到某个快照：daluo rewind to <hash>   （只回某一个文件：再加 --path <路径>）')
    io.out('连同对话一起回到那条消息：daluo session revert <会话文件> --to <seq>')
    // **代价可见**（`G3-17` 第三格）：上游明写「大仓里 checkpoint 可能占可观存储并拖慢」。
    // 这里现算两个数（快照条数 + 影子仓库字节）——不引第二份状态，也**不做成每次打点都提示**（那会刷屏）。
    const cost = await snapshotCost({ cwd: io.cwd })
    io.out(`影子仓库：${cost.checkpoints} 个快照 / ${formatBytes(cost.bytes)}（.daluo/snapshots/shadow.git）`)
    io.out('（大仓里 agent 每改一次文件都会打点：占磁盘、也可能拖慢；不要就把环境变量 DALUO_SNAPSHOT 设成 off）')
    return 0
  }

  const back = await restoreCheckpoint({ cwd: io.cwd, checkpoint: to, ...(path !== undefined ? { path } : {}) })
  if (!back.ok) {
    io.err(`daluo rewind: 回退失败（${back.reason ?? '未知原因'}）`)
    io.err('（先 `daluo rewind ls` 看一眼可用的快照 hash；hash 打错也会走这条）')
    return 1
  }
  io.out(`已回到 ${short(to)}：${back.restored}${path !== undefined ? '' : '（整树）'}`)
  return 0
}

/** CLI 入口（run.ts 分发用）：错误退出码按子命令返回。 */
export async function rewindMain(argv: string[]): Promise<void> {
  const code = await runRewindCommand(argv, {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
    cwd: process.cwd(),
  })
  if (code !== 0) process.exit(code)
}
