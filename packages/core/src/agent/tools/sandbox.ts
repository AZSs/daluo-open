/**
 * Sandbox（spec/sandbox.md + C4 演进）：按平台选择 OS 级沙箱执行——
 * darwin → sandbox-exec（seatbelt，现有黑名单：禁写破坏面 + 禁网，workspace 写 allow 前置）；
 * linux → bubblewrap（bwrap，若安装）：--unshare-net + 只读系统 + bind workspace + proc/dev（白名单式最小）。
 * 探测（platformSandboxKind，同步缓存）供 policy 自动放行门与 bash 装配。policy 决策层；sandbox 执行层（OS 强制）。
 * C4 最小不做：seccomp/容器/跨平台三态真跑（本机 darwin 真跑；linux bwrap 真跑需 Linux 环境，测试标平台门）。
 */
import { spawnSync } from 'node:child_process'
import { defaultShell } from './shell.ts'

export type SandboxKind = 'seatbelt' | 'bwrap' | 'none'

let cached: SandboxKind | undefined

/** 当前平台是否 macOS（sandbox-exec 可用）。 */
export function isDarwin(): boolean {
  return typeof process !== 'undefined' && process.platform === 'darwin'
}

/** 当前是否 Linux。 */
export function isLinux(): boolean {
  return typeof process !== 'undefined' && process.platform === 'linux'
}

function probe(cmd: string): boolean {
  try {
    return spawnSync(cmd, ['--version'], { timeout: 2000 }).status === 0
  } catch {
    return false
  }
}

/** 探测当前平台可用的沙箱种类（同步，进程级缓存一次）。 */
export function platformSandboxKind(): SandboxKind {
  if (cached) return cached
  if (isDarwin()) cached = 'seatbelt'
  else if (isLinux()) cached = probe('bwrap') ? 'bwrap' : 'none'
  else cached = 'none'
  return cached
}

/** 当前平台是否有可用的 OS 沙箱（policy workspace 自动放行门用）。 */
export function hasActiveSandbox(): boolean {
  return platformSandboxKind() !== 'none'
}

/**
 * 生成 seatbelt 黑名单 profile：allow workspace 写前置，随后 deny 破坏面写 + deny network。
 * 黑名单而非白名单（seatbelt 白名单需枚举 bash 依赖，脆）。
 * 注意 seatbelt 规则顺序：allow 子路径必须在 deny 父路径之前。
 */
export function buildSandboxProfile(workspace: string): string {
  return `(version 1)
(allow default)
(allow file-write* (subpath "${workspace}"))
(deny file-write* (subpath "/Users"))
(deny file-write* (subpath "/etc"))
(deny file-write* (subpath "/System"))
(deny file-write* (subpath "/var"))
(deny network*)`
}

/** profile 写入临时文件路径（seatbelt 执行用）。 */
export function sandboxProfilePath(workspace: string): string {
  return `/tmp/daluo-sandbox-${Math.random().toString(36).slice(2)}.sb`
}

/**
 * bubblewrap 执行参数（linux，白名单式最小）：禁网 + 只读系统目录 + bind workspace（可写）+ proc/dev + chdir。
 * 纯函数可单测；真跑需 Linux 环境 + bwrap。
 */
export function buildBwrapProfileArgs(workspace: string): string[] {
  return [
    '--unshare-net',
    '--proc', '/proc',
    '--dev', '/dev',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind', '/bin', '/bin',
    '--ro-bind', '/lib', '/lib',
    '--ro-bind', '/lib64', '/lib64',
    '--bind', workspace, workspace,
    '--chdir', workspace,
  ]
}

/**
 * 取 workspace 沙箱的启动命令/参数（异步：seatbelt 需先写 profile；返回 cleanup 供调用方删除临时文件）。
 * kind=none → 原样 bash（调用方按无沙箱装配）。
 */
export async function sandboxLaunch(
  workspace: string,
): Promise<{ kind: SandboxKind; command: string; args: string[]; profilePath?: string }> {
  const kind = platformSandboxKind()
  if (kind === 'seatbelt') {
    const { writeFile } = await import('node:fs/promises')
    const profilePath = sandboxProfilePath(workspace)
    await writeFile(profilePath, buildSandboxProfile(workspace), 'utf8')
    return { kind, command: '/usr/bin/sandbox-exec', args: ['-f', profilePath, '/bin/bash'], profilePath }
  }
  if (kind === 'bwrap') {
    return { kind, command: 'bwrap', args: [...buildBwrapProfileArgs(workspace), '/bin/bash'] }
  }
  // 无 OS 沙箱平台（含 Windows）→ 回落到**平台默认 shell**（与 bash 工具同一解析）。
  // 这里曾硬编码 `/bin/bash`：Windows 上该路径不存在 → spawn ENOENT；而 CLI 默认
  // `enableBashSandbox: true` 会走这条分支，于是产品在 Windows 上**每一条 bash 都失败**
  // （2026-09-13 真跑 daluo 分析两个仓库时暴露：连 `echo hello` 都 ENOENT）。
  return { kind, command: defaultShell(), args: [] }
}
