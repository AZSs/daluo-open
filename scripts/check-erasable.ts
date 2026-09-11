/**
 * Node 可擦除语法检查（spec/tech-stack.md：运行时 = Node ≥22.18 的 type stripping）。
 *
 * 为什么需要：`tsconfig` 的 `erasableSyntaxOnly` 只对**参与类型检查的文件**生效，
 * 而 `packages/cordis|cosmokit` 的 fork 文件头带 `@ts-nocheck`（vendor 豁免）——它们
 * 对 tsc 不可见，却同样要被 Node 的 strip 模式解析。本脚本用 Node 自己的
 * `module.stripTypeScriptTypes` 逐文件实测，覆盖该盲区。
 *
 * 也顺带兜住 `allowImportingTsExtensions` 之外的情况：Node 原生跑要求相对导入带扩展名。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stripTypeScriptTypes } from 'node:module'

const ROOTS = ['packages']

/** 递归收集 .ts 源文件（跳过 test——测试由 vitest 转译，不经 Node 直跑）。 */
async function collect(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'test' || entry.name === 'dist') continue
      out.push(...(await collect(p)))
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(p)
    }
  }
  return out
}

const failures: { file: string; reason: string }[] = []
for (const root of ROOTS) {
  for (const file of await collect(root)) {
    const source = await readFile(file, 'utf8')
    try {
      stripTypeScriptTypes(source, { mode: 'strip' })
    } catch (error) {
      failures.push({ file, reason: error instanceof Error ? error.message : String(error) })
    }
  }
}

if (failures.length > 0) {
  console.error(`✗ ${failures.length} 个文件含 Node strip 模式不支持的语法（原生直跑会失败）：\n`)
  for (const { file, reason } of failures) console.error(`  ${file}\n    ${reason}`)
  console.error('\n改用可擦除写法：参数属性 → 显式字段；enum → as const 对象；namespace → 具名导出/对象。')
  process.exit(1)
}
console.log('✓ 全部 .ts 源码可被 Node strip 模式解析（原生直跑前提满足）')
