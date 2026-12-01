/**
 * **mod 源码编译**（`X-03` 演进，spec/mods.md 决策 3）：入口打包成一份 CJS。
 *
 * 单文件仍走 `transform`（`编译mod`，测试与旧调用点用）；loader 现在用 `编译mod入口`：
 * esbuild `bundle` 只把**相对 import** 内联（`packages: 'external'` 让裸模块名保持外部引用），
 * 并用 `metafile.inputs` 逐条 realpath 校验输入都在插件包内——`../escape` 与 symlink 逃逸都编译失败。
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
import { buildSync, transformSync, type Loader } from 'esbuild'
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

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

/**
 * **入口打包**（多文件 import 的最小实现）：把 `文件` 连同它用到的**相对 import** 打成一个 CJS。
 * - `packages: 'external'`：裸模块名（`node:*` / npm 包）不解析、保持 `require(...)`——沙箱的
 *   `require` 垫片会给出可读错误（不开模块解析是沙箱的安全边界）。
 * - `metafile.inputs` 逐条 realpath 校验：`../escape` 或包内 symlink 指向包外都算「越出插件包」。
 */
export function 编译mod入口(文件: string, 包根: string): string {
  let 结果: ReturnType<typeof buildSync>
  try {
    结果 = buildSync({
      entryPoints: [文件],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'neutral',
      // 裸模块名保持外部引用（不做 node_modules 解析）；相对 import 才内联
      packages: 'external',
      metafile: true,
      absWorkingDir: 包根,
      target: 'node22',
      jsx: 'transform',
      jsxFactory: '__daluo.h',
      jsxFragment: '__daluo.Fragment',
      sourcemap: false,
      logLevel: 'silent',
    })
  } catch (e) {
    const 错 = e as { errors?: { text?: string; location?: { file?: string; line?: number } }[] }
    const 首 = 错.errors?.[0]
    const 位置 = 首?.location === undefined ? 文件 : `${首.location.file ?? 文件}:${String(首.location.line ?? 0)}`
    throw new Error(首?.text === undefined ? `编译失败：${e instanceof Error ? e.message : String(e)}` : `${位置} ${首.text}`)
  }
  const 真包 = realpathSync(包根)
  for (const 输入 of Object.keys(结果.metafile?.inputs ?? {})) {
    const 绝对 = resolve(包根, 输入)
    let 真 = 绝对
    try {
      真 = realpathSync(绝对)
    } catch {
      // 取不到真实路径就按词法判，交给下面的 relative
    }
    const 相对 = relative(真包, 真)
    if (相对 === '..' || 相对.startsWith(`..${sep}`) || isAbsolute(相对)) {
      throw new Error(`import 越出插件包：${输入}`)
    }
  }
  const 输出 = 结果.outputFiles?.[0]?.text
  if (typeof 输出 !== 'string' || 输出 === '') throw new Error('编译没有产出（esbuild 未返回入口代码）')
  return 输出
}
