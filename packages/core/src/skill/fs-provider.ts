/**
 * 文件系统 skill provider（spec/skill.md）：从目录发现 `<name>/SKILL.md`。
 *
 * 对齐上游：
 * - **目录形态** `<name>/SKILL.md`（claudecode 硬编码大写文件名；dsh 另支持扁平 `<name>.md`；
 *   sirius 递归任意深度）。daluo 取**单一形态**（目录 + SKILL.md，不递归）——形态多则歧义多。
 * - **frontmatter**：`name`/`description` 为核心（三方一致）。宽容回退：name 缺 → 目录名；
 *   description 缺 → 正文首行（对齐 claudecode `extractDescriptionFromMarkdown`）。
 * - **发现分层**：自有 `.daluo/skills` 优先，兼容 `.claude/skills`（dsh 的 rank 思路，
 *   顺序显式而非 readdir 不定序）。
 * - 不做 YAML 全解析（daluo 无 yaml 依赖）：frontmatter 取 `key: value` 标量，复杂结构不支持。
 */
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'

import { userConfigDir } from '../session/user-config.ts'
import { join } from 'node:path'

import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
} from './provider.ts'

/** frontmatter 包裹：`---\n...\n---\n`。 */
const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/

/** 去引号（`"x"` / `'x'` → `x`）。 */
function unquote(v: string): string {
  const t = v.trim()
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1)
  }
  return t
}

/** 正文首个非空行（description 回退用）。 */
function firstLine(body: string): string {
  for (const line of body.split('\n')) {
    const t = line.trim()
    if (t) return t
  }
  return ''
}

/**
 * 极简 frontmatter 解析：逐行 `key: value`，切**第一个**冒号
 * （description 常含冒号，如「触发场景：(1) ...」，不能按最后一个切）；未知 key 忽略。
 */
function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf(':')
    if (i <= 0) continue
    out[t.slice(0, i).trim()] = unquote(t.slice(i + 1))
  }
  return out
}

/** 解析 SKILL.md 内容 → name/description/body。全空 → undefined。 */
export function parseSkillMd(
  content: string,
  dirName: string,
): { name: string; description: string; body: string } | undefined {
  if (!content.trim()) return undefined
  const m = FRONTMATTER_RE.exec(content)
  const fm = m?.[1] !== undefined ? parseFrontmatter(m[1]) : {}
  const body = (m ? content.slice(m[0].length) : content).trim()
  if (!body && Object.keys(fm).length === 0) return undefined
  const name = fm.name?.trim() || dirName
  // description 回退链：frontmatter → 正文首行 → name（保证 listing 有条目，不因小疏漏丢技能）
  const description = fm.description?.trim() || firstLine(body) || name
  return { name, description, body }
}

/** 一个发现根：目录 + 来源标签。顺序即优先级（先者胜）。 */
interface Root {
  dir: string
  source: string
}

export interface FileSystemSkillProviderOptions {
  /** 项目工作目录（`.daluo/skills` 与 `.claude/skills` 的基准）。 */
  cwd: string
  /** 用户配置根（缺省 `~/.config/daluo`）。 */
  configHome?: string
  /** 用户主目录（缺省 `os.homedir()`）。 */
  home?: string
  /** 附加发现根（更高优先级之前/之后由调用方决定，走 `extraRoots`）。 */
  extraRoots?: readonly Root[]
}

/**
 * 文件系统 provider：`<root>/<name>/SKILL.md`。
 * 候选含 `resourceBase`（技能目录）——正文相对路径的落点，模型据此读附带脚本/模板。
 */
export class FileSystemSkillProvider implements SkillProvider {
  readonly name = 'filesystem'
  private readonly roots: Root[]
  /** 候选定位缓存：name → SKILL.md 路径（`get()` 据此读正文）。 */
  private readonly paths = new Map<string, { mdPath: string; dir: string }>()

  constructor(opts: FileSystemSkillProviderOptions) {
    const home = opts.home ?? homedir()
    // **唯一规则**（XDG 优先）：见 session/user-config.ts 的 userConfigDir——此前这里也写死 homedir
    const configHome = opts.configHome ?? userConfigDir(undefined, home)
    this.roots = [
      { dir: join(opts.cwd, '.daluo', 'skills'), source: 'project' },
      { dir: join(configHome, 'skills'), source: 'user' },
      { dir: join(opts.cwd, '.claude', 'skills'), source: 'claude-project' },
      { dir: join(home, '.claude', 'skills'), source: 'claude-user' },
      ...(opts.extraRoots ?? []),
    ]
  }

  /** 扫描全部根，first-wins 去重（自有优先）。只读 frontmatter 头部，不读全文正文。 */
  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[]> {
    this.paths.clear()
    const seen = new Set<string>()
    const out: SkillCandidate[] = []
    for (const root of this.roots) {
      for (const name of await this.scanDirNames(root.dir)) {
        if (options.signal?.aborted) return out
        const dir = join(root.dir, name)
        const mdPath = join(dir, 'SKILL.md')
        let content: string
        try {
          content = await readFile(mdPath, 'utf8')
        } catch {
          continue // 非目录 / 无 SKILL.md（含单 .md 文件形态）→ 跳过
        }
        const parsed = parseSkillMd(content, name)
        if (!parsed || seen.has(parsed.name)) continue // first-wins
        seen.add(parsed.name)
        this.paths.set(parsed.name, { mdPath, dir })
        out.push({
          name: parsed.name,
          description: parsed.description,
          provider: this.name,
          source: root.source,
          resourceBase: dir,
        })
      }
    }
    return out
  }

  /** 按候选加载正文（阶段二）。 */
  async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
    const loc = this.paths.get(candidate.name)
    if (!loc) return undefined
    let content: string
    try {
      content = await readFile(loc.mdPath, 'utf8')
    } catch {
      return undefined // 文件已被删/移动
    }
    const parsed = parseSkillMd(content, candidate.name)
    if (!parsed) return undefined
    return { ...candidate, content: parsed.body }
  }

  private async scanDirNames(dir: string): Promise<string[]> {
    try {
      return await readdir(dir)
    } catch {
      return [] // 根不存在 → 无技能
    }
  }
}
