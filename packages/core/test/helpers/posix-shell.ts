/**
 * 「本机的 POSIX 壳能不能当正常 shell 用」探针（后台任务 / 真 bash / sh -c 类用例共用）。
 *
 * 产品在 Windows 上按 PATH 找 `bash.exe`（`packages/core/src/agent/tools/shell.ts:8-11`，口径是
 * Git for Windows/MSYS）。若 PATH 落到 **WSL 的 bash**：普通前台调用能跑，但
 * ①每次启动慢 ~3s（`waitFor(…, 3000)` 级别的等待直接超时）；
 * ②原先「`detached` 起进程时 **stdout 收不到**」——**这一条 2026-12-06 已修**（`U-41`：
 * Windows 上不再 `detached`，见 `spec/bash-background.md` 演进节），现在输出回得来，但 ① 仍在。
 * 于是「真 spawn 一个 shell 拿输出」类用例在这台机器上仍不适合照跑——那是**机器条件**（启动延迟），
 * 不是被测行为，应如实跳过（装了 Git Bash 的 Windows 探针通过，照跑）；macOS/Linux 恒跑。
 *
 * 判据 = Git for Windows 的固定安装路径存在（见 `GIT_BASH_CANDIDATES`）。不用「spawn 一次看壳报什么」：
 * 那种探针在负载/hook 环境下会翻转，跳过门就不可复现了。
 */
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 本机文件系统有没有 POSIX 权限位（0600/0755）。
 *
 * Windows 的 `chmod` 只翻只读位，`stat().mode` 恒带 0o666/0o444 之类，`st_mode & 0o777` 永远到不了 0600
 * 或 0755。断言「落盘后是 0600」「可执行位还在」的用例在 win32 上**不可能成立**——那是文件系统语义，
 * 不是被测行为 ⇒ 如实跳过；macOS/Linux 恒跑。
 */
export const 有POSIX权限位: boolean = process.platform !== 'win32'

/** 本进程有没有建软链的特权（探测一次，结果缓存）。 */
let symlinkCached: boolean | undefined
export function 有软链权限(): boolean {
  if (symlinkCached !== undefined) return symlinkCached
  if (process.platform !== 'win32') return (symlinkCached = true)
  // Windows 普通用户默认没有 SeCreateSymbolicLinkPrivilege：symlink 抛 EPERM。
  try {
    const d = mkdtempSync(join(tmpdir(), 'daluo-symlink-probe-'))
    const target = join(d, 'target.txt')
    writeFileSync(target, 'x')
    symlinkSync(target, join(d, 'link.txt'))
    rmSync(d, { recursive: true, force: true })
    symlinkCached = true
  } catch {
    symlinkCached = false
  }
  return symlinkCached
}

let cached: boolean | undefined

/**
 * Git for Windows 的固定安装位置。**静态判断**，不 spawn：spawn 探针（看壳自己报不报
 * `WSL_DISTRO_NAME`）在负载/hook 环境下会翻转（2026-11-01 实测：同一条 `npm test` 直接跑全绿，
 * 经 git pre-commit 跑同一份代码却有 6 条「真跑 bash」用例从跳过变成执行并失败），
 * 跳过门必须**确定性**，否则全量结果不可复现。装了 Git Bash 的 Windows 照跑；只有 WSL 的机器跳过。
 */
const GIT_BASH_CANDIDATES = [
  join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
  join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'bash.exe'),
  join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
  join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'bin', 'bash.exe'),
]

/** 本机 `defaultShell()` 是否是一个能正常用的 POSIX 壳（非 WSL）。 */
export function 有可用POSIX壳(): boolean {
  if (cached !== undefined) return cached
  if (process.platform !== 'win32') {
    cached = true
    return cached
  }
  cached = GIT_BASH_CANDIDATES.some((p) => p !== '' && existsSync(p))
  return cached
}
