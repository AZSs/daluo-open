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

import { parseRuleFrontmatter } from './project-docs-frontmatter.ts'

export { parseRuleFrontmatter } from './project-docs-frontmatter.ts'

import { MAX_CONTEXT_BLOCK_CHARS, type ContextPart } from './context-block.ts'
import { READ_FILE, WRITE_FILE, EDIT } from './tools/names.ts'
import {
  MAX_DOCS_PER_LOAD, detectWorkspaceRoot, docLayerEnabled, managedDocsDir, workspaceContains,
  type ProjectDocLayer,
} from './project-docs.ts'
import {
  ancestorDirs, matchesExcludes, nodeProjectDocsFs, normalizeDocPath, relativeGlobToRegExp, samePath,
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
  // 排除模式的锚点 = 工作区根（与静态加载器同一口径；git 根优先，非 git 退化 cwd）
  const 词法根 = detectWorkspaceRoot(input.cwd, fs)
  const workspaceRoot = fs.realpath(词法根) ?? 词法根
  const maxRules = input.maxRules ?? MAX_CONDITIONAL_RULES
  const touched = 触碰路径({ cwd: input.cwd, calls: input.calls, ...(input.切过目录 !== undefined ? { 切过目录: input.切过目录 } : {}) })
  if (touched.length === 0) return { rules: [], 没放下: [] }

  const seen = new Set<string>()
  const rules: ConditionalResult['rules'] = []
  const 没放下: ConditionalResult['没放下'] = []
  /** 只对 project/local 判界（Managed/User 目录本就在工作区外）。 */
  const 需判界 = (layer: ProjectDocLayer): boolean => layer === 'project' || layer === 'local'
  let 已扫 = 0
  const walk = (dir: string, base: string, layer: ProjectDocLayer, depth: number): void => {
    if (depth > 5 || 已扫 >= MAX_DOCS_PER_LOAD) return
    // 目录本身是软链接、且真实目标在工作区外 ⇒ 整个目录不读（对抗测试 P0：条件通道曾绕过判界）
    if (需判界(layer)) {
      const realDir = fs.realpath(dir)
      if (realDir !== null && !samePath(realDir, resolve(dir), fs) && !workspaceContains(workspaceRoot, realDir, fs)) return
    }
    const entries = fs.readdir(dir)
    if (entries === null) return
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(dir, entry.name)
      // 软链接按真实目标判类型（ZCode/codex 同向：软链接不可信；至少不能靠它绕判界）
      const info = entry.isSymlink ? fs.lstat(path) : entry
      if (info === null) continue
      if (info.isDirectory) { walk(path, base, layer, depth + 1); continue }
      if (!info.isFile || !entry.name.toLowerCase().endsWith('.md')) continue
      if (已扫 >= MAX_DOCS_PER_LOAD) return
      const norm = normalizeDocPath(path, fs)
      if (seen.has(norm)) continue
      if (需判界(layer)) {
        const real = fs.realpath(path)
        if (real !== null && !samePath(real, resolve(path), fs) && !workspaceContains(workspaceRoot, real, fs)) continue
      }
      if (layer !== 'managed' && matchesExcludes(path, excludes, fs, workspaceRoot)) continue
      已扫 += 1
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
  for (const { dir, base, layer } of ruleDirs(input.cwd, env, fs, fs.platform())) walk(dir, base, layer, 0)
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
