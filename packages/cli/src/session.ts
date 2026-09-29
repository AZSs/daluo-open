/**
 * daluo session（spec/session-lifecycle.md 决策 3）：会话生命周期的 CLI 面
 * （rename / fork / archive / unarchive）。
 *
 * 与 `daluo workspace` 同形态：**本地状态管理，不需要 LLM 凭证**（run.ts 里放在凭据引导之前）。
 * 语义校验单一来源在 core（lifecycle.ts），这里是薄壳——解析参数 + 可读报错 + 稳定 exit code；
 * 寻址 = 日志文件 basename（与 `--resume` 同语义，复用 resolveResumeTarget 补前缀）。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { EventLog, LifecycleUserError, forkSession, liveWriterPid, makeNewSessionLogFile, renameSession, setArchived, writerBusyMessage } from '@daluo/core/internal'

import { parseCliArgs, resolveResumeTarget } from './args.ts'
import { EXIT } from './exit-codes.ts'

export function sessionUsage(): string {
  return '用法: daluo session <子命令>\n' +
    '      daluo session rename <日志文件> <名字>       改名（名字须非空）\n' +
    '      daluo session fork <日志文件> [--at <seq>]   从某条消息分叉（省略 --at = fork 整个会话）\n' +
    '                                   --at 必须落在**回合边界**（工具有结果的）处，否则报错并给出最近的合法锚点\n' +
    '      daluo session archive <日志文件>             归档（缺省从 ls 隐藏；文件不动）\n' +
    '      daluo session unarchive <日志文件>           取回归档（ls 重新可见）\n' +
    '\n寻址 = 日志文件 basename（与 --resume 同语义）\n'
}

export interface SessionCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 解析相对路径 / mint 新日志文件用（产品的 process.cwd()；测试注入临时目录）。 */
  cwd: string
}

/**
 * 跑一条 session 子命令。返回进程退出码（0 成功；2 用法/文件不存在/空 title/seq 越界等用户错误；1 意外失败）。
 * 产物：`out` 正常输出，`err` 错误输出。
 */
export async function runSessionCommand(argv: string[], io: SessionCommandIO): Promise<number> {
  // 参数解析走仓库统一的 parseCliArgs（spec/b1-cli.md flag 语义）：本命令唯一的带值选项是 fork 的 --at
  const { command: sub, positional, options, missingValues } = parseCliArgs(argv, { valueOptions: ['at'] })
  if (sub === undefined) {
    io.err(sessionUsage())
    return EXIT.input
  }
  try {
    switch (sub) {
      case 'rename': {
        const target = positional[0]
        const title = positional[1]
        if (target === undefined || title === undefined) {
          io.err('daluo session rename: 用法 `daluo session rename <日志文件> <名字>`')
          return EXIT.input
        }
        const file = resolveResumeTarget(target, io.cwd)
        if (!existsSync(file)) {
          io.err(`daluo session rename: 会话文件不存在：${file}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        const 写者 = liveWriterPid(file)
        if (写者 !== undefined) {
          io.err(`daluo session rename: ${writerBusyMessage(写者)}`)
          return EXIT.input
        }
        await renameSession(await EventLog.restore(file), title) // 空 title 在 core 拒（单一校验来源）
        io.out(`已改名：${target} → ${title}`)
        return 0
      }
      case 'fork': {
        const target = positional[0]
        if (target === undefined) {
          io.err('daluo session fork: 用法 `daluo session fork <日志文件> [--at <seq>]`')
          return EXIT.input
        }
        if (missingValues.has('at')) {
          // `--at` 后面没跟值：**不能**静默当布尔（fork 整个会话的语义被悄悄换掉）
          io.err('daluo session fork: `--at` 缺值（要 fork 整个会话就整个省略 --at）')
          return EXIT.input
        }
        const sourceFile = resolveResumeTarget(target, io.cwd)
        if (!existsSync(sourceFile)) {
          io.err(`daluo session fork: 会话文件不存在：${sourceFile}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        const atRaw = options.get('at')
        let atSeq: number | undefined
        if (atRaw !== undefined) {
          atSeq = Number(atRaw)
          if (!Number.isInteger(atSeq)) {
            io.err(`daluo session fork: --at 须为整数序号（收到 "${atRaw}"）`)
            return EXIT.input
          }
        }
        // 新文件 s-<ts>.jsonl（同 run/chat 约定）。**文件名即身份**（core 的 forkSession 取 basename 当
        // sessionId），故这里的「同毫秒撞名递增避让」同时保证了两件事：不覆盖既有会话、且身份不撞。
        let ts = Date.now()
        let newFile = makeNewSessionLogFile(io.cwd, ts)
        while (existsSync(newFile)) newFile = makeNewSessionLogFile(io.cwd, (ts += 1))
        await forkSession({ sourceFile, ...(atSeq !== undefined ? { atSeq } : {}), newFile })
        const name = basename(newFile)
        io.out(`已分叉：${target}${atSeq !== undefined ? `（截至 seq ${atSeq}）` : '（整个会话）'} → ${name}`)
        io.out(`续跑：daluo chat --resume ${name}`)
        return 0
      }
      case 'archive':
      case 'unarchive': {
        const target = positional[0]
        if (target === undefined) {
          io.err(`daluo session ${sub}: 用法 \`daluo session ${sub} <日志文件>\``)
          return EXIT.input
        }
        const file = resolveResumeTarget(target, io.cwd)
        if (!existsSync(file)) {
          io.err(`daluo session ${sub}: 会话文件不存在：${file}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        const 写者2 = liveWriterPid(file)
        if (写者2 !== undefined) {
          io.err(`daluo session ${sub}: ${writerBusyMessage(写者2)}`)
          return EXIT.input
        }
        await setArchived(await EventLog.restore(file), sub === 'archive')
        if (sub === 'archive') {
          io.out(`已归档：${target}（缺省从 daluo ls 隐藏；文件未动，取回用 \`daluo session unarchive ${target}\`）`)
        } else {
          io.out(`已取回归档：${target}（daluo ls 重新可见）`)
        }
        return 0
      }
      default: {
        io.err(`daluo session: 未知子命令 ${sub}\n${sessionUsage()}`)
        return EXIT.input
      }
    }
  } catch (error) {
    // core 拒的用户级错误（空 title / --at 越界 / 源是空会话 / 目标已存在…）→ 可读一行 + exit 42
    if (error instanceof LifecycleUserError) {
      io.err(`daluo session: ${error.message}`)
      return EXIT.input
    }
    io.err(`daluo session: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

/** 产品入口：接 process 的流与真实 cwd。 */
export async function sessionMain(argv: string[]): Promise<void> {
  const code = await runSessionCommand(argv, {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
    cwd: process.cwd(),
  })
  if (code !== 0) process.exit(code)
}
