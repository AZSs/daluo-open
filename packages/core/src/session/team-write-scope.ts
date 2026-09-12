/**
 * 任务级**写作用域**（spec/agent-team.md 决策 16）——纯函数，零 I/O、零依赖。
 *
 * **为什么需要**：成员**并行**干活，但共享同一份 cwd。若两个成员同时改同一片文件，
 * 后写者覆盖先写者（daluo 无 worktree 隔离——两家共识不做），且事后才在 code review
 * 里发现。作用域声明让 Lead 在**派活前**就看到「这两条任务会撞车」。
 *
 * 对齐 dsh：`writeScope()` 归一化 + 拒绝逃逸（`validation.ts:26-33`）；
 * `scopesOverlap` 按**路径段前缀**判重叠（`task-board.ts:21-23`）；
 * 重叠只产出告警、**不阻塞**（`task-board.ts:271-296`）。
 *
 * **为什么是纯模块 + 放在 session 层**：`TeamService`（写）与 `fold`（投影层独立校验）都要
 * 用同一套规则，放两份必然分叉。`fold` 在 session 层（低层），若规则放 `agent/team/` 就成了
 * 低层反向依赖高层；放 session 层则 `agent/team` 正常向下引用，方向不拧。
 * 本模块不 import 任何东西——`TeamError` 之类留在 service，用 `null` 表达非法。
 */

/** 去掉**一个**前导 `./`（对齐 dsh `validation.ts:27` 的正则 `^\.\//`——只剥一次；
 *  `././a` 剩下的 `.` 段由后续校验拒绝，而不是被"宽容"地层层剥掉）。 */
function stripLeadingDotSlash(path: string): string {
  return path.startsWith('./') ? path.slice(2) : path
}

/**
 * 归一化一个写作用域；**非法返回 `null`**（不抛——调用方决定用哪种错误类型）。
 *
 * 规则（对齐 dsh `validation.ts:26-33`）：反斜杠→正斜杠；去前导 `./`；去尾 `/`；
 * 拒绝绝对路径 / 盘符 / `.` / `..` / 空段。作用域必须是**项目根下的相对路径**——
 * 否则「重叠告警」失去意义（绝对路径各写各的，且可能指向项目外）。
 */
export function normalizeWriteScope(raw: string): string | null {
  let path = stripLeadingDotSlash(raw.trim().replace(/\\/g, '/'))
  // 去尾斜杠（`src/` 与 `src` 是同一目录，必须归一到同一形态才能比对重叠）
  while (path.endsWith('/')) path = path.slice(0, -1)
  if (path === '') return null
  if (path.startsWith('/')) return null
  if (/^[a-zA-Z]:/.test(path)) return null
  const segments = path.split('/')
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return null
  }
  return segments.join('/')
}

/**
 * 是否已是**规范化形态**——`fold` 投影层独立校验用。
 *
 * 判据 = 归一化后与原文完全一致（含大小写；不做大小写折叠——daluo 按 POSIX 语义，
 * 大小写不同的路径视为不同文件。Windows 大小写不敏感是平台差异，不在这里吸收）。
 */
export function isNormalizedWriteScope(value: string): boolean {
  return normalizeWriteScope(value) === value
}

/**
 * 按**路径段前缀**判两个作用域是否重叠。
 *
 * `src` 与 `src/a.ts` 重叠（前者是目录，覆盖后者）；`src` 与 `srcx/a.ts` **不**重叠
 * （`src` 不是 `srcx` 的路径段前缀）。相同路径当然重叠。
 */
export function scopesOverlap(a: string, b: string): boolean {
  if (a === b) return true
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

/**
 * 批量归一化：`scopes` = 去重后的合法项（保序）；`invalid` = 非法项原文。
 *
 * **非法项不静默丢弃**——调用方据此 fail loud（作用域写错却不报，等于告警体系失效）。
 */
export function normalizeWriteScopes(raw: readonly string[]): { scopes: string[]; invalid: string[] } {
  const scopes: string[] = []
  const invalid: string[] = []
  for (const item of raw) {
    const normalized = normalizeWriteScope(item)
    if (normalized === null) {
      invalid.push(item)
      continue
    }
    if (!scopes.includes(normalized)) scopes.push(normalized)
  }
  return { scopes, invalid }
}
