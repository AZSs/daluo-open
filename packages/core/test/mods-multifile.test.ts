import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createModManager } from '../src/mods/manager.ts'

/**
 * **多文件相对 import**（AC-39）：入口在编译期把相对 import 打包内联。
 * 判据钉五件事：嵌套 import 真跑通、helper 不算 mod、包外（含 symlink）编译失败、
 * 裸模块保持外部引用并给出可读错误、CJS `require` 相对路径也能内联。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 包(文件s: Record<string, string>, manifest: Record<string, unknown>): Promise<string> {
  const 根 = await mkdtemp(join(tmpdir(), 'daluo-multi-'))
  dirs.push(根)
  await writeFile(join(根, 'plugin.json'), JSON.stringify(manifest), 'utf8')
  for (const [相对, 内容] of Object.entries(文件s)) {
    const 目标 = join(根, 相对)
    await mkdir(join(目标, '..'), { recursive: true })
    await writeFile(目标, 内容, 'utf8')
  }
  return 根
}

describe('多文件相对 import（AC-39）', () => {
  it('[AC-39] ★ 嵌套 import（TS→TS→TSX）真跑通；helper 不算 mod', async () => {
    const 根 = await 包({
      'entry.tsx': `import { 标题 } from './lib/text.ts'
import { 数字 } from './lib/deep.ts'
module.exports.register = function ($) {
  $.ui.设状态带(<Text>{标题 + 数字}</Text>)
}
`,
      'lib/text.ts': `import { 数字 } from './deep.ts'
export const 标题 = 'ok'
export const 合计 = 数字
`,
      'lib/deep.ts': 'export const 数字 = 42\n',
    }, { name: 'multi', mods: ['entry.tsx'] })
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toEqual(['entry.tsx'])
    expect(m.坏掉).toEqual([])
    expect(m.树s().get('entry.tsx')).toMatchObject({ type: 'Text', text: 'ok42' })
  })

  it('[AC-39] ★ CJS require(\'./x\') 也内联；.js 与 .ts 混用', async () => {
    const 根 = await 包({
      'entry.js': `const { v } = require('./lib/util')
module.exports.register = function ($) { $.ui.status('v=' + v) }
`,
      'lib/util.ts': 'export const v = 7\n',
    }, { name: 'cjs', mods: ['entry.js'] })
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.状态行s()).toEqual(['v=7'])
  })

  it('[AC-39] ★ 相对路径越出插件包 ⇒ 编译失败、不加载', async () => {
    const 外 = await mkdtemp(join(tmpdir(), 'daluo-outside-'))
    dirs.push(外)
    await writeFile(join(外, 'outside.ts'), 'export const x = 1\n', 'utf8')
    const 根 = await 包({}, { name: 'escape', mods: ['entry.ts'] })
    const 相对 = relative(根, join(外, 'outside.ts')).split('\\').join('/')
    await writeFile(join(根, 'entry.ts'), `import { x } from '${相对}'
module.exports.register = function ($) { $.ui.status(String(x)) }
`, 'utf8')
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toEqual([])
    expect(m.坏掉[0]?.原因).toContain('越出插件包')
  })

  it('[AC-39] ★ 包内 symlink 指向包外 ⇒ 编译失败（realpath 判定）', async () => {
    const 根 = await 包({ 'entry.ts': "import { x } from './lib/evil.ts'\nmodule.exports.register = function ($) { $.ui.status(String(x)) }\n" }, { name: 'link', mods: ['entry.ts'] })
    const 外 = await mkdtemp(join(tmpdir(), 'daluo-outside-'))
    dirs.push(外)
    await writeFile(join(外, 'evil.ts'), 'export const x = 1\n', 'utf8')
    await mkdir(join(根, 'lib'), { recursive: true })
    await symlink(join(外, 'evil.ts'), join(根, 'lib', 'evil.ts'))
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toEqual([])
    expect(m.坏掉[0]?.原因).toContain('越出插件包')
  })

  it('[AC-39] ★ 打包路径下 `export default function register` 仍被拒（只支持具名 register）', async () => {
    const 根 = await 包({
      'entry.ts': 'export default function register($) { $.ui.status("x") }\n',
    }, { name: 'default', mods: ['entry.ts'] })
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toEqual([])
    expect(m.坏掉[0]?.原因).toContain('只支持具名 register')
  })

  it('[AC-39] ★ 裸模块名保持外部引用：运行到 require 报「没有 require」', async () => {
    const 根 = await 包({
      'entry.ts': `import fs from 'node:fs'
module.exports.register = function ($) { $.ui.status(typeof fs) }
`,
    }, { name: 'bare', mods: ['entry.ts'] })
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toEqual([])
    expect(m.坏掉[0]?.原因).toContain('没有 require')
  })
})
