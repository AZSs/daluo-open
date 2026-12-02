/**
 * **CC 社区入口编译**（spec/mods-cc.md）：社区模块用无扩展名相对 import / TS，
 * Node ESM 不能直接跑；与自有 mods 一样走 esbuild **打成单文件 ESM**，再以 data URL 导入。
 *
 * 边界：只内联相对 import；裸模块名会尝试解析（官方 type-only 的 `claude-code` 被擦除），
 * 解析不了就编译失败并点名；所有输入必须落在插件包内（realpath 校验）。
 */
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

import { buildSync } from 'esbuild'

export function 编译Cc入口(文件: string, 包根: string): string {
  const 根 = realpathSync(resolve(包根))
  const 入口 = isAbsolute(文件) ? 文件 : resolve(根, 文件)
  let 结果
  try {
    结果 = buildSync({
      entryPoints: [入口],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      write: false,
      absWorkingDir: 根,
      metafile: true,
      logLevel: 'silent',
      outfile: 'cc-mod.mjs',
    })
  } catch (e) {
    const 首 = (e as { errors?: { text?: string; location?: { file?: string; line?: number } }[] }).errors?.[0]
    if (首 !== undefined) {
      const 位置 = 首.location?.file === undefined ? '' : `${首.location.file}${首.location.line === undefined ? '' : `:${String(首.location.line)}`} `
      throw new Error(`CC 编译失败：${位置}${首.text ?? '未知错误'}`)
    }
    throw new Error(`CC 编译失败：${e instanceof Error ? e.message : String(e)}`)
  }
  for (const 输入 of Object.keys(结果.metafile?.inputs ?? {})) {
    const 绝对 = isAbsolute(输入) ? 输入 : resolve(根, 输入)
    let 真: string
    try { 真 = realpathSync(绝对) } catch { continue }
    const 相对 = relative(根, 真)
    if (相对.startsWith('..') || isAbsolute(相对)) throw new Error(`CC import 越出插件包：${输入}`)
  }
  const 产物s = 结果.outputFiles ?? []
  const js = 产物s.find((f) => f.path.endsWith('.mjs') || f.path.endsWith('.js')) ?? (产物s.length === 1 ? 产物s[0] : undefined)
  if (js === undefined) throw new Error('CC 编译没有产出 JS')
  // 官方视图用 classic JSX（`@jsx h`）：h/Fragment 由 CC 运行时提供，我们在模块作用域里注入等价实现
  return `const h = (type, props, ...children) => {
  const p = { ...(props ?? {}) }
  if (children.length === 1) p.children = children[0]
  else if (children.length > 1) p.children = children
  return typeof type === 'function' ? type(p) : { type, ...p }
}
const Fragment = (p) => p && p.children !== undefined ? p.children : null
` + js.text
}
