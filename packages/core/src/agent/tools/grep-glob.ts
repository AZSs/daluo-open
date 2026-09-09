/**
 * grep/glob 工具（spec/grep-glob.md）：ripgrep 子进程搜索——grep 搜内容（结构化 match）、glob 按名找文件。
 * 显式忽略 node_modules/.git。rg 非系统默认依赖，未装报清晰 error。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { relative, resolve, isAbsolute } from 'node:path'
import type { Tool } from '../tool.ts'
import { GREP, GLOB } from './names.ts'

const execFileAsync = promisify(execFile)

const SEARCH_TIMEOUT_MS = 15_000
const GREP_MAX_MATCHES = 250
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

async function runRg(args: string[], path: string | undefined): Promise<string> {
  if (!(await hasRg())) {
    throw new Error('grep/glob 需安装 ripgrep（brew install ripgrep）')
  }
  const searchPath = path ?? process.cwd()
  // 显式忽略 node_modules/.git（递归匹配任意层级——绝对 path 下 !node_modules/** 不生效，须 !**/node_modules/**）
  const ignore = ['--glob', '!**/node_modules/**', '--glob', '!**/.git/**']
  try {
    const { stdout } = await execFileAsync('rg', [...args, ...ignore, searchPath], {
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

export const grepTool: Tool = {
  name: GREP,
  // 结果预算声明：matches 列表易大，生效限额取 min(20k, 全局)（上游 Grep 20k 小预算，超限落盘+stub）
  maxResultSizeChars: 20_000,
  description: '搜索文件内容（ripgrep regex），返回结构化匹配 {path, lineNumber, line}。忽略 node_modules/.git。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '搜索正则（ripgrep regex 语法）' },
      path: { type: 'string', description: '搜索目录/文件（默认当前工作目录）' },
    },
    required: ['pattern'],
  },
  async run(input) {
    const pattern = input.pattern as string
    const path = typeof input.path === 'string' ? input.path : undefined
    try {
      // --json -n：NDJSON 结构化输出
      const stdout = await runRg(['--json', '-n', pattern], path)
      const matches: GrepMatch[] = []
      for (const line of stdout.split('\n')) {
        if (!line.trim()) continue
        try {
          const obj = JSON.parse(line) as { type?: string; data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } } }
          if (obj.type === 'match' && obj.data?.path?.text) {
            matches.push({
              path: obj.data.path.text,
              lineNumber: obj.data.line_number ?? 0,
              line: obj.data.lines?.text?.trim() ?? '',
            })
            if (matches.length >= GREP_MAX_MATCHES) break
          }
        } catch {
          // 忽略坏行
        }
      }
      return { kind: 'success', output: { matches, total: matches.length } }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}

export const globTool: Tool = {
  name: GLOB,
  description: '按文件名 glob 模式找文件（ripgrep --files），返回文件路径列表。忽略 node_modules/.git。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 模式，如 **/*.ts' },
      path: { type: 'string', description: '搜索根（默认当前工作目录）' },
    },
    required: ['pattern'],
  },
  async run(input) {
    const pattern = input.pattern as string
    const rawPath = typeof input.path === 'string' ? input.path : undefined
    const searchPath = rawPath ? resolve(rawPath) : process.cwd()
    try {
      const stdout = await runRg(['--files', '--sort', 'path', '--glob', pattern], rawPath)
      // 统一转相对 searchPath（rg 输出可能是 ./ 相对或绝对——agent 据此 read_file/edit）
      const files = stdout.split('\n')
        .filter((l) => l.trim())
        .map((l) => {
          const abs = isAbsolute(l) ? l : resolve(searchPath, l)
          return relative(searchPath, abs)
        })
        .slice(0, GLOB_MAX_RESULTS)
      return { kind: 'success', output: { files } }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
