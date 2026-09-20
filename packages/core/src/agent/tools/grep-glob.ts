/**
 * grep/glob 工具（spec/grep-glob.md）：ripgrep 子进程搜索——grep 搜内容（结构化 match）、glob 按名找文件。
 * 显式忽略 node_modules/.git。rg 非系统默认依赖，未装报清晰 error。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { relative, resolve, isAbsolute } from 'node:path'
import { stat } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { sandboxLaunch } from './sandbox.ts'
import { GREP, GLOB } from './names.ts'

const execFileAsync = promisify(execFile)

const SEARCH_TIMEOUT_MS = 15_000
/** grep 默认每文件结果上限（head_limit 参数可覆盖；0 = 无限）。 */
const GREP_DEFAULT_HEAD_LIMIT = 250
/** glob 结果上限（对齐上游 100）。 */
const GLOB_MAX_RESULTS = 100

/** rg 是否可用（PATH 探测）。 */
async function hasRg(): Promise<boolean> {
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
  if (!(await hasRg())) {
    throw new Error('grep/glob 需安装 ripgrep（brew install ripgrep）')
  }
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
    '搜索文件内容（ripgrep regex），返回结构化匹配 {path, lineNumber, line}。忽略 node_modules/.git。head_limit=结果上限（默认 250，0=无限）；结果按文件最近修改时间排序（最新在前）。',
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
    try {
      // --json -n --hidden：NDJSON 结构化输出 + 隐藏文件；include → 额外 -g（仅搜匹配 glob 的文件）
      const includeArgs = include ? ['--glob', include] : []
      const stdout = await runRg(['--json', '-n', '--hidden', ...includeArgs, pattern], path, sandbox)
      const matches: GrepMatch[] = []
      let truncated = false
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
      const sorted = await sortByMtimeNewest(matches)
      const output = {
        matches: sorted,
        total: sorted.length,
        truncated,
        ...(truncated
          ? { notice: `结果已截断（head_limit=${headLimit}）。收窄 pattern 或换更精确 path 缩小范围。` }
          : {}),
      }
      return { kind: 'success', output }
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
    '按文件名 glob 模式找文件（ripgrep --files），返回文件路径列表。忽略 node_modules/.git。按文件最近修改时间排序（最新在前）；结果超 100 会截断提示。可用 exclude 排除模式（如 **/*.md，可多项）。',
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
      // --files --sort=modified --hidden：rg 原生 mtime 升序 → 反转得最新在前（取向记录见 spec/grep-glob.md）
      const stdout = await runRg(
        ['--files', '--sort=modified', '--hidden', '--glob', pattern, ...excludes.flatMap((e) => ['--glob', e])],
        rawPath,
        sandbox,
      )
      // 统一转相对 searchPath（rg 输出可能是 ./ 相对或绝对——agent 据此 read_file/edit）
      const all = stdout.split('\n')
        .filter((l) => l.trim())
        .map((l) => {
          const abs = isAbsolute(l) ? l : resolve(searchPath, l)
          // 统一正斜杠：agent 面路径一律 POSIX 形态（Windows 的 relative() 给反斜杠，
          // 会让模型面路径与本项目文档/提示词里的写法不一致，也让测试无法跨平台断言）
          return relative(searchPath, abs).replaceAll('\\', '/')
        })
        .reverse() // mtime 升序 → 最新在前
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
