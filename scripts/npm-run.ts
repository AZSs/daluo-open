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
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

/**
 * **工程命令环境**（`P1-m`，spec/engineering-skeleton.md 演进）：净化 + **合成 HOME / XDG**。
 *
 * 为什么：工程命令（装包验收、真模型评测……）会启动真正的产品，而产品会往**用户的**配置目录写东西
 * （`daluo run --trust` 追加 `trustedDirs`、全局记忆、设置……）。在开发者机器上跑一次验收就改动
 * `~/.config/daluo` 是不可接受的副作用——它让「跑测试」与「用产品」互相污染，也会把凭证/信任目录
 * 带进本不该有的地方。若存的做法：每条工程命令都在合成 HOME 里跑（`tools/run.py`）。
 *
 * 口径：
 * - `HOME` / `USERPROFILE`（Windows）与 `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_CACHE_HOME` /
 *   `XDG_STATE_HOME` / `TMPDIR`·`TEMP`·`TMP` 全部指向**新建的临时根**；
 * - 在 `cleanEnv()` 之上叠加（Node 钩子仍净化）；
 * - **不**去动 `process.env`：返回一份新对象，调用方显式传给子进程（同进程的其它逻辑不受影响）。
 *
 * 边界：它只描述**环境**，不判断「哪些命令该用它」——调用方（`verify-install`、评测本地执行器的
 * `隔离用户配置`）自己决定；`npm install` 这类**构建**命令仍走 `cleanEnv()`（要复用用户 npm 缓存）。
 */
export function engineeringEnv(opts: { home?: string } = {}): NodeJS.ProcessEnv {
  const 家 = opts.home ?? mkdtempSync(join(tmpdir(), 'daluo-eng-home-'))
  const env = cleanEnv()
  env.HOME = 家
  env.USERPROFILE = 家
  env.XDG_CONFIG_HOME = join(家, '.config')
  env.XDG_DATA_HOME = join(家, '.local', 'share')
  env.XDG_CACHE_HOME = join(家, '.cache')
  env.XDG_STATE_HOME = join(家, '.local', 'state')
  const tmp = join(家, 'tmp')
  mkdirSync(tmp, { recursive: true })
  env.TMPDIR = tmp
  env.TEMP = tmp
  env.TMP = tmp
  return env
}
