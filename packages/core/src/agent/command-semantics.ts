/**
 * 命令退出码语义表（spec/tools.md 演进「退出码不是布尔」，G2-20）。
 *
 * **缺陷对象**：bash 工具此前只区分「成功 / 超时 / abort」——catch 里拿到任何非零退出码都转成
 * error result（`tools/bash.ts` 的 catch 支）。于是 `grep` 找不到匹配（exit 1）被呈现成**工具故障**：
 * 模型据此无谓重试同一条命令，完成门（completion-guard）也把它记成「验证失败」。
 *
 * **本仓已有同款语义的另一处**：`tools/grep-glob.ts:82` 的 rg 兜底就写了「rg 无命中 exit 1
 * （合法非错误）→ 返回空」——那条智慧只活在 grep 工具里，没长成命令类工具共用的判定。
 *
 * **参考实现**：claudecode `tools/BashTool/commandSemantics.ts:1-40`（grep/rg/find/diff/test/[ 的
 * 非零码语义，`interpretCommandResult` 返回 `isError` 而不是「非零即错」）——bench 到的差距是
 * 「表」与「落到结果分类上」这两件事，不是数值抄写。数值口径按本仓需要取舍（下表给理由）。
 *
 * **保守边界（重要）**：
 * 1. 只看**末段**程序（管道/与或链的退出码由末段决定）。`grep x f && npm test` 这类短路链**不认**——
 *    「grep 命中后 npm test 真失败」与「grep 没命中而短路」在退出码上不可分，宁可仍算失败。
 *    同理**末段成功 ≠ 整条管道成功**（`npx vitest run | tail -5` 失败也返回 0）——那是本表的
 *    已知盲区，不在本模块瞎猜（要治得上 `set -o pipefail`，见 `spec/tools.md`）。
 * 2. 只认**表内明确列出的码**（其余一律算失败）——不猜。
 * 3. 这是**呈现与判定**用的语义，**不是权限门**：policy 的命令门（`bash-rules.ts`）继续用它的
 *    保守分词器，与本模块无关。分段靠启发式，claudecode 原注释亦写明「may get it super wrong,
 *    don't depend on this for security」。
 */

/** 非零退出码的语义判定（`negative` = 「答案是否定」，不是故障）。 */
export type ExitVerdict =
  | { class: 'negative'; label: string }
  /** 真故障。`label` 显式为 undefined ⇒ 调用方读它不会拿到别分支的字段（不留半截类型）。 */
  | { class: 'failure'; label?: undefined }

/**
 * 退出码语义的**事件级元数据**（`tool/result.exitSemantics`）。
 *
 * **为什么不能只靠结果正文的形状**（2026-09-21 自审抓出的真洞）：正文会过 dispatch 的
 * **结果预算**那一步——超限就被换成 stub / 内联省略字符串，挂在正文上的结构化标记会**被冲掉**，
 * 判定器于是把「跑完了、答案是否定」重新看成「不是 error ⇒ 通过」。可达路径不是理论：
 * `npx jest 2>&1 | diff - /tmp/baseline.txt` 命中验证模式词边界、末段 `diff` 的 1 = 有差异、
 * 输出天然可超 50k ⇒ 一条正常「拿当前输出比基线」的验证会**静默记成验过了**。
 * 故语义**与正文分开**（同 `images` / `present` 的分工）：`output` 给模型看，本字段给判定器读，
 * 且不经过结果预算。**存在即否定**——真故障走 error result，不需要这个字段。
 */
export interface ExitSemantics {
  /** 该命令的实际退出码。 */
  code: number
  /** 人话标签（与正文里那行同源，单一构造点）。 */
  label: string
}

/** 末段程序名的人话标签：`grep`/`egrep`/`rg` 的 1 都是「没找到」。 */
function noMatchLabel(program: string): string {
  return `无匹配（${program} 退出码 1：「没找到」不是失败——换关键词或放宽范围，别重试同一条命令）`
}

/** `diff` 的 1 是「两边不同」——它是被问的答案，不是故障。 */
function differsLabel(program: string): string {
  return `有差异（${program} 退出码 1：「两边不同」不是失败）`
}

/** `test`/`[` 的 1 是「条件不成立」。 */
function conditionLabel(program: string): string {
  return `条件为假（${program} 退出码 1：「不成立」不是失败）`
}

/**
 * 否定退出码表：末段程序名 → { 退出码 → 人话标签 }。
 * `git diff` / `git grep` 单独成键（它们把子命令带进程序名——见 `lastSegmentProgram`）。
 * **`find` 有意不在表里**（不照 claudecode 的口径）：它的 1 是**歧义码**——
 * 「部分目录不可访问」（部分成功）与「`-exec … +` 子命令失败」共用它
 * （实测 `find . -exec false {} +` → `$?=1`、`find . -exec sh -c 'exit 3' {} +` → `$?=1`）。
 * 对模型断言「不是失败」会是假话，对验证门还会放过 `find … -exec npm test {} +` 这类**真失败**；
 * 歧义码的代价（`find` 的 1 被算作失败、模型可能重试）远小于把真失败说成「不是失败」。
 */
const NEGATIVE_EXITS: ReadonlyMap<string, Readonly<Record<number, string>>> = new Map<
  string,
  Readonly<Record<number, string>>
>([
  ['grep', { 1: noMatchLabel('grep') }],
  ['egrep', { 1: noMatchLabel('egrep') }],
  ['fgrep', { 1: noMatchLabel('fgrep') }],
  ['rg', { 1: noMatchLabel('rg') }],
  ['git grep', { 1: noMatchLabel('git grep') }],
  ['diff', { 1: differsLabel('diff') }],
  ['git diff', { 1: differsLabel('git diff') }],
  ['test', { 1: conditionLabel('test') }],
  ['[', { 1: conditionLabel('[') }],
  // bash 扩展：`[[ … ]]` 与 `[ … ]`/`test` 同语义（模型写 `[[ -f dist/x ]]` 很常见，
  // 漏登记就等于对它说「这是故障」；zsh 也认这个写法）
  ['[[', { 1: conditionLabel('[[ … ]]') }],
])

/** 段分隔符（`&&`/`||` 会连续出现两次，空段自然被丢掉）。 */
const SEPARATORS = new Set(['|', '&', ';', '\n'])

/** 一段命令 + **它前面的分隔符串**（短路歧义判定要用，见 `interpretNonZeroExit`）。 */
interface Segment {
  text: string
  sep: string
}

/** 按未加引号的分隔符切段；空段丢掉（其分隔符并入下一段，如 `a;;b` 的 `;;`）。 */
function splitSegments(command: string): Segment[] {
  const out: Segment[] = []
  let cur = ''
  let sep = ''
  let quote: string | undefined
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i]!
    if (quote !== undefined) {
      cur += c
      if (c === quote) quote = undefined
      continue
    }
    if (c === '\\') {
      // 转义串下一个字符（`\;` 不是分隔符）——不在引号里的反斜杠照 bash 语义吃掉下一个字符
      cur += c
      i += 1
      if (i < command.length) cur += command[i]!
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      cur += c
      continue
    }
    /**
     * **重定向里的 `&` 不是分隔符**（`U-10`，2026-11-27 真机探针）：`2>&1` / `&>` / `>&2` 是**最常见的
     * shell 写法**，而第一版把 `&` 一律当分隔符 ⇒ `grep -q x f 2>&1` 被切成 `… 2>` + `1`，
     * 末段程序成了 `1`（认不出 ⇒ 判失败）。同一语义加不加 `2>&1` 结论相反 —— 而工具描述明说
     * 「grep 的 1 不是失败」，于是模型在**最常见的写法**下看不到那句话，只会重试同一条命令。
     *
     * 判法：`&` 紧跟在 `>` 之后（`>&`），或紧接 `>` 之前（`&>` / `&>>`）⇒ 属于重定向。
     * `&&`（next 也是 `&`）与裸 `&`（后台）仍是分隔符。
     */
    if (c === '&' && (command[i - 1] === '>' || command[i + 1] === '>')) {
      cur += c
      continue
    }
    if (SEPARATORS.has(c)) {
      if (cur.trim() !== '') {
        out.push({ text: cur, sep })
        cur = ''
        sep = ''
      }
      sep += c
      continue
    }
    cur += c
  }
  if (cur.trim() !== '') out.push({ text: cur, sep })
  return out
}

/**
 * 命令里有没有**未加引号的管道**（`|`）——**验证证据不能用管道**（`U-10`，2026-11-27 真机探针）。
 *
 * 为什么：`$?` 只反映**末段**。`npm test | tail -3` 里 npm 失败（exit 1）但 tail 成功（exit 0）
 * ⇒ 整体报 0。完成门若把它当「验证通过」，就是**把失败当成功**——比没有验证更坏。
 *
 * 判法：跳过引号与转义，只看裸 `|`（`||` 是逻辑或，不算管道）。
 * **边界如实记**：`{ …; } | tee` 这类组命令也算了 —— 保守方向（宁可让模型重跑一条不带管道的），
 * 因为「误判成通过」的代价远高于「多跑一条」。
 */
export function hasUnquotedPipe(command: string): boolean {
  /**
   * 三种「引号里但**确实是管道**」的形态（第二轮审查 P1-2 —— 第一版只看裸 `|`，于是
   * `bash -c 'npm test | tail -3'`、`x="$(npm test | tail -1)"` 配 `verify: true` 会被记成**验证通过**，
   * 正是「把失败当成功」）：
   * ① `… -c '<内层命令>'`：内层是**另起一个 shell 跑的**，引号不改变它的管道语义；
   * ② `$( … )` 与反引号：命令替换，同上；
   * ③ 其余引号里的 `|`（如 `grep 'a|b'`）**不是**管道 —— 那是正则里的字面竖线。
   */
  let quote: string | undefined
  /** 当前引号是不是 `-c` 的内层命令（`bash -c '…'`）。 */
  let 是c参数 = false
  /** 命令替换（`$( … )`）深度与反引号状态。 */
  let 替换深度 = 0
  let 反引号 = false
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i]!
    if (quote !== undefined) {
      // `-c` 的内层命令：引号里的管道同样是管道
      if (c === '|' && 是c参数 && command[i + 1] !== '|') return true
      /**
       * **双引号里仍会执行 `$( … )` 与反引号**（单引号不会）—— `x="$(npm test | tail -1)"` 的管道
       * 就藏在双引号里的命令替换中。所以这两种开合要在引号内也认。
       */
      if (quote === '"') {
        if (c === '`') 反引号 = !反引号
        else if (c === '$' && command[i + 1] === '(') {
          替换深度 += 1
          i += 1
        } else if (c === '(' && 替换深度 > 0) 替换深度 += 1
        else if (c === ')' && 替换深度 > 0) 替换深度 -= 1
        else if (c === '|' && command[i + 1] !== '|' && (替换深度 > 0 || 反引号)) return true
      }
      if (c === quote && !(quote === '"' && 反引号)) {
        quote = undefined
        是c参数 = false
      }
      continue
    }
    if (c === '\\') {
      i += 1
      continue
    }
    if (c === '`') {
      反引号 = !反引号
      continue
    }
    if (c === '$' && command[i + 1] === '(') {
      替换深度 += 1
      i += 1
      continue
    }
    if (c === '(' && 替换深度 > 0) {
      替换深度 += 1
      continue
    }
    if (c === ')' && 替换深度 > 0) {
      替换深度 -= 1
      continue
    }
    if (c === "'" || c === '"') {
      // 判断这一串引号是不是 `-c` 的参数：往前看最近的 `-c ` / `-c`（在同一段里）
      const 前文 = command.slice(0, i)
      /**
       * **只认 shell 名后面的 `-c`**（P2，第三轮审查）：`grep -c 'a|b' f` 里那个 `-c` 是「计数」，
       * 把它的引号当内层命令就会把**正则里的字面竖线**误判成管道。
       */
      是c参数 = /(?:^|\s)(?:ba|z|k|da|a)?sh\s+-c\s*$/u.test(前文)
      quote = c
      continue
    }
    if (c === '|') {
      if (command[i + 1] === '|') {
        i += 1 // `||` 是逻辑或
        continue
      }
      // 命令替换里的管道也是管道
      if (替换深度 > 0 || 反引号) return true
      return true
    }
  }
  return false
}

/**
 * **透明 wrapper**：只是转发子进程的退出码，剥掉后才能看到真程序。
 * `env FOO=1 grep` / `nice -n 5 grep` / `timeout 5 grep` / `command grep` / `nohup grep`…
 * **`sudo` 有意不在列**：它的 1 是**权限失败**（认证/不允许），不等于子命令的 1——
 * 剥了会把「没权限」说成「无匹配」。`xargs`/`sh -c`/`busybox` 同理不剥（退出码语义不同）。
 */
const TRANSPARENT_WRAPPERS = new Set(['env', 'command', 'nice', 'nohup', 'time', 'timeout', 'stdbuf', 'ionice'])

/**
 * **透明 wrapper 的「带值选项」**（`U-10`）：其后的 token 是**值**，不是子命令。
 * 不跳的话 `timeout -s KILL 5 grep …` 的末段程序会被认成 `KILL`、`env -u FOO grep …` 认成 `FOO`
 * —— 判不出 grep ⇒ 把「无匹配」说成故障。
 */
const WRAPPER_OPTIONS_WITH_VALUE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
  ['env', new Set(['-u', '--unset', '-S', '--split-string', '-C', '--chdir', '--block-signal', '--default-signal', '--ignore-signal'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['ionice', new Set(['-c', '-n', '-p', '--class', '--classdata', '--pid'])],
  ['stdbuf', new Set(['-i', '-o', '-e', '--input', '--output', '--error'])],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
])

/** 带值的 git 全局选项（其后一个 token 是值，不是子命令）。 */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'])

/**
 * `FOO=1` 形式的前置变量赋值（不是程序名）。**只认「干净」的值**：
 * `x=$(grep …)` / `` var=`grep …` `` 的值本身就是命令，退出码是那条命令的，
 * 当普通赋值跳过会把末段程序看错 ⇒ 这类不跳（保守落到「认不出 = 失败」）。
 */
function isAssignment(token: string): boolean {
  const matched = /^[A-Za-z_][A-Za-z0-9_]*=(.*)$/.exec(token)
  return matched !== null && /^[\w./~:-]*$/.test(matched[1]!)
}

/** 程序名归一：剥路径前缀与外壳噪音（`/usr/bin/grep`→`grep`、`(grep`→`grep`、`` `grep ``→`grep`）。 */
function bareProgram(token: string): string {
  const trimmed = token.replace(/^[(`$]+/, '')
  return trimmed.split('/').pop() ?? ''
}

/** `git` 的**子命令**：跳过全局选项（`git --no-pager diff` / `git -C /repo grep`）。找不到 → undefined。 */
function gitSubcommand(tokens: readonly string[], start: number): string | undefined {
  for (let i = start; i < tokens.length; ) {
    const token = tokens[i]!
    if (!token.startsWith('-')) return token
    i += GIT_OPTIONS_WITH_VALUE.has(token) ? 2 : 1
  }
  return undefined
}

/** 末段的 tokens（与短路判定共用同一份切段：两处各写一份必然漂移）。 */
function lastSegmentTokens(command: string): string[] {
  const segments = splitSegments(command)
  return (segments[segments.length - 1]?.text ?? '').trim().split(/\s+/).filter(Boolean)
}

/**
 * 命令行**末段**的程序名（启发式，别拿它做安全判断）。
 *
 * 规则：按未加引号的 `| & ;` 与换行切段 → 取最后一段 → 跳前置变量赋值与**透明 wrapper**链
 * （`env`/`nice`/`timeout`…，连带其选项与数字参数）→ 取首词 → 剥路径/外壳噪音
 * → `git <子命令>` 合成一名（含跳过 git 全局选项）。整段为空（空命令）或只有分隔符 →
 * 空串（调用方按失败处理）。
 */
export function lastSegmentProgram(command: string): string {
  const tokens = lastSegmentTokens(command)
  // 前置变量赋值与纯外壳噪音（`(` / `` ` `` / `$(`）都不是程序
  let i = 0
  while (i < tokens.length && (isAssignment(tokens[i]!) || bareProgram(tokens[i]!) === '')) i += 1
  while (i < tokens.length && TRANSPARENT_WRAPPERS.has(bareProgram(tokens[i]!))) {
    const 带值 = WRAPPER_OPTIONS_WITH_VALUE.get(bareProgram(tokens[i]!)) ?? new Set<string>()
    i += 1
    // wrapper 自己的选项与参数（`nice -n 5` / `timeout 5` / `env -i` / `env FOO=1`）不是程序
    while (i < tokens.length && (tokens[i]!.startsWith('-') || /^\d+$/.test(tokens[i]!) || isAssignment(tokens[i]!))) {
      // **带值选项连它的值一起跳**（`timeout -s KILL` 的 `KILL`、`env -u FOO` 的 `FOO`）
      if (带值.has(tokens[i]!)) i += 1
      i += 1
    }
  }
  const head = tokens[i]
  if (head === undefined) return ''
  const program = bareProgram(head)
  const sub = program === 'git' ? gitSubcommand(tokens, i + 1) : undefined
  return sub === undefined ? program : `${program} ${sub}`
}

/**
 * 判一次**非零**退出码是故障还是「否定答案」。调用方保证 `exitCode !== 0`
 * （bash 工具只在 catch 支调它——名字里就写明这条契约，不留「传 0 会怎样」的暗坑）。
 */
export function interpretNonZeroExit(command: string, exitCode: number, stderr = ''): ExitVerdict {
  const program = lastSegmentProgram(command)
  if (program === '') return { class: 'failure' }
  /**
   * **表内命令的真错误不许当成「否定答案」**（`U-10`，2026-11-27 真机探针）：
   * `git diff --quiet` 在**非 git 目录**里 exit 1，而 stderr 是 `error: Could not access 'HEAD'` ——
   * 第一版只看退出码，把它说成「有差异（不是失败）」。**这类误判最坏**：模型会以为「改动对了」，
   * 而实际上那条命令**根本没跑成**（验证被当成了通过）。
   *
   * 判法保守：只认 git 自己那两种硬错前缀（`fatal:` / `error:`）；其它 stderr 一律不改判
   * （`grep` 打到 stderr 的路径警告等不该把「无匹配」翻成失败）。
   */
  /**
   * **只对 git 类命令认硬错前缀**（第四轮审查 P2）：`grep` 之类把警告打到 stderr 时也常以
   * `error:` 开头，一律认会把**正常的否定答案**翻成失败。git 的硬错前缀是它自己的稳定协议
   * （`fatal:` / `error:` 在行首），所以门限定在 `git`。
   * **行首**才算（没有前导空白）：diff 的上下文行常以空格开头。
   */
  if (program.startsWith('git') && /^(?:fatal|error):/mu.test(stderr)) return { class: 'failure' }
  // **末段被 `&&` 短路时不判否定**：`A && B` 里 A 失败则 B 根本不跑，`$?` 是 **A 的**——
  // 于是「`npm run build && grep -q x f` 的 1」可能来自 build 真失败，却被按末段 grep 说成
  // 「无匹配、不是失败」＝对模型说反话（真跑：`false && grep -q zzz /etc/hosts` → `$?=1`）。
  // `||` 与 `;` 不歧义：前者左边成功则整体 0，后者无条件顺序执行、末段就是最后跑的那个。
  const segments = splitSegments(command)
  if (segments[segments.length - 1]?.sep.startsWith('&&') === true) return { class: 'failure' }
  const label = NEGATIVE_EXITS.get(program)?.[exitCode]
  return label === undefined ? { class: 'failure' } : { class: 'negative', label }
}
