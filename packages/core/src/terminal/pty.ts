/**
 * **真 PTY** 的接缝（spec/web-terminal.md 的「真 PTY」那一片）。
 *
 * 为什么要有这一层：行式管道拿不到 tty，于是三类东西永远做不到——①`isatty` 类程序自己关色
 * （`git status --short` 在活体里就是不带色）；②**行编辑**（方向键/历史/Tab 补全/Ctrl-A 那些由 shell 的
 * readline 做，它要先认为自己连着终端）；③**TUI**（vim/htop 要光标寻址、备用屏、终端尺寸）。
 *
 * 依赖与降级：`node-pty`（原生，自带预编译）。**它是可选依赖**——加载不到（瘦安装 `--omit=optional` /
 * 平台没预编译 / 被脚本审批拦掉没 chmod）就返回 null，会话退化成管道（能力如实少三项，不假装）。
 * 放 optional 的理由是**安装面**：prebuilds 只有 darwin 与 win32，linux 上装它必然走 node-gyp
 * （要 python + 编译链）——那是「想要 PTY 的人」该付的代价，不该拖住只想跑 headless 的容器。
 *
 * 实测记档（2026-09-18，2026-10-21 补）：npm 的 allow-scripts 门会拦掉 node-pty 的 postinstall，
 * 而它正是给 `spawn-helper` 补 +x 的那一步；没有执行位时 `pty.spawn` 报 `posix_spawnp failed`。
 * **npm 11 起这是默认行为**（不是要用户额外开什么开关）：`npm i @daluo/core` 只打印一行
 * `npm warn allow-scripts`，装完 tarball 里那个文件还是 644（`npm pack node-pty@1.1.0` 实测）。
 * 所以这里**自己补一次执行位**；补不上（只读安装）就当作没有 PTY ⇒ 调用方降级到管道档，
 * 而不是留个模块等第一次 spawn 崩在用户面前。
 */
import { chmodSync, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** node-pty 的最小面（只声明我们真用的）。 */
export interface PtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void }
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

export interface PtyModule {
  spawn(file: string, args: string[], options: {
    name: string
    cols: number
    rows: number
    cwd?: string
    env: Record<string, string | undefined>
  }): PtyProcess
}

let cached: PtyModule | null | undefined

/**
 * 取（并缓存）node-pty。**加载不到返回 null**（调用方降级），不抛。
 * @returns PTY 模块或 null。
 */
export function loadPty(): PtyModule | null {
  if (cached !== undefined) return cached
  cached = null
  try {
    const require = createRequire(import.meta.url)
    const entry = require.resolve('node-pty')
    // 预编译包的 `spawn-helper` 少了执行位 ⇒ posix_spawnp failed。
    // 这是 npm 脚本审批门拦掉 postinstall 的后果（npm 11 起默认就不跑 install 脚本，
    // 上游 tarball 里这个文件是 644），这里自己补一次。
    const helpers = [
      join(dirname(entry), '..', 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
      join(dirname(entry), '..', 'build', 'Release', 'spawn-helper'),
    ].filter((p) => existsSync(p))
    const executable = (): boolean => helpers.some((p) => (statSync(p).mode & 0o111) !== 0)
    if (helpers.length > 0 && !executable()) {
      for (const p of helpers) {
        try {
          chmodSync(p, 0o755)
        } catch {
          /* 只读安装（全局 npm / 只读挂载）：补不了 */
        }
      }
      // 补不上就**当作没有 PTY**：让调用方降级到管道档（能力如实少三项），
      // 而不是留着模块等到第一次 spawn 崩在用户面前（`posix_spawnp failed` 那是内部报错，用户看不懂）。
      if (!executable()) return null
    }
    const mod = require('node-pty') as PtyModule
    cached = typeof mod?.spawn === 'function' ? mod : null
  } catch {
    cached = null
  }
  return cached
}

/** 测试用：把缓存清掉（判据要验「没有 node-pty 也能跑」那条降级路）。 */
export function resetPtyCache(): void {
  cached = undefined
}

/**
 * PTY 里的 shell 参数（与管道那条路**不同**，实测确认的三件）：
 * - **不要 `exec 2>&1`**：pty 本来就只有一条流（stderr 也走 pty），再 `exec` 一次是多余的；
 * - **不要 `set +m`**：tty 上 job control **本来就该开着**（这正是我们要的——Ctrl-C 打前台作业、
 *   `fg`/`bg`/`%1` 都能用）；管道那条路关它是没办法的办法；
 * - **rc 仍要拼**：提示符/别名还是他的，我们只挂就绪标记（`PROMPT_COMMAND` / `precmd_functions`）。
 */
export function ptyShellArgs(dialect: 'bash' | 'zsh', rcFile: string): string[] {
  return dialect === 'zsh' ? ['-i'] : ['--rcfile', rcFile, '--noprofile', '-i']
}

/** PTY 的终端名（xterm-256color 是程序们普遍认的档）。 */
export const PTY_TERM_NAME = 'xterm-256color'
