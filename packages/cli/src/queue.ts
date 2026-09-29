/**
 * daluo queue（spec/input-queue.md 决策 3）：输入队列的 CLI 面（add / ls / rm / steer）。
 *
 * 与 `daluo session` / `daluo workspace` 同形态：**本地状态管理，不需要 LLM 凭证**。
 * 语义校验单一来源在 core（`session/inbox.ts`），这里是薄壳——解析 + 可读报错 + 稳定 exit code；
 * 寻址 = 日志文件 basename（与 `--resume` 同语义，复用 `resolveResumeTarget`）。
 *
 * **它的实际用途**：队列在日志里，所以**另一个进程**能在会话跑着的时候入队/编辑/删除——
 * 运行中的那个进程在下一次 request 前（steering）或本回合结束后（queued）就会取到。
 * （反过来：运行中的进程**不会**立刻看见外部写入——`EventLog` 是单写者，见 spec 决策 3 的边界。）
 */
import { EventLog, LifecycleUserError, editInput, enqueueInput, pendingInputs, removeInput, requeueInput, liveWriterPid, writerBusyMessage, type InboxItem } from '@daluo/core/internal'

import { parseCliArgs, resolveResumeTarget } from './args.ts'
import { EXIT } from './exit-codes.ts'

export function queueUsage(): string {
  return '用法: daluo queue <子命令>\n' +
    '      daluo queue add <日志文件> <文本> [--steer]   入队（缺省 queued=下一回合；--steer=插进当前回合）\n' +
    '      daluo queue ls <日志文件>                     列待发项（id / 档位 / 内容）\n' +
    '      daluo queue rm <日志文件> <id>                移出队列（不删历史）\n' +
    '      daluo queue steer <日志文件> <id>             改成插话（下一轮 request 就带上）\n' +
    '\n寻址 = 日志文件 basename（与 --resume 同语义）\n'
}

export interface QueueCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  cwd: string
}

/** 待发项一行（纯函数，便于测格式）。 */
export function formatInboxItem(item: InboxItem): string {
  const tag = item.placement === 'steering' ? '插话' : '排队'
  const text = item.content.length > 60 ? `${item.content.slice(0, 60)}…` : item.content
  return `${item.id}  [${tag}]  ${text}`
}

export async function runQueueCommand(argv: string[], io: QueueCommandIO): Promise<number> {
  // `positional` **不含子命令**（子命令在 `command`）——与 `session.ts` 同一口径
  const { command: sub, positional, flags } = parseCliArgs(argv, { valueOptions: [] })
  const target = positional[0]
  if (sub === undefined || target === undefined) {
    io.err(queueUsage())
    return EXIT.input
  }
  const file = resolveResumeTarget(target, io.cwd)
  // **写者锁**（spec/session-lifecycle.md 演进「跨进程写者」）：有人在写就如实拒绝——
  // 直接写下去的实测后果是「那条没人理 + 把对方这一轮撞死」，比拒绝坏得多。
  const writer = liveWriterPid(file)
  if (writer !== undefined) {
    io.err(`daluo queue: ${writerBusyMessage(writer)}`)
    return EXIT.input
  }
  const log = await EventLog.restore(file)
  try {
    switch (sub) {
      case 'add': {
        const text = positional[1]
        if (text === undefined) {
          io.err('daluo queue add: 缺文本（用法 `daluo queue add <日志文件> <文本> [--steer]`）')
          return EXIT.input
        }
        const id = await enqueueInput(log, { content: text, placement: flags.has('steer') ? 'steering' : 'queued' })
        io.out(`已入队：${id}${flags.has('steer') ? '（插话：下一轮 request 带上）' : '（排队：这一轮跑完当下一回合）'}`)
        return 0
      }
      case 'ls': {
        const pending = pendingInputs(log)
        if (pending.length === 0) { io.out('队列为空。'); return 0 }
        for (const item of pending) io.out(formatInboxItem(item))
        return 0
      }
      case 'rm': {
        const id = positional[1]
        if (id === undefined) { io.err('daluo queue rm: 缺待发项 id（先用 `daluo queue ls` 看）'); return EXIT.input }
        await removeInput(log, id)
        io.out(`已移出队列：${id}`)
        return 0
      }
      case 'steer': {
        const id = positional[1]
        if (id === undefined) { io.err('daluo queue steer: 缺待发项 id（先用 `daluo queue ls` 看）'); return EXIT.input }
        await requeueInput(log, id, 'steering')
        io.out(`已改成插话：${id}`)
        return 0
      }
      default:
        io.err(`daluo queue: 未知子命令 ${sub}\n${queueUsage()}`)
        return EXIT.input
    }
  } catch (error) {
    // core 拒的用户级错误（空文本 / 未知 id / 已投递…）→ 一行可读 + exit 42
    if (error instanceof LifecycleUserError) { io.err(`daluo queue: ${error.message}`); return EXIT.input }
    throw error
  }
}

/** 产品入口：接 process 的流与真实 cwd。 */
export async function queueMain(argv: string[]): Promise<void> {
  const code = await runQueueCommand(argv, {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
    cwd: process.cwd(),
  })
  if (code !== 0) process.exit(code)
}
