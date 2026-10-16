/**
 * `highlight.js/lib/languages/*` 的**类型替身**。
 *
 * 为什么要替、以及为什么不能让官方 d.ts 进来：见 `./highlight-core.ts` 的文件头
 * （一句话：官方类型里有一条 `/// <reference lib="dom" />`，会把 DOM 灌进整个仓的类型程序，
 * 连带把 `packages/protocol` / `packages/server` 的 `fetch` 判红）。
 *
 * 所有语言模块共用这一份（`tsconfig.json` 里用通配 `highlight.js/lib/languages/*` 指向它）——
 * 它们的运行时形态本来就是同一个签名：默认导出一个 `LanguageFn`。
 *
 * `LanguageFn` 在这里**再导出**一次，是为了让 `./markdown.ts` 能只从「它真正 import 的那个模块」
 * 拿到类型（而不是绕过 `paths` 去够 `./highlight-core.ts`）—— 两边对得上，读起来才不别扭。
 */
export type { LanguageFn } from './highlight-core.ts'

import type { LanguageFn } from './highlight-core.ts'

/**
 * 与 `highlight.js/lib/languages/<lang>` 的默认导出同形。
 *
 * **这一行永远跑不到**：`paths` 只影响 `tsc`，运行时取的是 npm 包里真的那个语言包。
 * 理由与 `./highlight-core.ts` 的同名说明相同（替身文件在产物里不出现）。
 */
export default undefined as unknown as LanguageFn
