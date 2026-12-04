/**
 * 用户权限规则表（`spec/permission-response.md` 演进「刀66」）——**纯函数、不碰 IO**。
 *
 * 缺口（对齐 12 家的横比，见 `spec/compat-security.md` §2.3）：我们的权限只有**两档**表态
 * ——装配期的 `ask.paths` / `ask.commands` / `bashRules`（都是**装配输入**，用户改不了）
 * 与一次性的「允许这次 / 本会话总是允许」（进程结束即失效）。中间那一档是空的：
 * 「这条命令我批准过，以后别再问」没有地方可写 ⇒ 同一个确认每天问一遍。
 *
 * 规则表补的就是这一档，并且它同时是**手写**的（设置里的 `permission.rules`）——
 * 用户不必等某个「总是允许」按钮出现，可以先写死自己的边界。
 *
 * **两条语义纪律**（都是「不放大」方向）：
 * ① **deny 优先**（严者胜，不是 first-match）：手写规则表里同时有 allow 与 deny 命中时按 deny 办。
 *    first-match 在这里是错的——它让**书写顺序**决定安全语义，而用户改顺序时不会想到这一点。
 * ② **判不准就不命中**（fail-safe）：命令分词有歧义、多段命令、多路径工具只覆盖一半……
 *    一律**当没命中**。允许规则放大的成本是「不该跑的跑了」，而漏命中的成本只是「多问一句」。
 *
 * 与既有机制的分工（`spec/policy.md` / `spec/authorization.md` 的边界）：
 * - **硬墙优先于规则表**：禁命令子串（`forbiddenCommands`，用户配置）、逃逸判定、plan 只读、跨根写、凭据短名单都在规则之前
 *   （放行一侧因此只挂在 `policy.ts` 的 `问()` 收口上——它**撬不动**任何 `return {kind:'deny'}`）；
 * - **账本（S-01）管的是「决定」，规则表管的是「模式」**：账本按对象记账（记忆/环境变量/档位/工具），
 *   规则表是**匹配器**。把模式塞进账本会增加一层「从键反解模式」的脆弱，本刀不做（见 spec 的 Out of Scope）。
 */
import { basename, isAbsolute, resolve } from 'node:path'

import { isWithinDir } from './bash-escape.ts'
import { tokenizeCommand } from './bash-rules.ts'
import { 切链式段, 段可匹配 } from './bash-chain.ts'
import { splitSegments } from './bash-escape.ts'
import { 扫描命令, type 命令段 } from './bash-command-scan.ts'
import { resolveToolName } from './tool-aliases.ts'
import { EDIT, MULTIEDIT, WRITE_FILE, 规范工具名 } from './tools/names.ts'
import type { ToolMetadata } from './tool.ts'

/** 规则能表的两态。`ask` 不在这里：它已有 `ask.paths` / `ask.commands`（装配输入），本刀不动。 */
export type PermissionRuleAction = 'allow' | 'deny'

export interface PermissionRule {
  action: PermissionRuleAction
  /** 工具名；`*` = 任意工具（只对 **deny** 有意义——见文件头②）。 */
  tool: string
  /**
   * 可选匹配前缀：
   * - shell 类工具（`bash`）：**命令的 token 前缀**（`npm test` 命中 `npm test --watch`）；
   * - 路径类工具（read/write/edit/multiedit/lsp）：**路径前缀**（目录或单个文件；相对路径按执行基点解析）；
   * - 省略 ⇒ 该工具的所有调用都命中（一条大锤：`{action:'deny', tool:'web_fetch'}` 这种用法是对的，
   *   而**放行**侧写省略 prefix 就等于「这个工具永久免问」，写设置的人得自己清楚）。
   *
   * 其他工具（既不是 shell 也不是路径类）写了 prefix 时**不命中**：我们没有它们的匹配维度，
   * 把「判不了的约束」当没写，等于悄悄放大成「整个工具免问」——宁可多问一句。
   */
  prefix?: string
  /**
   * **规则自带的自证样例**（`P1-04`；对齐 `execpolicy` 的 match/not_match 单测）：
   * `match` 里每条**应当**命中这条规则，`notMatch` 里每条**不应**命中。字符串按这条规则的
   * 匹配维度解释（shell ⇒ 命令；路径类 ⇒ 路径），由 `校验规则自证` 真跑一遍匹配器。
   *
   * 为什么值得写在设置里：`prefix` 的匹配有两条反直觉的纪律（分词歧义不命中、多路径只覆盖一半不命中），
   * 而写规则的人看不到这些——一条 `npm test` 的 allow 到底会不会顺带放行 `npm test | sh`，
   * 若不写下反例就永远没人验过。样例是**作者给出的、可机械复核的**意图声明，不是注释。
   */
  examples?: PermissionRuleExamples
}

/** 自证样例（见 `PermissionRule.examples`）。脏值在解析时丢掉，与整张表的容错纪律同源。 */
export interface PermissionRuleExamples {
  /** 应当命中的样例。 */
  match?: string[]
  /** 不应命中的样例（**这一半才是防线**：只写正例的「单测」挡不住放宽）。 */
  notMatch?: string[]
}

/** 一次调用里规则匹配要看的**事实**（都由 policy 提供，规则侧不自己猜）。 */
export interface 规则事实 {
  toolName: string
  meta?: ToolMetadata
  input: unknown
  /** 执行基点（相对路径按它解析、bash 在哪跑）。 */
  基点: string
}

/**
 * 从设置值解析规则表：**脏值一律丢掉**（手改坏的设置不该让产品不可用——
 * 与 `settings.ts` 的容错纪律同源）。丢掉的是坏项，不是整张表。
 */
export function 解析权限规则(值: unknown): PermissionRule[] {
  if (!Array.isArray(值)) return []
  const out: PermissionRule[] = []
  for (const 项 of 值) {
    if (typeof 项 !== 'object' || 项 === null || Array.isArray(项)) continue
    const r = 项 as Record<string, unknown>
    if (r.action !== 'allow' && r.action !== 'deny') continue
    if (typeof r.tool !== 'string' || r.tool.trim() === '') continue
    const prefix = typeof r.prefix === 'string' && r.prefix.trim() !== '' ? r.prefix.trim() : undefined
    const examples = 解析样例(r.examples)
    out.push({
      action: r.action,
      tool: r.tool.trim(),
      ...(prefix !== undefined ? { prefix } : {}),
      ...(examples !== undefined ? { examples } : {}),
    })
  }
  return out
}

/**
 * 解析 `examples`：只收**非空字符串**，脏项逐条丢（与整张表的容错纪律同源）。
 * 两边都空 ⇒ 视为没写（不留下一个 `examples: {}` 让下游多一个「有没有内容」的分支）。
 */
function 解析样例(值: unknown): PermissionRuleExamples | undefined {
  if (typeof 值 !== 'object' || 值 === null || Array.isArray(值)) return undefined
  const r = 值 as Record<string, unknown>
  const 取 = (x: unknown): string[] | undefined => {
    if (!Array.isArray(x)) return undefined
    const 好 = x
      .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
      .map((s) => s.trim())
    return 好.length > 0 ? 好 : undefined
  }
  const match = 取(r.match)
  const notMatch = 取(r.notMatch)
  if (match === undefined && notMatch === undefined) return undefined
  return { ...(match !== undefined ? { match } : {}), ...(notMatch !== undefined ? { notMatch } : {}) }
}

/** 从工具 input 提取全部文件路径（与 `policy.ts` 同形：单 path / multiedit 的 edits[].path）。 */
function 提取路径(input: unknown): string[] {
  if (typeof input !== 'object' || input === null) return []
  const 记录 = input as Record<string, unknown>
  const paths: string[] = []
  if (typeof 记录.path === 'string') paths.push(记录.path)
  if (Array.isArray(记录.edits)) {
    for (const e of 记录.edits) {
      if (e !== null && typeof e === 'object' && typeof (e as Record<string, unknown>).path === 'string') {
        paths.push((e as Record<string, unknown>).path as string)
      }
    }
  }
  return paths
}

/** shell 前缀命中：**这条命令判得准**才算（判不准就不预先批准，见文件头②）。 */
function shell前缀命中(command: unknown, prefix: string): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false
  /**
   * `tokenizeCommand` 对**未闭合引号 / 控制符（`&&` `;` `|`）/ 重定向 / 反引号 / `$(`** 一律回
   * `ok: false`，于是这些命令在这里**天然不命中**——正是我们要的：一条 `npm test` 规则不该批准
   * `npm test && curl …`（前缀只覆盖第一段，后面接什么都算进这条规则）。
   */
  const 整 = tokenizeCommand(command)
  const 前缀 = tokenizeCommand(prefix)
  if (!整.ok || !前缀.ok) return false
  const p = 前缀.tokens
  if (p.length === 0 || 整.tokens.length < p.length) return false
  return p.every((t, i) => 整.tokens[i] === t)
}

/** 规则名与调用名是否指向**同一把工具**：`write_file`/`Write`/`write` 在归一后都算同一个。 */
function 同一个工具(a: string, b: string): boolean {
  return a === b || resolveToolName(a, [b]) === b || resolveToolName(b, [a]) === a
}

/** 一条规则是否命中这次调用。 */
function 单条命中(rule: PermissionRule, 事实: 规则事实): boolean {
  // **规则名与调用名用同一套归一**（`T-05`）：用户按别的 harness 习惯写的 `deny Write`/`deny Task`、
  // 或改名前的 `deny write_file`，都必须命中归一后的调用名。只做旧名映射（`规范工具名`）不够：
  // 那会让 `deny Write` 在 `write` 调用上静默不命中 —— 而 deny 是拦在一切自动放行之前的最后一道。
  if (rule.tool !== '*' && !同一个工具(rule.tool, 事实.toolName)) return false
  if (rule.prefix === undefined) return true
  if (事实.meta?.shell === true) {
    const command = (事实.input as { command?: unknown } | undefined)?.command
    if (shell前缀命中(command, rule.prefix)) return true
    /**
     * **deny 要穿透包装**（2026-12-04 对抗实测）：`sudo rm x` / `env A=1 rm x` / `xargs rm x` /
     * `bash -c "rm x"` 在旧实现上全部放行——用户写下的墙因为套了一层包装就失效。
     * 只对 deny 做（allow 剥包装 = 放宽权限）；判不准时退化成子串（deny 宁严不松）。
     */
    if (rule.action !== 'deny' || typeof command !== 'string' || command.trim() === '') return false
    const 整 = tokenizeCommand(command)
    const 前缀 = tokenizeCommand(rule.prefix)
    if (!整.ok || !前缀.ok) return command.includes(rule.prefix)
    // 三条都要看：包装 / shell 内层（tokens）、命令替换（原始串，按引号语义）、
    // 以及**扫描面**（与危险表同一份分析器，深度 16/6，见 `扫描面命中`）
    return (
      deny穿透命中(整.tokens, 前缀.tokens) ||
      替换穿透命中(command, 前缀.tokens) ||
      扫描面命中(command, 前缀.tokens)
    )
  }
  if (事实.meta?.pathScoped === true) {
    const 路径s = 提取路径(事实.input)
    if (路径s.length === 0) return false
    const 根 = isAbsolute(rule.prefix) ? rule.prefix : resolve(事实.基点, rule.prefix)
    // **每个**路径都得在前缀里：多路径工具只覆盖一半时不命中（放一半比不放更糟）
    return 路径s.every((p) => isWithinDir(根, isAbsolute(p) ? p : resolve(事实.基点, p)))
  }
  return false // 其他工具没有前缀维度 ⇒ 写了 prefix 就是不命中（见 `PermissionRule.prefix`）
}

/** 一段命令的匹配结果（`P-02`：链式命令按段授权）。 */
export type 段授权 =
  | { kind: 'not-applicable' }
  | { kind: 'deny'; rule: PermissionRule; segment: string }
  | { kind: 'allow'; rules: PermissionRule[] }
  | { kind: 'uncovered'; segment: string }

/**
 * **链式命令按段授权**（`P-02`）：把复合命令在顶层控制符处切段，逐段用同一张规则表判。
 *
 * 为什么必须做（不只是为了少问几句）：`shell前缀命中` 对复合命令**一律不命中**，于是 `deny` 规则也被绕过——
 * `echo x && git push` 里的 `git push` 匹配不到「禁 git push」那条规则。这是**安全**缺口，比「多问一次」严重。
 *
 * 语义（与单段路径同序，严者胜）：
 * - 任一段命中 deny ⇒ 整条 deny（带上是哪一段）；
 * - **每**一段都被某条 allow 覆盖（规则可以各不相同）⇒ 整条 allow；
 * - 有段没被覆盖 ⇒ `uncovered`（调用方回落档位判定，与改动前同义：不自动放行）。
 *
 * **判不准就不判**：切段失败（未闭合引号 / 重定向 / 替换 / 子 shell / 变量 / 通配 / 后台 `&`）⇒
 * `not-applicable`，交回旧路径。宁可多问，不可错放。
 */
/**
 * **deny 的粗扫描兜底**（第一轮审查 P0-2）：`段授权链式` 判不准时会整条 `not-applicable`，
 * 于是 deny **也**不命中——而 deny 是硬墙（`policy.ts` 的注释：deny 比任何自动放行都严），
 * 在 `bypassPermissions` 下更会直接执行。这里用 `splitSegments`（**换行/控制符都切**，见 `bash-escape.ts`）
 * 再做一遍 deny 前缀匹配：判不准的构造（重定向/替换/通配）**不参与**，但只要**任何一段**的 token 前缀
 * 命中 deny，就算命中——**只用于 deny**（放行侧仍然要严格）。
 *
 * 为什么是「粗」：`splitSegments` 不做元字符校验，`cat x > /etc/f` 会切出 `cat` 与 ` /etc/f`；
 * 对 deny 来说这已经够用（多判几条 deny 只会更严，不会更松）。
 */
/**
 * 包装程序：把「真正要跑的程序」包在后面的那些（提权 / 环境注入 / 间接执行）。
 *
 * 值 = **吃一个参数**的选项（`sudo -u root rm x` 里的 `-u`）——剥的时候要连着值一起丢，
 * 否则剩下的 `root` 会被当成程序名，`rm` 这条 deny 就落空了。
 */
/**
 * 包装形态。三类字段分别对应三种「内层程序在哪」：
 *
 * - `带值`：吃一个参数的选项（`sudo -u root`、`xargs -I{}`），剥的时候连值一起丢。
 * - `跳位置`：程序前面还有几个**位置参数**（`timeout 5 rm`、`chroot / rm`）。
 * - `命令串选项`：它的参数是**一整条命令串**（`su -c "rm x"`、`script -c "rm x"`），要递归进去分词。
 *
 * 为什么是表而不是「再补几个名字」：第一轮只列了 `sudo`/`env`/`xargs` 一族，第二轮对抗实测
 * `su -c` / `chroot` / `script -c` / `timeout` 全部 allow（2026-12-04）。补名字治不了这个，
 * 得让「内层程序在哪」这件事显式化——新增一个包装程序只要声明它是哪种形态。
 *
 * **仍然是尽力而为**：这层剥得掉已知形态，剥不掉 `$(which rm)`、变量拼接、here-doc。
 */
interface 包装形态 {
  readonly 带值?: readonly string[]
  readonly 跳位置?: number
  readonly 命令串选项?: readonly string[]
}

const 包装程序: Readonly<Record<string, 包装形态>> = {
  sudo: { 带值: ['-u', '-g', '-p', '-C', '-U', '-c', '-r', '-t', '-h', '-D', '-R', '-T'] },
  doas: { 带值: ['-u', '-C'] },
  env: { 带值: ['-u', '-C', '-S'] },
  nice: { 带值: ['-n', '--adjustment'] },
  ionice: { 带值: ['-c', '-n', '-p', '-P', '-u'] },
  time: {},
  nohup: {},
  command: {},
  exec: {},
  builtin: {},
  xargs: { 带值: ['-n', '-P', '-I', '-L', '-s', '-E', '-d', '-a', '--delimiter', '--max-args', '--max-procs', '--replace'] },
  // 位置参数在前的
  timeout: { 带值: ['-s', '--signal', '-k', '--kill-after'], 跳位置: 1 },
  chroot: { 带值: ['--userspec', '--groups', '-g'], 跳位置: 1 },
  // 只是把程序接着传下去的
  setsid: {},
  stdbuf: { 带值: ['-i', '-o', '-e'] },
  busybox: {},
  watch: { 带值: ['-n', '--interval'] },
  strace: { 带值: ['-o', '-e', '-p', '-s', '-u', '-E', '-I', '-b', '-a', '-f'] },
  ltrace: { 带值: ['-o', '-e', '-p', '-s', '-u', '-n'] },
  // 命令串在选项里的（换用户/换根后跑的是一条字符串命令）
  su: { 带值: ['-s', '--shell', '-g', '--group', '-G', '--supp-group', '-w', '--whitelist-environment'], 命令串选项: ['-c', '--command'] },
  runuser: { 带值: ['-s', '--shell', '-g', '--group', '-G', '--supp-group'], 命令串选项: ['-c', '--command'] },
  script: { 带值: ['-O', '-I', '-B', '-T', '-m', '-E'], 命令串选项: ['-c', '--command'] },
}

/** shell 系解释器（`bash -c "…"` 的内层命令要单独判）。 */
const shell解释器: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'ash', 'ksh'])

/**
 * 剥掉包装层，返回最内层要跑的 argv（`sudo -u root env A=1 rm x` → `['rm','x']`）。
 *
 * 有界（4 轮）：`sudo sudo sudo …` 这种嵌套不该被无限剥下去。
 * 只剩包装、没有里层（`sudo -l`）时原样返回——它没有「要跑的程序」，不该凭空匹配出别的规则。
 */
/**
 * 剥掉包装层，返回「剩下要跑的程序」以及（若有）**藏在选项里的命令串**。
 *
 * 剥不动就原样返回；只剥得下包装本身（`sudo` 后面什么都没有）也原样返回。
 */
function 剥包装(tokens: readonly string[]): { 剩: string[]; 命令串?: string } {
  let 剩 = [...tokens]
  for (let 轮 = 0; 轮 < 5; 轮++) {
    // 前置赋值（`GIT_TERMINAL_PROMPT=0 git push`）：赋值不是程序名。不剥的话「前面挂一个环境变量」
    // 就能让 deny 规则整条失明——这是最便宜的一种绕过，也是审计里点名的同族形态。
    while (剩.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(剩[0]!)) 剩 = 剩.slice(1)
    const 头 = 剩[0]
    if (头 === undefined) return { 剩 }
    const 程序 = basename(头)
    const 形态 = 包装程序[程序]
    if (形态 === undefined) return { 剩 }

    // `su -c "…"` / `script -c "…"`：命令串在选项里，**任何位置**都可能给（`su root -c "rm x"`）
    const 命令串选项 = 形态.命令串选项
    if (命令串选项 !== undefined) {
      for (let j = 1; j < 剩.length; j++) {
        const a = 剩[j]!
        const 名 = a.includes('=') ? a.slice(0, a.indexOf('=')) : a
        // 短选项簇：`-qc` 对 `script` 也算给了 c
        const 是命令串 = 命令串选项.includes(名) || (命令串选项.includes('-c') && /^-[A-Za-z]*c[A-Za-z]*$/.test(a))
        if (!是命令串) continue
        const 值 = a.includes('=') ? a.slice(a.indexOf('=') + 1) : 剩[j + 1]
        return 值 === undefined ? { 剩: [...tokens] } : { 剩: [], 命令串: 值 }
      }
      // 没有 `-c`：它不会跑内层命令（`su root` 只是换个身份进 shell），别把用户名当程序
      return { 剩: [...tokens] }
    }

    const 带值 = 形态.带值 ?? []
    let i = 1
    while (i < 剩.length) {
      const a = 剩[i]!
      // `env FOO=1 cmd` 的赋值是环境，不是程序
      if (程序 === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) { i++; continue }
      if (a === '--') { i++; break }
      if (!a.startsWith('-')) break
      const 名 = a.includes('=') ? a.slice(0, a.indexOf('=')) : a
      i += 带值.includes(名) && !a.includes('=') ? 2 : 1
    }
    i += 形态.跳位置 ?? 0
    if (i >= 剩.length) return { 剩: [...tokens] }
    剩 = 剩.slice(i)
  }
  return { 剩 }
}

/** shell 解释器里 `-c` 后面那条命令串（没有 `-c` 就没有内层：`bash script.sh` 跑的是文件）。 */
function shell内层(tokens: readonly string[]): string | undefined {
  const 头 = tokens[0]
  if (头 === undefined || !shell解释器.has(basename(头))) return undefined
  for (let i = 1; i < tokens.length; i++) {
    const a = tokens[i]!
    if (!a.startsWith('-')) break
    // `-c` / `-lc` / `-ec` / `--command`：短选项簇里带 c 就是要跑内层命令
    const 是c = a === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/.test(a)
    if (是c) return tokens.slice(i + 1).join(' ')
  }
  return undefined
}

function 前缀命中(tokens: readonly string[], 前缀: readonly string[]): boolean {
  if (前缀.length === 0 || tokens.length < 前缀.length) return false
  return 前缀.every((t, i) => tokens[i] === t)
}

/**
 * bash 词法里的**反斜杠去转义**（`2026-12-04` 第三轮对抗实测的绕过）。
 *
 * `\rm x` 在 shell 里就是 `rm x`（反斜杠只用来阻止别名/内建优先级，不改变程序名），而分词器把
 * `\rm` 当成一个普通词 ⇒ 旧实现里「用户写了 deny prefix:`rm`」被一个反斜杠就绕过去了。
 * 只对 deny 用（宁严不松）；allow 侧不动——那里多剥一层等于放宽。
 */
function 去转义(tokens: readonly string[]): string[] {
  return tokens.map((t) => t.replace(/\\(.)/g, '$1'))
}

/**
 * 从一段词里取出**命令替换**的内层命令串（`$(...)` 与反引号）。
 *
 * 为什么 deny 必须看它：`echo "$(rm x)"` 是一次**真执行**，而分词器只给出
 * `['echo', '$(rm x)']` ⇒ 前缀 `rm` 比不到，用户写的墙就被「套一层 echo」绕过（第三轮对抗实测）。
 * 引号处理按 shell 语义：**双引号里照样会执行**（`echo "$(git push)"` 真会推），单引号里不执行。
 * 扫描**不假设配对成功**：找不到闭合就把剩余部分整体当内层（deny 宁严不松，宁可多判一次）。
 */
function 取替换命令(词: string): string[] {
  const 出: string[] = []
  let i = 0
  let 单引号 = false
  while (i < 词.length) {
    const c = 词[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    // 双引号**不进入**「忽略」状态：里面的 `$(...)` / 反引号照样执行（第一轮审查 P1-1 同款教训）
    if (c === "'" && !单引号) {
      单引号 = true
      i += 1
      continue
    }
    if (c === "'" && 单引号) {
      单引号 = false
      i += 1
      continue
    }
    if (单引号) {
      i += 1
      continue
    }
    if (c === '$' && 词[i + 1] === '(') {
      let 深 = 0
      let j = i + 1
      for (; j < 词.length; j++) {
        if (词[j] === '(') 深 += 1
        else if (词[j] === ')') {
          深 -= 1
          if (深 === 0) break
        }
      }
      出.push(词.slice(i + 2, j))
      i = j + 1
      continue
    }
    if (c === '`') {
      const j = 词.indexOf('`', i + 1)
      if (j < 0) {
        出.push(词.slice(i + 1))
        break
      }
      出.push(词.slice(i + 1, j))
      i = j + 1
      continue
    }
    i += 1
  }
  return 出.filter((x) => x.trim() !== '')
}

/**
 * deny 前缀是否命中——**穿透包装与 shell 内层**（2026-12-04 对抗实测）。
 *
 * 实测的绕过：用户写了 `{action:'deny', prefix:'rm'}`，`sudo rm x` / `env A=1 rm x` /
 * `xargs rm x` / `bash -c "rm x"` 全部 allow——因为旧实现只拿 `tokens[0]` 比前缀。
 * 用户写下的墙不该因为套了一层包装就失效。
 *
 * **只用于 deny**（宁严不松的同一调子）：allow 侧仍走严格前缀，剥包装去放行等于放宽权限。
 */
function deny穿透命中(tokens: readonly string[], 前缀: readonly string[], 深度 = 0): boolean {
  // 反斜杠去转义（`\rm x` → `rm x`）：分词器不会替 bash 做这一步
  const 剥 = 剥包装(去转义(tokens))
  if (前缀命中(剥.剩, 去转义(前缀))) return true
  if (深度 >= 3) return false
  const 内层命令 = 剥.命令串 ?? shell内层(剥.剩)
  if (内层命令 === undefined) return false
  const 分 = tokenizeCommand(内层命令)
  if (!分.ok) return 内层命令.includes(前缀.join(' '))
  return deny穿透命中(分.tokens, 前缀, 深度 + 1)
}

/**
 * 用**扫描面**（与危险表同一份分析器）判 deny 前缀是否命中。
 *
 * 为什么要吃扫描结果（`2026-12-04` 第四轮对抗）：deny 自己那套 `剥包装`/`shell内层` 比扫描面**浅**
 * （5 层包装 / 3 层 `bash -c`，扫描面是 16 / 6），而且两张包装表**互不包含**。实测能穿：
 * `bash -c bash -c bash -c bash -c 'rm x'`、`sudo sudo sudo sudo sudo sudo rm x` ——
 * 用户写的 deny 直接失效，而扫描面对这两条都看得见。**两套分析器必然漂**，deny 改吃同一份。
 *
 * 只用于 deny（宁严不松）：扫描结果里的 `命令替换` 段照样要看进去（`echo "$(rm x)"`）。
 */
function 扫描面命中(command: string, 前缀: readonly string[]): boolean {
  const 规范前缀 = 去转义(前缀)
  const 走 = (段s: readonly 命令段[]): boolean => {
    for (const 段 of 段s) {
      for (const 层 of 段.层) {
        if (前缀命中(去转义(层), 规范前缀)) return true
      }
      if (段.program !== undefined && 前缀命中([段.program], 规范前缀)) return true
      if (走(段.内层)) return true
    }
    return false
  }
  return 走(扫描命令(command))
}

/**
 * **命令替换穿透**（`2026-12-04` 第三轮对抗实测：`echo "$(rm x)"` 曾 allow）。
 *
 * 必须在**原始命令串**上扫，不能拿分词结果扫：`tokenizeCommand` 会把引号剥掉，
 * `echo '$(rm x)'`（单引号，**不执行**）与 `echo "$(rm x)"`（双引号，**会执行**）在 tokens 里长得一样。
 * 拿 tokens 扫就会把前者也判成命中（实测过：这正是第一版的假阳性）。
 */
function 替换穿透命中(command: string, 前缀: readonly string[], 深度 = 0): boolean {
  if (深度 >= 3) return false
  for (const 内 of 取替换命令(command)) {
    const 分 = tokenizeCommand(内)
    if (!分.ok) {
      if (内.includes(前缀.join(' '))) return true
      continue
    }
    if (deny穿透命中(分.tokens, 前缀, 深度 + 1)) return true
    if (替换穿透命中(内, 前缀, 深度 + 1)) return true
  }
  return false
}

export function 粗扫deny(rules: readonly PermissionRule[], 事实: 规则事实): PermissionRule | undefined {
  if (事实.meta?.shell !== true) return undefined
  const command = (事实.input as { command?: unknown } | undefined)?.command
  if (typeof command !== 'string') return undefined
  const deny规则s = rules.filter((r) => r.action === 'deny' && r.prefix !== undefined)
  if (deny规则s.length === 0) return undefined
  for (const 段 of splitSegments(command)) {
    const 干净 = 段.trim()
    if (干净 === '') continue
    const 整 = tokenizeCommand(干净)
    const 段事实: 规则事实 = { ...事实, input: { command: 干净 } }
    for (const rule of deny规则s) {
      const 前缀 = tokenizeCommand(rule.prefix!)
      // 段分不出词（含重定向/替换等）：**退化成子串判**——deny 宁严不松
      if (!整.ok || !前缀.ok) {
        if (干净.includes(rule.prefix!)) return rule
        continue
      }
      if (前缀命中(去转义(整.tokens), 去转义(前缀.tokens))) return rule
      // 包装 / `shell -c` 内层 / 命令替换：只有 deny 走这里（见 `deny穿透命中` 的文件头）
      if (deny穿透命中(整.tokens, 前缀.tokens)) return rule
      if (替换穿透命中(干净, 前缀.tokens)) return rule
      if (扫描面命中(干净, 前缀.tokens)) return rule
    }
    void 段事实
  }
  return undefined
}

export function 段授权链式(rules: readonly PermissionRule[], 事实: 规则事实): 段授权 {
  if (事实.meta?.shell !== true) return { kind: 'not-applicable' }
  const command = (事实.input as { command?: unknown } | undefined)?.command
  if (typeof command !== 'string') return { kind: 'not-applicable' }
  const 段s = 切链式段(command)
  if (段s === undefined) return { kind: 'not-applicable' }
  /**
   * **两遍走**（顺序要紧）：第一遍把**所有**段的 deny 判完，第二遍才算 allow 覆盖。
   * 一遍走会在第一段没覆盖时就返回 `uncovered`——于是后面那段的 deny 永远判不到，
   * 正好把本刀要堵的漏洞（`echo x && git push` 里的 `git push` 绕过 deny）又留回来。
   */
  for (const 段 of 段s) {
    if (!段可匹配(段)) return { kind: 'not-applicable' }
    const deny = 命中权限规则(rules, { ...事实, input: { command: 段 } }, 'deny')
    if (deny !== undefined) return { kind: 'deny', rule: deny, segment: 段 }
  }
  const allow: PermissionRule[] = []
  for (const 段 of 段s) {
    const hit = 命中权限规则(rules, { ...事实, input: { command: 段 } }, 'allow')
    if (hit === undefined) return { kind: 'uncovered', segment: 段 }
    allow.push(hit)
  }
  return { kind: 'allow', rules: allow }
}

/**
 * 命中哪一条。默认顺序是 **deny 先**（严者胜）；`只要` 传了就只看那一态
 * （`policy.ts` 的 `问()` 只看 allow——它不能替用户执行一条 deny）。
 */
export function 命中权限规则(
  rules: readonly PermissionRule[],
  事实: 规则事实,
  只要?: PermissionRuleAction,
): PermissionRule | undefined {
  const 顺序: PermissionRuleAction[] = 只要 === undefined ? ['deny', 'allow'] : [只要]
  for (const action of 顺序) {
    for (const rule of rules) {
      if (rule.action === action && 单条命中(rule, 事实)) return rule
    }
  }
  return undefined
}

/**
 * **过宽放行程序的名单**（`P1-i`，spec/permission-response.md 演进）。
 *
 * 为什么这类 `allow` 前缀等于「整个能力免问」：它们是**解释器 / 包管理器 / 提权包装 / shell**——
 * `prefix:'npm'` 放的不止一条命令，而是 `npm test`、`npm install <任意包>`、`npm run <任意脚本>`；
 * `prefix:'python'` 直接是任意代码执行。若存同样把 `* / python / node / bash / npm run / sudo` 这批
 * 识别成「过宽」并在自动放行前降级成 ask；本仓照这条判据做，名单只列**确定任意执行**的。
 */
export const 过宽放行程序: ReadonlySet<string> = new Set([
  // shell / 命令解释器
  'bash', 'sh', 'zsh', 'dash', 'fish', 'cmd', 'cmd.exe', 'powershell', 'pwsh',
  // 语言运行时（等于任意代码执行）
  'python', 'python3', 'node', 'deno', 'bun', 'ruby', 'perl', 'php', 'jshell',
  // 提权 / 环境注入 / 间接执行
  'sudo', 'su', 'doas', 'env', 'xargs', 'eval', 'exec', 'source',
  // 构建 / 包管理（脚本与依赖内容任意）
  'make', 'npm', 'npx', 'yarn', 'pnpm', 'corepack', 'pip', 'pip3', 'uv', 'uvx', 'poetry',
  'cargo', 'rustc', 'go', 'java', 'dotnet', 'gradle', 'mvn', 'docker', 'podman',
])

/** 路径类工具里「写」的那几个：allow 规则不写 prefix = 整个写工具免问（同样是过宽）。 */
const 过宽无前缀工具: ReadonlySet<string> = new Set([WRITE_FILE, EDIT, MULTIEDIT])

/**
 * **这条 allow 规则是不是过宽**（`P1-i`）：返回原因（undefined = 宽度可接受）。
 *
 * 只判 `allow` 规则（deny 越宽越安全，不算问题）。两条判据：
 * ① **shell / 终端 / 写工具不写 `prefix`** ⇒ 「这个工具永久免问」——shell 那条等于放开任意命令；
 * ② **shell 的prefix 首词命中 `过宽放行程序`**（`npm`、`python`、`bash`、`sudo`…）——
 *    token 前缀语义下它放的是「这个程序的一切用法」，而不止用户以为的那条。
 *
 * 判据故意**保守**（只列确定任意执行的）：判宽了只是多问一句，判窄了才是把一条误写当安全边界。
 */
export function 过宽放行原因(rule: PermissionRule, 事实: 规则事实): string | undefined {
  if (rule.action !== 'allow') return undefined
  const shellish = 事实.meta?.shell === true || 事实.meta?.interactiveShell === true
  if (rule.prefix === undefined) {
    if (shellish) return '没写 prefix ⇒ 这个 shell 工具的所有命令都免问（连 sudo/删库也不用确认）'
    // 旧名/别名/大小写都算「同一个写工具」：`allow Write` 不写 prefix 同样是「整个写工具免问」。
    if (resolveToolName(rule.tool, [...过宽无前缀工具]) !== undefined) return '没写 prefix ⇒ 整个写工具免问（任意路径/任意内容）'
    return undefined
  }
  if (!shellish) return undefined
  const 段 = rule.prefix.trim().split(/\s+/).filter(Boolean)
  const 首词 = basename(段[0] ?? '')
  if (!过宽放行程序.has(首词)) return undefined
  // ①**只写了程序名**（单 token）⇒ 这个程序的一切用法都免问
  if (段.length === 1) {
    return `prefix 只写了「${首词}」（解释器/包管理器/提权包装）⇒ 放的是这个程序的**一切用法**，不止你以为的那条`
  }
  // ②点名了子命令（`npm test` / `node server.js`）⇒ 用户说的是具体那条，不算过宽；
  //    但 `<包管理器> run/exec/dlx` 与**带选项的解释器**（`bash -c`、`python -c`）仍是任意执行。
  const 包管理器 = new Set(['npm', 'pnpm', 'yarn', 'bun', 'uv', 'uvx', 'poetry', 'cargo', 'corepack'])
  if (包管理器.has(首词) && ['run', 'exec', 'dlx', 'execx'].includes(段[1] ?? '')) {
    return `prefix「${rule.prefix}」放的是「任意脚本」——请写到具体脚本名（如「${首词} run test」）`
  }
  if ((段[1] ?? '').startsWith('-')) {
    return `prefix「${rule.prefix}」带的是解释器选项（如 -c/-e）⇒ 仍是任意代码执行`
  }
  return undefined
}

/** 规则的人读形状（拒绝理由 / 回执 / 审计共用一处，别在两处各拼一遍）。 */
export function 规则描述(rule: PermissionRule): string {
  return `${rule.action} ${rule.tool}${rule.prefix === undefined ? '' : ` ← ${rule.prefix}`}`
}

/** 一条样例的自证结果。`应当命中 !== 实际命中` ⇒ 这条样例红。 */
export interface 样例结果 {
  sample: string
  应当命中: boolean
  实际命中: boolean
}

/** 一条规则的自证结果（`P1-04`）。 */
export interface 规则自证 {
  rule: PermissionRule
  /** 样例逐个真跑的结果（`match` 在前、`notMatch` 在后，各自保持书写顺序）。 */
  results: readonly 样例结果[]
  /** **判不了**的原因（没写样例 / 工具不在本次装配 / 通配工具没维度）；undefined = 真跑过。 */
  skip?: string
}

/**
 * 规则自证：对每条规则的 `examples` **真跑一遍匹配器**，如实报出哪些样例与规则行为不符（`P1-04`）。
 *
 * 三条纪律：
 * ① **复用 `单条命中`**，不抄第二套判定——自证若另写一份「作者以为的匹配」，它就只能是同义反复；
 * ② **判不了就说判不了**（`skip`），不假装通过：工具不在本次装配里、通配工具 + prefix
 *    （没有确定的匹配维度）都属此类；
 * ③ 只判**这条规则本身**（不是整张表）——样例声明的是「这条规则管什么」，
 *    而规则之间的遮蔽是另一件事（`P1-08`）。
 *
 * `metaOf` 由装配层给（工具表在它手里）：本模块不碰 IO、也不认识具体工具。
 */
export function 校验规则自证(
  rules: readonly PermissionRule[],
  metaOf: (toolName: string) => ToolMetadata | undefined,
  基点: string,
): 规则自证[] {
  return rules.map((rule) => {
    const 样 = rule.examples
    if (样 === undefined) return { rule, results: [], skip: '未写 examples' }
    if (rule.tool === '*' && rule.prefix !== undefined) {
      // 通配工具没有确定的匹配维度：`prefix` 在这条规则上对任何具体工具都可能失效，样例无从解释
      return { rule, results: [], skip: '通配工具（`*`）+ prefix：没有确定的匹配维度' }
    }
    const meta = rule.tool === '*' ? undefined : metaOf(规范工具名(rule.tool))
    if (rule.prefix !== undefined && rule.tool !== '*') {
      if (meta === undefined) return { rule, results: [], skip: `工具「${rule.tool}」不在本次装配里，判不了` }
      if (meta.shell !== true && meta.pathScoped !== true) {
        return { rule, results: [], skip: `工具「${rule.tool}」没有前缀维度（这条规则不会命中任何调用）` }
      }
    }
    const 造事实 = (sample: string): 规则事实 => ({
      toolName: rule.tool,
      ...(meta !== undefined ? { meta } : {}),
      // 维度由工具声明决定，不由样例猜：shell ⇒ 命令，路径类 ⇒ 路径
      input: meta?.shell === true ? { command: sample } : { path: sample },
      基点,
    })
    const results: 样例结果[] = [
      ...(样.match ?? []).map((s) => ({ sample: s, 应当命中: true, 实际命中: 单条命中(rule, 造事实(s)) })),
      ...(样.notMatch ?? []).map((s) => ({ sample: s, 应当命中: false, 实际命中: 单条命中(rule, 造事实(s)) })),
    ]
    return { rule, results }
  })
}

/**
 * 自证的人读结论（`/permissions` 逐条附在规则后面）。
 *
 * 失败时**点名是哪条样例**：只说「自证失败」等于把排查丢回给用户，而样例就是他写的，
 * 指名道姓才能让他判断是规则写错了还是样例写错了。
 */
export function 自证概览(自证: 规则自证): string {
  if (自证.skip !== undefined) return `无自证（${自证.skip}）`
  const 坏 = 自证.results.filter((r) => r.应当命中 !== r.实际命中)
  if (坏.length === 0) return `自证 ${自证.results.length}/${自证.results.length}`
  const 详情 = 坏
    .map((r) => (r.应当命中 ? `正例「${r.sample}」没命中` : `反例「${r.sample}」被命中`))
    .join('；')
  return `自证失败：${详情}`
}

/** 一条被遮蔽的规则（`P1-08`）。 */
export interface 遮蔽 {
  /** 被覆盖的那条。 */
  rule: PermissionRule
  /** 它在表里的序号（1 起——与 `/permissions rm <序号>` 同一套编号，用户照着就能删）。 */
  序号: number
  /** 覆盖它的那条。 */
  by: PermissionRule
  by序号: number
  /** `true` = **永远不会生效**；`false` = 只在 `by` 覆盖之外生效（被挖掉一块）。 */
  完全: boolean
  /** 人读一句（面板与起手提示**共用这一处**，不各拼一遍）。 */
  说明: string
}

/**
 * `S` 的域是否包含 `R` 的域。三种回答，**"判不了"必须能说出口**（与 `校验规则自证` 同一条纪律：
 * 判不了就说判不了，不假装通过也不假装有遮蔽）。
 *
 * 前缀包含为什么用 `单条命中` 判而不再写一份：`prefix` 的匹配语义有两条反直觉纪律（分词歧义不命中、
 * 多路径只覆盖一半不命中）。**若 `S` 命中「`R.prefix` 这个字符串」，那么任何以 `R.prefix` 开头的调用
 * 也以 `S.prefix` 开头** ⇒ `R` 的整个域落在 `S` 里。反过来自己写一套「字符串是不是前缀」的比较，
 * 就会与真正的匹配器分叉（那是第二份解析）。
 */
function 域包含(
  S: PermissionRule,
  R: PermissionRule,
  meta: ToolMetadata | undefined,
  基点: string,
): '完全' | '判不了' | '否' {
  // 旧名归一（T-04）：诊断面（遮蔽/自证）也要认旧规则名，否则 `/permissions` 对旧配置判不了。
  if (S.tool !== '*' && 规范工具名(S.tool) !== 规范工具名(R.tool)) return '否'
  if (R.tool === '*' && S.tool !== '*') return '否'
  // 通配工具 + prefix：没有确定的匹配维度（同一个 prefix 对 shell 工具与路径工具含义不同）⇒ 判不了
  if (S.tool === '*' && S.prefix !== undefined) return '判不了'
  if (S.prefix === undefined) return '完全' // 整工具通吃 ⇒ R 的域必在其中
  if (R.prefix === undefined) return '否' // R 更宽：只可能被"挖掉一块"，由调用方另判
  if (meta === undefined) return '判不了'
  if (meta.shell !== true && meta.pathScoped !== true) return '否' // R 本身没有维度（它一条都命中不了）
  return 单条命中(S, {
    toolName: R.tool,
    meta,
    input: meta.shell === true ? { command: R.prefix } : { path: R.prefix },
    基点,
  }) ? '完全' : '否'
}

/**
 * **规则遮蔽检测**（`P1-08`）：告诉用户「你写的这条 allow 永远不会生效」。
 *
 * 为什么这是**表级**性质、`校验规则自证` 管不了：自证只判「这条规则的样例与它自己的行为是否一致」，
 * 一句话都没提**别的规则**。而手写规则的现实是——`deny bash ← rm` 写在前面，用户后来又加了一条
 * `allow bash ← rm -rf`（或反过来），四条规则里有一条是死的，**屏上任何地方都不会说**。
 *
 * 两条语义要分开报，因为它们要用户做的事不同：
 * - **完全遮蔽**（域包含）：这条永远不会生效 ⇒ 要么删掉，要么放宽覆盖它的那条。
 * - **部分遮蔽**：只在 `by` 之外生效 ⇒ 用户以为「这个工具免问了」，实际还有一段永远走拒绝。
 *
 * 三条按「不放大」方向的纪律：
 * ① **deny 优先与书写顺序无关**：`allow` 被**任何**一条 `deny` 覆盖都算死，哪怕 deny 写在后面；
 * ② **同态先命中**：`allow` 被更早的 `allow` 覆盖才算死（后来的那条轮不到它）；
 * ③ **`deny` 不会被 `allow` 遮蔽**——deny 永远赢，所以「deny 被 allow 覆盖」不是遮蔽，
 *    报出来只会让用户去删一条**还在生效**的规则（那是真的把安全面放宽）。这一条有判据钉着。
 */
export function 遮蔽检测(
  rules: readonly PermissionRule[],
  metaOf: (toolName: string) => ToolMetadata | undefined,
  基点: string,
): 遮蔽[] {
  const out: 遮蔽[] = []
  rules.forEach((R, i) => {
    const meta = R.tool === '*' ? undefined : metaOf(规范工具名(R.tool))
    // ① 完全遮蔽：R 的整个域被吃掉
    for (let j = 0; j < rules.length; j += 1) {
      if (j === i) continue
      const S = rules[j]!
      if (S.action === R.action) {
        if (j > i) continue // 同态：只有更早的那条能吃掉它
      } else if (!(S.action === 'deny' && R.action === 'allow')) {
        continue // deny 永远不会被 allow 遮蔽（见纪律③）
      }
      if (域包含(S, R, meta, 基点) !== '完全') continue
      const 因 = S.action === 'deny' && R.action === 'allow'
        ? 'deny 优先（与书写顺序无关）'
        : '同态先命中（更早的那条已经吃满了这个域）'
      out.push({
        rule: R,
        序号: i + 1,
        by: S,
        by序号: j + 1,
        完全: true,
        说明: `被 #${j + 1}（${规则描述(S)}）整个覆盖 —— ${因}，这条永远不会生效`,
      })
      return
    }
    // ② 部分遮蔽：无前缀的 allow 被同工具的带前缀 deny 挖掉一块
    if (R.action !== 'allow' || R.prefix !== undefined) return
    const k = rules.findIndex((S, j) => j !== i && S.action === 'deny' && S.prefix !== undefined &&
      (S.tool === R.tool || (S.tool === '*' && R.tool === '*')))
    if (k < 0) return
    const S = rules[k]!
    out.push({
      rule: R,
      序号: i + 1,
      by: S,
      by序号: k + 1,
      完全: false,
      说明: `只在 #${k + 1}（${规则描述(S)}）之外生效 —— 那一段永远走拒绝，这个工具并没有全免问`,
    })
  })
  return out
}
