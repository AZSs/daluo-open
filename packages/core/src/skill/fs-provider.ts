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
import { realpathSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'

import { userConfigDir } from '../session/user-config.ts'
import { join, delimiter, isAbsolute, resolve } from 'node:path'

import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderObservation,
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

/** frontmatter 的值：标量是字符串、列表是字符串数组（R17）。 */
export type FrontmatterValue = string | readonly string[]

/** 块标量头：`>` / `>-` / `|` / `|-`（`+` 保留结尾换行的写法不收——用不到就不猜）。 */
const BLOCK_SCALAR_RE = /^([>|])(-?)$/

/** 内联列表 `[a, b]`——**只在整值形如 `[...]` 时**才当列表（不猜半个方括号）。 */
function parseInlineList(v: string): readonly string[] | undefined {
  const t = v.trim()
  if (!t.startsWith('[') || !t.endsWith(']')) return undefined
  const 内 = t.slice(1, -1).trim()
  if (内 === '') return []
  return 内.split(',').map((x) => unquote(x))
}

/**
 * 极简 frontmatter 解析（R17 扩了块标量与列表）：逐行 `key: value`，切**第一个**冒号
 * （description 常含冒号，如「触发场景：(1) ...」，不能按最后一个切）；未知 key 忽略。
 *
 * **支持的写法**（其余按标量走，不猜）：
 * - 标量：`key: 值`（可加引号）
 * - 折叠块：`key: >-` / `> `，续行（**比 key 行更缩进**的非空行）拼成一行，换行变空格；
 *   尾随 `-` = 去掉结尾换行
 * - 字面块：`key: |` / `|-`，续行**保留换行**；尾随 `-` 同上
 * - 块式列表：`key:` 后面跟若干 `  - 项`
 * - 内联列表：`key: [a, b]`
 *
 * **不做**（有意收紧，spec「有意收紧」那条）：锚点/别名（`&`/`*`）、多文档（`---`）、嵌套映射、
 * 类型推断（`true`/`123` 仍是字符串）。要这些就上完整 YAML 解析器，而不是在这里堆特例。
 */
export function parseFrontmatter(text: string): Record<string, FrontmatterValue> {
  const out: Record<string, FrontmatterValue> = {}
  const lines = text.split('\n')
  /**
   * **下一个非空行的下标**（一次反向扫描）。
   *
   * 块标量里遇到空行时要看「后面第一个非空行是否更缩进」。原实现每个空行都
   * `lines.slice(i + 2).find(...)` —— 连续空行时是 O(空行数²)。插件 SKILL.md 来自
   * 不可信包（上限 256KB），256KB 的「块标量 + 大量空行」就能把事件循环冻住。
   * 预计算后整份解析是线性的。
   */
  const 下个非空 = new Array<number>(lines.length).fill(-1)
  let 下一个 = -1
  for (let j = lines.length - 1; j >= 0; j -= 1) {
    下个非空[j] = 下一个
    if (lines[j]!.trim() !== '') 下一个 = j
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const c = t.indexOf(':')
    if (c <= 0) continue
    const key = t.slice(0, c).trim()
    const 值原文 = t.slice(c + 1)
    const 缩进 = line.length - line.trimStart().length

    // ① 块标量：`>-` / `|` / `|-` / `>`
    const 块 = BLOCK_SCALAR_RE.exec(值原文.trim())
    if (块 !== null) {
      const 折叠 = 块[1] === '>'
      const 去尾 = 块[2] === '-'
      const 段: string[] = []
      while (i + 1 < lines.length) {
        const 续 = lines[i + 1]!
        if (续.trim() === '') {
          // 空行：块内的空行是有意义的（字面块里就是空行），但**后面若没有更缩进的行就该收尾**
          const 下条下标 = i + 1 < lines.length ? 下个非空[i + 1]! : -1
          if (下条下标 < 0) break
          const 下条 = lines[下条下标]!
          const 下缩进 = 下条.length - 下条.trimStart().length
          if (下缩进 <= 缩进) break
          段.push('')
          i += 1
          continue
        }
        const 续缩进 = 续.length - 续.trimStart().length
        if (续缩进 <= 缩进) break
        段.push(续.trim())
        i += 1
      }
      const 正文 = 段.join(折叠 ? ' ' : '\n')
      out[key] = 去尾 ? 正文 : 正文 + '\n'
      continue
    }

    // ② 内联列表：`[a, b]`
    const 内联 = parseInlineList(值原文)
    if (内联 !== undefined) {
      out[key] = 内联
      continue
    }

    // ③ 块式列表：值那一行是空的，后面跟 `- 项`
    if (值原文.trim() === '') {
      const 项: string[] = []
      while (i + 1 < lines.length) {
        const 续 = lines[i + 1]!
        const 续t = 续.trim()
        if (续t === '') break
        if (!续t.startsWith('-')) break
        const 续缩进 = 续.length - 续.trimStart().length
        if (续缩进 <= 缩进) break
        项.push(unquote(续t.slice(1)))
        i += 1
      }
      if (项.length > 0) {
        out[key] = 项
        continue
      }
    }

    // ④ 标量（老行为）
    out[key] = unquote(值原文)
  }
  return out
}

/** 取标量值（`name`/`description` 这类确定是标量的键用；列表或缺失回 undefined）。 */
function scalarOf(fm: Record<string, FrontmatterValue>, key: string): string | undefined {
  const v = fm[key]
  return typeof v === 'string' ? v : undefined
}

/**
 * **拆 frontmatter 与正文**（`---\n...\n---`）——技能与 agent 装配档（`agent/profile.ts`）共用同一份。
 * 单独导出是因为档文件要的是「正文字段」而不只是 name/description：解析器只该有一份
 * （两份就必然在「块标量算不算正文」「尾随空行怎么算」这类细节上漂）。
 */
export function splitFrontmatter(content: string): { data: Record<string, FrontmatterValue>; body: string } {
  const m = FRONTMATTER_RE.exec(content)
  return {
    data: m?.[1] !== undefined ? parseFrontmatter(m[1]) : {},
    body: (m ? content.slice(m[0].length) : content).trim(),
  }
}


/** 解析 SKILL.md 内容 → name/description/body + frontmatter 原样（R17）。全空 → undefined。 */
export function parseSkillMd(
  content: string,
  dirName: string,
): { name: string; description: string; body: string; metadata: Record<string, FrontmatterValue> } | undefined {
  if (!content.trim()) return undefined
  const { data: fm, body } = splitFrontmatter(content)
  if (!body && Object.keys(fm).length === 0) return undefined
  const name = scalarOf(fm, 'name')?.trim() || dirName
  // description 回退链：frontmatter → 正文首行 → name（保证 listing 有条目，不因小疏漏丢技能）
  const description = scalarOf(fm, 'description')?.trim() || firstLine(body) || name
  return { name, description, body, metadata: fm }
}

/** 一个发现根：目录 + 来源标签。顺序即优先级（先者胜）。 */
export interface SkillRoot {
  dir: string
  source: string
}

/** 额外技能根的环境变量名（R15；与 `DALUO_PLUGINS` / `DALUO_PLUGINS_FILE` 同款先例）。 */
export const SKILL_ROOTS_ENV = 'DALUO_SKILL_ROOTS'

/**
 * 从环境读额外技能根（R15）：**路径分隔符**（POSIX `:`、Windows `;`）分隔的目录列表。
 * 空段与非绝对路径一律丢弃（相对路径的基准会随 cwd 漂，不是可配项该有的样子）；
 * 目录**存不存在不在这里判**（装配期不做 IO；扫描时不存在就是没有技能）。
 */
export function skillRootsFromEnv(env: Record<string, string | undefined>): SkillRoot[] {
  const raw = env[SKILL_ROOTS_ENV]
  if (raw === undefined || raw.trim() === '') return []
  return raw
    .split(delimiter)
    .map((s) => s.trim())
    .filter((s) => s !== '' && isAbsolute(s))
    // 宽到罩住家目录的根不收（2026-12-04 对抗实测 P0）：技能根会进 `readOnlyRoots`，
    // 而凭据短名单对「可及根内」的路径直接放行 —— 于是 `DALUO_SKILL_ROOTS=/` 等于拆掉
    // 凭据墙与跨根读门（模型可 `read ~/.ssh/id_rsa`）。`.env` 那侧已拦（issue #54 信任边界），
    // 这里守进程环境那条：手滑设成 `/` 或家目录时**丢掉并出声**，而不是静默把整个盘变可读。
    .map((dir) => resolve(dir))
    .filter((dir) => {
      if (!罩住家目录(dir)) return true
      process.stderr.write(`⚠ 技能根 ${dir} 宽到罩住整个家目录，已忽略（它会同时放行凭据目录的读取）\n`)
      return false
    })
    .map((dir) => ({ dir, source: 'env' }))
}

/**
 * 判宽度时用的规范形：**先 realpath（软链），失败再 resolve（`//`、`/.`、`..`、尾斜杠）**。
 *
 * 只用于**判定**，不拿去当返回的 `dir`：realpath 会把 `/var/folders/…` 变成 `/private/var/…`，
 * 调用方（会话装配、/allow-dir 回执）拿到的是「用户给的路径」才对得上（2026-12-04 实测：拿
 * realpath 当 dir 会让 `session-setup` 的 tmpdir 断言全红）。存储用 `resolve`：它不碰软链，
 * 只把变形写法归一，`//` 与 `/a/../b` 不会再差一层。
 *
 * 为什么两道都要：`//`、`/.`、`/Users/..`、`/Users/zhangzhi/` 在字符串上看着都不「宽」，
 * resolve 之后全是 `/`（2026-12-04 第二轮对抗实测：这几种写法逐个绕过了第一版判据）；
 * 而软链（`ln -s / /tmp/x`）连 resolve 都看不出来——`/tmp/x` 不是家目录的祖先，
 * 但真读起来就是 `/`。纯字符串判据挡不住软链，所以这里允许一次 IO（技能根只在启动时解析一次）。
 */
function 规范根(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return resolve(dir)
  }
}

/**
 * 这个根是否宽到罩住了整个家目录（`/`、家目录本身、家目录的祖先）。
 *
 * 判据是「家目录是否落在它里面」——`~/my-skills` 不算（家目录不在它里面），`/` 与 `/Users` 算。
 * 不写成「等于 `/` 或 `~`」的黑名单：`/Users`、`/home` 这类祖先同样是「整个家目录变可读」，
 * 而且黑名单永远漏掉变形写法（见 `规范根`）。
 */
function 罩住家目录(dir: string): boolean {
  const 家 = 规范根(homedir())
  const 根 = 规范根(dir)
  if (根 === 家) return true
  const 带sep = 根.endsWith('/') ? 根 : `${根}/`
  return 家.startsWith(带sep)
}

export interface FileSystemSkillProviderOptions {
  /** 项目工作目录（`.daluo/skills` 与 `.claude/skills` 的基准）。 */
  cwd: string
  /** 用户配置根（缺省 `~/.config/daluo`）。 */
  configHome?: string
  /** 用户主目录（缺省 `os.homedir()`）。 */
  home?: string
  /**
   * 附加发现根（R15）。**排在四个默认根之前**——产品的 `skills/` 是"我的核心资产"，
   * 同名技能该由它说了算；first-wins 的语义要能被人一眼看出，所以顺序是定死的，不是"并进去看谁先扫到"。
   */
  extraRoots?: readonly SkillRoot[]
  /**
   * 读不读**用户级**发现根（`<configHome>/skills` 与 `<home>/.claude/skills`）。
   *
   * 缺省读（与改动前逐字一致）。写 `false` 的场合：产品要「本项目独占这套技能」
   * （`DALUO_SKILL_USER=0`，见 `skill/roots-knob.ts`）——否则开发机家目录里的技能会跟着进 system，
   * 容器里没有就少一截：同一请求两套行为，而技能名 + 描述每轮都占 prompt。
   *
   * **只排除这两个**：项目内的 `.daluo/skills` 与 `.claude/skills` 是跟仓库走的资产，照读。
   */
  includeUserRoots?: boolean
}

/**
 * 文件系统 provider：`<root>/<name>/SKILL.md`。
 * 候选含 `resourceBase`（技能目录的**绝对路径**）——模型据此把正文里的脚本/模板拼成绝对路径；
 * 工具参数里的相对路径按工作目录解析，不是按它（`spec/skill.md` 演进节 2026-11-13）。
 */
export class FileSystemSkillProvider implements SkillProvider {
  readonly name = 'filesystem'
  private readonly roots: SkillRoot[]
  /** 候选定位缓存：name → SKILL.md 路径（`get()` 据此读正文）。 */
  private readonly paths = new Map<string, { mdPath: string; dir: string }>()

  constructor(opts: FileSystemSkillProviderOptions) {
    const home = opts.home ?? homedir()
    // **唯一规则**（XDG 优先）：见 session/user-config.ts 的 userConfigDir——此前这里也写死 homedir
    const configHome = opts.configHome ?? userConfigDir(undefined, home)
    // 用户级那两个根可整块摘掉（`DALUO_SKILL_USER=0`）：`DALUO_SKILL_ROOTS` 只往最前面**加**根，
    // 挡不住家目录——「本项目独占」需要一个能**减**的口子（见 `skill/roots-knob.ts`）。
    const 读用户级 = opts.includeUserRoots !== false
    this.roots = [
      // R15：附加根**排在最前**（先者胜 ⇒ 产品仓里的技能覆盖同名默认技能）
      ...(opts.extraRoots ?? []),
      { dir: join(opts.cwd, '.daluo', 'skills'), source: 'project' },
      ...(读用户级 ? [{ dir: join(configHome, 'skills'), source: 'user' }] : []),
      { dir: join(opts.cwd, '.claude', 'skills'), source: 'claude-project' },
      ...(读用户级 ? [{ dir: join(home, '.claude', 'skills'), source: 'claude-user' }] : []),
    ]
  }

  /**
   * 扫描全部根，first-wins 去重（自有优先）。只读 frontmatter 头部，不读全文正文。
   *
   * **根逐个隔离**（2026-10-31，上游 dsh）：此前每个根 readdir 失败被 catch 成 `[]`，一个根读不了
   * 会让整份目录**静默变短**。现在跳过失败根、其余照常列出，并把这次发现显式标成
   * `complete:false`（注册表据此出声）——「没有技能」与「有技能但有个根坏了」必须分得开。
   * 根**不存在**（ENOENT）是常态，不算失败（四个默认根大多不存在）。
   */
  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    this.paths.clear()
    const seen = new Set<string>()
    const out: SkillCandidate[] = []
    const 失败根: { dir: string; reason: string }[] = []
    for (const root of this.roots) {
      let names: string[]
      try {
        names = await readdir(root.dir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          失败根.push({ dir: root.dir, reason: error instanceof Error ? error.message : String(error) })
        }
        continue
      }
      for (const name of names) {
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
          // R17：frontmatter 原样带上（列表与块标量都在这里）——解析列表这条分支的**读者**
          metadata: parsed.metadata,
        })
      }
    }
    return 失败根.length === 0 ? out : { candidates: out, complete: false }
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

}
