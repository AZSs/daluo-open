/**
 * grep/glob 工具（spec/grep-glob.md）：ripgrep 子进程搜索——grep 搜内容（结构化 match）、glob 按名找文件。
 * 显式忽略 node_modules/.git。rg 非系统默认依赖：**缺席时走内置纯 Node 遍历兜底**（spec「rg 缺席兜底」节），
 * 不再对客户甩「brew install ripgrep」。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, join, relative, resolve, isAbsolute } from 'node:path'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { sandboxLaunch } from './sandbox.ts'
import { GREP, GLOB } from './names.ts'
import { 解码文本, 文件字符集声明 } from '../../net/charset.ts'

const execFileAsync = promisify(execFile)

const SEARCH_TIMEOUT_MS = 15_000
/** grep 默认每文件结果上限（head_limit 参数可覆盖；0 = 无限）。 */
const GREP_DEFAULT_HEAD_LIMIT = 250
/** glob 结果上限（对齐上游 100）。 */
const GLOB_MAX_RESULTS = 100
/** 兜底 grep 的单文件上限：超过就跳过（rg 能流式啃大文件，兜底是整读，得防内存爆）。 */
const FALLBACK_GREP_MAX_FILE_BYTES = 8 * 1024 * 1024

/** rg 可用性探针（测试注入用——与 sandbox 的 setSandboxProbe 同款：有 rg 的机器也能确定性打兜底路径）。 */
let rgProbe: (() => boolean | Promise<boolean>) | undefined
export function setRgProbe(probe: (() => boolean | Promise<boolean>) | undefined): void {
  rgProbe = probe
}

/** rg 是否可用（PATH 探测；注入探针时以探针为准）。 */
async function hasRg(): Promise<boolean> {
  if (rgProbe !== undefined) return !!(await rgProbe())
  try {
    await execFileAsync('rg', ['--version'], { timeout: 2000 })
    return true
  } catch {
    return false
  }
}

export interface GrepMatch {
  path: string
  lineNumber: number
  line: string
  /** 命中**前**若干行（`U-05` 上下文；只在 `output_mode: 'content'` 且要了上下文时出现）。 */
  before?: string[]
  /** 命中**后**若干行。 */
  after?: string[]
}

/** grep 的三种输出模式（`U-05`，对齐 CC 的 `Grep.output_mode`）。 */
export const GREP_OUTPUT_MODES = ['content', 'files_with_matches', 'count'] as const
export type GrepOutputMode = (typeof GREP_OUTPUT_MODES)[number]

/** 每文件命中计数（`count` 模式的一条）。 */
export interface GrepCount {
  path: string
  count: number
}

/** policy 注入的搜索沙箱（ro 形状——与 bash 的注入同族，见 spec/sandbox.md 演进）。 */
export interface SearchSandbox {
  workspace?: string
  readOnly?: boolean
}

/**
 * rg 的**执行形态**（spec/sandbox.md 演进：四个直 spawn 缺口收口，grep/glob 是其中唯一模型驱动的）：
 * 注入了沙箱 ⇒ 包进 OS 围栏（**只读形状**：rg 只读，且只读形状在受限容器上仍可用）；没注入 /
 * 围栏起不来（sandboxLaunch 回落 none 时用回 inner 命令）⇒ rg 原样跑，**不装假**。
 */
export async function rgExecForm(
  argv: readonly string[],
  sandbox?: SearchSandbox,
): Promise<{ command: string; args: string[] }> {
  const ws = typeof sandbox?.workspace === 'string' && sandbox.workspace !== '' ? sandbox.workspace : undefined
  if (ws === undefined) return { command: 'rg', args: [...argv] }
  const launch = await sandboxLaunch(ws, { readOnly: true, inner: { command: 'rg', args: [...argv] } })
  return { command: launch.command, args: launch.args }
}

/**
 * 数一数「被默认排除挡掉」的命中数（只在空结果时调用，`U-14`）。
 * 走 rg 的 `--no-ignore-vcs` 不管用（我们加的是 `--glob` 负模式，不是 ignore 文件）——
 * 所以直接对 `node_modules` / `.git` 各跑一次**去掉默认排除**的 `--files`，数出来。
 * 失败一律当作 0（这只是提示，不是真相）。
 */
async function 数被默认排除的命中(pattern: string, path: string | undefined, sandbox?: SearchSandbox): Promise<number> {
  // **只在 pattern 自己点名了被排除目录时才数**（`U-14`）：`node_modules` 下的 glob 返回空是最常见的困惑，
  // 而「一个根本不存在的后缀返回空」不需要这段解释。
  // **只用一个 include glob**：rg 的多个 `--glob` 是**或**关系，把它和一个目录 glob 一起给会变成
  // 「那个目录里所有文件都算命中」（实测假阳性：不存在的后缀也报「还有 1 个匹配」）。
  const 相关 = 默认排除目录.filter((d) => pattern.includes(d))
  if (相关.length === 0) return 0
  // **`**/` 前缀是必须的**（与上面 `ignore` 同一条理由）：绝对搜索根下 `node_modules/**` 不匹配
  const 变体 = [...new Set([pattern, pattern.startsWith('**') ? pattern : `**/${pattern}`])]
  let 最多 = 0
  for (const g of 变体) {
    try {
      const stdout = await runRg(['--files', '--hidden', '--glob', g], path, sandbox, true)
      const n = stdout.split('\n').filter((l) => l.trim() !== '').length
      最多 = Math.max(最多, n)
    } catch {
      // 提示性质，失败不影响结果
    }
  }
  return 最多
}

/** 默认排除的两种目录（模型看不到它们被排除 ⇒ 空结果时必须说破，见 `U-14`）。 */
export const 默认排除目录 = ['node_modules', '.git'] as const

/**
 * 把 rg / 文件系统的失败归成**模型能据以行动**的几类（`U-14`）。
 * 判据来自 `stderr` 文本与 `errno` 码，而不是「反正是失败了」—— 消息不清楚时模型只会重试同一条。
 */
function 分类搜索失败(error: unknown, args: readonly string[], searchPath: string): string {
  const stderr = String((error as { stderr?: unknown }).stderr ?? '')
  const code = (error as { code?: unknown }).code
  const 模式 = args.find((a, i) => args[i - 1] === '--glob') ?? ''
  if (/unclosed character class|error parsing glob|invalid glob/u.test(stderr)) {
    const 详 = stderr.split('\n').find((l) => l.includes('glob')) ?? ''
    return `glob 模式写错了：\`${模式}\`${详 === '' ? '' : `（rg 说：${详.trim()}）`}。改成合法模式再试，例如 \`**/*.ts\` / \`src/**/*.{ts,tsx}\`。`
  }
  if (code === 'ENOENT' || /No such file or directory/u.test(stderr)) {
    return `搜索路径不存在（${searchPath}）。先用 bash 的 ls 确认目录，或换个 path。`
  }
  if (/Permission denied|os error 13/u.test(stderr)) {
    const 行 = stderr.split('\n').find((l) => l.includes('Permission denied')) ?? ''
    return `没有读取权限：${行.trim() || '部分路径不可读'}。换一个有权限的 path，或用 bash 看具体是谁挡的。`
  }
  if (code === 'ETIMEDOUT' || /timed? ?out/iu.test(stderr)) {
    return `搜索超时（${String(SEARCH_TIMEOUT_MS / 1000)}s）。缩小 path 或把 pattern 写窄一点再试。`
  }
  const 首行 = stderr.split('\n').find((l) => l.trim() !== '') ?? (error instanceof Error ? error.message : String(error))
  return `搜索失败：${首行.trim()}`
}

async function runRg(args: string[], path: string | undefined, sandbox?: SearchSandbox, 不排除默认 = false): Promise<string> {
  // 调用方已确认 rg 在场（hasRg 分流：不在场走兜底，根本到不了这里）
  // 围栏里 cwd=workspace（bwrap --chdir）：注入了沙箱时缺省搜索根就用它（进程 cwd 不一定等于工作区）
  const searchPath = path ?? sandbox?.workspace ?? process.cwd()
  // 显式忽略 node_modules/.git（递归匹配任意层级——绝对 path 下 !node_modules/** 不生效，须 !**/node_modules/**）
  const ignore = 不排除默认 ? [] : ['--glob', '!**/node_modules/**', '--glob', '!**/.git/**']
  try {
    const form = await rgExecForm([...args, ...ignore, searchPath], sandbox)
    const { stdout } = await execFileAsync(form.command, form.args, {
      timeout: SEARCH_TIMEOUT_MS,
      maxBuffer: 1024 * 1024 * 10,
    })
    return stdout
  } catch (error) {
    // rg 无命中 exit code 1（合法非错误）→ 返回空；其他错误（如 rg 崩溃/路径不存在）上抛
    const code = (error as { code?: number }).code
    if (code === 1) return ''
    /**
     * **错误要说人话，别把 argv 与 rg 的原始 stderr 端给模型**（`U-14`，2026-11-27 对抗审查）。
     * 第一版上抛 `execFile` 的原始 error ⇒ 模型看到的是一整条 `Command failed: rg --files …` 的 argv
     * （其中还夹着它**没写过的默认排除**），也看不出是「pattern 非法」「路径不存在」还是「没权限」。
     * 这与 `bash` 里 `exit code: ENOENT` 同一类：**消息让人误判，比报错本身更坏**。
     */
    throw new Error(分类搜索失败(error, args, searchPath))
  }
}

/* ─── rg 缺席兜底（spec/grep-glob.md「rg 缺席兜底」节）：纯 Node 遍历，同进程、不 spawn ─── */

/** 自栈递归遍历 root 下的常规文件（绝对路径）。任意层级 node_modules/.git 跳过；symlink 不跟（防逃逸）。 */
async function walkFiles(root: string, deadline: number): Promise<string[]> {
  const out: string[] = []
  const stack: string[] = [root]
  while (stack.length > 0) {
    if (Date.now() > deadline) throw new Error('搜索超时（内置遍历兜底）')
    const dir = stack.pop() as string
    let ents
    try {
      ents = await readdir(dir, { withFileTypes: true })
    } catch {
      continue // 无权限/已消失等：跳过这棵子树，别让一条坏目录掀翻整场搜索
    }
    for (const e of ents) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      const p = join(dir, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) out.push(p)
      // symlink（isSymbolicLink）两边都不沾：不跟进、不收录
    }
  }
  return out
}

function escapeRe(c: string): string {
  return c.replace(/[.+^${}()|\\]/g, '\\$&')
}

/**
 * rg 风格 glob → JS RegExp 的**片段**翻译（不含首尾锚）。
 * `**`/` = 零或多层目录；`**` 末尾 = 任意后缀；`*`/`?` 段内；`{a,b}` 多选一；`[...]` 直通。
 */
function globBody(pat: string): string {
  let out = ''
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i] as string
    if (c === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') {
          out += '(?:[^/]+/)*' // 「**/」零层也中（star-star-slash 模式能匹配根目录下的文件）
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
    } else if (c === '{') {
      const j = pat.indexOf('}', i)
      if (j === -1) out += '\\{'
      else {
        out += '(?:' + pat.slice(i + 1, j).split(',').map(escapeRe).join('|') + ')'
        i = j
      }
    } else if (c === '[') {
      const j = pat.indexOf(']', i)
      if (j === -1) out += '\\['
      else {
        out += pat.slice(i, j + 1) // 字符类直通（rg 语义子集，够覆盖 [0-9] 这类常用写法）
        i = j
      }
    } else {
      out += escapeRe(c)
    }
  }
  return out
}

const globReCache = new Map<string, { re: RegExp; basenameOnly: boolean }>()
/**
 * rg 语义子集：模式不含 `/` ⇒ 只匹配 basename；含 `/` ⇒ 匹配相对搜索根的完整路径（剥前导 `/` 锚）。
 */
export function matchGlob(relPosix: string, pattern: string): boolean {
  const key = pattern
  let compiled = globReCache.get(key)
  if (compiled === undefined) {
    const pat = pattern.startsWith('/') ? pattern.slice(1) : pattern
    const basenameOnly = !pat.includes('/')
    compiled = { re: new RegExp('^' + globBody(pat) + '$'), basenameOnly }
    globReCache.set(key, compiled)
  }
  return compiled.re.test(compiled.basenameOnly ? basename(relPosix) : relPosix)
}

/** 兜底 glob：遍历 + 模式过滤 + mtime 降序。输出形状与 rg 路径逐字一致（相对路径、POSIX 斜杠、最新在前）。 */
async function nodeGlob(root: string, pattern: string, excludes: string[]): Promise<string[]> {
  const deadline = Date.now() + SEARCH_TIMEOUT_MS
  const files = await walkFiles(root, deadline)
  const rel = files
    .map((f) => relative(root, f).replaceAll('\\', '/'))
    .filter((r) => matchGlob(r, pattern) && !excludes.some((ex) => matchGlob(r, ex.replace(/^!/, ''))))
  const withM = await Promise.all(
    rel.map(async (r) => {
      try {
        return { r, ms: (await stat(join(root, r))).mtimeMs }
      } catch {
        return { r, ms: -1 }
      }
    }),
  )
  withM.sort((a, b) => b.ms - a.ms)
  return withM.map((x) => x.r)
}

/** 兜底 grep：逐文件 utf8 整读按行匹配（JS RegExp 方言）。path 前缀照 rg 的「回显搜索根」惯例拼。 */
async function nodeGrep(
  searchPath: string,
  pattern: string,
  include: string | undefined,
  headLimit: number,
  /** 每文件上限（`G2-51`）：rg 那条路走 `--max-count`，兜底这条路在这里数。 */
  maxPerFile?: number,
  /**
   * 只给「rg 零结果后的补救补扫」用（P1-01 的 grep 那半，2026-10-21）：跳过**合法 UTF-8**文件。
   *
   * 理由：那些文件 rg 已经逐字节搜过且没命中，再读一遍纯属白读；真正可能被 rg 漏掉的是
   * 「有非 utf-8 声明」的（GBK 等，见本节顶部注释）。非法 UTF-8 又没声明的文件解码出来是乱码，
   * 命中概率极低，但也不排除（不错杀）。
   */
  onlyNonUtf8?: boolean,
  /** `U-05` 上下文行数（兜底这条路按行数组直接切，rg 那条路靠 rg 自己给）。 */
  context?: { before: number; after: number },
  /**
   * `U-05` 跨行匹配（兜底路径）。`rg -U --multiline-dotall` 在兜底这条路上**不存在**，
   * 第一版直接忽略 ⇒ 「开了 multiline 却 0 命中，且不给任何提示」（第二轮对抗审查 P1-2）。
   * 这里用 JS 的 `s`（dotAll）+ 在**整篇文本**上搜，再把偏移换算成行号。
   */
  多行?: boolean,
): Promise<{ matches: GrepMatch[]; truncated: boolean }> {
  let re: RegExp
  try {
    re = new RegExp(pattern, 多行 === true ? 's' : '')
  } catch (e) {
    throw new Error(`正则无法编译（内置兜底用 JS RegExp 方言）：${e instanceof Error ? e.message : String(e)}`)
  }
  const deadline = Date.now() + SEARCH_TIMEOUT_MS
  const root = resolve(searchPath)
  /**
   * **搜索根可能就是那个文件**（`U-05` 第二轮审查 P1-4 修）：`walkFiles` 只会往下走目录，
   * 于是 `grep path=<某个文件>` 在 rg 缺席的机器上**恒为 0 命中** —— 用户看到的是「文件里没这个词」。
   */
  /**
   * **搜索根不存在要 fail loud**（第三轮审查）：rg 那条路是 `error`（`ENOENT` 上抛），
   * 兜底这条路原本返回 `success` + 0 命中 —— 模型读成「仓库里没有这个词」，比报错更坏。
   */
  const 根Stat = await stat(root).catch(() => undefined)
  if ( 根Stat === undefined) throw new Error(`搜索路径不存在：${searchPath}`)
  const 根是文件 = 根Stat.isFile()
  /**
   * **搜索根就是那个文件**（第二轮审查 P1-3）：`walkFiles` 只往下走目录，根是文件时它会返回空集
   * ⇒ `grep path=<某个文件>` 在 rg 缺席的机器上**恒 0 命中**（用户读成「文件里没这个词」）。
   *
   * 这里统一成 `{绝对, 相对}` 对：绝对路径用来读，相对路径用来过 `include` 与生成输出路径。
   * 根是文件时相对名取 basename（否则是空串，`include: '*.txt'` 会把它整条过滤掉）。
   */
  const 候选: { 绝对: string; 相对: string }[] = 根是文件
    ? [{ 绝对: root, 相对: basename(root) }]
    : (await walkFiles(root, deadline)).map((f) => ({
        绝对: f,
        相对: relative(root, f).replaceAll('\\', '/'),
      }))
  /**
   * **显式给的单个文件不套 `include`**（第三轮审查 P1-2）：rg 的 `--glob` 只作用于**目录遍历**，
   * 对命令行上显式列出的文件无效。兜底这条路上原本会过滤 ⇒ 同一个入参 rg 给 3 条、兜底给 0 条。
   * 现在两条路统一为「显式文件不筛」：用户点名了那个文件，`include` 对它没有意义。
   */
  const 目标 = 根是文件 ? 候选 : 候选.filter((c) => include === undefined || matchGlob(c.相对, include))
  const matches: GrepMatch[] = []
  let truncated = false
  for (const r of 目标) {
    if (Date.now() > deadline) throw new Error('搜索超时（内置遍历兜底）')
    let text: string
    try {
      const st = await stat(r.绝对)
      if (st.size > FALLBACK_GREP_MAX_FILE_BYTES) continue
      /**
       * **按字节读、再按「文件里的声明」解码**（与 `read_file` 同一口径，见 `net/charset.ts`）。
       *
       * 此前这里是 `readFile(..., 'utf8')` —— 对 GBK / UTF-16 文件而言，「搜中文搜不到」比乱码更隐蔽：
       * 模型会以为「这个仓库里没有这个词」，然后基于空结果去推理。`rg` 那条路自带 BOM 处理、
       * 但对 GBK 同样无言（它只认 UTF-8 族），所以兜底这条路要先把口径做对。
       *
       * 二进制嗅探仍在**字节**上判（解成字符串之后已经看不出原始 NUL），带 BOM 的 UTF-16 例外：
       * 那种文件整篇是 0x00，而 BOM 是文件自己说的「我是文本」（同 `read_file` 的护栏 3）。
       */
      const 字节 = await readFile(r.绝对)
      const 解码 = 解码文本(字节, 文件字符集声明(r.相对, 字节))
      if (字节.indexOf(0) !== -1 && !解码.编码.startsWith('utf-16')) continue // 二进制：不是文本就跳过
      if (onlyNonUtf8 === true && 解码.编码 === 'utf-8') continue // 补扫模式：rg 已覆盖这一篇
      /**
       * **CRLF 不归一**（第三轮审查）：试过把 `\r\n` 归一成 `\n`，但那条改动**不可观测**
       * （`line` 与上下文本来就 `trim`，`\r` 早被吃掉）⇒ 是死代码，删掉。
       * 真正对齐 CRLF 语义的地方在 rg 那条路的 `--crlf`（让 `$` 也在 `\r\n` 之前命中，
       * 与 JS 把 `\r` 当行终止符的行为一致）。
       */
      text = 解码.text
    } catch {
      continue // 读不了的文件跳过（同 walker 的坏目录哲学）
    }
    /**
     * `split('\n')` 在「文件以换行结尾」时会多出一个**空串**（几乎每个源文件都这样）——
     * 那个空串不是一行（第三轮审查 P1：`context_after` 越过末行时会把它当上下文吐出来）。
     */
    const lines = text.split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    /** 本文件所有命中行（单行与多行分支都要用它排除「命中行不算上下文」）。 */
    const 命中行 = new Set<number>()
    for (let i = 0; i < lines.length; i++) if (re.test(lines[i] as string)) 命中行.add(i + 1)
    /**
     * 多行模式：在整篇文本上用 `s` 标志的同一份正则扫，命中偏移换算回行号。
     * 单行模式仍走「逐行 test」——那是对的行为基准（`multiline` 关着时不许跨行）。
     */
    if (多行 === true) {
      /**
       * **`m` 与 `s` 都要**（第二轮审查 P1-2）：`s` 让 `.` 跨行，`m` 让 `^`/`$` 认行首行尾——
       * 只给 `s` 时 `^beta` 在 rg 那边能命中、兜底这边恒 0。两个 flag 一起才与 `rg -U --multiline-dotall`
       * 的语义对齐（dotall 管 `.`，rg 的 `^`/`$` 本来就是逐行的）。
       */
      const 全局 = new RegExp(re.source, `${re.flags.includes('m') ? '' : 'm'}${re.flags.includes('g') ? re.flags : `${re.flags}g`}`)
      const 行起: number[] = [0]
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') 行起.push(i + 1)
      const 行号Of = (偏移: number): number => {
        let lo = 0
        let hi = 行起.length - 1
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2)
          if ((行起[mid] as number) <= 偏移) lo = mid
          else hi = mid - 1
        }
        return lo + 1
      }
      /**
       * **先把本文件的所有多行命中算出来**，再统一算窗口（第三轮审查 P1）：
       * 第一版边扫边切，于是「前一段匹配的后半行」（`B1`）没被排除，会混进第二段的 `before`。
       * rg 那条路给的是 `['Y']`（`B1` 属于前一段匹配，不是上下文）。
       */
      const 多行命中行 = new Set<number>()
      const 全部命中 = [...text.matchAll(全局)].map((m) => {
        const 偏移 = m.index ?? 0
        const 行 = 行号Of(偏移)
        const 段 = m[0] ?? ''
        const 换行数 = (段.match(/\n/gu) ?? []).length
        const 结束行 = 行 + (段.endsWith('\n') ? Math.max(0, 换行数 - 1) : 换行数)
        for (let k = 行; k <= 结束行; k++) 多行命中行.add(k)
        return { 段, 行, 结束行 }
      })
      for (const n of 命中行) 多行命中行.add(n)
      let 多行已收 = 0
      for (const m of 全部命中) {
        if (headLimit !== 0 && matches.length >= headLimit) {
          truncated = true
          break
        }
        if (maxPerFile !== undefined && 多行已收 >= maxPerFile) break // 与单行分支同一口径（`G2-51`）
        多行已收 += 1
        const { 段, 行, 结束行 } = m
        const 前 =
          context === undefined
            ? []
            : lines
                .slice(Math.max(0, 行 - 1 - context.before), 行 - 1)
                .map((l, i) => ({ l: l.trim(), n: Math.max(0, 行 - 1 - context.before) + i + 1 }))
                .filter((x) => !多行命中行.has(x.n))
                .map((x) => x.l)
        const 后 =
          context === undefined
            ? []
            : lines
                .slice(结束行, Math.min(lines.length, 结束行 + context.after))
                .map((l, i) => ({ l: l.trim(), n: 结束行 + i + 1 }))
                .filter((x) => !多行命中行.has(x.n))
                .map((x) => x.l)
        matches.push({
          path: 根是文件 ? searchPath.replaceAll('\\', '/') : join(searchPath, r.相对).replaceAll('\\', '/'),
          lineNumber: 行,
          // 整段匹配文本（跨行就是多行）——与 rg 的 `lines.text` 同形
          // 命中**起始那一行的内容**（不是匹配片段）：与 rg 路径的 `lines.text` 同名同义
          line: (lines[行 - 1] ?? 段.split('\n')[0] ?? 段).trim(),
          ...(context === undefined ? {} : { before: 前, after: 后 }),
        })
      }
      if (truncated) break
      continue
    }
    /**
     * 单行模式：先算出**本文件所有命中行**，再按「行号距离 + 跳过命中行」切上下文窗口
     * （第二轮审查 P1-1：第一版把命中行也当上下文塞进 before/after，与 rg 那条路不一致）。
     */
    let 本文件已收 = 0
    for (const 行号 of [...命中行].sort((a, b) => a - b)) {
      if (headLimit !== 0 && matches.length >= headLimit) {
        truncated = true
        break
      }
      if (maxPerFile !== undefined && 本文件已收 >= maxPerFile) break // 这个文件收够了（`G2-51`）
      本文件已收 += 1
      /**
       * **命中行只是「不算上下文」，不是「窗口到此为止」**（第三轮审查 P1，与 rg 对齐）：
       * 连续命中时，距离窗口内的非命中行仍应作为上下文给出（rg 那条路就是这么算的）；
       * 第一版遇命中行直接 `break` ⇒ 两条路给出不同答案。
       */
      const 前: string[] = []
      for (let k = 行号 - 1; k >= 1 && 行号 - k <= (context?.before ?? 0); k--) {
        if (命中行.has(k)) continue
        前.unshift((lines[k - 1] as string).trim())
      }
      const 后: string[] = []
      for (let k = 行号 + 1; k <= lines.length && k - 行号 <= (context?.after ?? 0); k++) {
        if (命中行.has(k)) continue
        后.push((lines[k - 1] as string).trim())
      }
      matches.push({
        // rg 路径的 path 是「搜索根前缀 + 相对」的回显形态，兜底对齐（POSIX 斜杠）
        path: 根是文件 ? searchPath.replaceAll('\\', '/') : join(searchPath, r.相对).replaceAll('\\', '/'),
        lineNumber: 行号,
        line: (lines[行号 - 1] as string).trim(),
        ...(context === undefined ? {} : { before: 前, after: 后 }),
      })
    }
    if (truncated) break
  }
  return { matches, truncated }
}

/** 一条聚合结果（`count` / `files_with_matches` 模式的中间形状）。 */
interface 聚合条目 {
  path: string
  count?: number
}

/**
 * **聚合模式取数**（`U-05` 第二轮审查 P0 的修法）：直接问 rg 要聚合结果，而不是「先收命中再自己数」。
 *
 * - `files_with_matches` → `rg -l`：一行一个路径，**去重由 rg 保证**；
 * - `count` → `rg -c`：`path:count` 一行一个文件；**单文件搜索时 rg 只打 `count`**（没有前缀），
 *   那种情况按「搜索根就是这个文件」补回路径。
 *
 * 两条都**不受 `head_limit` 影响**（head_limit 截的是条目数，在调用方做）——这正是修 P0 的地方：
 * 一个文件真有 300 处命中时，`count` 必须说 300，不能因为只收了 50 条就说 49。
 */
async function 聚合模式(input: {
  mode: 'count' | 'files_with_matches'
  参数: { pattern: string; path?: string | undefined; include?: string | undefined; respectGitIgnore: boolean; headLimit: number; multiline: boolean }
  沙箱: SearchSandbox | undefined
}): Promise<聚合条目[]> {
  const { 参数 } = input
  const includeArgs = 参数.include ? ['--glob', 参数.include] : []
  const 公共 = [
    ...(参数.respectGitIgnore ? [] : ['--no-ignore']),
    ...(参数.multiline ? ['-U', '--multiline-dotall'] : []),
    '--crlf',
    ...includeArgs,
    '-e', 参数.pattern,
  ]
  if (await hasRg()) {
    const flag = input.mode === 'files_with_matches' ? '-l' : '-c'
    const stdout = await runRg([flag, '--hidden', ...公共], 参数.path, input.沙箱)
    /**
     * **零结果 + 非 ASCII ⇒ 按文件声明的字符集补扫非 UTF-8 文件**（第三轮审查 P1-1）。
     * `content` 模式早就有这条（`P1-01`），但聚合模式分流出去后**漏了它** ⇒
     * 同一个 GBK 文件，`content` 能搜到、`count` 说 0。两条模式对同一个仓库给出矛盾的答案。
     */
    if (stdout.trim() === '' && /[^\x00-\x7f]/u.test(参数.pattern)) {
      const 搜索根0 = 参数.path ?? input.沙箱?.workspace ?? process.cwd()
      const r0 = await nodeGrep(搜索根0, 参数.pattern, 参数.include, 0, undefined, true, undefined, 参数.multiline)
      const 计 = new Map<string, number>()
      for (const m of r0.matches) 计.set(m.path, (计.get(m.path) ?? 0) + 1)
      if (计.size > 0) return [...计.entries()].map(([path, count]) => (input.mode === 'count' ? { path, count } : { path }))
    }
    const 行 = stdout.split('\n').map((l) => l.replace(/\r$/u, '')).filter((l) => l !== '')
    if (input.mode === 'files_with_matches') return 行.map((path) => ({ path: path.replaceAll('\\', '/') }))
    const 搜索根 = 参数.path ?? input.沙箱?.workspace ?? process.cwd()
    return 行.map((l) => {
      const 冒号 = l.lastIndexOf(':')
      if (冒号 <= 0) return { path: 搜索根.replaceAll('\\', '/'), count: Number(l) || 0 }
      return { path: l.slice(0, 冒号).replaceAll('\\', '/'), count: Number(l.slice(冒号 + 1)) || 0 }
    })
  }
  // rg 缺席：兜底先收全量命中（headLimit=0 = 不截断），再聚合
  const 搜索根 = 参数.path ?? input.沙箱?.workspace ?? process.cwd()
  const r = await nodeGrep(搜索根, 参数.pattern, 参数.include, 0, undefined, undefined, undefined, 参数.multiline)
  const 计数 = new Map<string, number>()
  for (const m of r.matches) 计数.set(m.path, (计数.get(m.path) ?? 0) + 1)
  return [...计数.entries()].map(([path, count]) => (input.mode === 'count' ? { path, count } : { path }))
}

/** 按文件 mtime 降序（最新在前）排路径。stat 失败的保底排后。 */
async function sortPathsByMtimeNewest(paths: readonly string[]): Promise<string[]> {
  const 唯一 = [...new Set(paths)]
  const 时间 = await Promise.all(
    唯一.map(async (p) => {
      try {
        return { p, ms: (await stat(p)).mtimeMs }
      } catch {
        return { p, ms: -1 }
      }
    }),
  )
  return [...时间].sort((a, b) => b.ms - a.ms).map((x) => x.p)
}

/** 按文件 mtime 降序（最新在前）稳定排序 matches——同文件保持行序。stat 失败文件保底排后。 */
async function sortByMtimeNewest(matches: GrepMatch[]): Promise<GrepMatch[]> {
  const unique = [...new Set(matches.map((m) => m.path))]
  const mtimes = await Promise.all(
    unique.map(async (p) => {
      try {
        return { p, ms: (await stat(p)).mtimeMs }
      } catch {
        return { p, ms: -1 }
      }
    }),
  )
  const byPath = new Map(mtimes.map((m) => [m.p, m.ms] as const))
  const order = new Map(matches.map((m, i) => [m, i] as const))
  return [...matches].sort((a, b) => {
    const dm = (byPath.get(b.path) ?? -1) - (byPath.get(a.path) ?? -1)
    return dm !== 0 ? dm : (order.get(a) ?? 0) - (order.get(b) ?? 0)
  })
}

export const grepTool: Tool = {
  name: GREP,
  present: (input) => ({ title: `搜内容：${String(input.pattern ?? '')}`, kind: 'search' }),
  readOnly: true,
  // **路径门**（2026-09-20 翻面发现的深层缺口）：此前 grep 不 pathScoped ⇒ 走「非路径工具放行」，
  // 模型可对**任意绝对路径**搜索（读面外泄）。现在与 read_file 同门：搜索根必须在允许根内。
  pathScoped: true,
  // 结果预算声明：matches 列表易大，生效限额取 min(20k, 全局)（上游 Grep 20k 小预算，超限落盘+stub）
  maxResultSizeChars: 20_000,
  description:
    '搜索文件内容（regex）。忽略 node_modules/.git。**output_mode 三种**：content（默认，给命中行，可要上下文 `context`/`context_before`/`context_after` 与跨行 `multiline`）/ files_with_matches（只给文件路径，内容刷屏时用）/ count（每个文件几处，判影响面时用）。head_limit=结果上限（默认 250，0=无限）；结果按文件最近修改时间排序（最新在前）。底层 ripgrep，rg 缺席时自动走内置遍历兜底。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '搜索正则（ripgrep regex 语法）' },
      path: { type: 'string', description: '搜索目录/文件（默认当前工作目录）' },
      include: { type: 'string', description: '仅搜匹配此 glob 的文件（如 *.ts），等价 rg -g' },
      head_limit: {
        type: 'number',
        description: `结果条数上限（默认 ${GREP_DEFAULT_HEAD_LIMIT}；0 = 不截断）。超限截断并提示，可收窄 pattern 缩小范围。`,
        minimum: 0,
      },
      /**
       * 边界参数（`G2-51`，spec/grep-glob.md 演进节）：上游还有两个「搜之前先把范围说清楚」的旋钮，
       * 此前本仓把它们**写死在实现里**（阈值硬编码）⇒ 模型想「连被 gitignore 的一起搜」或
       * 「每个文件只给我一条」都做不到。
       */
      respect_git_ignore: {
        type: 'boolean',
        description: '是否尊重 .gitignore（默认 true）。设为 false ⇒ 连被忽略的文件/目录一起搜（查构建产物、vendor 目录时用）。',
      },
      max_matches_per_file: {
        type: 'number',
        description: '每个文件最多返回几条匹配（默认不限）。同一个文件刷屏时用它收窄。',
        minimum: 1,
      },
      /**
       * 输出模式与上下文（`U-05`，2026-11-26 对标 CC 的 `Grep`）。
       *
       * 缺口：此前只会给命中行。而「哪些文件有」「每个文件几处」「前后几行长什么样」是日常里
       * 更常问的三个问题——尤其最后一个，模型此前只能 `read_file` 再按行号猜（多一次往返、还可能猜偏）。
       */
      output_mode: {
        type: 'string',
        enum: [...GREP_OUTPUT_MODES],
        description:
          '输出形态：content（默认，命中行 + 可选上下文）/ files_with_matches（只给文件路径，去重）/ count（每个文件命中数）。',
      },
      context: {
        type: 'number',
        description: '命中前后各给几行（等价 context_before=context_after=N）。只在 output_mode=content 时生效。',
        minimum: 0,
      },
      context_before: { type: 'number', description: '命中**前**给几行（rg -B）。只在 content 时生效。', minimum: 0 },
      context_after: { type: 'number', description: '命中**后**给几行（rg -A）。只在 content 时生效。', minimum: 0 },
      offset: {
        type: 'number',
        description: '跳过前 N 条结果（分页用；content 跳过 N 条命中，count/files_with_matches 跳过 N 个文件）。',
        minimum: 0,
      },
      multiline: {
        type: 'boolean',
        description: '跨行匹配：模式里的 \\n 能跨行命中（rg -U --multiline-dotall）。只在 content 时生效。',
      },
    },
    required: ['pattern'],
  },
  async run(input) {
    const pattern = input.pattern as string
    const path = typeof input.path === 'string' ? input.path : undefined
    const include = typeof input.include === 'string' ? input.include : undefined
    const sandbox = (input as { sandbox?: SearchSandbox }).sandbox
    // head_limit 参数（模型可控，0 = 无限；缺省 250）——对齐上游 Grep head_limit
    const headLimit =
      typeof input.head_limit === 'number' && input.head_limit >= 0 ? Math.floor(input.head_limit) : GREP_DEFAULT_HEAD_LIMIT
    // `G2-51`：两个边界参数。`respect_git_ignore` 缺省 true（= rg 的默认行为，**零回归**）：
    // 只有显式 false 才加 `--no-ignore`（那时连 .gitignore 里的也搜）。`max_matches_per_file` 直接映射 rg 的 `--max-count`。
    /**
     * **输出模式与上下文**（`U-05`）。非法值 **fail loud**（不静默退回 content：模型会以为它拿到了
     * 想要的那一种，然后按错的形状读结果）。
     */
    const 原始模式 = input.output_mode
    let 输出模式: GrepOutputMode = 'content'
    if (原始模式 !== undefined) {
      if (typeof 原始模式 !== 'string' || !(GREP_OUTPUT_MODES as readonly string[]).includes(原始模式)) {
        return {
          kind: 'error',
          message: `output_mode 只接受 ${GREP_OUTPUT_MODES.join(' / ')}，收到 ${JSON.stringify(原始模式)}`,
        }
      }
      输出模式 = 原始模式 as GrepOutputMode
    }
    /** 上下文：`context` 是「前后同宽」的别名，单独的 before/after 覆盖它（更具体的赢）。 */
    const 数 = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined
    const 同宽 = 数(input.context)
    const 上下文 =
      同宽 === undefined && 数(input.context_before) === undefined && 数(input.context_after) === undefined
        ? undefined
        : { before: 数(input.context_before) ?? 同宽 ?? 0, after: 数(input.context_after) ?? 同宽 ?? 0 }
    const 多行 = input.multiline === true
    const 跳过 = 数(input.offset) ?? 0
    /**
     * 收集上限要把 `offset` 算进去（`U-05` AC-18）：收集时先按 `head_limit` 截、之后再 `slice(offset)`
     * 的话，「第一页 2 条 + offset 2」拿到的永远是空 —— 那正是翻页最常踩的错。
     */
    const 收集上限 = headLimit === 0 ? 0 : headLimit + 跳过
    /**
     * **「只在 content 下生效」的参数被用在别的模式上 ⇒ 说一句**（不静默忽略）。
     * 模型给了 `count` + `context` 多半是想要「带上下文的计数」——那不存在；它该知道这层。
     */
    const 模式旁注: string[] = []
    if (输出模式 !== 'content' && 上下文 !== undefined) 模式旁注.push('`context`/`context_before`/`context_after` 只在 output_mode=content 时生效，本次忽略')
    // `multiline` **不再**列进旁注：`-U --multiline-dotall` 在 `-l` / `-c` 下同样有效（第二轮审查 P1-2 实测）
    const respectGitIgnore = input.respect_git_ignore !== false
    const maxPerFile =
      typeof input.max_matches_per_file === 'number' && input.max_matches_per_file >= 1
        ? Math.floor(input.max_matches_per_file)
        : undefined
    try {
      /**
       * **聚合模式（count / files_with_matches）先分流**（`U-05` 第二轮对抗审查的 P0）。
       *
       * 此前这两种模式是「先按 content 收命中（受 head_limit 截断）再聚合」⇒ 报出来的数字是
       * **截断后的**：一个文件真有 300 处命中，`count` 会写 49，用户拿它评影响面就会被骗。
       * 现在改走 rg 自己的聚合输出（`-l` / `-c`）：数字**完整**，`head_limit` 只截「条目数」
       * （多少个文件），语义与 CC 一致。
       */
      const 聚合: GrepOutputMode | undefined = 输出模式 === 'content' ? undefined : 输出模式
      if (聚合 !== undefined) {
        const 条目 = await 聚合模式({
          mode: 聚合,
          参数: { pattern, path, include, respectGitIgnore, headLimit, multiline: 多行 },
          沙箱: sandbox,
        })
        const 按新到旧 = await sortPathsByMtimeNewest(条目.map((e) => e.path))
        const 序 = new Map(按新到旧.map((p2, i) => [p2, i] as const))
        const 排序后 = [...条目].sort((a, b) => (序.get(a.path) ?? 0) - (序.get(b.path) ?? 0))
        const 总 = 排序后.length
        const 跳后 = 跳过 > 0 ? 排序后.slice(跳过) : 排序后
        const 截 = headLimit !== 0 && 跳后.length > headLimit ? 跳后.slice(0, headLimit) : 跳后
        /**
         * **截断要按「跳过之后还剩多少」判**（第三轮审查 P1）：第一版写 `截.length < 总`，
         * 于是「第二页（offset=1、没设 head_limit）」被报成「结果已截断」—— 模型据此去收窄 pattern，
         * 反而漏文件。分页不是截断。
         */
        const 真截断 = 截.length < 跳后.length
        const notices0 = [
          ...模式旁注,
          ...(maxPerFile !== undefined ? ['`max_matches_per_file` 只在 content 模式生效（它靠 rg --max-count 实现，会把计数截小）'] : []),
          ...(真截断 ? [`结果已截断（head_limit=${headLimit}）：只列出 ${String(截.length)} / ${String(跳后.length)} 个文件；**计数与总数是全量的**。`] : []),
        ]
        const 输出0 =
          聚合 === 'files_with_matches'
            ? { files: 截.map((e) => e.path), total: 总, truncated: 真截断, ...(notices0.length > 0 ? { notice: notices0.join(' ') } : {}) }
            : {
                counts: 截.map((e) => ({ path: e.path, count: e.count ?? 0 })),
                total: 排序后.reduce((n, e) => n + (e.count ?? 0), 0),
                files: 总,
                truncated: 真截断,
                ...(notices0.length > 0 ? { notice: notices0.join(' ') } : {}),
              }
        return {
          kind: 'success',
          output: 输出0,
          data: {
            pattern: String(pattern ?? ''),
            mode: 聚合,
            hits: 聚合 === 'count' ? 排序后.reduce((n, e) => n + (e.count ?? 0), 0) : 总,
            files: 总,
            ...(真截断 ? { truncated: true } : {}),
          },
        }
      }
      let matches: GrepMatch[]
      let truncated = false
      /** 补扫说明（只在「rg 零结果 → 兜底补扫有命中」时非空，见下面的 P1-01 注释）。 */
      let 补扫说明: string | undefined
      if (await hasRg()) {
        // --json -n --hidden：NDJSON 结构化输出 + 隐藏文件；include → 额外 -g（仅搜匹配 glob 的文件）
        const includeArgs = include ? ['--glob', include] : []
        const stdout = await runRg(
          [
            '--json', '-n', '--hidden',
            ...(respectGitIgnore ? [] : ['--no-ignore']),
            ...(maxPerFile !== undefined ? ['--max-count', String(maxPerFile)] : []),
            // 上下文（`U-05`）：rg 的 `-B` / `-A`。同宽时两个都传（不合成 `-C`，免得与显式的 before/after 混淆）
            ...(上下文 !== undefined && 上下文.before > 0 ? ['-B', String(上下文.before)] : []),
            ...(上下文 !== undefined && 上下文.after > 0 ? ['-A', String(上下文.after)] : []),
            // 跨行（`U-05`）：`-U` 允许多行模式，`--multiline-dotall` 让 `.` 也跨行（与 CC 同口径）
            ...(多行 ? ['-U', '--multiline-dotall'] : []),
            /**
             * **`--crlf`**（第三轮审查收尾）：兜底那条路把 `\r\n` 归一成 `\n` 再匹配，
             * 于是 `beta$` 在 CRLF 文件上兜底能命中；而 rg 默认把 `\r` 当行内容 ⇒ 不命中。
             * 开 `--crlf` 让 rg 也「`$` 匹配 `\r\n` 之前」，两条路同一语义（LF 文件不受影响）。
             */
            '--crlf',
            ...includeArgs,
            // **模式必须走 `-e`**（`U-05` 修：此前 pattern 直接进 argv，`--files` / `--pre=…` 这种
            // 以 `-` 开头的模式会被 rg 当**选项** ⇒ 静默 0 或直接报错。`-e` 之后下一个 argv 一定被当模式）
            '-e', pattern,
          ],
          path,
          sandbox,
        )
        matches = []
        /**
         * **上下文事件的归位**（`U-05`）：rg `--json` 把上下文行作为 `type: 'context'` 事件按**文件内行序**
         * 混在 `match` 事件里。所以要留一个「本文件最近一条命中」的指针：
         * 上下文事件在它**之前**出现 ⇒ 归 `before`；**之后**出现 ⇒ 归 `after`。
         * 换文件（`type: 'begin'`）就把指针清掉，免得把上一个文件的尾巴挂到下一个文件的头上。
         */
        /**
         * **按行号归位**（`U-05` 修）：第一版用「最近一条命中」的指针猜归属，于是**相邻命中**会丢前文——
         * rg 对同一段上下文只发一次 `context` 事件（`hit A` 与 `hit B` 之间的 `mid` 只出现一次），
         * 指针把它挂给了 A，B 的 `before` 就成了空。
         * 现在先把每个文件的 `match`/`context` 事件按行号攒起来，最后统一算窗口。
         */
        const 事件表 = new Map<string, { 行号: number; 文本: string; 命中: boolean; 块?: string }[]>()
        for (const line of stdout.split('\n')) {
          if (!line.trim()) continue
          try {
            const obj = JSON.parse(line) as {
              type?: string
              data?: {
                path?: { text?: string }
                line_number?: number
                lines?: { text?: string }
                submatches?: { match?: { text?: string } }[]
              }
            }
            const 路径 = obj.data?.path?.text?.replaceAll('\\', '/')
            if (obj.type === 'begin' || obj.type === 'end') continue
            if (obj.type !== 'match' && obj.type !== 'context') continue
            if (路径 === undefined || obj.data === undefined) continue
            if (obj.type === 'context' && 上下文 === undefined) continue // 没要上下文就不收
            const 起始行 = obj.data.line_number ?? 0
            const 整段 = obj.data.lines?.text ?? ''
            const 已有 = 事件表.get(路径) ?? []
            if (obj.type === 'context') {
              已有.push({ 行号: 起始行, 文本: 整段.trim(), 命中: false })
              事件表.set(路径, 已有)
              continue
            }
            /**
             * **一条 rg match 事件里可能有多个 submatches**（第三轮审查）：`multiline` 下相邻的两段命中
             * 会被 rg 合并成一个事件（`submatches: 2`），而 `count` 模式（`rg -c`）报 2 ⇒ 同一个查询
             * content 报 1、count 报 2，自相矛盾。
             * 这里按 submatches 展开成多条，行号用「在整段文本里数换行」算（不碰字节偏移，避免 CJK 错位）。
             */
            const 子 = obj.data.submatches ?? []
            let 游标 = 0
            for (const sm of 子) {
              const 文 = sm.match?.text ?? ''
              const 在 = 文 === '' ? 游标 : 整段.indexOf(文, 游标)
              const 起 = 在 < 0 ? 游标 : 在
              const 行号 = 起始行 + (整段.slice(0, 起).match(/\n/gu) ?? []).length
              /**
               * `line` 的契约是**命中起始那一行的内容**（不是整段匹配块、也不是 submatch 片段）——
               * 抹平两条路：`rg` 给 `lines.text`（整块），兜底给整行，跨行时都取首行。
               */
              const 行文本 = 整段.split('\n')[行号 - 起始行] ?? 整段
              已有.push({ 行号, 文本: 行文本.trim(), 命中: true, 块: 文 === '' ? 整段 : 文 })
              if (在 >= 0) 游标 = 在 + 文.length
            }
            if (子.length === 0) 已有.push({ 行号: 起始行, 文本: (整段.split('\n')[0] ?? 整段).trim(), 命中: true, 块: 整段 })
            事件表.set(路径, 已有)
          } catch {
            // 忽略坏行
          }
        }
        /**
         * 从事件表算最终 matches：**每个文件内按行号取窗口**（不跨文件、不越界），
         * 并按出现序保留「最新在前」排序所需的原始顺序。
         */
        matches = []
        for (const [路径, 事件s] of 事件表) {
          for (let i = 0; i < 事件s.length; i++) {
            const 本 = 事件s[i]
            if (本 === undefined || !本.命中) continue
            if (收集上限 !== 0 && matches.length >= 收集上限) {
              truncated = true
              break
            }
            /**
             * **窗口按行号距离算**（第二轮审查 P1-1）：只按「出现在前/在后」取会把**不相邻**的
             * 上下文行也塞进来（三条相邻命中全都拿到 2 行前的那条 `before`）。
             * rg 已经把 `-B/-A` 截到窗口内了，这里再按距离确认一次——两条路（rg / 兜底）语义才一致。
             */
            /**
             * **`after` 的距离要按「匹配的结束行」算**（第三轮审查 P1）：跨行匹配（`multiline`）时
             * 用起始行会把紧跟在**结束行**之后的那一行判成「太远」而不给（rg 路径 `after: []`、
             * 兜底 `after: ['gamma']` 就是这么分叉的）。规则与兜底一致：吃掉行尾换行时少算一行。
             */
            const 本段 = 本.块 ?? 本.文本
            const 本换行 = (本段.match(/\n/gu) ?? []).length
            const 本结束行 = 本.行号 + (本段.endsWith('\n') ? Math.max(0, 本换行 - 1) : 本换行)
            const 前 =
              上下文 === undefined
                ? []
                : 事件s
                    .slice(0, i)
                    .filter((x) => !x.命中 && 本.行号 - x.行号 <= 上下文.before)
                    .map((x) => x.文本)
            const 后 =
              上下文 === undefined
                ? []
                : 事件s
                    .slice(i + 1)
                    .filter((x) => !x.命中 && x.行号 - 本结束行 <= 上下文.after && x.行号 > 本结束行)
                    .map((x) => x.文本)
            matches.push({
              path: 路径, // 同 glob：agent 面路径统一正斜杠
              lineNumber: 本.行号,
              line: 本.文本,
              ...(上下文 === undefined
                ? {}
                : {
                    before: 上下文.before > 0 ? 前.slice(-上下文.before) : [],
                    after: 上下文.after > 0 ? 后.slice(0, 上下文.after) : [],
                  }),
            })
          }
          if (truncated) break
        }
        /**
         * **rg 零结果 + 模式含非 ASCII ⇒ 用内置兜底补扫非 UTF-8 文件**（P1-01 的 grep 那半）。
         *
         * 缺口（2026-10-21 实测）：`rg` 只认 UTF-8 族，对 GBK 文件**静默返回 0 条** ——
         * `rg '中文'` 在 GBK HTML 上 `exit=1`，加 `--encoding gbk` 才命中。模型于是把「搜不到」
         * 读成「仓库里没有这个词」，再基于空结果往下推理（比乱码更隐蔽）。兜底路径按文件里的声明解码
         * （见 `nodeGrep`），能搜到，所以这里补一遍。
         *
         * 三个收窄口径，都是为了不把常用路径拖慢：
         * ① 只在**零结果**时补（有命中说明 rg 搜得到，没必要）；
         * ② 只在**模式含非 ASCII**时补：GBK 兼容 ASCII，纯 ASCII 模式在 GBK 文件里照样命中，
         *    而「零结果的纯 ASCII 搜索」是探索期最高频的调用，每次补扫都会多几百毫秒；
         * ③ 只扫**非合法 UTF-8** 的文件（`onlyNonUtf8`）——UTF-8 文件 rg 已逐字节搜过。
         * 边界：兜底不读 `.gitignore`，所以命中里可能含 rg 本会忽略的文件——命中时在 notice 里说明。
         */
        if (matches.length === 0 && /[^\x00-\x7f]/.test(pattern)) {
          const r = await nodeGrep(path ?? sandbox?.workspace ?? process.cwd(), pattern, include, 收集上限, maxPerFile, true, 上下文, 多行)
          if (r.matches.length > 0) {
            matches = r.matches
            truncated = r.truncated
            补扫说明 = `rg 未命中；已按文件内声明的字符集补扫非 UTF-8 文件（GBK 等），命中 ${r.matches.length} 条。补扫不读 .gitignore。`
          }
        }
      } else {
        // rg 缺席 → 内置遍历兜底（spec「rg 缺席兜底」）：搜索根口径与 runRg 同（path ?? 沙箱工作区 ?? cwd）
        const searchPath = path ?? sandbox?.workspace ?? process.cwd()
        const r = await nodeGrep(searchPath, pattern, include, 收集上限, maxPerFile, undefined, 上下文, 多行)
        matches = r.matches
        truncated = r.truncated
      }
      const 排序all = await sortByMtimeNewest(matches)
      const sorted = 跳过 > 0 ? 排序all.slice(跳过) : 排序all
      // 三条说明可能同时成立（模式旁注 + 补扫命中 + 撞 head_limit）⇒ 拼起来，别互相覆盖
      const notices = [
        ...模式旁注,
        ...(truncated ? [`结果已截断（head_limit=${headLimit}）。收窄 pattern 或换更精确 path 缩小范围。`] : []),
        ...(补扫说明 !== undefined ? [补扫说明] : []),
      ]
      // 走到这里的只有 `content`（另两种模式在上面提前返回）⇒ 形状与改动前**逐字一致**（零回归）
      const output = {
        matches: sorted,
        total: sorted.length,
        truncated,
        ...(notices.length > 0 ? { notice: notices.join(' ') } : {}),
      }
      /**
       * 结构化载荷（`X-01`，spec/tool-result-data.md）：工具卡该显示「命中 12 处 / 5 个文件」，
       * 而不是把第一行命中内容铺上去。
       */
      return {
        kind: 'success',
        output,
        data: {
          pattern: String(pattern ?? ''),
          mode: 输出模式,
          hits: sorted.length,
          files: new Set(sorted.map((m) => String((m as { path?: unknown }).path ?? ''))).size,
          ...(truncated ? { truncated: true } : {}),
        },
      }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}

export const globTool: Tool = {
  name: GLOB,
  present: (input) => ({ title: `找文件：${String(input.pattern ?? '')}`, kind: 'search' }),
  readOnly: true,
  pathScoped: true, // 同 grep：搜索根必须过决策层路径门（2026-09-20，见 grepTool 那条注释）
  description:
    '按文件名 glob 模式找文件，返回文件路径列表。忽略 node_modules/.git。按文件最近修改时间排序（最新在前）；结果超 100 会截断提示。可用 exclude 排除模式（如 **/*.md，可多项）。底层 ripgrep，rg 缺席时自动走内置遍历兜底。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 模式，如 **/*.ts' },
      path: { type: 'string', description: '搜索根（默认当前工作目录）' },
      exclude: {
        type: 'array',
        items: { type: 'string' },
        description: '排除的 glob 模式（可多项），等价 rg --glob !pattern，如 ["**/*.md"]',
      },
    },
    required: ['pattern'],
  },
  async run(input) {
    const pattern = input.pattern as string
    const rawPath = typeof input.path === 'string' ? input.path : undefined
    /**
     * **基准必须是「会话工作目录」而不是 `process.cwd()`**（`U-30`，跨工具契约对抗抓到的 P0）。
     *
     * 两处必现的断链，根因同一个 —— 工具 A 的输出基准与工具 B 的输入基准不一致：
     * ① `glob({path:"<绝对外部目录>"})` 返回的是**相对 searchPath** 的路径（`sub/x.ts`），
     *    而 `read_file`/`edit` 按 `cwd` 解析 ⇒ `ENOENT`（实测）；
     * ② 不给 `path` 时本工具忽略 policy 注入的 `cwd`，直接用 `process.cwd()` ——
     *    会话在别处时它会列出**工作目录之外**的文件，而 `read_file` 同参只看会话工作目录。
     *
     * 现在统一：`基点` = 注入的会话工作目录（没有就 `process.cwd()`）；
     * `path` 相对它解析，**输出也相对它**（落在它外面就返回绝对路径，至少不会指错文件）。
     */
    const 基点 = typeof (input as { cwd?: unknown }).cwd === 'string' && (input as { cwd?: string }).cwd !== ''
      ? resolve((input as { cwd: string }).cwd)
      : process.cwd()
    const searchPath = rawPath ? resolve(基点, rawPath) : 基点
    /**
     * **输出基准只有一个**（`U-30`）：一律相对**会话工作目录**；落在它外面就返回绝对路径。
     * 见上面 `基点` 那段注释里的两条断链。
     */
    const 输出路径 = (abs: string): string => {
      const r = relative(基点, abs).replaceAll('\\', '/')
      return r === '' || r.startsWith('..') ? abs.replaceAll('\\', '/') : r
    }
    const sandbox = (input as { sandbox?: SearchSandbox }).sandbox
    // exclude 归一成数组：模型常直接写 rg 风格的多项 --glob（真实日志里它为此绕去 bash 手搓 rg）
    const rawExclude = input.exclude
    const excludes = (Array.isArray(rawExclude) ? rawExclude : [rawExclude])
      .filter((e): e is string => typeof e === 'string' && e.trim() !== '')
      .map((e) => (e.startsWith('!') ? e : `!${e}`))
    try {
      let all: string[]
      if (await hasRg()) {
        // --files --sort=modified --hidden：rg 原生 mtime 升序 → 反转得最新在前（取向记录见 spec/grep-glob.md）
        const stdout = await runRg(
          ['--files', '--sort=modified', '--hidden', '--glob', pattern, ...excludes.flatMap((e) => ['--glob', e])],
          /**
           * **必须传解析后的绝对 `searchPath`，不能传原始 `path`**（`U-30`）：`path: '.'` 原样交给 rg
           * 时它按 **`process.cwd()`** 解释 —— 会话工作目录与进程 cwd 不同时，它会去搜**错的目录**
           * （实测：`cwd=<临时目录>` + `path='.'` 列出的却是本仓根的文件）。
           */
          searchPath,
          sandbox,
        )
        // 统一转相对基点（rg 输出可能是 ./ 相对或绝对——agent 据此 read_file/edit）
        all = stdout.split('\n')
          .filter((l) => l.trim())
          .map((l) => {
            /**
             * rg 的输出形态取决于它拿到的根是相对还是绝对：给相对根时它给**cwd 相对**、给绝对根时给
             * **根相对**。所以这里不能盲信一种 —— 先按「相对 searchPath」解，再按「相对 基点」兜底，
             * 只认**真存在**的那个（都不存在就按前者，让后面的报错说出真相）。
             */
            const 候选 = isAbsolute(l) ? [l] : [resolve(searchPath, l), resolve(基点, l)]
            const abs = 候选.find((c) => existsSync(c)) ?? 候选[0]!
            return 输出路径(abs)
          })
          .reverse() // mtime 升序 → 最新在前
      } else {
        // rg 缺席 → 内置遍历兜底（已按 mtime 降序排好，相对路径 POSIX 形态与 rg 路径一致）。
        // 搜索根口径与 runRg 同：rawPath ?? 沙箱工作区 ?? cwd（后者也是上面 searchPath 的含义，但沙箱优先要说破）
        const root = rawPath ? searchPath : (sandbox?.workspace ?? searchPath)
        /**
         * **兜底也要把「路径不存在」报成 error**（`U-23`，2026-11-27 批测）：rg 那条路会回
         * 「搜索路径不存在（…）」，而兜底直接 `success []` —— **两条实现路径口径分叉**，
         * 模型在没装 rg 的机器上会把「路径写错了」读成「那里没有文件」。
         */
        try {
          if (!(await stat(root)).isDirectory()) {
            return { kind: 'error', message: `搜索路径不是目录（${root}）——给它一个目录，或换个 path。` }
          }
        } catch {
          return { kind: 'error', message: `搜索路径不存在（${root}）。先用 bash 的 ls 确认目录，或换个 path。` }
        }
        all = (await nodeGlob(root, pattern, excludes)).map((r) => 输出路径(resolve(root, r)))
      }
      /**
       * **默认排除把结果清空了要说破**（`U-14`）：`node_modules` / `.git` 是**工具自己**加的排除，
       * 模型从没写过它们。不声明的话「`node_modules/**` 返回空」会被读成「那里没有文件」——
       * 而事实上文件都在，只是被静默滤掉了。
       *
       * 判法只在**空结果**时做一次额外统计（不改变正常路径的开销）：若被默认排除的目录里
       * 确实有匹配项，就明说「被默认排除挡了多少」并给出口。
       */
      let 默认排除提示: string | undefined
      if (all.length === 0) {
        /**
         * **兜底也要算**（`U-23`）：原来这个统计走 `runRg`，没装 rg 时整段跳过 ⇒
         * 「`node_modules/**` 返回空」在兜底机器上**没有任何解释**。改成两条路各用各的枚举：
         * 有 rg 走 `runRg(不排除默认)`，没 rg 走 `nodeGlob` 且不给排除。
         */
        /**
         * **兜底路径下这两个目录是查不到的，必须说破**（`U-23`）：`walkFiles` 硬跳过
         * `node_modules` / `.git`（`:198`），所以没有 rg 时既列不出它们、也数不出被挡了多少。
         * 硬要遍历代价太大（node_modules 动辄几十万文件）⇒ **如实说清能力边界**，
         * 别让「查不到」被读成「没有」。rg 路径照旧数出「还有 N 个匹配」。
         */
        const 点名了排除目录 = 默认排除目录.some((d) => pattern.includes(d))
        const 被挡 = (await hasRg()) ? await 数被默认排除的命中(pattern, rawPath, sandbox) : 0
        if (!(await hasRg()) && 点名了排除目录) {
          默认排除提示 = `本机**没有 ripgrep**，走的是内置遍历 —— 它**不进入** ${默认排除目录.join(' / ')}，`
            + `所以这两个目录下的内容在兜底路径下**查不到**（不是没有）。要查它们：装 rg，或用 bash 的 \`find\` / \`ls\`。`
        }
        if (被挡 > 0 && 默认排除提示 === undefined) {
          默认排除提示 = `结果为空，但 ${默认排除目录.join(' / ')} 里还有 ${String(被挡)} 个匹配 —— `
            + '它们被**工具的默认排除**滤掉了（不是不存在）。真要找它们：用 bash 的 `rg --no-ignore` 或 `find`'
        }
      }
      const truncated = all.length > GLOB_MAX_RESULTS
      const files = truncated ? all.slice(0, GLOB_MAX_RESULTS) : all
      const output = {
        files,
        truncated,
        ...(truncated
          ? { notice: `结果已截断（前 ${GLOB_MAX_RESULTS}）。用更精确的 pattern/path 缩小范围。` }
          : {}),
        ...(默认排除提示 === undefined ? {} : { notice: 默认排除提示 }),
      }
      return { kind: 'success', output }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
