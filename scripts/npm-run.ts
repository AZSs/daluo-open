/**
 * 跨平台调用 npm（能力差距审计 A3 顺带修：`verify-install` 在 Windows 上跑不起来）。
 *
 * **三个实测事实**（2026-09-13，Node v24.9.0 / Windows）：
 * - `execFileSync('npm', …)` → **ENOENT**（Windows 上是 `npm.cmd`）；
 * - `execFileSync('npm.cmd', …)` → **EINVAL**（Node 20+ 拒绝无 shell 直接执行 `.cmd`/`.bat`）；
 * - `execFileSync('npm', …, { shell: true })` → 可行，但多一层 shell（注入面 + 引号坑）。
 *
 * 最优路径是**完全绕开 shell**：npm 生命周期脚本会注入 `npm_execpath`（指向 `npm-cli.js`），
 * 直接 `node npm-cli.js …` 即可；只有在脚本被 `node scripts/x.ts` 直跑（无 npm_execpath）
 * 时才退回带 shell 的 npm。
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 净化环境：宿主 Node 钩子不得替缺失文件顶班（对齐 verify-install 的既有做法）。 */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  delete env.npm_config_user_agent
  return env
}

/** 找到 npm 的 JS 入口（绕开 shell 与 .cmd 的三种平台坑）。 */
function npmCliPath(): string | undefined {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Windows Node 安装
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // POSIX
  ]
  return candidates.find((candidate) => candidate !== undefined && candidate.endsWith('.js') && existsSync(candidate))
}

/** 跑 npm 子命令并返回 stdout（跨平台；失败抛错，stderr 由调用方按需展示）。 */
export function runNpm(args: readonly string[], cwd: string): string {
  const cli = npmCliPath()
  if (cli !== undefined) {
    // 首选：直接以 node 跑 npm-cli.js——无 shell、参数不再二次解析（也避开 DEP0190）
    return execFileSync(process.execPath, [cli, ...args], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv(),
    })
  }
  return execFileSync('npm', [...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv(),
    // 兜底：Windows 无 shell 直跑 .cmd 会被 Node 拒（EINVAL）；此时 args+shell 会触发 DEP0190，
    // 但这是「找不到 npm-cli.js」的最后退路，正常安装（含 CI）都走上面那条。
    ...(process.platform === 'win32' ? { shell: true } : {}),
  })
}
