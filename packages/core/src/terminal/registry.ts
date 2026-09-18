/**
 * 终端会话注册表（spec/web-terminal.md）：**谁在跑、id 是谁、什么时候收掉**。
 * 对齐 dsh `packages/terminal/terminal`（它的 service 只管 id/发布/授权/收尾，终端机制在 backend 里）——
 * 我们同样分两层：机制在 {@link TerminalSession}，归属与生命周期在这里。
 *
 * **一个会话一个 id**：面板按 id 订增量、按 id 发命令；进程退出后 id 不回收（状态如实停在 exited，
 * 面板还能读回滚、还能看到退出码）。收尾只有三条路：显式 `close`、注册表整体 `closeAll`（服务关时）、
 * 或者进程自己退出（留在表里，等 close 清账）。
 */
import { defaultShell } from '../agent/tools/shell.ts'

import { TerminalSession, type TerminalSessionStatus } from './session.ts'

/** 开一个终端会话要什么（缺省 shell 与参数按本仓约定补）。 */
export interface TerminalOpenOptions {
  /** 起始工作目录（调用方负责把它钉在工作区内——注册表不碰路径门）。 */
  cwd?: string
  shell?: string
  shellArgs?: string[]
  /** 额外环境变量。 */
  env?: Record<string, string>
  /**
   * 把整条交互式 shell 包进 OS 沙箱（spec/policy.md 演进节）。**由调用方先解出策略**——
   * 模型侧终端工具从 policy 注入的 `sandbox` 拿；网页面板不传 = 用户自己的 shell（行为不变）。
   * 判据抓到过一次「传了但没生效」：registry 忘了转发它，会话照旧裸跑而结果里还写着「已按档位处理」。
   */
  sandbox?: { workspace: string; readOnly?: boolean }
}

/** 一个会话的对外快照（面板与判据都只看这个，不碰会话内部）。 */
export interface TerminalSnapshot {
  id: string
  status: TerminalSessionStatus
  /** 顶层进程号（拿不到就没有）。 */
  pid?: number
}

export class TerminalRegistry {
  private readonly sessions = new Map<string, TerminalSession>()
  private seq = 0

  /** 开一个会话并等它到就绪（启动输出在 `session.motd` 里）。 */
  async open(options: TerminalOpenOptions = {}): Promise<TerminalSession> {
    this.seq += 1
    const id = `term-${this.seq}`
    const session = await TerminalSession.create({
      id,
      ...(options.shell === undefined ? {} : { shell: options.shell }),
      ...(options.shellArgs === undefined ? {} : { shellArgs: options.shellArgs }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
    })
    this.sessions.set(id, session)
    return session
  }

  get(id: string): TerminalSession | undefined {
    return this.sessions.get(id)
  }

  /** 表里还剩几个（含已退出但没清账的）。 */
  size(): number {
    return this.sessions.size
  }

  list(): TerminalSnapshot[] {
    return [...this.sessions.values()].map((session) => {
      const pid = session.pid()
      return { id: session.id, status: session.status(), ...(pid === undefined ? {} : { pid }) }
    })
  }

  /** 关掉一个会话并把它从表里清掉（不在表里返回 false——调用方据此回 404）。 */
  async close(id: string): Promise<boolean> {
    const session = this.sessions.get(id)
    if (session === undefined) return false
    this.sessions.delete(id)
    await session.dispose()
    return true
  }

  /** 服务关闭时用：全部收掉（幂等）。 */
  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(all.map((session) => session.dispose()))
  }
}
