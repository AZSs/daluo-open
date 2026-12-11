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
import { EventLog, LifecycleUserError, editInput, enqueueInput, liveWriterPid, removeInput, requeueInput, withFileLock, writerBusyMessage, 锁占用错误, type InboxItem } from '@daluo/core/internal'
import { readPendingInputs } from './queue-view.ts'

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
  const 写命令 = sub === 'add' || sub === 'rm' || sub === 'steer'
  if (!写命令 && sub !== 'ls') {
    io.err(`daluo queue: 未知子命令 ${sub}\n${queueUsage()}`)
    return EXIT.input
  }

  /** 真正的读改写；调用方负责把它放进合适的互斥边界。 */
  const 执行子命令 = async (): Promise<number> => {
    if (sub === 'ls') {
      // **纯只读回放**：不能走 EventLog.restore——它会物理截断末行残行并写 `.repairs`，
      // 那会让「看一眼队列」变成写操作（spec/session-replay.md 决策 3；GitHub #118 复审）。
      const { pending, truncated } = await readPendingInputs(file)
      if (truncated) io.err('daluo queue ls: 日志末行是断的（只读展示，未修文件）')
      if (pending.length === 0) { io.out('队列为空。'); return 0 }
      for (const item of pending) io.out(formatInboxItem(item))
      return 0
    }
    const log = await EventLog.restore(file)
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
  }

  try {
    if (!写命令) {
      // ls 只读：不占跨进程事务锁（否则并发 ls 会互相等待，且可能挡住 Runner 启动）。
      const writer = liveWriterPid(file)
      if (writer !== undefined) {
        io.err(`daluo queue: ${writerBusyMessage(writer)}`)
        return EXIT.input
      }
      return await 执行子命令()
    }
    // add/rm/steer：file-lock 把跨进程读改写串行化；锁内再查 live writer，
      // 有 Runner 就如实拒绝。Runner 启动也只在 claim 写者锁的瞬间持同一把 file-lock，
      // 因此不会出现“queue 的短锁把同进程 /chat 假判成另一个写者”。
    return await withFileLock(file, async () => {
      const writer = liveWriterPid(file)
      if (writer !== undefined) {
        io.err(`daluo queue: ${writerBusyMessage(writer)}`)
        return EXIT.input
      }
      return await 执行子命令()
    })
  } catch (error) {
    // core 拒的用户级错误（空文本 / 未知 id / 已投递…）→ 一行可读 + exit 42
    if (error instanceof LifecycleUserError) { io.err(`daluo queue: ${error.message}`); return EXIT.input }
    if (error instanceof 锁占用错误) { io.err(`daluo queue: ${error.message}`); return EXIT.input }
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
