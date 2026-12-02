/**
 * 技能正文 `!`cmd`` 的**真实执行器**（`spec/builtin-skills.md` §4）。
 *
 * 两道闸，缺一不可：
 * 1. **policy 判定必须是 allow**：ask/deny 一律不跑（只注记「未执行」）——技能正文不能给自己发一张
 *    「加载即执行」的通行证。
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
  /** policy 判定（调用方注入真实 policy；缺省 = 拒绝）。 */
  readonly decide: (命令: string) => 技能执行判定
  /** 单条超时（毫秒）。 */
  readonly timeoutMs?: number
}

const 缺省超时 = 10_000
const 输出上限 = 64 * 1024

/** 起一个 `sh -lc` 并收集结构化结果（超时/输出超限都如实报，不静默截断退出码）。 */
function 跑命令(command: string, cwd: string, timeoutMs: number): Promise<SkillCommandResult> {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-lc', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let 超时 = false
    const timer = setTimeout(() => {
      超时 = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 输出上限) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 输出上限) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: 0, stdout: '', stderr: '', error: `启动失败：${error.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (超时) resolve({ code: 0, stdout, stderr, error: `超时（>${String(timeoutMs)}ms）` })
      else resolve({ code: code ?? 0, stdout, stderr })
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
    const 判定 = opts.decide(command)
    if (判定.kind !== 'allow') {
      return { code: 0, stdout: '', stderr: '', error: `权限未授予（${判定.kind}）` }
    }
    return 跑命令(command, opts.cwd, opts.timeoutMs ?? 缺省超时)
  }
}
