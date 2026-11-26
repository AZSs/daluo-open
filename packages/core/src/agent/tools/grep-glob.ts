/**
 * grep/glob 工具（spec/grep-glob.md）：ripgrep 子进程搜索——grep 搜内容（结构化 match）、glob 按名找文件。
 * 显式忽略 node_modules/.git。rg 非系统默认依赖：**缺席时走内置纯 Node 遍历兜底**（spec「rg 缺席兜底」节），
 * 不再对客户甩「brew install ripgrep」。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, join, relative, resolve, isAbsolute } from 'node:path'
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

async function runRg(args: string[], path: string | undefined, sandbox?: SearchSandbox): Promise<string> {
  // 调用方已确认 rg 在场（hasRg 分流：不在场走兜底，根本到不了这里）
  // 围栏里 cwd=workspace（bwrap --chdir）：注入了沙箱时缺省搜索根就用它（进程 cwd 不一定等于工作区）
  const searchPath = path ?? sandbox?.workspace ?? process.cwd()
  // 显式忽略 node_modules/.git（递归匹配任意层级——绝对 path 下 !node_modules/** 不生效，须 !**/node_modules/**）
  const ignore = ['--glob', '!**/node_modules/**', '--glob', '!**/.git/**']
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
    throw error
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
): Promise<{ matches: GrepMatch[]; truncated: boolean }> {
  let re: RegExp
  try {
    re = new RegExp(pattern)
  } catch (e) {
    throw new Error(`正则无法编译（内置兜底用 JS RegExp 方言）：${e instanceof Error ? e.message : String(e)}`)
  }
  const deadline = Date.now() + SEARCH_TIMEOUT_MS
  const root = resolve(searchPath)
  const files = await walkFiles(root, deadline)
  const relFiles = files
    .map((f) => relative(root, f).replaceAll('\\', '/'))
    .filter((r) => include === undefined || matchGlob(r, include))
  const matches: GrepMatch[] = []
  let truncated = false
  for (const r of relFiles) {
    if (Date.now() > deadline) throw new Error('搜索超时（内置遍历兜底）')
    let text: string
    try {
      const st = await stat(join(root, r))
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
      const 字节 = await readFile(join(root, r))
      const 解码 = 解码文本(字节, 文件字符集声明(r, 字节))
      if (字节.indexOf(0) !== -1 && !解码.编码.startsWith('utf-16')) continue // 二进制：不是文本就跳过
      if (onlyNonUtf8 === true && 解码.编码 === 'utf-8') continue // 补扫模式：rg 已覆盖这一篇
      text = 解码.text
    } catch {
      continue // 读不了的文件跳过（同 walker 的坏目录哲学）
    }
    const lines = text.split('\n')
    let 本文件已收 = 0
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i] as string)) {
        if (headLimit !== 0 && matches.length >= headLimit) {
          truncated = true
          break
        }
        if (maxPerFile !== undefined && 本文件已收 >= maxPerFile) break // 这个文件收够了（`G2-51`）
        本文件已收 += 1
        matches.push({
          // rg 路径的 path 是「搜索根前缀 + 相对」的回显形态，兜底对齐（POSIX 斜杠）
          path: join(searchPath, r).replaceAll('\\', '/'),
          lineNumber: i + 1,
          line: (lines[i] as string).trim(),
        })
      }
    }
    if (truncated) break
  }
  return { matches, truncated }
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
    '搜索文件内容（regex），返回结构化匹配 {path, lineNumber, line}。忽略 node_modules/.git。head_limit=结果上限（默认 250，0=无限）；结果按文件最近修改时间排序（最新在前）。底层 ripgrep，rg 缺席时自动走内置遍历兜底。',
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
    const respectGitIgnore = input.respect_git_ignore !== false
    const maxPerFile =
      typeof input.max_matches_per_file === 'number' && input.max_matches_per_file >= 1
        ? Math.floor(input.max_matches_per_file)
        : undefined
    try {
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
            ...includeArgs, pattern,
          ],
          path,
          sandbox,
        )
        matches = []
        for (const line of stdout.split('\n')) {
          if (!line.trim()) continue
          try {
            const obj = JSON.parse(line) as { type?: string; data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } } }
            if (obj.type === 'match' && obj.data?.path?.text) {
              // 已满 headLimit 又见一条 match → 确有截断（不 push）；恰好 headLimit 条则 truncated=false
              if (headLimit !== 0 && matches.length >= headLimit) {
                truncated = true
                break
              }
              matches.push({
                path: obj.data.path.text.replaceAll('\\', '/'), // 同 glob：agent 面路径统一正斜杠
                lineNumber: obj.data.line_number ?? 0,
                line: obj.data.lines?.text?.trim() ?? '',
              })
            }
          } catch {
            // 忽略坏行
          }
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
          const r = await nodeGrep(path ?? sandbox?.workspace ?? process.cwd(), pattern, include, headLimit, maxPerFile, true)
          if (r.matches.length > 0) {
            matches = r.matches
            truncated = r.truncated
            补扫说明 = `rg 未命中；已按文件内声明的字符集补扫非 UTF-8 文件（GBK 等），命中 ${r.matches.length} 条。补扫不读 .gitignore。`
          }
        }
      } else {
        // rg 缺席 → 内置遍历兜底（spec「rg 缺席兜底」）：搜索根口径与 runRg 同（path ?? 沙箱工作区 ?? cwd）
        const searchPath = path ?? sandbox?.workspace ?? process.cwd()
        const r = await nodeGrep(searchPath, pattern, include, headLimit, maxPerFile)
        matches = r.matches
        truncated = r.truncated
      }
      const sorted = await sortByMtimeNewest(matches)
      // 两条说明可能同时成立（补扫命中且又撞 head_limit）⇒ 拼起来，别互相覆盖
      const notices = [
        ...(truncated ? [`结果已截断（head_limit=${headLimit}）。收窄 pattern 或换更精确 path 缩小范围。`] : []),
        ...(补扫说明 !== undefined ? [补扫说明] : []),
      ]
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
    const searchPath = rawPath ? resolve(rawPath) : process.cwd()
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
          rawPath,
          sandbox,
        )
        // 统一转相对 searchPath（rg 输出可能是 ./ 相对或绝对——agent 据此 read_file/edit）
        all = stdout.split('\n')
          .filter((l) => l.trim())
          .map((l) => {
            const abs = isAbsolute(l) ? l : resolve(searchPath, l)
            // 统一正斜杠：agent 面路径一律 POSIX 形态（Windows 的 relative() 给反斜杠，
            // 会让模型面路径与本项目文档/提示词里的写法不一致，也让测试无法跨平台断言）
            return relative(searchPath, abs).replaceAll('\\', '/')
          })
          .reverse() // mtime 升序 → 最新在前
      } else {
        // rg 缺席 → 内置遍历兜底（已按 mtime 降序排好，相对路径 POSIX 形态与 rg 路径一致）。
        // 搜索根口径与 runRg 同：rawPath ?? 沙箱工作区 ?? cwd（后者也是上面 searchPath 的含义，但沙箱优先要说破）
        const root = rawPath ? searchPath : (sandbox?.workspace ?? searchPath)
        all = await nodeGlob(root, pattern, excludes)
      }
      const truncated = all.length > GLOB_MAX_RESULTS
      const files = truncated ? all.slice(0, GLOB_MAX_RESULTS) : all
      const output = {
        files,
        truncated,
        ...(truncated
          ? { notice: `结果已截断（前 ${GLOB_MAX_RESULTS}）。用更精确的 pattern/path 缩小范围。` }
          : {}),
      }
      return { kind: 'success', output }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
