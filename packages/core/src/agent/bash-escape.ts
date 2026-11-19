/**
 * bash 逃逸判定（spec/policy.md）：把「这条 bash 命令会不会跑到工作目录外面」从**子串启发式**
 * 升级为**解析 cd 目标 + 解析后比对**。
 *
 * **为什么必须换掉旧实现**（旧：`command.includes('cd /') || /^(?:sudo\s+)?\//`）：
 * 真实会话日志（`npm run tool:usage`）里它 **6 次拒绝合法命令**——`cd /d/DesktopProjects/Nodejs && ls`
 * 是 cwd 内的绝对路径，被当成逃逸；而它名字里写的逃逸**基本没拦住**：`cd ..`、`cd ~`、
 * `cat /etc/passwd`、`ls ../../../` 在默认 danger-full 档下全是 ALLOW（`cd /` 子串命中的只是
 * 「cd + 斜杠」这一种写法）。也就是说这条规则**两个方向都错**——修它是纠错，不是放宽。
 *
 * **判定语义**（静态可判的才判，判不了就如实说判不了）：
 * - `ok`：cd/pushd 目标解析后仍在 cwd 内（含 cwd 内绝对路径、`a/../b` 这类**没跑出去**的 `..`）；
 * - `escape`：明确在 cwd 外（绝对路径 / 家目录 / `..` 跑出去 / 程序本身是 cwd 外的绝对路径）；
 * - `ambiguous`：目标含变量展开、命令替换或 `cd -`，静态不可知 → 交调用方 ask（**不静默放行**）。
 *
 * **这不是安全边界，也不冒充**（与 spec/policy.md 的既有定调一致）：字符串静态分析**不可能**穷尽
 * shell 语义——`bash -c "cd /tmp"`、`x=/tmp; cd $x`、`echo x > /etc/f` 都判不出来，故本模块
 * 只保证「看得懂的写法判得准」，真边界仍是 OS 沙箱（darwin seatbelt / linux bwrap；Windows 没有）。
 * 把判不出的情形写成 ask/放行并**在 spec 里明说残余**，好过假装完备。
 */
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'

/** 逃逸判定结果（与 policy 的 PreExecuteOutcome 词汇对齐，但**不含文案**——文案由 policy 渲染）。 */
export type BashEscapeVerdict =
  | { kind: 'ok' }
  | { kind: 'escape'; detail: string }
  | { kind: 'ambiguous'; detail: string }

/** 会改变工作目录的命令（`popd` 无目标，不管）。 */
const CD_PROGRAMS = new Set(['cd', 'pushd'])

/** 静态判不了的信号：变量展开 / 命令替换 / 反引号（`cd -` 另判）。 */
const DYNAMIC = /[$`]/

/** 纯字符串包含判定（分离出来，便于「字符串 → 规范化」两级回退）。 */
function withinByString(base: string, abs: string): boolean {
  const rel = relative(base, abs)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * 对**已存在的部分**取 realpath，再把不存在的尾段接回去。
 * 为什么不能直接 `realpathSync(p)`：write_file 的目标常常还不存在，realpath 会 throw。
 *
 * **导出是给 `workspace/snapshot.ts` 用的**（issue #37）：快照判定「路径在不在工作区内」与这里的
 * 逃逸判定是**同一个问题**（同一套 symlink 别名口径），两处各写一份必然漂移——macOS 的
 * `/var` → `/private/var` 就是这么漏掉的。
 *
 * 名字带 `Path`：`internal.ts` 是 `export *`，而 `repeat-reminder.ts` 已导出一个语义完全不同的
 * `canonicalize`（参数 key-sort 后 stringify），同名会让整包类型检查报 TS2308。
 */
export function canonicalizePath(path: string): string | undefined {
  let head = resolve(path)
  const tail: string[] = []
  for (;;) {
    try {
      const real = realpathSync(head)
      return tail.length === 0 ? real : join(real, ...tail.reverse())
    } catch {
      const parent = dirname(head)
      if (parent === head) return undefined // 到根还是不行（权限等）→ 放弃，退回字符串判定结果
      tail.push(basename(head))
      head = parent
    }
  }
}

/**
 * 路径是否在目录内（resolve 后比对；跨盘符 → relative 返回绝对路径 → 判外）。
 *
 * 单一来源：policy 的路径门与 bash 逃逸判定同用一份——两处各写一份必然漂移。
 * `rel === '..'` 才算出去（用 `..${sep}` 前缀判，避免把名为 `..foo` 的**同级目录**误判成外面）。
 *
 * **真身优先**（`P1-43`，2026-10-21）：两侧都取得到 realpath 时**以真身判定为准**，字符串只作兜底。
 * 为什么必须这样：界**内**的一个软链指向界**外**时，字符串判定会说「在内」（`root/link/x` 确实以
 * `root` 开头），而真身已经在外面 —— 那是真逃逸。此前只在「字符串判外」时回退真身，恰好放过了这一类
 * （同一洞在 `server` 的 `resolveSessionFile` / `resolveWorkspacePath` 里各补过一道 realpath，
 * 正是「该下沉到本体」的信号）。
 *
 * **macOS 的 `/var` → `/private/*`**（2026-09-13 真跑暴露）：`process.cwd()` 给物理路径、用户给逻辑路径时，
 * 两侧真身一致 ⇒ 仍判内（这条不因上面的收紧而误拒）。
 */
export function isWithinDir(dir: string, target: string): boolean {
  const base = resolve(dir)
  const abs = isAbsolute(target) ? resolve(target) : resolve(base, target)
  const realBase = canonicalizePath(base)
  const realAbs = canonicalizePath(abs)
  if (realBase !== undefined && realAbs !== undefined) return withinByString(realBase, realAbs)
  return withinByString(base, abs) // 真身取不到（不存在/权限）⇒ 退回字符串判定
}

/**
 * 按 shell 控制符切分命令段（`&&` / `||` / `;` / `|` / 换行）。
 *
 * 引号内的控制符不切（`echo "a && b"` 是一段）；反斜杠转义不切。**不做**子 shell 语法分析，
 * 但把段首尾的括号剥掉（`(cd /tmp` → `cd /tmp`）——子 shell 里的 cd 同样会改变后续命令的执行目录。
 */
export function splitSegments(command: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | undefined
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i]!
    if (quote !== undefined) {
      cur += c
      if (c === '\\' && quote === '"') {
        i += 1
        if (i < command.length) cur += command[i]!
        continue
      }
      if (c === quote) quote = undefined
      continue
    }
    if (c === '\\') {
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
    if (c === '&' || c === '|' || c === ';' || c === '\n') {
      out.push(cur)
      cur = ''
      if ((c === '&' || c === '|') && command[i + 1] === c) i += 1 // 吃掉成对的 && / ||
      continue
    }
    cur += c
  }
  out.push(cur)
  return out
}

/** 双引号里**会**吃掉反斜杠的字符（POSIX）：其余 `\x` 在双引号里保持 `\x` 字面量。 */
const 双引号转义字符 = new Set(['$', '`', '"', '\\'])

/** ANSI-C 引用（`$'…'`）的单字母转义表；未知字母按「反斜杠 + 原字母」保留（不猜）。 */
const ANSI_C转义: Readonly<Record<string, string>> = {
  n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', E: '\x1b',
  '\\': '\\', "'": "'", '"': '"',
}

/**
 * 解码 ANSI-C 引用 `$'…'` 的内容（`起始` 指向引号后的第一个字符）。
 * 支持 bash 的转义：单字母（`\n` 等）、八进制 `\nnn`、十六进制 `\xHH`、`\uHHHH`、`\UHHHHHHHH`；
 * 未知转义按「反斜杠 + 原字母」保留（不猜）。返回解码值与**闭合引号之后**的位置。
 *
 * 为什么数值转义也要解：`bash -c $'\x72\x6d -rf /'` 在 bash 里就是 `rm -rf /`；
 * 不解它，`-c` 的取值就是另一条字符串 ⇒ 内层命令不可见（自审 2026-11-19 抓到）。
 * 导出是给 `bash-rules.ts` 的 `tokenizeCommand` 复用（同一套转义语义，不造第二份）。
 */
export function 解码ANSI_C(原文: string, 起始: number): { 值: string; 下一位置: number } {
  let 值 = ''
  let i = 起始
  while (i < 原文.length) {
    const c = 原文[i]!
    if (c === "'") return { 值, 下一位置: i + 1 }
    if (c !== '\\') {
      值 += c
      i += 1
      continue
    }
    const 余 = 原文.slice(i + 1)
    const 数值 = /^(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3})/.exec(余)
    if (数值 !== null) {
      const 段 = 数值[1]!
      const 码 = 段.startsWith('x') || 段.startsWith('u') || 段.startsWith('U')
        ? Number.parseInt(段.slice(1), 16)
        : Number.parseInt(段, 8)
      if (码 >= 0 && 码 <= 0x10ffff) 值 += String.fromCodePoint(码)
      i += 1 + 段.length
      continue
    }
    const e = 余[0]
    if (e === undefined) {
      值 += '\\'
      i += 1
      continue
    }
    值 += ANSI_C转义[e] ?? `\\${e}`
    i += 2
  }
  return { 值, 下一位置: 原文.length }
}

/**
 * 段内分词（空白分隔 + 引号剥离 + **POSIX 反斜杠语义**）；与 tokenizeCommand 不同，**不**因元字符拒绝分词。
 *
 * **为什么要解转义**（issue #73）：`tokenizeCommand` 一直会解（`r\m` → `rm`），而本函数此前不解 ⇒
 * 同一条命令在「规则匹配」与「段扫描」两条路径上 program 不同（`rm` vs `r\m`），安全判定走的是弱的那条。
 * 语义按 POSIX：
 * - 引号外 `\x` → `x`（`\ ` 是转义空格、`\<换行>` 是续行直接消失）；
 * - 双引号里 `\` **只**对 `$` `` ` `` `"` `\` 与换行生效，其余反斜杠原样保留（`"a\zb"` 是 `a\zb`）；
 * - 单引号里一切都是字面量。
 */
export function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = []
  let cur = ''
  let started = false
  let quote: string | undefined
  const push = (): void => {
    if (started) {
      tokens.push(cur)
      cur = ''
      started = false
    }
  }
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i]!
    if (quote === undefined) {
      if (c === "'" || c === '"') {
        quote = c
        started = true
        continue
      }
      // ANSI-C 引用（`$'…'`）与本地化引用（`$"…"`）：bash 专属，但语法作用在**参数**上，
      // 不认它 `bash -c $'rm -rf /'` 的取值就成了一条看不见的字符串 ⇒ 内层命令不可见。
      if (c === '$' && (segment[i + 1] === "'" || segment[i + 1] === '"')) {
        if (segment[i + 1] === '"') {
          quote = '"'
          started = true
          i += 1
          continue
        }
        const 解 = 解码ANSI_C(segment, i + 2)
        cur += 解.值
        started = true
        i = 解.下一位置 - 1 // for 的 i++ 会跳到闭合引号之后
        continue
      }
      if (c === '\\') {
        const next = segment[i + 1]
        if (next === undefined) {
          cur += c // 结尾孤立反斜杠：按字面量收下（不吞掉整个 token）
          started = true
          continue
        }
        if (next === '\n') {
          i += 1 // 续行：反斜杠与换行都不进 token（for 的 i++ 会再跳过换行）
          continue
        }
        cur += next
        started = true
        i += 1
        continue
      }
      if (c === ' ' || c === '\t') {
        push()
        continue
      }
      cur += c
      started = true
      continue
    }
    if (c === quote) {
      quote = undefined
      continue
    }
    if (c === '\\' && quote === '"') {
      const next = segment[i + 1]
      if (next === '\n') {
        i += 1 // 续行：反斜杠与换行都不进 token
        continue
      }
      if (next !== undefined && 双引号转义字符.has(next)) {
        cur += next
        i += 1
        continue
      }
      cur += c // 其余反斜杠在双引号里是字面量
      continue
    }
    cur += c
  }
  push()
  return tokens
}

/**
 * Git Bash（MSYS）盘符路径 → Windows 原生路径：`/d/x` → `D:\x`。
 *
 * **为什么必须做**：CLI 默认 shell 是 `bash.exe`（`defaultShell()`），所以命令里的
 * `/d/DesktopProjects/Nodejs` 在**真实执行**时就是 `D:\DesktopProjects\Nodejs`；而 policy 用
 * Node 的 win32 语义解析它 → `<当前盘>:\d\DesktopProjects\Nodejs` → 判成 cwd 外，**误拒**。
 * 这不是理论问题：真实日志 130 条 bash 里 6 条拒绝、其中 **4 条**正是这个形态（cwd 自己的
 * MSYS 写法），还有一条模型自己加了 `|| cd D:/...` 兜底——摩擦真实且反复。
 *
 * 只翻译 `/<单个字母>/...`（含裸 `/<字母>`）：`/tmp`、`/usr/...` 这类 MSYS 特殊路径**不翻译**
 * （它们确实在项目外；`/tmp` 是 Git Bash 的临时区，除非 cwd 恰在 Windows temp 下）。
 * 非 win32 平台**不翻译**（POSIX 下 `/d/x` 是货真价实的绝对路径——平台守卫由用例锁住）。
 */
export function normalizeBashPath(target: string): string {
  if (process.platform !== 'win32') return target
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(target)
  return m ? `${m[1]!.toUpperCase()}:${m[2] ?? '\\'}` : target
}

/**
 * 判定一条 bash 命令是否（静态可辨地）跑到允许的根之外。
 *
 * 只对「看得懂的写法」下结论：cd/pushd 的目标、以及程序本身是绝对路径的情形；
 * 其余一律 ok（残余见文件头——不假装完备）。
 *
 * `allowedRoots`（R16）：额外的**只读可及根**（技能目录），与 `cwd` 并列被认。缺省不传 =
 * 只有 `cwd` ⇒ 与改动前逐字等价。注意这里只管"能不能碰到"，**写不写得了由沙箱与写工具的判定管**
 * （spec/skills-portability.md：只加读，不加写）。
 */
export function inspectBashEscape(command: string, cwd: string, allowedRoots?: readonly string[]): BashEscapeVerdict {
  const 根 = allowedRoots !== undefined && allowedRoots.length > 0 ? [cwd, ...allowedRoots] : [cwd]
  const 在内 = (target: string): boolean => 根.some((r) => isWithinDir(r, target))
  for (const rawSegment of splitSegments(command)) {
    // 剥掉子 shell 括号与首尾空白：`(cd /tmp` / `find .)`
    // 括号数配对时**不剥**——`cd $(pwd)` 的 `)` 属于命令替换，剥了会让说明文字变成 `$(pwd`
    const trimmed = rawSegment.trim()
    const opens = (trimmed.match(/\(/g) ?? []).length
    const closes = (trimmed.match(/\)/g) ?? []).length
    const segment = trimmed
      .replace(/^[({]+/, '')
      .replace(closes > opens ? /[)}]+$/ : /$^/, '')
      .trim()
    if (segment === '') continue
    const tokens = tokenizeSegment(segment)
    // 跳过前置 sudo 与环境变量赋值（`FOO=1 /tmp/x`）——它们不改变「程序/目标在不在 cwd 外」
    let i = 0
    while (i < tokens.length && (tokens[i] === 'sudo' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!))) i += 1
    const program = tokens[i]
    if (program === undefined) continue

    if (CD_PROGRAMS.has(program)) {
      const rawTarget = tokens[i + 1]
      if (rawTarget === undefined) return { kind: 'escape', detail: `${program} 无参数 → 家目录` }
      if (rawTarget === '-') return { kind: 'ambiguous', detail: `${program} - → 上一个目录（静态不可知）` }
      if (DYNAMIC.test(rawTarget)) return { kind: 'ambiguous', detail: `${program} 目标含变量/命令替换：${rawTarget}` }
      if (rawTarget.startsWith('~')) return { kind: 'escape', detail: `${program} 目标为家目录：${rawTarget}` }
      // Git Bash 写法先归一到 Windows 原生（`/d/x` → `D:\x`），再判内外
      const target = normalizeBashPath(rawTarget)
      // 绝对路径或含 `..` 才可能跑出去（纯相对名必在 cwd 内）；判准由 resolve 后比对给出
      if (isAbsolute(target) || target.split(/[/\\]/).includes('..')) {
        if (!在内(target)) {
          return { kind: 'escape', detail: `${program} 目标在 cwd 外：${rawTarget}（解析为 ${resolve(cwd, target)}）` }
        }
      }
      continue
    }

    // 程序本身写在 cwd 外的绝对路径：`/tmp/x.sh`（旧实现只拦「命令以 / 开头」，同理但不完整）
    const programPath = normalizeBashPath(program)
    if (isAbsolute(programPath) || programPath.startsWith('~')) {
      if (!在内(programPath)) {
        return { kind: 'escape', detail: `程序在 cwd 外：${program}（解析为 ${resolve(cwd, programPath)}）` }
      }
    }
  }
  return { kind: 'ok' }
}
