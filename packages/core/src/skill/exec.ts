/**
 * 技能正文 `!`cmd`` 的**真实执行器**（`spec/builtin-skills.md` §4）。
 *
 * 两道闸，缺一不可：
 * 1. **走完整 pre-execute 链**（`dispatchPreExecute`：用户插件 → external hooks → policy）且必须是 allow：
 *    ask/deny 一律不跑（只注记「未执行」）——技能正文不能给自己发一张「加载即执行」的通行证。
 *    **边界**：Guardian 与 doom-loop 挂在 `tools/execute` 阶段，本路径不经过它们；它的补偿是
 *    「只在 danger-full 档跑」——低档（会套 OS 沙箱的那些）在这里直接拒绝执行。
 * 2. **只在全权档执行**：bash 工具在低档会套 OS 沙箱（bwrap 等），而这里的执行器没有沙箱通道；
 *    低档直接不跑并说明原因（「要跑请显式调 bash 工具」），宁可少一个能力，也不绕过沙箱。
 *
 * 输出是**结构化**的 `{code, stdout, stderr}`：不复用 bash 工具的格式化文本（那是给人看的，
 * 解析它等于第二套协议，遇到 `[exit N]` 标记就错位）。
 */
import { spawn } from 'node:child_process'

import type { SkillCommandExecutor, SkillCommandResult } from './interpolate.ts'

export type 技能执行判定 =
  | { readonly kind: 'allow' }
  | { readonly kind: 'ask' | 'deny'; readonly reason?: string }

export interface 技能命令执行选项 {
  readonly cwd: string
  /** 当前权限档（可给取值函数：会话内可能切档）；只有 `danger-full` 允许执行（理由见头注②）。 */
  readonly profile: 'read-only' | 'workspace' | 'danger-full' | (() => 'read-only' | 'workspace' | 'danger-full')
  /**
   * 判定（调用方注入**完整 pre-execute 链**：user 插件 → external hooks → policy；缺省 = 拒绝）。
   * 允许异步：`dispatchPreExecute` 要 await 外部命令 hook。
   */
  readonly decide: (命令: string) => 技能执行判定 | Promise<技能执行判定>
  /** 单条超时（毫秒）。 */
  readonly timeoutMs?: number
}

const 缺省超时 = 10_000
const 输出上限 = 64 * 1024

/** 起一个 `sh -lc` 并收集结构化结果（超时/输出超限都如实报，不静默截断退出码）。 */
function 跑命令(command: string, cwd: string, timeoutMs: number): Promise<SkillCommandResult> {
  return new Promise((resolve) => {
    /**
     * `detached: true` 让子进程自成一个进程组：超时时杀**整个组**。只杀直接子进程时，
     * `sh -lc 'x & wait'` 这类孙进程会继续持着 stdout 管道 ⇒ `close` 永不触发、Promise 挂死（审查指出）。
     */
    const child = spawn('/bin/sh', ['-lc', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let stdout = ''
    let stderr = ''
    let 超时 = false
    let 已收尾 = false
    /** 收尾只做一次（`exit` 兜底与 `close` 可能都到）。 */
    const 收尾 = (r: SkillCommandResult): void => {
      if (已收尾) return
      已收尾 = true
      clearTimeout(timer)
      clearTimeout(兜底)
      resolve(r)
    }
    const timer = setTimeout(() => {
      超时 = true
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    /** 兜底：进程组里还有人不放管道时，`close` 不会来——晚 2 秒强制交结果，绝不挂死。 */
    const 兜底 = setTimeout(() => {
      收尾({ code: 0, stdout, stderr, error: `超时（>${String(timeoutMs)}ms，进程未完全退出）` })
    }, timeoutMs + 2_000)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 输出上限) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 输出上限) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      收尾({ code: 0, stdout: '', stderr: '', error: `启动失败：${error.message}` })
    })
    child.on('close', (code) => {
      if (超时) 收尾({ code: 0, stdout, stderr, error: `超时（>${String(timeoutMs)}ms）` })
      else 收尾({ code: code ?? 0, stdout, stderr })
    })
  })
}

/** 建一个给 `SkillRuntime.exec` 用的执行器：**先判、再跑**。 */
export function 建技能命令执行器(opts: 技能命令执行选项): SkillCommandExecutor {
  return async (command) => {
    const profile = typeof opts.profile === 'function' ? opts.profile() : opts.profile
    if (profile !== 'danger-full') {
      return { code: 0, stdout: '', stderr: '', error: `当前档 ${profile} 不执行插值命令（要跑请显式调 bash 工具）` }
    }
    const 判定 = await opts.decide(command)
    if (判定.kind !== 'allow') {
      return { code: 0, stdout: '', stderr: '', error: `权限未授予（${判定.kind}）` }
    }
    return 跑命令(command, opts.cwd, opts.timeoutMs ?? 缺省超时)
  }
}
