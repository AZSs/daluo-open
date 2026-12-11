/**
 * daluo rewind（`spec/workspace-rewind.md`；P0-8 第三片）：**文件时间线**的用户入口。
 *
 * 与 `daluo session` / `daluo workspace` 同形态：**本地状态管理，不需要 LLM 凭证**
 * （run.ts 里放在凭据引导之前）。引擎在 core（`workspace/snapshot.ts` + 自动打点在 dispatch），
 * 这里是薄壳——解析参数 + 人话输出 + 稳定 exit code。
 */
import { relative } from 'node:path'

import { checkpointLabelOf, formatBytes, listCheckpoints, restoreCheckpoint, snapshotCost } from '@daluo/core/internal'

import { parseCliArgs } from './args.ts'
import { EXIT } from './exit-codes.ts'

export function rewindUsage(): string {
  return '用法: daluo rewind <子命令>\n' +
    '      daluo rewind ls                         列出本工作区的文件快照（新 → 旧）\n' +
    '      daluo rewind to <hash>                  回到某个快照（整树）\n' +
    '      daluo rewind to <hash> --path <p>       只恢复那一个路径（其余改动保留）\n' +
    '\n（不带子命令 = ls，最常用的那个。）\n' +
    '  选项：--json                              机器可读输出（单行 JSON；给面板/脚本用）\n' +
    '        --snapshot-dir <dir>                用这个影子仓库目录（缺省 `.daluo/snapshots/`；\n' +
    '                                            相对路径按当前目录解析）\n' +
    '快照是**影子 git 仓库**（`.daluo/snapshots/`）——不碰你的 `.git`。\n' +
    'agent 每次改文件**之前**都会自动打一个点（`DALUO_SNAPSHOT=off` 可关）。\n' +
    '**代价**：每次打点都在影子仓库里提交一次 —— 大仓里会占磁盘、也可能拖慢；`ls` 会报出当前条数与体积。\n'
}

/**
 * `--snapshot-dir` 落到 core 的**唯一通道**是环境变量（GitHub issue #8）：
 * core 侧的 `DALUO_SNAPSHOT_DIR` 是快照落点的单一真相，CLI 只是把它替调用方设进 env，
 * **不新增一条平行的参数面**（两条路会漂移：`rewind ls` 看一个目录、自动打点写另一个）。
 * 注意注入的是**进程环境 + 这一次的覆盖**：core 只读进程 env、**不读项目 `.env`**
 * （否则克隆一个不信任的仓库就能让快照落进 `~/.ssh`）。
 */
function 快照env(snapshotDir: string | undefined): NodeJS.ProcessEnv | undefined {
  return snapshotDir === undefined ? undefined : { ...process.env, DALUO_SNAPSHOT_DIR: snapshotDir }
}

/** 影子仓库路径给人看：在当前目录之下就显示相对（好看），否则原样给绝对（必须完整）。 */
function 显示路径(cwd: string, dir: string): string {
  const 相对 = relative(cwd, dir)
  return 相对 === '' || 相对.startsWith('..') ? dir : 相对
}

export interface RewindCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 工作区根（产品的 process.cwd()；测试注入临时目录）。 */
  cwd: string
}

/** 短 hash（够辨认、不占屏）。 */
const short = (hash: string): string => hash.slice(0, 12)

/**
 * 跑一次 rewind。返回进程退出码：**0** 成功；**42** 用法/用户错误（无快照、参数配错）；
 * **1** 回退操作本身失败（git 层面——可能是 hash 不存在，也可能是环境问题，故不冒充用法错误）。
 */
export async function runRewindCommand(argv: string[], io: RewindCommandIO): Promise<number> {
  // 子命令形状是**本仓 CLI 的既定形态**：`parseCliArgs` 把 `argv[0]` **原样**当 `command`
  // （连 `--to` 也会被它当成命令名）——所以选项必须落在子命令之后，不能写成 `daluo rewind --to x`。
  const { command, positional, options, flags, missingValues } = parseCliArgs(argv, {
    valueOptions: ['path', 'snapshot-dir'],
  })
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
  const json = flags.has('json')
  if (json && to !== undefined) {
    io.err('daluo rewind: --json 只用于列表（`daluo rewind ls --json`）；`to` 的输出是给人看的一句话')
    return EXIT.input
  }
  if (path !== undefined && to === undefined) {
    io.err('daluo rewind: --path 只能跟着 `to <hash>` 用（它指的是「那个快照里的哪个文件」）')
    io.err(rewindUsage())
    return EXIT.input
  }

  // 无子命令（或 ls）= 列表（缺省动作，最常用）
  if (to === undefined) {
    const env = 快照env(options.get('snapshot-dir'))
    // `withFiles` 只在 JSON 档算（人读的列表不需要，省一次 numstat 解析）
    const listed = await listCheckpoints({ cwd: io.cwd, withFiles: json, ...(env !== undefined ? { env } : {}) })
    if (!listed.ok) {
      // JSON 档：错误也走 stdout 单行 JSON（消费方 parse 一处就够），exit code 与文本档一致（42）
      if (json) {
        io.out(JSON.stringify({ ok: false, reason: listed.reason ?? '影子仓库不存在', dir: listed.dir, snapshots: [] }))
        return EXIT.input
      }
      // 走到这里是**真故障**（仓库不存在/还没有提交已经被 `listCheckpoints` 归成正常空态）：
      // 文案不再说「还没有快照」，否则用户会以为「等有快照就好了」（issue #38）
      io.err(`daluo rewind: 读快照失败（${listed.reason ?? '影子仓库不可用'}）`)
      return EXIT.input
    }
    if (json) {
      // 条数两个口径分字段（不混）：`total.checkpoints` = 影子仓库里的**全部**提交数，
      // `snapshots` = 这次列出的（最多 50 条，新 → 旧）。
      const cost = await snapshotCost({ cwd: io.cwd, ...(env !== undefined ? { env } : {}) })
      io.out(JSON.stringify({
        ok: true,
        dir: listed.dir,
        total: { checkpoints: cost.checkpoints, bytes: cost.bytes },
        snapshots: listed.checkpoints.map((c) => ({
          hash: c.hash,
          at: c.ts,
          // 干净标签（位置在下面的 seq 字段里，不重复打）
          label: checkpointLabelOf(c.label),
          ...(c.seq !== undefined ? { seq: c.seq } : {}),
          ...(c.files !== undefined ? { files: c.files } : {}),
        })),
      }))
      return 0
    }
    if (listed.checkpoints.length === 0) {
      io.out('（还没有快照）')
      return 0
    }
    // 有会话位置就一并显示（`G3-14`）：用户据此挑「回到第几条消息」——
    // 没位置的（本片之前打的旧快照）**不编一个**，如实留空。
    for (const c of listed.checkpoints) {
      io.out(`${short(c.hash)}  ${c.ts}  ${checkpointLabelOf(c.label)}${c.seq !== undefined ? `  ← 会话 seq ${c.seq}` : ''}`)
    }
    io.out('')
    io.out('回到某个快照：daluo rewind to <hash>   （只回某一个文件：再加 --path <路径>）')
    io.out('连同对话一起回到那条消息：daluo session revert <会话文件> --to <seq>')
    // **代价可见**（`G3-17` 第三格）：上游明写「大仓里 checkpoint 可能占可观存储并拖慢」。
    // 这里现算两个数（快照条数 + 影子仓库字节）——不引第二份状态，也**不做成每次打点都提示**（那会刷屏）。
    const cost = await snapshotCost({ cwd: io.cwd, ...(env !== undefined ? { env } : {}) })
    io.out(`影子仓库：${cost.checkpoints} 个快照 / ${formatBytes(cost.bytes)}（${显示路径(io.cwd, listed.dir)}）`)
    io.out('（大仓里 agent 每改一次文件都会打点：占磁盘、也可能拖慢；不要就把环境变量 DALUO_SNAPSHOT 设成 off）')
    return 0
  }

  const env = 快照env(options.get('snapshot-dir'))
  const back = await restoreCheckpoint({
    cwd: io.cwd,
    checkpoint: to,
    ...(path !== undefined ? { path } : {}),
    ...(env !== undefined ? { env } : {}),
  })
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
