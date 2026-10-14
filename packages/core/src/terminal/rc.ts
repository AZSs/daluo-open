/**
 * 受控启动的 **rc 拼装**（spec/web-terminal.md 的「真终端」那一片）。
 *
 * 用户口径：「终端要这种真实的哦」——要的是**他自己的 shell、他自己的提示符与配色**
 * （截图里是 oh-my-zsh 的 `➜  <目录>`）。所以不能再像之前那样 `--noprofile --norc` 加自己设的 PS1。
 *
 * **为什么要拼一个临时 rc，而不是往 stdin 写一条命令**：写命令 = 多跑一条命令 = 多一个提示符
 * （首屏就出现两个提示符，用户已经贴回来过一次）。改成让 shell 启动时读**我们的** rc：里面先
 * source 他自己的 rc，再挂上我们的就绪标记钩子，最后 `exec 2>&1`（把 stderr 并进 stdout——
 * 真终端本来就只有一条流，顺带让「标记先到、输出后到」这种乱序不至于发生）。**一条命令都不注入**。
 *
 * 方言差异（都是实测过的）：
 * - `bash`：`bash --rcfile <tmp> --noprofile -i`。不写 `--norc` 才有他的别名与提示符；
 *   `--noprofile` 保留（面板不是登录 shell，加载 profile 会带进一堆登录期副作用）。
 * - `zsh`：`ZDOTDIR=<tmpdir> zsh -i`。zsh 从 `$ZDOTDIR/.zshrc` 读；我们在里面 source 他真正的
 *   `~/.zshrc`。**副作用如实记**：`$ZDOTDIR` 也决定 `.zshenv` 的查找位置，所以他的 `.zshenv` 这一版
 *   不会被加载（要加载就得把 `.zshenv` 也搬过来，那是另一件事）。
 * - 认不出/没有 `$SHELL`：回退 `/bin/bash`（同 bash 那条路）。
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { 删目录并核实 } from '../workspace/delete.ts'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { PTY_TERM_NAME } from './pty.ts'
import { PROMPT_MARKER_PREFIX } from './sanitize.ts'

/** 支持的方言（就绪标记的挂法不同）。 */
export type ShellDialect = 'bash' | 'zsh'

/** 一次会话的启动规格。 */
export interface ShellLaunch {
  shell: string
  args: string[]
  dialect: ShellDialect
  /** 要注入的环境（除 rc 之外的，比如 `TERM`、bash 的弃用提示开关）。 */
  env: Record<string, string>
  /** 临时 rc 目录（会话收尾时删）。 */
  rcDir?: string
  /** 那个 rc 文件（PTY 模式要用它拼 shell 参数）。 */
  rcFile?: string
}

/** 就绪标记的 shell 片段（与 sanitize 的前缀同源，两处一起改）。 */
export function markerSnippet(dialect: ShellDialect, pty = false): string {
  const printf = `printf '\\033]${PROMPT_MARKER_PREFIX}\\007'`
  if (dialect === 'zsh') {
    return [
      '# daluo：每次提示符之前吐一个 OSC 标记（就绪判定靠它；与 sanitize 的前缀同源）',
      // **每一轮提示符前都重关一次 job control**：只在 rc 里关不够——实测（zsh/bash 都一样）
      // 交互式 shell 会在提示符周期里把它弄回来，前台命令就又自己开一个进程组，组信号打不到它。
      '__daluo_mark() { ' + (pty ? '' : 'unsetopt monitor 2>/dev/null; ') + printf + '; }',
      'precmd_functions+=(__daluo_mark)',
      '# 关掉 zsh 那套「输出结尾标记」（`%` + CR），行式渲染器不需要它',
      'unsetopt prompt_sp prompt_cr 2>/dev/null',
      ...(pty ? [] : ['unsetopt monitor 2>/dev/null']),
    ].join('\n')
  }
  return [
    // **管道那条路**要每一轮提示符前重关一次 job control（只在 rc 里关不够，交互式 shell 会把 monitor
    // 弄回来 ⇒ 前台命令自己开进程组 ⇒ 组信号打不到它）。**PTY 那条路不关**——真 tty 上 job control
    // 正是我们要的（Ctrl-C 打前台作业、fg/bg 可用）。用户自己的 PROMPT_COMMAND 放在我们后面跑，不覆盖。
    'PROMPT_COMMAND="' + (pty ? '' : 'set +m; ') + printf + ';${PROMPT_COMMAND:-}"',
  ].join('\n')
}

/**
 * 一份 rc 的**内容**（纯函数，判据直接比对）：
 * ① source 用户自己的 rc（有就 source，没有就跳过——macOS 的 bash 常常没有 .bashrc）；
 * ② 挂我们的就绪标记；
 * ③ `exec 2>&1` 合并两条流（真终端只有一条流）。
 */
export function rcContent(input: { dialect: ShellDialect; home: string; pty?: boolean }): string {
  const 用户rc = input.dialect === 'zsh' ? join(input.home, '.zshrc') : join(input.home, '.bashrc')
  return [
    `# daluo 终端会话的启动 rc（临时文件；会话收尾即删）`,
    `# ① 先把你自己的 rc 原样加载进来（提示符/别名/主题都是你的）`,
    `[ -f "${用户rc}" ] && . "${用户rc}"`,
    markerSnippet(input.dialect, input.pty === true),
    // ③ 只有**管道**那条路要合并两条流（管道里 stdout/stderr 是两条，顺序无保证）；
    //    PTY 本来就只有一条流，再 exec 一次是多余的。
    ...(input.pty === true ? [] : ['# ③ 两条流并成一条（管道里 stdout/stderr 是两条）', 'exec 2>&1']),
    '',
  ].join('\n')
}

/**
 * 选 shell + 造临时 rc。
 * `SHELL` 认得出 zsh/bash 就用它（**用户的 shell**），否则回退 `/bin/bash`。
 */
export async function prepareShellLaunch(input: {
  env: Record<string, string | undefined>
  platform?: string
  /** 显式指定的 shell（覆盖 `$SHELL`；判据用它注入受控 shell）。 */
  shell?: string
  /** 显式指定的参数（覆盖方言给的那套）。 */
  shellArgs?: string[]
  /** 判据注入：直接用这个目录（不建临时目录、也不删）。 */
  rcDir?: string
  /** 走真 PTY（rc 里就不要再合并两条流、也不要关 job control）。 */
  pty?: boolean
}): Promise<ShellLaunch> {
  const platform = input.platform ?? process.platform
  const 声明 = (input.shell ?? (typeof input.env.SHELL === 'string' ? input.env.SHELL : '')).replace(/\/+$/, '')
  const 声明的 = basename(声明)
  const dialect: ShellDialect = 声明的 === 'zsh' ? 'zsh' : 'bash'
  // 用户声明的是绝对路径就直接用（那是他自己的 shell），否则按名字找 /bin；都没有就 /bin/bash
  const shell =
    platform === 'win32'
      ? 'bash.exe'
      : 声明.startsWith('/')
        ? 声明
        : 声明的 === 'zsh' || 声明的 === 'bash'
          ? `/bin/${声明的}`
          : '/bin/bash'
  const home = input.env.HOME ?? homedir()
  const rcDir = input.rcDir ?? (await mkdtemp(join(tmpdir(), 'daluo-term-rc-')))
  const rcFile = join(rcDir, dialect === 'zsh' ? '.zshrc' : 'rc')
  await writeFile(rcFile, rcContent({ dialect, home, pty: input.pty === true }), 'utf8')
  const env: Record<string, string> = {
    // **把宿主的 TERM 透传**（颜色/主题靠它；之前我们写死 TERM=dumb，提示符与程序输出都不会上色）
    TERM: input.env.TERM !== undefined && input.env.TERM !== '' && input.env.TERM !== 'dumb' ? input.env.TERM : 'xterm-256color',
    // macOS bash 3.2 每次交互启动的那三行弃用提示（用户贴回来过）——关掉
    BASH_SILENCE_DEPRECATION_WARNING: '1',
  }
  if (dialect === 'zsh') env.ZDOTDIR = rcDir
  if (input.pty === true) env.TERM = PTY_TERM_NAME
  return {
    shell,
    args: input.shellArgs ?? (dialect === 'zsh' ? ['-i'] : ['--rcfile', rcFile, '--noprofile', '-i']),
    dialect,
    env,
    rcDir,
    rcFile,
  }
}

/** 会话收尾：删掉临时 rc 目录（**尽力而为，但删不掉要说出来** —— `G2-43`）。 */
export async function cleanupShellLaunch(launch: { rcDir?: string }): Promise<void> {
  if (launch.rcDir === undefined) return
  const 删了 = await 删目录并核实(launch.rcDir)
  if (!删了) {
    // 临时目录由系统收，不是致命错；但「以为删了其实还在」是另一回事（尤其路径含中文时的静默失败）
    process.stderr.write(`[daluo] 临时 shell rc 目录没删掉：${launch.rcDir}（临时目录由系统回收，可忽略；如需排查见 spec/project-paths.md 演进节）\n`)
  }
}
