/**
 * `highlight.js` 的**类型替身**（`highlight-core`）。**只替类型，不替运行时** ——
 * 跑的还是真的 highlight.js（见下）。
 *
 * **为什么非要替**：官方 `highlight.js/types/index.d.ts` 第 4 行是 `/// <reference lib="dom" />`
 * （上游本意是「给没开 DOM 的 Node 消费者补类型」）。但 `/// <reference lib>` 是**全局**的：
 * 程序里只要有**任何一个**文件 import 到 highlight.js，整个仓的类型程序就被灌进 `lib.dom` ——
 * `fetch` / `RequestInit` / `BodyInit` / `Response` 从 Node(undici) 版本悄悄换成 DOM 版本，
 * 于是 `packages/protocol`、`packages/server` 里「把 Buffer / Uint8Array 交给 fetch」的调用
 * 集体报 `Uint8Array<ArrayBufferLike> is not assignable to BodyInit`（**实测 4 处**）。
 * 报错的地方离肇事点十万八千里，看报错的人不可能猜到是一个**语法高亮库**干的。
 *
 * 本仓 `lib` 只要 `["ESNext"]`（Node-only，见 `tsconfig.base.json`），DOM 是**不该进来**的：
 * 一旦进来，`document` / `window` 也会开始 typecheck，Node 侧与浏览器侧的类型就再也分不清。
 * 所以根 `tsconfig.json` 用 `paths` 把 highlight.js 的**类型入口**改成这一份与
 * `./highlight-language.ts` —— 运行时一行不动（它在 external 名单里，产物照常
 * `import "highlight.js/lib/core"`；实测 `paths` 对 esbuild 不生效、产物字节数不变）。
 *
 * **为什么是个 `.ts` 而不是 `.d.ts`**：`check:hygiene` 的孤儿模块判据只认「被相对路径 import 的
 * `.ts`」，`.d.ts` 天然判不了（也没法 `import ... from './x.d.ts'`）⇒ 写成 `.ts` 并由
 * `./markdown.ts` 显式 `import type` 掉，类型替身才有「真消费方」，闸才说得清。
 *
 * **我们只用到四样**（见 `./markdown.ts`）：`registerLanguage` / `getLanguage` /
 * `highlight` / `highlightAuto`，所以替身只写这四样，不抄整个 API。
 *
 * **漂移风险如实记**：官方签名变了，这份替身不会自己跟。兜住它的不是这段注释，而是
 * `packages/cli/test/tui-highlight.test.ts` —— 那组用例在**运行时**真跑这四样，
 * 签名写错编译就红、行为变了测试就红（也看住 `tsconfig.json` 的那段 `paths`，防止它被顺手删掉）。
 */

/** 一个语言定义的工厂（`highlight.js/lib/languages/*` 的默认导出）。 */
export type LanguageFn = (hljs?: HLJSApi) => unknown

/** `highlight()` / `highlightAuto()` 的结果（只列我们会读的字段）。 */
export interface HighlightResult {
  /** 已转义的 HTML 片段（标记用 `hljs-*` class，本地再映射成 ANSI）。 */
  value: string
  /** 实际用到的语言（`highlightAuto` 时才知道）。 */
  language?: string
  relevance: number
}

export interface HighlightOptions {
  language: string
  /** 遇到不合法语法是抛错还是标 `illegal`（不给就按 hljs 自身行为）。 */
  ignoreIllegals?: boolean
}

export interface HLJSApi {
  registerLanguage: (name: string, language: LanguageFn) => void
  /** 未注册的语言返回假值——调用方据此「原样返回、不打日志」。 */
  getLanguage: (name: string) => unknown
  highlight: (code: string, options: HighlightOptions) => HighlightResult
  highlightAuto: (code: string, languageSubset?: readonly string[]) => HighlightResult
}

/**
 * 与 `highlight.js/lib/core` 的默认导出同形。
 *
 * **这一行永远跑不到**：`paths` 只影响 `tsc`，运行时 `import hljs from 'highlight.js/lib/core'`
 * 取的是 npm 包里真的那个（本文件在产物里不出现）。写成 `undefined as unknown as` 是因为
 * 「一个真值默认导出」在类型上必须存在；`declare const` 那种写法在 `.ts` 里会留下一句
 * 引用未定义变量的 emit，反而更脏。
 */
export default undefined as unknown as HLJSApi
