/**
 * 命令注册表 CommandRegistry（spec: spec/commands.md）——宿主斜杠命令的注册/列出/执行。
 *
 * **为什么在 core 而不是 CLI**：执行语义（run/done 两事件落盘、admission miss 不落事件、
 * settle 不抛、空会话拒绝）要有单一来源——CLI 与未来 HTTP/UI 入口各写一份必漂移
 * （同一仓库教训：lifecycle 校验散在入口会漂移，见 lifecycle.ts 头注）。
 * **内置命令集是产品决策不是契约**，注册在装配处（CLI chatMain），core 只提供注册表本身。
 */
import { randomUUID } from 'node:crypto'

import type { EventLog } from './event-log.ts'

/**
 * 命令名形态：小写字母开头，只含小写字母/数字/连字符（不含斜杠/空白/大写）。
 * fail loud 在 register 时（不是执行时静默 miss）——注册是开发者行为，早炸早修。
 */
const COMMAND_NAME_RE = /^[a-z][a-z0-9-]*$/

/** handler 执行上下文：args + log（做会话级动作）+ registry（自省命令如 /help）。 */
export interface CommandContext {
  /** 去名字后的剩余原文（已 trim）——`/title 新名` 的 args 是 `新名`。 */
  args: string
  /** 会话事件日志：命令能做会话级动作（v1 核心场景，如 /title 落 session/renamed）。 */
  log: EventLog
  /** 注册表自身：让 /help 这类自省命令存在（spec 决策 3）。 */
  registry: CommandRegistry
}

/** handler 返回值即 command/done 的 message（用户可读的结果文本）。 */
export type CommandHandler = (ctx: CommandContext) => Promise<string>

/** 注册项的公开描述（list 的返回形态）。 */
export interface CommandDescriptor {
  name: string
  description: string
}

export interface RegisterCommandOptions {
  name: string
  description: string
  handler: CommandHandler
  /**
   * 缺省 true。false = run 事件不落 args（敏感命令的面）——**记录与执行分离**：
   * 不落日志 ≠ handler 执行时看不到（ctx.args 永远是完整原文）。
   */
  recordArgs?: boolean
}

export class CommandRegistry {
  private readonly commands = new Map<string, RegisterCommandOptions>()

  /** 注册一条命令，返回注销 disposer（注销后 execute 视为未知名）。 */
  register(opts: RegisterCommandOptions): () => void {
    if (!COMMAND_NAME_RE.test(opts.name)) {
      throw new Error(
        `CommandRegistry: 非法命令名 "${opts.name}"（须匹配 ^[a-z][a-z0-9-]*$：小写字母开头，不含大写/斜杠/空白）`,
      )
    }
    if (this.commands.has(opts.name)) {
      throw new Error(`CommandRegistry: 命令 "${opts.name}" 已注册`)
    }
    this.commands.set(opts.name, opts)
    return () => {
      this.commands.delete(opts.name)
    }
  }

  /** 这个命令名是否已注册（技能斜杠行要**让位**给宿主命令，冲突时宿主优先）。 */
  has(name: string): boolean {
    return this.commands.has(name)
  }

  /** 全部已注册命令的 descriptor，按名排序（/help 呈现稳定有序）。 */
  list(): CommandDescriptor[] {
    return [...this.commands.values()]
      .map((c) => ({ name: c.name, description: c.description }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * 解析并执行一行输入。admission miss（非 `/` 开头 / 名字形态不对 / 名字未注册）
   * → 返回 undefined 且**不 append 任何事件**（没进过 handler 就没有历史，dsh 同款）。
   *
   * 空会话（无 session/created → 无 sessionId）→ throw：事件骨架要求 sessionId，
   * 伪造身份会破坏「sessionId 是身份」的校验链——调用方（CLI）以可读错误呈现。
   */
  async execute(log: EventLog, line: string): Promise<string | undefined> {
    if (!line.startsWith('/')) return undefined // 非 / 行：不是命令，交回普通输入路径
    const body = line.slice(1)
    const sp = body.search(/\s/)
    const name = sp === -1 ? body : body.slice(0, sp)
    if (!COMMAND_NAME_RE.test(name)) return undefined // 坏名字形态：admission miss
    const command = this.commands.get(name)
    if (!command) return undefined // 未知名：admission miss
    const sessionId = log.state.sessionId
    if (!sessionId) {
      throw new Error('CommandRegistry.execute: 日志无 sessionId（空会话还没有身份，先跑一轮对话再执行命令）')
    }
    const args = sp === -1 ? '' : body.slice(sp + 1).trim()
    const commandId = `c-${randomUUID()}` // 配对 run/done（spec 决策 2）
    // seq 走日志自身长度 + 1（与 lifecycle.nextSeq 同口径：loadEvents 保证密度，长度即末条 seq）。
    const nextSeq = () => log.nextSeq()
    // run 在 handler 调用**前**落盘（spec 决策 2）：事件进不了日志，历史就断了——fail loud。
    // recordArgs:false → args 字段整个不写（非空串遮蔽）。
    await log.append({
      sessionId,
      seq: nextSeq(),
      ts: new Date().toISOString(),
      type: 'command/run',
      commandId,
      name,
      ...(command.recordArgs === false ? {} : { args }),
      source: 'user',
    })
    try {
      const message = await command.handler({ args, log, registry: this })
      await log.append({
        sessionId,
        seq: nextSeq(),
        ts: new Date().toISOString(),
        type: 'command/done',
        commandId,
        outcome: { kind: 'ok', ...(message ? { message } : {}) },
      })
      return message
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // settle 语义（spec 决策 2）：handler 抛错不向上抛，落 error done、返回错误文本。
      // done 落盘失败在此**让位**（不覆盖真正的失败原因——spec 决策 2）。
      await log
        .append({
          sessionId,
          seq: nextSeq(),
          ts: new Date().toISOString(),
          type: 'command/done',
          commandId,
          outcome: { kind: 'error', message },
        })
        .catch(() => {})
      return message
    }
  }
}
