/**
 * 项目规范文件（spec/system-prompt.md 决策 6）：把**工作区自带的规范**读进 agent 的静态 system。
 *
 * **为什么要这条**：daluo 此前完全不读项目级指令文件（`AGENTS.md` / `CLAUDE.md`）——那意味着在一个
 * 有 26KB `CLAUDE.md` + 多份 design-rule 的仓里，它会按自己的通用习惯改代码，而**项目的检查闸只查
 * build/test、不查规范**，违规会静默通过。上游都读：claudecode 读 `CLAUDE.md` / `.claude/CLAUDE.md`
 * （`src/utils/claudemd.ts`），codex 读 `AGENTS.md`（我们的会话就是靠它拿到 codemap 规则的）。
 *
 * **上游取源（claudecode `src/utils/claudemd.ts`，逐条实读）**：读 `CLAUDE.md` 与 `.claude/CLAUDE.md`
 * （逐目录 walk）、`.claude/rules/*.md`、用户级 `~/.claude/CLAUDE.md`；注入时**带出处**包一層
 * （``Contents of ${file.path}${description}:``，描述里写明 "(project instructions, checked into the codebase)"）；
 * **每份上限 `MAX_MEMORY_CHARACTER_COUNT = 40000` 字符**；有 `CLAUDE_CODE_DISABLE_CLAUDE_MDS` 硬关开关；
 * 子代理侧只对**只读型**（Explore/Plan）丢掉它，理由写在 `AgentTool/runAgent.ts:385-389`
 * （「只读代理不会执行 commit/PR/lint 规则，主代理有完整上下文并解释它们的产出」，顺带省 token）。
 *
 * **daluo 的口径（与上游的差异都是刻意的）**：
 * - **四份项目文件都读**：`AGENTS.md`（跨工具事实标准，codex 系）+ `CLAUDE.md`（claudecode 系），
 *   以及各自的**本机个人版** `AGENTS.local.md` / `CLAUDE.local.md`（`M-01`，不进 git）——真实仓里
 *   `AGENTS.md` 与 `CLAUDE.md` 并存的不少（本次要重构的那个仓就是 26KB CLAUDE.md + 1.8KB AGENTS.md）。
 * - **顺序 = 越靠后越具体**：用户级 `~/.claude/CLAUDE.md` → 项目 `AGENTS.md` → 项目 `CLAUDE.md`
 *   → 项目 `AGENTS.local.md` → 项目 `CLAUDE.local.md`；冲突以靠后者为准（这条规则会写进注入的文案里，
 *   不靠模型猜；文案按**实际存在**的那几份生成，见 `renderProjectDocsSection`）。
 * - **子目录规范是另一条路**（`M-02`，`nested-docs.ts`）：本文件只管**仓根**那五处；子目录的
 *   `AGENTS.md`/`CLAUDE.md` 由「本会话读过该子树的文件」触发、从 fold 态推导（不另存状态）。
 * - **子代理也注入**（**偏离上游**）：上游只对只读型子代理丢掉它以省 token；我们不分类型一律带上——
 *   因为 daluo 的子代理/成员**会改代码**（不是 claudecode 的只读 Explore 定位），省这份上下文的收益
 *   远小于「子代理不知道规矩就动手」的风险。
 * - **上限同上游**（每份 40000 字符），但**超限必须如实说明**（「已截断，原文 N 字符」）——静默截断是
 *   这一族里最坑的失败形态（模型以为看全了规范）。
 * - **开关**：`DALUO_PROJECT_DOCS=off` 关（对齐上游的 `CLAUDE_CODE_DISABLE_CLAUDE_MDS`）。
 * - **不做（边界如实记）**：父目录链 walk、子目录嵌套（AGENTS.md 规范的「更深优先」）、
 *   `@include` 递归、`claudeMdExcludes` 排除模式、`--add-dir` 额外目录、`.claude/rules/*.md`。
 *   这些都是可加的，等真出现需求再加（当前触发条件：用户点名要某一条）。
 *
 * **注入面（这里必读）**：项目文档是**仓库内容 ⇒ 相当于把仓库里的文本当指令**（prompt injection 面）。
 * 本模块只负责读与注入，不改任何门；真正的动作仍受 policy / guardian / 文件门约束。
 * **没做**「只有受信工作区才注入」——读文件本身无副作用、规范本来就是用户放在自己项目里的东西；
 * 但这条留在 spec 里当将来的信任门候选（触发条件：出现「不可信仓库 + 自带规范」的实际场景）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 单份规范的字符上限（与上游 `MAX_MEMORY_CHARACTER_COUNT` 同值）。 */
export const MAX_PROJECT_DOC_CHARS = 40_000

/** 规范的来源（决定它在文案里的标签与优先级位置）。 */
export type ProjectDocSource = 'user' | 'project-agents' | 'project-claude' | 'project-agents-local' | 'project-claude-local'

export interface ProjectDoc {
  /** 绝对路径（注入时带出处——模型据此指得出「哪条规范说的」）。 */
  path: string
  source: ProjectDocSource
  /** 实际注入的内容（可能已被截断）。 */
  content: string
  /** 原文长度（字符）。截断后仍能如实报「原文多大」。 */
  chars: number
  truncated: boolean
}

export interface ProjectDocs {
  docs: ProjectDoc[]
}

/** 读文件的口（注入测试用；缺省真读盘）。 */
export type ReadFile = (path: string) => string | null

const defaultRead: ReadFile = (path) => {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  } catch {
    return null // 读不了（权限/是目录）当没有——不因为一份规范读不了就让整个会话起不来
  }
}

/**
 * 按「越靠后越具体」的顺序列出候选文件。
 *
 * `M-01`（2026-11-25）补**个人规范**两份：`AGENTS.local.md` 与 `CLAUDE.local.md`
 * （对齐 CC 的 `CLAUDE.local.md` 与 wave 的 `AGENTS.local.md`——两边名字不同，真实仓里都可能出现）。
 * 它们排在团队文件**之后**：个人偏好覆盖团队约定（这正是 `local` 的语义），这样也免得同一件事
 * 要先在个人文件里写一遍再被团队文件盖掉。**两份都读、都进 `.gitignore`**：只存在于使用者本机。
 */
export function projectDocCandidates(input: { cwd: string; home?: string }): { path: string; source: ProjectDocSource }[] {
  const home = input.home ?? homedir()
  return [
    { path: join(home, '.claude', 'CLAUDE.md'), source: 'user' },
    { path: join(input.cwd, 'AGENTS.md'), source: 'project-agents' },
    { path: join(input.cwd, 'CLAUDE.md'), source: 'project-claude' },
    { path: join(input.cwd, 'AGENTS.local.md'), source: 'project-agents-local' },
    { path: join(input.cwd, 'CLAUDE.local.md'), source: 'project-claude-local' },
  ]
}

/** `DALUO_PROJECT_DOCS=off` 关掉这条（大小写不敏感；其余值都不关）。 */
export function projectDocsDisabled(env: Record<string, string | undefined>): boolean {
  return (env.DALUO_PROJECT_DOCS ?? '').trim().toLowerCase() === 'off'
}

/**
 * 读工作区的规范文件。**没有可读的文件 ⇒ undefined**（零回归：不开这条就等于从前）。
 * 截断在**字符**上（不是字节）：与上游同口径，且报「原文多少字符」时口径一致。
 */
export function loadProjectDocs(input: {
  cwd: string
  home?: string
  env?: Record<string, string | undefined>
  read?: ReadFile
}): ProjectDocs | undefined {
  if (projectDocsDisabled(input.env ?? {})) return undefined
  const read = input.read ?? defaultRead
  const docs: ProjectDoc[] = []
  for (const { path, source } of projectDocCandidates(input)) {
    // **读数也要兜住异常**：承诺是「一份规范读不了不该让会话起不来」，那条承诺不能只在
    // defaultRead 里成立——注入的 reader（将来换实现/宿主传入）抛错也必须当「没有」。
    let raw: string | null
    try {
      raw = read(path)
    } catch {
      continue
    }
    if (raw === null) continue
    if (raw.trim() === '') continue // 空文件当没有：注入一个空节只会占 token
    const chars = raw.length
    const truncated = chars > MAX_PROJECT_DOC_CHARS
    docs.push({ path, source, content: truncated ? raw.slice(0, MAX_PROJECT_DOC_CHARS) : raw, chars, truncated })
  }
  return docs.length > 0 ? { docs } : undefined
}
