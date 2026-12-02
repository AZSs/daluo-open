/**
 * 「这次改动该驱动哪一端」（`spec/verify.md`）：验证的**面**由改动落在哪里决定，不是靠模型猜。
 *
 * 只做**路径 → 端类型**的判定，不启动任何东西：启动/驱动是 `verify` 正文里交给 agent 的活
 * （bash / Playwright / 桌面自动化各走各的），这里只回答「该去哪一端看」。
 *
 * **生产接线**：`verify` 的代码钩子（`skill/hooks.ts` 的 `verifyHook`）用它把「本改动的面」拼进正文——
 * 只定义不调用的判定函数等于第二份标准，迟早与正文漂开。
 *
 * 判不准就返回 `library`（个别情况 `none`），**不默认按 web 驱动**——默认成 web 会让 CLI 改动的人白跑
 * 一遍浏览器，跑出来的「验证」与改动无关（比不验证更坏：它看起来有证据）。
 */
export type Surface = 'terminal' | 'web' | 'desktop' | 'library' | 'none'

export interface SurfacePlan {
  /** 需要驱动的端（按 spec 表的顺序去重：web → terminal → desktop）。 */
  readonly surfaces: readonly Surface[]
  /** 没有运行时面（纯文档/纯类型声明）：验证的正确结论是 SKIP，不是硬跑。 */
  readonly skippable: boolean
}

const 有 = (paths: readonly string[], re: RegExp): boolean => paths.some((p) => re.test(p))

/**
 * 从改动路径里剔掉「不该驱动运行时」的那些：
 * - 文档 / 纯类型声明（没有运行时面，结论是 SKIP）；
 * - 测试与夹具（`.test.ts` / `test/` / `fixtures/`）：改测试不证明产品生效，驱动 UI 是白跑；
 * - 构建产物（`dist/`）：改产物不等于改行为，驱动它只是看一份已经生成的东西。
 */
function 产品路径(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !/\.(md|mdx|txt)$/i.test(p) &&
      !/\.d\.ts$/i.test(p) &&
      !/(^|\/)(test|tests|__tests__|fixtures)\//i.test(p) &&
      !/\.(test|spec)\.(ts|tsx|js|jsx)$/i.test(p) &&
      !/(^|\/)dist\//i.test(p),
  )
}

/**
 * 由改动路径判端类型。顺序与 `spec/verify.md` §1 的表一致：web → terminal → desktop。
 *
 * - `packages/web` / `webview` / `ui` / `renderer` / `frontend`、`*.tsx|jsx|css` ⇒ `web`
 * - `packages/cli` / `tui` / `bin/` / `scripts/` ⇒ `terminal`（`scripts/*.ts` 是 `node scripts/x.ts` 直跑）
 * - `packages/desktop` / `electron` ⇒ `desktop`
 * - 其余产品源码 ⇒ `library`
 */
export function 端类型Of(paths: readonly string[]): SurfacePlan {
  const 产品 = 产品路径(paths)
  if (产品.length === 0) return { surfaces: [], skippable: true }

  const surfaces: Surface[] = []
  const 加 = (s: Surface): void => {
    if (!surfaces.includes(s)) surfaces.push(s)
  }
  if (有(产品, /(^|\/)(web|webview|ui|renderer|frontend)\//i) || 有(产品, /\.(tsx|jsx|css|scss)$/i)) 加('web')
  if (有(产品, /(^|\/)(cli|tui)\//i) || 有(产品, /(^|\/)bin\//i) || 有(产品, /(^|\/)scripts\//i)) 加('terminal')
  if (有(产品, /(^|\/)(desktop|electron)\//i)) 加('desktop')
  if (surfaces.length === 0) 加('library')
  return { surfaces, skippable: false }
}

/** 人读（进 `verify` 正文与结论）：`web + terminal` / `SKIP（没有运行时面）`。 */
export function 端类型文案(plan: SurfacePlan): string {
  if (plan.skippable) return 'SKIP（没有运行时面）'
  return plan.surfaces.join(' + ')
}
