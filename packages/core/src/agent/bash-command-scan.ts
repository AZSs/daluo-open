/**
 * bash 命令的「段 + 去壳」分析（spec/policy.md 演进节「S-04，2026-09-24」）。
 *
 * **为什么需要它**（实测，探针见 `.scratch/s-04-2026-09-24/`）：`rm -rf /` 本身是 deny，但
 * `sudo rm -rf /`、`ls && rm -rf /`、`bash -c "rm -rf /"` 在缺省 danger-full 档下全是 allow ——
 * ① 前者因为 program 取自 `tokens[0]`（**未去壳**）⇒ 规则 `{program:'rm'}` 不命中；
 * ② 中者因为保守分词遇元字符即 `ok:false` ⇒ `matchBashRules` 返回 `undefined` ⇒ **不按规则处置**、
 *    继续走到 profile gate；③ 后者因为内层命令**压根不可见**。三条都是**同一语义的绕过**。
 *
 * **本模块只摊开、不判定**：把一条命令摊成若干「命令段」，每段给出包装链各层的 argv、最内层真程序、
 * 以及「提权 / 动态 / 内层命令」三个标记。判定（规则表、档位、沙箱）全部留在 policy —— 这样
 * 「怎么切段」全仓仍只有一处实现（复用 `bash-escape.ts` 的 `splitSegments`/`tokenizeSegment`），
 * 本模块**不造第二个分词器**（理由与 `bash-escape.ts` 头部的"不判就说不判"是同一条纪律）。
 *
 * 为什么不把这两处 `export` 的理由写在 `bash-escape.ts` 里：那个文件被 spec/docs 站大量按
 * `文件:行号` 引用，加注释会作废那些指路 ⇒ **只加 `export` 关键字**（行数不变），理由写在这里
 * （照 `completion-guard.ts` 的 `isGenuinePass` 先例）。
 *
 * **这不是安全边界，也不冒充**：不做函数 / heredoc 语法分析，残余（`eval` 只剥一层、
 * 函数体与 heredoc 体里的命令、python/perl 的 `-c`）如实记在 spec 的边界节，真边界仍是 OS 沙箱。
 *
 * **命令替换（`$(…)` / 反引号）2026-10-31 起摊开**（上游复盘 Tianshu `1005338f`）：摊出的段带
 * `子shell: true`，判定侧只许它命中 deny（见 `命令段.子shell` 字段注释）；抽取深度上限 2、
 * 不闭合的命令串不再往后抠——这两条残余同样写进 spec 边界节。
 */
import { splitSegments, tokenizeSegment } from './bash-escape.ts'
import { 命中危险参数 } from './unsafe-flags.ts'

/** 包装程序：其后跟「选项…」再接真命令。`带值` 的选项要吃掉一个 token。 */
interface 包装规格 {
  /** 带值选项（`--name=value` 记法按一个 token 算）。 */
  带值: ReadonlySet<string>
  /** 还认 `KEY=VALUE` 形式的赋值（`env` 专有）。 */
  认赋值?: boolean
  /** 提权包装：去壳只用于**危险判定**，不许借此拿「只读安全命令」的自动放行。 */
  提权?: boolean
  /** 真命令之前还夹着几个**数值**位置参数（`timeout 5 cmd` 的 `5`、`nice 5 cmd` 的 `5`）。 */
  数值位?: number
}

/**
 * 包装表。对齐 `ZCode/.../bash-command-permission-policy.ts:37-67` 的 `WRAPPER_OPTIONS_WITH_VALUES`
 * 与 `WRAPPER_OPTIONS`，**按本仓实际需要逐条取**（参考里还有 `time -f`、`sudo --chroot` 等，
 * 一并收下；参考没有的 `doas`/`ionice` 按同一形状补）。
 */
const 包装表: Readonly<Record<string, 包装规格>> = {
  sudo: {
    带值: new Set([
      '-u', '--user', '-g', '--group', '-C', '--chdir', '--chroot', '-D', '--chdir', '-R', '--chroot', '-T',
      '-a', '--auth-type', '-c', '--close-from', '-h', '--host', '-p', '--prompt', '-r', '--role', '-t', '--type',
      '--preserve-env', '--askpass',
    ]),
    提权: true,
  },
  doas: { 带值: new Set(['-u', '-C']), 提权: true },
  env: {
    带值: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '--argv0']),
    认赋值: true,
  },
  command: { 带值: new Set() },
  nohup: { 带值: new Set() },
  nice: { 带值: new Set(['-n', '--adjustment']), 数值位: 1 },
  time: { 带值: new Set(['-f', '--format', '-o', '--output']) },
  timeout: { 带值: new Set(['-k', '--kill-after', '-s', '--signal']), 数值位: 1 },
  stdbuf: { 带值: new Set(['-i', '--input', '-o', '--output', '-e', '--error']) },
  ionice: { 带值: new Set(['-c', '-n', '-p', '-P', '-u']) },
  exec: { 带值: new Set(['-a']) },
}

/** 触发动词的字符（分词后仍留在 token 里的那批：段切分已把 `|`/`&`/`;` 拿走）。 */
const 动态字符 = /[<>()*?`{}]/

/**
 * shell 系程序：它们的 `-c <脚本>` 参数**本身是一条命令**。`cmd` 用 `/c`。
 * （`bash script.sh` 不带 `-c` 时没有内层——它跑的是文件，不是字符串。）
 */
const 脚本开关: Readonly<Record<string, readonly string[]>> = {
  bash: ['-c'], sh: ['-c'], zsh: ['-c'], dash: ['-c'], ksh: ['-c'], fish: ['-c'], csh: ['-c'], tcsh: ['-c'],
  pwsh: ['-c', '-Command'], powershell: ['-c', '-Command'],
  cmd: ['/c', '/C', '/k', '/K'], 'cmd.exe': ['/c', '/C', '/k', '/K'],
}

/** 参数是命令的程序：其参数里藏着**下一条命令**，危险判定必须递归进去。 */
const 参数即命令 = new Set([...Object.keys(脚本开关), 'xargs', 'find', 'eval'])

/** 内层命令的递归上限（对齐参考的 `wrapperDepth > 2 → undefined`）。 */
const 内层最大深度 = 2

/** 命令替换（`$(…)`/反引号）的抽取深度上限——与内层命令同一条「递归有界」纪律。 */
const 子shell最大深度 = 2

/** 包装链的剥离上限（`sudo env sudo …` 不许无限剥）。 */
const 包装最大层数 = 2

/** 取一个计数位（`timeout` 的时长、`nice` 的增量）：可选后缀 `s/m/h/d`。 */
const 数值 = /^\d+(?:\.\d+)?[smhd]?$/

/** 命令段：policy 判定所需要的一切都在这里，**不含文案**。 */
export interface 命令段 {
  /** 段原文（trim 过）——用于诊断与拒绝说明。 */
  raw: string
  /**
   * 包装链各层 argv（**由外到内**；第一层 = 本段分词结果）。
   * 每层都留：自定义规则 `{program:'sudo', action:'ask'}` 仍须能命中（不能只留最内层）。
   */
  层: string[][]
  /** 最内层**真程序**（剥完包装后的 `argv[0]`）。 */
  program: string | undefined
  /** 该段经了提权包装（`sudo`/`doas`）——**不许**借去壳拿只读自动放行。 */
  提权: boolean
  /** 含重定向/变量/通配/命令替换 ⇒ 不可自动放行（`cat x > /etc/f` 的段是 `cat`，而它在写）。 */
  动态: boolean
  /** 「参数是命令」的子命令（`bash -c` / `xargs` / `find -exec` / `eval`）——危险判定要递归进去。 */
  内层: 命令段[]
  /**
   * 这段来自**命令替换**（`$(…)` / 反引号体）——只用于 deny 判定（2026-10-31）。
   *
   * 为什么单标一档：命令替换里的程序名**不是**「这条命令要跑的程序」，拿它匹配 allow 等于放宽
   * （`echo $(cat /etc/hosts)` 会因内层 `cat` 命中 `{program:'cat', allow}` 而整条放行）；
   * 而 deny 必须看进去（`echo $(rm -rf /)` 不许绕过 `{program:'rm', deny}`）。两个方向都判错
   * 才是真错 —— 所以标记带下去，判定侧只许它命中 deny。
   */
  子shell?: boolean
}

/**
 * 段内分词 + 剥掉子 shell 包装。
 *
 * 括号为什么要剥：`( rm -rf / )` / `{ rm -rf /; }` 里，分词会把 `(`/`{` 粘在程序名上
 * （`(rm`），规则 `{program:'rm'}` 就不命中了——那是**与 `rm -rf /` 同语义**的写法。
 * 只剥**首 token 的前导括号**（不做配对分析，与 `bash-escape.ts` 的同一调子）。
 */
function 段分词(segment: string): string[] {
  const tokens = tokenizeSegment(segment)
  const 首 = tokens[0]
  if (首 === undefined) return tokens
  if (/^[({]+$/.test(首)) {
    tokens.shift()
  } else {
    const 剥 = 首.replace(/^[({]+/, '')
    if (剥 !== '') tokens[0] = 剥
    else tokens.shift()
  }
  return tokens
}

/** 剥一层包装：返回剩下的 argv 与该层是否提权；不是包装程序 ⇒ `undefined`。 */
function 剥一层(tokens: readonly string[]): { 剩余: string[]; 提权: boolean } | undefined {
  const 名 = tokens[0]
  if (名 === undefined) return undefined
  const 规格 = 包装表[名]
  if (规格 === undefined) return undefined

  let i = 1
  while (i < tokens.length) {
    const t = tokens[i]
    if (t === undefined) break
    if (t === '--') {
      i += 1
      break
    }
    if (!t.startsWith('-') || t === '-') break
    const 选项名 = t.includes('=') ? t.slice(0, t.indexOf('=')) : t
    if (规格.带值.has(选项名)) {
      i += t.includes('=') ? 1 : 2
      continue
    }
    i += 1
  }
  if (规格.认赋值 === true) {
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? '')) i += 1
  }
  for (let n = 0; n < (规格.数值位 ?? 0); n += 1) {
    if (数值.test(tokens[i] ?? '')) i += 1
  }
  if (i >= tokens.length) return undefined // 只有包装器、没有真命令（`sudo` 裸写）
  return { 剩余: tokens.slice(i), 提权: 规格.提权 === true }
}

/**
 * 前置赋值是「前缀」：`FOO=1 rm -rf /` 的真程序是 `rm`，不是 `FOO=1`。
 * 只剥**开头连续**的 `KEY=VALUE`（`echo FOO=1` 里的赋值是**参数**，把 `echo` 剥掉就错了）。
 */
function 跳赋值(tokens: readonly string[]): string[] {
  let i = 0
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) i += 1
  return tokens.slice(i)
}

/** 逐层剥包装（有界），返回由外到内的各层 argv 与"是否经了提权包装"。 */
function 剥包装(tokens: readonly string[]): { 层: string[][]; 提权: boolean } {
  const 层: string[][] = [[...tokens]]
  let 提权 = false
  let cur = 跳赋值(tokens)
  if (cur.length !== tokens.length) 层.push(cur)
  for (let depth = 0; depth < 包装最大层数; depth += 1) {
    const r = 剥一层(cur)
    if (r === undefined) break
    提权 = 提权 || r.提权
    cur = 跳赋值(r.剩余)
    层.push(cur)
  }
  return { 层, 提权 }
}

/** 该段是否有「动态词」（重定向/变量/通配/命令替换）——有则不可自动放行。 */
function 有动态词(tokens: readonly string[]): boolean {
  return tokens.some((t) => 动态字符.test(t) || t.includes('$') || t.includes('\\'))
}

/** 找到 `-exec`/`-execdir`/`-ok` 之后的命令（`find` 专有）。 */
function find内层命令(tokens: readonly string[]): string | undefined {
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t === '-exec' || t === '-execdir' || t === '-ok' || t === '-okdir') {
      const rest = tokens.slice(i + 1)
      if (rest.length > 0) return rest.join(' ')
    }
  }
  return undefined
}

/** `xargs` 的内层命令：跳过选项后第一个非选项 token 起。 */
function xargs内层命令(tokens: readonly string[]): string | undefined {
  const 带值 = new Set(['-I', '-n', '-P', '-s', '-d', '-a', '-E', '-L', '--max-args', '--max-procs', '--delimiter'])
  let i = 1
  while (i < tokens.length) {
    const t = tokens[i]!
    if (!t.startsWith('-') || t === '-') break
    const 选项名 = t.includes('=') ? t.slice(0, t.indexOf('=')) : t
    i += 带值.has(选项名) && !t.includes('=') ? 2 : 1
  }
  return i < tokens.length ? tokens.slice(i).join(' ') : undefined
}

/** 「参数是命令」的程序 → 其内层命令字符串（没有则 `undefined`）。 */
function 取内层脚本(program: string, tokens: readonly string[]): string | undefined {
  const 开关 = 脚本开关[program]
  if (开关 !== undefined) {
    for (let i = 1; i < tokens.length; i += 1) {
      const t = tokens[i]!
      if (开关.includes(t)) return tokens[i + 1] ?? (tokens.slice(i + 2).join(' ') || undefined)
      if (!t.startsWith('-') && !t.startsWith('/')) break // `bash script.sh`：跑文件，不是字符串
    }
    return undefined
  }
  if (program === 'xargs') return xargs内层命令(tokens)
  if (program === 'find') return find内层命令(tokens)
  // `eval <脚本…>`：整串都是脚本（shell 内建，参数不再有 argv 结构）
  if (program === 'eval') return tokens.slice(1).join(' ') || undefined
  return undefined
}

/**
 * 从一段原文里抠出**命令替换**的脚本体：`$( … )`（含嵌套）与反引号 `` ` … ` ``。
 *
 * 为什么需要（2026-10-31，上游复盘 Tianshu `1005338f`）：`splitSegments` 只按控制符切段，
 * `echo $(rm -rf /)` 在它眼里只有 `echo …` 一段 ⇒ `{program:'rm', deny}` 不命中。上游修法与
 * 本模块同构（只改「怎么摊开」，判定仍留 policy），所以这里只负责**摊**。
 *
 * 语义边界（如实记，残余进 `spec/policy.md` 边界节）：
 * - 只按**引号状态**判「会不会被执行」：单引号里是字面量，不抠；双引号里命令替换**照常执行**，要抠。
 * - `$(( … ))` 是算术展开、不是命令，整体跳过（否则会造出 `1+2` 这种假段）。
 * - 不做 heredoc / 函数体 / 参数展开的完整语法分析——与 `bash-escape.ts` 头注同一条「看得懂的判准、
 *   判不出的如实说」纪律。
 */
function 取命令替换(raw: string): string[] {
  const out: string[] = []
  const n = raw.length
  let i = 0
  let single = false
  while (i < n) {
    const c = raw[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (single) {
      if (c === "'") single = false
      i += 1
      continue
    }
    if (c === "'") {
      single = true
      i += 1
      continue
    }
    if (c === '`') {
      let j = i + 1
      let body = ''
      while (j < n) {
        if (raw[j] === '\\' && j + 1 < n) {
          body += raw[j + 1]
          j += 2
          continue
        }
        if (raw[j] === '`') break
        body += raw[j]
        j += 1
      }
      if (body.trim() !== '') out.push(body)
      i = j + 1
      continue
    }
    if (c === '$' && raw[i + 1] === '(') {
      if (raw[i + 2] === '(') {
        // 算术展开 `$(( … ))`：跳过整段，不产出假命令
        let depth = 0
        let j = i + 2
        while (j < n) {
          if (raw[j] === '(') depth += 1
          else if (raw[j] === ')') {
            depth -= 1
            if (depth === 0) {
              j += 1
              break
            }
          }
          j += 1
        }
        i = j
        continue
      }
      let depth = 1
      let j = i + 2
      let body = ''
      let quote: string | undefined
      while (j < n && depth > 0) {
        const d = raw[j]!
        if (d === '\\') {
          if (j + 1 < n) body += raw[j + 1]
          j += 2
          continue
        }
        if (quote !== undefined) {
          body += d
          if (d === quote) quote = undefined
          j += 1
          continue
        }
        if (d === "'" || d === '"') {
          quote = d
          body += d
          j += 1
          continue
        }
        if (d === '(') {
          depth += 1
          body += d
          j += 1
          continue
        }
        if (d === ')') {
          depth -= 1
          if (depth === 0) break
          body += d
          j += 1
          continue
        }
        body += d
        j += 1
      }
      if (body.trim() !== '') out.push(body)
      i = depth === 0 ? j + 1 : n // 不闭合（被截断的命令串）：不再往后抠
      continue
    }
    i += 1
  }
  return out
}

/**
 * 把一条命令摊成命令段（含「参数是命令」的**内层段**，深度有界）。
 * 空命令 / 只剩空白的段 → 不产出段。
 */
export function 扫描命令(command: string, 深度 = 0): 命令段[] {
  const out: 命令段[] = []
  for (const rawSegment of splitSegments(command)) {
    const raw = rawSegment.trim()
    if (raw === '') continue
    const tokens = 段分词(raw)
    if (tokens.length === 0) continue
    const { 层, 提权 } = 剥包装(tokens)
    const 末层 = 层[层.length - 1]!
    const program = 末层[0]
    const 内层 =
      program !== undefined && 参数即命令.has(program) && 深度 < 内层最大深度
        ? 扫描命令(取内层脚本(program, 末层) ?? '', 深度 + 1)
        : []
    // 命令替换（`$(…)`/反引号）里的命令：标 `子shell` ⇒ 判定侧只许它命中 deny（见字段注释）
    const 子shell内层 =
      深度 < 子shell最大深度
        ? 取命令替换(raw).flatMap((脚本) => 扫描命令(脚本, 深度 + 1).map((s) => ({ ...s, 子shell: true })))
        : []
    out.push({ raw, 层, program, 提权, 动态: 有动态词(tokens), 内层: [...内层, ...子shell内层] })
  }
  return out
}

/**
 * 「整条命令都干净」才可自动放行（**allow 侧**，与「危险判定」方向相反）。
 *
 * 判据四条缺一不可：①无动态词 ②无提权包装 ③无内层命令 ④真程序在安全白名单里。
 * **为什么必须"每段都干净"**：反过来做（任一段安全就放）会立刻出事——`cat x > /etc/f` 的段是
 * `cat`，它在安全白名单里，而这条命令**在写**。这就是参考里 `isAnalysisSafeForPrefix` 要求
 * `!hasRedirects && !hasDynamicWords` 的原因。
 */
export function 可自动放行段(段: 命令段, 安全程序: ReadonlySet<string>): boolean {
  return (
    段.内层.length === 0 &&
    !段.动态 &&
    !段.提权 &&
    段.program !== undefined &&
    安全程序.has(段.program) &&
    // **参数级**排除（`G2-21`）：「程序只读」不等于「这一串 argv 只读」——
    // `rg --pre 'sh -c …'` 的取值是一条会被执行的命令，而它在分词器眼里只是**带引号的字面量**。
    // 包装链各层都要看（自定义规则可能放行包装程序）。
    段.层.every((argv) => 命中危险参数(段.program, argv) === undefined)
  )
}
