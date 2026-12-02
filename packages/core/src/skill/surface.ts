/**
 * 「这次改动该驱动哪一端」（`spec/verify.md`）：验证的**面**由改动落在哪里决定，不是靠模型猜。
 *
 * 只做**路径 → 端类型**的判定，不启动任何东西：启动/驱动是 `verify` 正文里交给 agent 的活
 * （bash / Playwright / 桌面自动化各走各的），这里只回答「该去哪一端看」。
 *
 * 判不准就返回 `none`/`library`，**不默认按 web 驱动**——默认成 web 会让 CLI 改动的人白跑一遍浏览器，
 * 跑出来的「验证」与改动无关（比不验证更坏：它看起来有证据）。
 */
export type Surface = 'terminal' | 'web' | 'desktop' | 'library' | 'none'

export interface SurfacePlan {
  /** 需要驱动的端（按优先级去重）。 */
  readonly surfaces: readonly Surface[]
  /** 没有运行时面（纯文档/纯类型声明）：验证的正确结论是 SKIP，不是硬跑。 */
  readonly skippable: boolean
}

const 有 = (paths: readonly string[], re: RegExp): boolean => paths.some((p) => re.test(p))

/**
 * 由改动路径判端类型。
 *
 * 口径（`spec/verify.md` §2）：
 * - `packages/web` / `webview` / `ui` / 前端资源 ⇒ `web`
 * - `packages/desktop` / electron 相关 ⇒ `desktop`
 * - `packages/cli` / `tui` / 任意 `bin/` / 命令入口 ⇒ `terminal`
 * - 其它产品源码 ⇒ `library`（按包边界调用，不驱动 UI）
 * - **只有** 文档（`.md`）与非产物类型声明（`.d.ts`）⇒ `skippable`
 */
export function 端类型Of(paths: readonly string[]): SurfacePlan {
  const 产品 = paths.filter((p) => !/\.(md|mdx|txt)$/i.test(p) && !/\.d\.ts$/i.test(p))
  if (产品.length === 0) return { surfaces: [], skippable: true }

  const surfaces: Surface[] = []
  const 加 = (s: Surface): void => {
    if (!surfaces.includes(s)) surfaces.push(s)
  }
  if (有(产品, /(^|\/)(web|webview|ui|renderer|frontend)\//i) || 有(产品, /\.(tsx|jsx|css|scss)$/i)) 加('web')
  if (有(产品, /(^|\/)(desktop|electron)\//i)) 加('desktop')
  if (有(产品, /(^|\/)(cli|tui)\//i) || 有(产品, /(^|\/)bin\//i) || 有(产品, /(^|\/)main\.ts$/i)) 加('terminal')
  if (surfaces.length === 0) 加('library')
  return { surfaces, skippable: false }
}

/** 人读（进 `verify` 正文与结论）：`web + desktop` / `SKIP（没有运行时面）`。 */
export function 端类型文案(plan: SurfacePlan): string {
  if (plan.skippable) return 'SKIP（没有运行时面）'
  return plan.surfaces.join(' + ')
}
