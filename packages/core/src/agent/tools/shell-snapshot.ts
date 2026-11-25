/**
 * **会话级 shell 快照**（`S-01`，对齐 CC 的 shell snapshot / wave #3039）。
 *
 * 缺口：`bash` 工具每条命令都是一个**新的** `bash -c`，于是模型写的 `alias` / 函数 / `shopt` /
 * `set -o` 只活在**那一条命令**里——第二条就没了；而用户自己 rc 里的别名与函数在 `-c` 下**从不加载**。
 * 结果是模型看到的 shell 与用户日常用的那一套不是一回事（`ll` 在终端里能用、在这里报 command not found）。
 *
 * 本仓的落法：**会话开始时生成一次快照**（把 rc 里的 alias/函数/选项 dump 成一个脚本），
 * 之后每条命令前面 source 它。四条纪律：
 *
 * 1. **只导出「行为」不导出「环境」**：`alias` / `declare -f` / `shopt -p` / `set -o` 进快照；
 *    **`export -p` 不进**——那会把用户环境里的密钥类变量写进一个明文文件（`env-scrub.ts` 的同一动机）。
 * 2. **失败如实降级并出声**：rc 报错 / 超时 ⇒ 返回 `skipped` + 原因，命令照常跑（不带 prelude），
 *    一次性告知使用者「这一档没生效」，而不是静默地让人以为有别名。
 * 3. **每会话只生成一次**：快照文件存在就不重跑（rc 里可能有慢东西）；进程内也记一笔「试过了」，
 *    免得 rc 每次都失败时每条命令都白等一次超时。
 * 4. **prelude 必须静默且不改变失败语义**：`source ... >/dev/null 2>&1 || :` —— 快照本身出错不能把
 *    用户的命令变成失败；命令的退出码仍是**命令自己**的。
 *
 * **边界（如实记）**：只支持 POSIX `bash`（Windows 走 PowerShell 是另一条路，本刀不碰）；
 * 不导出 `export -p`；不改 `PATH`（那是环境，不是行为）。
 */
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { userConfigDir } from '../../session/user-config.ts'

/**
 * 快照目录：**用户配置目录**下（`~/.config/daluo/shell-snapshots`），不是工作区里。
 *
 * 为什么不能放工作区（第一轮独立审查 P1-5）：这个文件会被**每一条命令 source**，而工作区是**可写**的
 * ——模型（或仓里任何脚本）都能改它 ⇒ 就是一个跨命令的注入点，与 `env-scrub.ts` 的威胁模型直接相悖。
 * 放用户配置目录后：① 沙箱下**不可写**（写权限只给 workspace）；② 也不往用户仓里塞 `.daluo`。
 */
export const SNAPSHOT_DIR = 'shell-snapshots'
/** 同一个 workspace 共用一份（rc 与 cwd 无关；分按会话存只会多跑几次 rc）。 */
export const SNAPSHOT_FILE = 'session.sh'
/** 生成快照的**硬超时**：rc 里有慢东西时不能把会话启动拖住。 */
export const SNAPSHOT_TIMEOUT_MS = 5_000
/**
 * 快照的**版本标记**（首行之一）。为什么必须有：
 *
 * 旧版本/别的东西写出来的 `session.sh` 会被当成「已就绪」直接 source —— 而一份**坏**快照能把整条命令带死：
 * 实测 `set -o` 的表格行 `history  off` 被 source 时 `history` 报 `numeric argument required` 并**终止整个
 * 非交互 shell**，于是模型看到的是「命令没输出、退出码 1」而完全不知道发生了什么。带标记的文件才可信，
 * 别的（包括上一版留下、或用户手写的）一律**重新生成**。
 */
export const SNAPSHOT_VERSION_MARK = '# daluo-shell-snapshot-v1'
/** prelude 里用的**匹配令牌**（不能带空格：`case` 的 glob 模式里空格会把它断成两个 token，直接语法错）。 */
export const SNAPSHOT_MARK_TOKEN = 'daluo-shell-snapshot-v1'

/**
 * 生成快照的脚本。**只 dump 行为**（见文件头第 1 条纪律）：
 * - `alias -p`：别名（`-p` 给可重放的 `alias x='y'` 形式）；
 * - `declare -f`：函数定义（可重放）；
 * - `shopt -p` / `set +o`：选项状态（**可重放**的形式；`set -o` 是人读表格，source 会报 command not found）。
 *
 * **`export -p` 有意不写**：用户环境里的 token/密码会被落成明文文件，而「让别名生效」不需要它。
 */
/**
 * **交互式破坏性别名要滤掉**（第一轮审查 P1-2）：`rm -i` / `cp -i` / `mv -i` 进快照后，模型写 `rm x`
 * 会变成「交互确认」——而我们的子进程 `stdin` 是 ignore ⇒ 它**不执行却退出 0**，看起来像删成功了。
 * 这类别名在用户终端里是保护，在 agent 手里是**静默失败**。
 */
export function filterInteractiveAliases(text: string): { text: string; dropped: number } {
  const 行s = text.split('\n')
  const 留下: string[] = []
  let dropped = 0
  for (const 行 of 行s) {
    // 覆盖 `-i` / `-iv` / `-fi` / `--interactive`：`\s-i\b` 只认孤立的 `-i`（`-iv` 会漏，第二轮审查指出）
    // `-fi`（`rm -fi`）也要认：短选项可以带前导字母，所以正则是「空白 + 一段短选项，其中含 i」
    const 交互式 = /\b(rm|cp|mv|ln)\b[^\n]*?(\s-[a-zA-Z]*i[a-zA-Z]*\b|--interactive\b)/.test(行)
    if (/^alias\s+[^=]+=/.test(行) && 交互式) {
      dropped += 1
      continue
    }
    留下.push(行)
  }
  return { text: 留下.join('\n'), dropped }
}

export const SNAPSHOT_SCRIPT = [
  // rc 的加载顺序按 bash 的习惯来；缺文件不是错误
  'for f in "$HOME/.bash_profile" "$HOME/.bashrc" "$HOME/.profile"; do [ -r "$f" ] && . "$f" >/dev/null 2>&1; done',
  `echo "${SNAPSHOT_VERSION_MARK}（由 rc 生成；只含别名与函数）"`,
  'alias -p 2>/dev/null || true',
  'declare -f 2>/dev/null || true',
].join('\n')

/**
 * 生成快照时要用的 shell 参数：**`-i`（交互）**。
 *
 * 为什么是 `-i`：Ubuntu 等默认 `.bashrc` 顶部有「非交互就 return」的守卫
 * （`case $- in *i*) ;; *) return;; esac`）——用 `-c` 生成会得到一份**空快照**，别名全不生效
 * （第二轮审查 P1）。抽成常量是为了让判据能直接钉「生产用的就是带 `-i` 的那组参数」。
 */
export function snapshotShellArgs(script: string): string[] {
  return ['-i', '-c', script]
}

/** 快照**目录**（用户配置目录下；注入 `home` 便于测试）。 */
export function snapshotDirOf(home?: string): string {
  return join(userConfigDir(process.env, home), SNAPSHOT_DIR)
}

/** 快照文件路径：按 **cwd 的哈希**分文件（同一个工作区一份；不同工作区的 rc 可能不同）。 */
export function snapshotFileOf(cwd: string, home?: string): string {
  const 哈希 = createHash('sha256').update(cwd).digest('hex').slice(0, 16)
  return join(snapshotDirOf(home), `${哈希}.sh`)
}

/**
 * 命令前缀：**静默 source，失败不影响命令**。
 *
 * 为什么不是 `source x && cmd`：快照坏了会连带把用户命令吞掉（看起来像「命令没输出」）；
 * 也不要 `set -e`——那是行为改变，不是让别名可用。
 */
export function snapshotPrelude(path: string): string {
  // 用单引号包路径：路径里有空格/特殊字符时不会被 shell 拆开；内部单引号按 '\'' 转义
  const quoted = `'${path.replaceAll("'", `'\\''`)}'`
  /**
   * `shopt -s expand_aliases` 必须在前：`bash -c` 是**非交互** shell，默认**不展开别名**
   * （快照里的 `shopt -u expand_aliases` 也是这个默认值）。不打开它，快照里的 alias 全部白存。
   * 这是本模块唯一一处**改变 shell 默认行为**的地方，写在文件头与这里两处，免得后来人以为没副作用。
   */
  /**
   * 三条纪律：
   * 1. **source 前校验版本标记**（第一轮审查 P1-4）：ensure 只在生成/复用那一刻校验，文件在**每条命令**被读，
   *    期间可能被换成半截/旧格式。用 bash 内建 `read` 读首行判断，**不 fork**（`head`/`grep` 会每条命令多两个进程）。
   * 2. **顺序**：先 source、再 `shopt -s expand_aliases`（快照里万一残留 `shopt -u` 会抵消先开的那次）。
   * 3. 全程 `|| :`：快照坏了不能把用户的命令变成失败。
   */
  return [
    `if [ -r ${quoted} ]; then`,
    `  IFS= read -r daluo_snap_head < ${quoted} || :`,
    `  case "$daluo_snap_head" in *${SNAPSHOT_MARK_TOKEN}*) . ${quoted} >/dev/null 2>&1 || :;; esac`,
    '  unset daluo_snap_head',
    'fi',
    'shopt -s expand_aliases 2>/dev/null || :',
    '',
  ].join('\n')
}

/** 生成器（注入测试用）。返回 `{ stdout }` 或抛错。 */
export type SnapshotRunner = (script: string) => Promise<{ stdout: string }>

export interface EnsureResult {
  /** 可用快照的绝对路径；`skipped` 时没有。 */
  path?: string
  /** 没生成的原因（人话；调用方要**一次性**告知）。 */
  skipped?: string
  /** 本次是否真跑了 rc（false = 命中已有文件）——判据用它证明「每会话只生成一次」。 */
  generated: boolean
}

/** 本进程内「已经试过且失败」的 workspace（别每条命令都白等一次超时）。进程内状态，进程死即灭。 */
const 已失败 = new Map<string, string>()

/** 测试用：清掉失败记忆（生产不调用）。 */
export function 重置快照失败记忆(): void {
  已失败.clear()
}

/**
 * 确保快照存在：已有文件 ⇒ 直接返回；否则跑一次 rc 并落盘。
 *
 * 失败**不抛**：返回 `skipped` 让调用方决定怎么告知（本仓纪律：降级要出声，但不阻断命令）。
 */
export async function ensureShellSnapshot(input: {
  cwd: string
  /** 用户主目录（测试注入；缺省 `homedir()`）。 */
  home?: string
  run: SnapshotRunner
  /** `DALUO_SHELL_SNAPSHOT=off` 时为 false（装配方判定）。 */
  enabled?: boolean
}): Promise<EnsureResult> {
  if (input.enabled === false) return { generated: false, skipped: 'DALUO_SHELL_SNAPSHOT=off' }
  const path = snapshotFileOf(input.cwd, input.home)
  // 只有**带当前版本标记**的快照才可直接复用；其它（旧版/手写/半截）一律重生成（见 SNAPSHOT_VERSION_MARK）
  if (existsSync(path)) {
    const 旧 = readSnapshot(path)
    if (旧 !== null && 旧.includes(SNAPSHOT_VERSION_MARK) && !rc比(path, input.home)) {
      return { path, generated: false }
    }
  }
  const 上次 = 已失败.get(path)
  if (上次 !== undefined) return { generated: false, skipped: 上次 }
  const 目录 = snapshotDirOf(input.home)
  try {
    mkdirSync(目录, { recursive: true })
    const { stdout } = await input.run(SNAPSHOT_SCRIPT)
    // 交互式 `-i` 别名一律不写（见 `filterInteractiveAliases`）
    const 正文 = filterInteractiveAliases(stdout).text.trim()
    // 空输出 = rc 什么都没给（或 shell 不认这套脚本）。**写一个空快照没有意义**，如实报「没内容」。
    if (正文 === '' || 正文.split('\n').every((l) => l.trim() === '' || l.trim().startsWith('#'))) {
      const 原因 = 'rc 没有产生任何可复用的别名/函数/选项'
      已失败.set(path, 原因)
      return { generated: false, skipped: 原因 }
    }
    // **原子写**（第一轮审查 P1-4）：多会话共用同一文件，半截文件被 source 是「命令没输出」的经典死法
    const 临时 = `${path}.${process.pid}.tmp`
    // **0600**：函数体里可能有用户自己写的密钥字面量（`declare -f` 会原样带过来）
    writeFileSync(临时, `${正文}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(临时, path)
    return { path, generated: true }
  } catch (error) {
    const 原因 = `生成失败：${error instanceof Error ? error.message : String(error)}`
    已失败.set(path, 原因)
    return { generated: false, skipped: 原因 }
  }
}

/**
 * rc 文件的**新鲜度检查**（第一轮审查 P1-3）：快照只缓存「生成那一刻」的别名；用户后来往 `~/.bashrc`
 * 里加了别名，没有刷新通道就成了「永远不生效」。
 *
 * 做法：**任一份 rc 的 mtime 晚于快照文件自身的 mtime ⇒ 重新生成**。刻意**不往快照内容里写时间戳**——
 * 那要靠 `date +%s%3N`，而 BSD/macOS 的 `date` 不支持 `%3N`（实测输出 `...3N`，正则匹配不到 ⇒
 * 主开发平台上永远不重建，第二轮审查的 P0）。文件 mtime 是可移植的，也不需要解析。
 */
function rc比(快照路径: string, home?: string): boolean {
  const 根 = home ?? process.env.HOME ?? ''
  if (根 === '') return false
  let 快照时间: number
  try {
    快照时间 = statSync(快照路径).mtimeMs
  } catch {
    return true // 读不到自己的 mtime ⇒ 按「该重建」处理（保守）
  }
  for (const 名 of ['.bashrc', '.bash_profile', '.profile']) {
    try {
      if (statSync(join(根, 名)).mtimeMs > 快照时间) return true
    } catch {
      continue // 没有这份 rc：跳过
    }
  }
  return false
}

/** 读回快照正文（判据用；生产不调用）。 */
export function readSnapshot(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** `DALUO_SHELL_SNAPSHOT=off` 关掉这条（大小写不敏感；其余值都不关）。 */
export function shellSnapshotDisabled(env: Record<string, string | undefined>): boolean {
  return (env.DALUO_SHELL_SNAPSHOT ?? '').trim().toLowerCase() === 'off'
}
