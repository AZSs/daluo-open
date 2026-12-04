/**
 * **条件规则**（`spec/project-docs.md` 决策 9，兑现 `G4-27`）：`rules` 里带 frontmatter `paths`
 * 的 `.md`，只在**本会话触碰过匹配路径**时才注入。
 *
 * 为什么走**动态上下文块**而不是静态 system：静态前缀必须字节稳定，而「碰过哪个文件」每轮都在变；
 * 放进 system 会让前缀反复失效（`G1-39` 的字段习惯化是同一个坑）。这也顺带解决「同一规则时有时无」：
 * 块文本由 fold 态的调用历史推导，压缩掉旧调用后规则自然不再注入（已注入的内容仍在消息里）。
 *
 * **触发集合 = 读或写**（与 `nested-docs` 的只读触发刻意不同）：规则管的是「该怎么改」，
 * 改之前就该知道——`write`/`edit` 触碰同一条规则时应比「读过」更早生效。
 */
import { join, relative, resolve } from 'node:path'

import { MAX_CONTEXT_BLOCK_CHARS, type ContextPart } from './context-block.ts'
import { READ_FILE, WRITE_FILE, EDIT } from './tools/names.ts'
import {
  docLayerEnabled, managedDocsDir, type ProjectDocLayer,
} from './project-docs.ts'
import {
  ancestorDirs, matchesExcludes, nodeProjectDocsFs, normalizeDocPath, relativeGlobToRegExp,
  type DocsPlatform,
  type ProjectDocsFs,
} from './project-docs-fs.ts'

/** 一次注入最多几份条件规则（再多会挤掉真正在做的事）。 */
export const MAX_CONDITIONAL_RULES = 4
/** 回看多少次工具调用（与 `nested-docs` 同一窗口）。 */
export const CONDITIONAL_CALL_WINDOW = 50

export interface ConditionalCall {
  toolName: string
  input: unknown
  output?: unknown
}

const 触碰工具 = new Set([READ_FILE, WRITE_FILE, EDIT])

function 成功(output: unknown): boolean {
  if (output === undefined) return false
  if (typeof output === 'object' && output !== null && 'error' in output) return false
  return true
}

/**
 * 解析 frontmatter 的 `paths`（支持行内 `[a, b]` 与块列表两种写法）。
 * **没有 `paths` ⇒ undefined**：那是无条件规则，启动时已经整份加载过，这里不该重复。
 */
export function parseRuleFrontmatter(raw: string): { globs: string[]; body: string } | undefined {
  const text = raw.replaceAll('\r\n', '\n')
  if (!text.startsWith('---\n')) return undefined
  const end = text.indexOf('\n---', 4)
  if (end < 0) return undefined
  const head = text.slice(4, end)
  const afterFrame = text.indexOf('\n', end + 1)
  const body = afterFrame < 0 ? '' : text.slice(afterFrame + 1)

  const globs: string[] = []
  let collecting = false
  for (const line of head.split('\n')) {
    const inline = /^paths\s*:\s*(.*)$/.exec(line)
    if (inline !== null) {
      const value = inline[1]!.trim()
      if (value.startsWith('[')) {
        for (const item of value.replace(/^\[|\]$/g, '').split(',')) {
          const v = item.trim().replace(/^['"]|['"]$/g, '')
          if (v !== '') globs.push(v)
        }
        collecting = false
      } else if (value === '') {
        collecting = true
      } else {
        globs.push(value.replace(/^['"]|['"]$/g, ''))
        collecting = false
      }
      continue
    }
    if (collecting) {
      const item = /^\s*-\s+(.*)$/.exec(line)
      if (item !== null) {
        const v = item[1]!.trim().replace(/^['"]|['"]$/g, '')
        if (v !== '') globs.push(v)
        continue
      }
      if (/^\S/.test(line)) collecting = false
    }
  }
  return globs.length > 0 ? { globs, body } : undefined
}

interface RuleDir {
  dir: string
  layer: ProjectDocLayer
  /** 匹配用的基准目录：Project 是 `.claude` 的上级，Managed/User 是 cwd。 */
  base: string
}

function ruleDirs(cwd: string, env: Record<string, string | undefined>, fs: ProjectDocsFs, platform: DocsPlatform): RuleDir[] {
  const out: RuleDir[] = []
  if (docLayerEnabled('managed', env)) {
    const dir = join(managedDocsDir(platform, env), '.claude', 'rules')
    out.push({ dir, layer: 'managed', base: cwd })
  }
  if (docLayerEnabled('user', env)) {
    out.push({ dir: join(fs.home(), '.claude', 'rules'), layer: 'user', base: cwd })
  }
  if (docLayerEnabled('project', env)) {
    for (const dir of ancestorDirs(cwd, fs)) {
      out.push({ dir: join(dir, '.claude', 'rules'), layer: 'project', base: dir })
    }
  }
  return out
}

export interface ConditionalResult {
  rules: { path: string; content: string; chars: number }[]
  没放下: { path: string; chars: number }[]
}

function 触碰路径(input: {
  cwd: string
  calls: readonly ConditionalCall[]
  切过目录?: boolean
}): string[] {
  const out: string[] = []
  for (const call of input.calls.slice(-CONDITIONAL_CALL_WINDOW)) {
    if (!触碰工具.has(call.toolName) || !成功(call.output)) continue
    const p = (call.input as { path?: unknown } | null)?.path
    if (typeof p !== 'string' || p.trim() === '') continue
    if (!p.startsWith('/') && input.切过目录 === true) continue
    out.push(p.startsWith('/') ? resolve(p) : resolve(input.cwd, p))
  }
  return out
}

/** 推导本轮该注入哪些条件规则（纯函数，读盘可注入）。 */
export function conditionalRulesFor(input: {
  cwd: string
  calls: readonly ConditionalCall[]
  fs?: ProjectDocsFs
  env?: Record<string, string | undefined>
  excludes?: readonly string[]
  maxRules?: number
  切过目录?: boolean
}): ConditionalResult {
  const fs = input.fs ?? nodeProjectDocsFs()
  const env = input.env ?? {}
  const excludes = input.excludes ?? []
  const maxRules = input.maxRules ?? MAX_CONDITIONAL_RULES
  const touched = 触碰路径({ cwd: input.cwd, calls: input.calls, ...(input.切过目录 !== undefined ? { 切过目录: input.切过目录 } : {}) })
  if (touched.length === 0) return { rules: [], 没放下: [] }

  const seen = new Set<string>()
  const rules: ConditionalResult['rules'] = []
  const 没放下: ConditionalResult['没放下'] = []
  for (const { dir, base, layer } of ruleDirs(input.cwd, env, fs, fs.platform())) {
    const entries = fs.readdir(dir)
    if (entries === null) continue
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!entry.isFile || !entry.name.toLowerCase().endsWith('.md')) continue
      const path = join(dir, entry.name)
      const norm = normalizeDocPath(path, fs)
      if (seen.has(norm)) continue
      if (layer !== 'managed' && matchesExcludes(path, excludes, fs, input.cwd)) continue
      const raw = fs.readFile(path)
      if (raw === null || raw.trim() === '') continue
      const parsed = parseRuleFrontmatter(raw)
      if (parsed === undefined) continue
      const 命中 = touched.some((p) => {
        const rel = relative(base, p)
        if (rel === '' || rel.startsWith('..') || rel.includes('://')) return false
        return parsed.globs.some((g) => relativeGlobToRegExp(g).test(rel.replaceAll('\\', '/')))
      })
      if (!命中) continue
      seen.add(norm)
      const chars = raw.length
      if (rules.length >= maxRules) { 没放下.push({ path, chars }); continue }
      rules.push({ path, content: parsed.body.trim() === '' ? raw : parsed.body.trim(), chars })
    }
  }
  return { rules, 没放下 }
}

/** 渲染成 context 块（空 ⇒ undefined，零回归）。 */
export function renderConditionalRulesBlock(结果: ConditionalResult): string | undefined {
  if (结果.rules.length === 0 && 结果.没放下.length === 0) return undefined
  const 头 = [
    '项目规范·按路径生效（**你刚触碰的文件**命中下面这些规则）：',
    '它们只在匹配路径下适用；不适用时说明差异，不要硬套。',
    '',
  ].join('\n')
  const 可用 = Math.max(600, MAX_CONTEXT_BLOCK_CHARS - 头.length - 200)
  const 每份 = Math.max(600, Math.floor(可用 / Math.max(1, 结果.rules.length)))
  const 块s: string[] = []
  for (const r of 结果.rules) {
    const 正文 = r.content.slice(0, 每份)
    const 尾 = 正文.length < r.content.length
      ? `（**已截断**：原文 ${r.chars} 字符，这里只给了前 ${正文.length} 字符）`
      : `（${r.chars} 字符）`
    块s.push(`### ${r.path} ${尾}\n\n${正文}`)
  }
  const 提示 = 结果.没放下.length === 0
    ? []
    : ['', `**还有 ${结果.没放下.length} 份条件规则没放下**（每轮最多 ${MAX_CONDITIONAL_RULES} 份）：`,
        ...结果.没放下.map((r) => `- ${r.path}（${r.chars} 字符）`)]
  return [头, ...块s, ...提示].join('\n')
}

/** 一步到位：调用历史 → context part。 */
export function conditionalDocParts(input: {
  cwd: string
  calls: readonly ConditionalCall[]
  fs?: ProjectDocsFs
  env?: Record<string, string | undefined>
  excludes?: readonly string[]
  切过目录?: boolean
}): ContextPart[] {
  const text = renderConditionalRulesBlock(conditionalRulesFor(input))
  return text === undefined ? [] : [{ kind: 'project-rules', text }]
}
