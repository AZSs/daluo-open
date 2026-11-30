/**
 * **mod 源码编译**（`X-03` 演进，spec/mods.md 决策 3）：把 TSX / TS / ESM 逐文件转成 CJS。
 *
 * 为什么是 esbuild 的 `transform`（逐文件、不打包）：
 * - mod 是 **agent 进程内**的可信扩展（与 hooks / MCP 同层），不是 webview 里的第三方代码；
 * - 逐文件编译的报错天然带 `sourcefile`，一个坏 mod 只坏它自己；
 * - 不打包、不解析 `node_modules`：**本期不支持多文件**（相对 import 不会被递归编译，沙箱也没有
 *   CJS `require` 解析器）；这是下一刀，spec 边界里如实写。
 *
 * **JSX 用 classic pragma**（`__daluo.h` / `__daluo.Fragment`）：`__daluo` 由沙箱在 context 内造，
 * 宿主不往 context 里塞任何函数（第一轮审查 P1-3 的逃逸面）。
 */
import { transformSync, type Loader } from 'esbuild'

/** 认的**源码**扩展名（编译前）。 */
export const MOD_SOURCE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'] as const
export type ModSourceExtension = (typeof MOD_SOURCE_EXTENSIONS)[number]

const LOADER: Record<ModSourceExtension, Loader> = {
  '.tsx': 'tsx',
  '.ts': 'ts',
  '.jsx': 'jsx',
  '.js': 'js',
  // `.mjs` / `.cjs` 都按 js 读，`format: 'cjs'` 会把 ESM 语法转成 CJS（`export` 不再是错误）
  '.mjs': 'js',
  '.cjs': 'js',
}

/**
 * 编译一个 mod 文件。**失败就抛**（loader 会记成「这个 mod 坏了」，不拖垮别人）。
 *
 * `target: node22` 与仓里的运行时下限一致；不做 minify（报错行号要对得上源码）。
 */
export function 编译mod(源码: string, 文件: string): string {
  const 扩展 = MOD_SOURCE_EXTENSIONS.find((ext) => 文件.endsWith(ext))
  if (扩展 === undefined) {
    throw new Error(`不认识的 mod 扩展名：${文件}（只收 ${MOD_SOURCE_EXTENSIONS.join(' / ')}）`)
  }
  return transformSync(源码, {
    loader: LOADER[扩展],
    format: 'cjs',
    target: 'node22',
    jsx: 'transform',
    jsxFactory: '__daluo.h',
    jsxFragment: '__daluo.Fragment',
    sourcefile: 文件,
    // 不生成 sourcemap：mod 的报错只需要「哪个文件、哪一行」，栈由 vm 的 filename 带
    sourcemap: false,
  }).code
}
