/**
 * `powershell` 工具（`T-03`）：**Windows 上没有 Git Bash 时的命令面**。
 *
 * 缺口：`defaultShell()` 在 Windows 上返回 `bash.exe`（Git for Windows / MSYS 提供），而干净机器上没有它
 * ⇒ `bash` 工具直接 ENOENT。那时用户能用的只有 PowerShell，模型却没有任何命令工具
 * （`bash` 的语义又是 POSIX 的 `sleep`/`/dev/null`/单引号，硬套过去只会错）。
 *
 * 三条边界（都是**故意**的，不是没做）：
 * 1. **不假装与 bash 同义**：单独一个工具、单独一段描述（`$env:X`、`Get-ChildItem`、双引号才是插值）；
 * 2. **判不准就不放行**：PowerShell 的语法（`;`、管道对象流、`$(...)`、别名、`&` 调用符）与 bash 不同，
 *    本仓的链式/前缀判定器**一个都不能复用** ⇒ policy 对它是「按档位 + 逐次确认」，不做按段授权；
 * 3. **没有沙箱**：OS 级沙箱（seatbelt/bwrap）只覆盖 macOS/Linux ⇒ 这里只靠档位与确认。
 */
import { existsSync } from 'node:fs'

import { scrubbedParentEnv } from '../env-scrub.ts'
import { 前台执行 } from '../process-group.ts'
import type { Tool } from '../tool.ts'
import { POWERSHELL } from './names.ts'

/** 单条命令的输出上限（字符；与 bash 的 maxBuffer 同量级）。 */
export const POWERSHELL_MAX_BUFFER = 8 * 1024 * 1024
/** 缺省超时（与 bash 的缺省一致：2 分钟）。 */
export const POWERSHELL_TIMEOUT_MS = 120_000

/**
 * **编码后的命令**（`-EncodedCommand`，UTF-16LE + base64）。
 *
 * 为什么不用 `-Command "<原文>"`（第一轮独立审查 P1）：Windows 上的命令行是一个**字符串**再交给
 * PowerShell 重新解析，Node 的转义与 PS 的引号规则是两套——命令里带双引号 / 尾部反斜杠会被**剥掉一层**
 * （`Get-Content "a b.txt"` 变成两个参数）。`-EncodedCommand` 绕开这一层，顺带解决中文/特殊字符。
 *
 * 另外在用户命令**前面**加一条 prelude：把控制台输出编码设成 UTF-8（中文 Windows 缺省是 GBK，
 * 按 utf8 解会得到乱码）。prelude 失败不影响命令本身（`try/catch` 吞掉）。
 */
export const POWERSHELL_PRELUDE =
  "try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }; $ProgressPreference = 'SilentlyContinue'; "

/** 拼 `-EncodedCommand` 的载荷（导出供判据直接钉编码形状）。 */
export function encodePowerShellCommand(command: string): string {
  return Buffer.from(POWERSHELL_PRELUDE + command, 'utf16le').toString('base64')
}

/**
 * 解出可执行文件；`undefined` = 这台机器上没有 PowerShell ⇒ 不注册这个工具（模型看不到它）。
 *
 * 顺序：`DALUO_POWERSHELL`（显式指定；非 Windows 平台**只能**靠它）→ `pwsh`（PowerShell 7+）
 * → `powershell`（Windows 自带的 5.1）。**只在 win32 自动探测**：macOS/Linux 上装没装 pwsh
 * 不该改变大罗的工具面（那是用户的 shell 偏好，不是这台机器的命令能力缺口）。
 */
export function resolvePowershell(input: {
  /** 注入平台（判据用；缺省 `process.platform`）。 */
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** 注入「这个程序在不在」的探测（判据用；缺省 `existsSync` + PATH 查找）。 */
  探?: (name: string) => boolean
} = {}): string | undefined {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const 探 = input.探 ?? 默认探测
  const 显式 = (env.DALUO_POWERSHELL ?? '').trim()
  if (显式 !== '') return 探(显式) ? 显式 : undefined
  if (platform !== 'win32') return undefined
  for (const 名 of ['pwsh.exe', 'powershell.exe']) if (探(名)) return 名
  return undefined
}

/** 缺省探测：绝对路径看文件，否则在 PATH 里找（Windows 会补 `.exe`）。 */
function 默认探测(name: string): boolean {
  if (name.includes('/') || name.includes('\\')) return existsSync(name)
  const 后缀s = process.platform === 'win32' && !/\.\w+$/u.test(name) ? ['.exe', ''] : ['']
  const 目录s = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
  for (const 目录 of 目录s) {
    for (const 后 of 后缀s) {
      if (目录 !== '' && existsSync(`${目录}${process.platform === 'win32' ? '\\' : '/'}${name}${后}`)) return true
    }
  }
  return false
}

/**
 * 造工具。`resolve` 注入 ⇒ 判据不必真装 PowerShell。
 *
 * **一次一条命令**：`-NoProfile -NonInteractive -Command <script>`；不传 `-File`（脚本路径语义不同，
 * 而模型要的是「跑一条命令就回」）。
 */
export function createPowershellTool(input: {
  resolve?: () => string | undefined
  /** 执行器注入（判据用；缺省 `execFile`）。 */
  exec?: (file: string, args: string[], opts: { timeoutMs: number; maxBuffer: number; env: NodeJS.ProcessEnv; cwd?: string; signal?: AbortSignal }) => Promise<{ stdout: string; stderr: string }>
} = {}): Tool {
  const 解 = input.resolve ?? (() => resolvePowershell())
  /**
   * 缺省执行器走 `前台执行`（与 bash **同一条**进程组纪律）：超时连整组收掉、孤儿账本一笔、
   * 边跑边推给后台接管的那套能力都在那里。第一版用的是裸 `execFile`——超时只杀父进程，
   * `powershell.exe` 派生的子进程会留在系统里（第一轮独立审查 P1）。
   */
  const 跑 = input.exec ?? (async (file, args, opts) => 前台执行(file, args, {
    timeoutMs: opts.timeoutMs,
    maxBuffer: opts.maxBuffer,
    env: opts.env,
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  }))
  return {
    name: POWERSHELL,
    description:
      '在 Windows 上跑一条 **PowerShell** 命令（没有 Git Bash 时的命令面）。'
      + '语法是 PowerShell 的：`$env:NAME`、`Get-ChildItem`、管道传的是**对象**；'
      + '**不要**用 bash 的 `sleep`/`/dev/null`/单引号转义。它没有 OS 文件沙箱，权限按档位与逐次确认。',
    readOnly: false,
    shell: true,
    /** 会话当前工作目录由 dispatch 注入（与 bash 同一条：**不能用模型自带的 cwd**）。 */
    cwdScoped: true,
    /** 与 bash 同风险级：让 Guardian 也审它（否则同一危险级的命令面一扇有审查一扇没有）。 */
    guardianReview: true,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'PowerShell 命令（一次一条；多行用 `;` 或换行）' },
      },
      required: ['command'],
    },
    timeoutMs: POWERSHELL_TIMEOUT_MS + 5_000,
    async run(input, signal) {
      const args = input as typeof input & { signal?: AbortSignal }
      const 命令 = typeof args.command === 'string' ? args.command : ''
      if (命令.trim() === '') return { kind: 'error', message: `${POWERSHELL}: 缺 command` }
      const exe = 解()
      if (exe === undefined) {
        return {
          kind: 'error',
          message: '这台机器上找不到 PowerShell（`pwsh` / `powershell.exe`）——可用 `DALUO_POWERSHELL` 指定路径；',
        }
      }
      try {
        const r = await 跑(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(命令)], {
          timeoutMs: POWERSHELL_TIMEOUT_MS,
          maxBuffer: POWERSHELL_MAX_BUFFER,
          // **子进程环境脱敏**（与 bash 同一份实现）：不脱敏就是把 LLM key 递给任意命令
          env: scrubbedParentEnv(),
          ...(typeof args.cwd === 'string' && args.cwd !== '' ? { cwd: args.cwd } : {}),
          ...(args.signal !== undefined || signal !== undefined ? { signal: args.signal ?? signal } : {}),
        })
        const 正文 = `${r.stdout}${r.stderr === '' ? '' : `\n[stderr]\n${r.stderr}`}`
        return { kind: 'success', output: 正文.trim() === '' ? '（没有输出，退出码 0）' : 正文 }
      } catch (error) {
        const e = error as { message?: unknown; code?: unknown; killed?: unknown; stdout?: unknown; stderr?: unknown }
        const 部分 = `${typeof e.stdout === 'string' ? e.stdout : ''}${typeof e.stderr === 'string' ? e.stderr : ''}`
        const 原因 = e.killed === true ? `超过 ${String(POWERSHELL_TIMEOUT_MS / 1000)}s 被终止` : String(e.message ?? error)
        return { kind: 'error', message: `${POWERSHELL} 失败（${原因}）${部分 === '' ? '' : `：\n${部分}`}` }
      }
    },
  }
}
