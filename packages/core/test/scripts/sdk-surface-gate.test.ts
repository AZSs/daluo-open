import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  闭包, 判定包声明, 判定外壳导入, 判定闭包, 裸导入, 相对导入, 自检,
  MIN_CLOSURE_FILES, MIN_PACKAGES, OPTIONAL_PACKAGES, SHELL_PACKAGES, WHITELIST,
} from '../../../../scripts/check-sdk-surface.ts'

/**
 * **SDK 公共面 / 宿主边界闸**（`B-01`）。对齐 wave 的 `scripts/check-sdk-surface.mjs`：
 * 现场是「为复用两条文案而从桶入口 import ⇒ 宿主把整个 SDK 图连坐进产物 ⇒ 平台包在求值期抛错 ⇒
 * 桌面端与插件装出来打不开」。
 *
 * 判据分两层：①纯函数对坏样本**真的会红**；②受检面不塌陷、自检不是恒真。
 */
const 好文本 = "import { a } from 'node:fs'\nimport { b } from 'zod'\nimport { c } from './c.ts'\n"

describe('说明符抽取', () => {
  it('★ 只收裸导入；相对/绝对不算；副作用 import 也算', () => {
    expect(裸导入(`${好文本}\nimport '@daluo/core/internal'\n`)).toEqual(['node:fs', 'zod', '@daluo/core/internal'])
    expect(相对导入(好文本)).toEqual(['./c.ts'])
  })

  it('★ **多行 import / 动态 import / require 都要抽出来**（行正则会全漏——第一轮审查 P0）', () => {
    expect(裸导入("import {\n  x,\n} from 'lodash'\n")).toEqual(['lodash'])
    expect(裸导入("const m = await import('lodash')\n")).toEqual(['lodash'])
    expect(裸导入("const m = require('lodash')\n")).toEqual(['lodash'])
    expect(裸导入("export * as ns from 'lodash'\n")).toEqual(['lodash'])
  })

  it('★ 注释掉的 import 不算（不能靠一行注释就绕过闸）', () => {
    expect(裸导入("// import { x } from 'lodash'\nconst a = 1\n")).toEqual([])
  })
})

describe('策展面闭包', () => {
  it('★ 白名单外的第三方 ⇒ 红（多一个 = 每个宿主多装一份）', () => {
    const v = 判定闭包({ 文件s: ['a'], 裸: new Map([['lodash', 'a']]) })
    expect(v).toHaveLength(1)
    expect(v[0]!.why).toContain('白名单外的依赖')
  })

  it('★ 可选能力包出现在闭包里 ⇒ 红（必须由宿主注入）', () => {
    for (const 包 of OPTIONAL_PACKAGES) {
      const v = 判定闭包({ 文件s: ['a'], 裸: new Map([[包, 'a']]) })
      expect(v[0]!.why, 包).toContain('必须由宿主注入')
    }
  })

  it('★ 正控：node:* + 白名单 ⇒ 零违规', () => {
    const 裸 = new Map<string, string>([['node:fs', 'a'], ...WHITELIST.map((w) => [w, 'a'] as [string, string])])
    expect(判定闭包({ 文件s: ['a'], 裸 })).toEqual([])
  })

  it('★ 真走闭包：沿相对导入递归，且能看到下一层的裸导入', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-sdk-'))
    try {
      mkdirSync(join(根, 'src'), { recursive: true })
      writeFileSync(join(根, 'src', 'index.ts'), "export { a } from './a.ts'\n")
      writeFileSync(join(根, 'src', 'a.ts'), "import { b } from './b.ts'\nimport 'lodash'\nexport const a = b\n")
      writeFileSync(join(根, 'src', 'b.ts'), 'export const b = 1\n')
      const r = 闭包(join(根, 'src', 'index.ts'))
      expect(r.文件s).toHaveLength(3)
      expect([...r.裸.keys()]).toContain('lodash')
    } finally {
      rmSync(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
})

describe('闭包的边界（越界相对导入 = 违规，不是静默跳过）', () => {
  it('★ 相对导入**越出 core/src** ⇒ 记进 `越界` 并**判违规**（静默跳过 = 绕过判定 1/2/3 的暗道）', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-sdk-esc-'))
    try {
      mkdirSync(join(根, 'src'), { recursive: true })
      mkdirSync(join(根, 'other'), { recursive: true })
      writeFileSync(join(根, 'src', 'index.ts'), "export { a } from '../other/x.ts'\n")
      writeFileSync(join(根, 'other', 'x.ts'), "import '@daluo/lsp'\nexport const a = 1\n")
      const r = 闭包(join(根, 'src', 'index.ts'), join(根, 'src'))
      expect(r.文件s, '越界文件不该进闭包').toHaveLength(1)
      expect((r.越界 ?? []).map((x) => x.说明符)).toEqual(['../other/x.ts'])
      expect(判定闭包(r).some((v) => v.why.includes('越出了策展面根目录'))).toBe(true)
    } finally {
      rmSync(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ 外壳包里的跨包**相对**导入也红（它连裸边都不产生，架构闸看不见）', () => {
    const v = 判定外壳导入('web', "import { x } from '../core/src/x.ts'\n", 'w.ts')
    expect(v.some((x) => x.why.includes('相对路径跨包导入'))).toBe(true)
  })

  /**
   * **根的分隔符与 `resolve` 的产物不一致**（Windows 上必现，2026-12-06 修的那条）：
   * 前缀用 `/` 拼、`node:path.resolve` 在 Windows 上给 `\` ⇒ 每条相对导入都判成越界 ⇒ 闭包只剩入口 1 个文件，
   * 闸以 exit 2（「闸失效」）收场。当时的表现是整条闸在 Windows 上必红，且报的话是「策展面闭包只有 1 个文件」，
   * 看着像仓里的策展面塌了、其实**是闸自己坏了**。
   * 这条判据把根换成另一种分隔符再走一遍闭包 —— POSIX 上是恒真（无 `\` 可换），Windows 上就是回归见证。
   */
  it('★ 根用另一种分隔符给（`\\` ↔ `/`）⇒ 闭包照样跟得进去（闸不许因平台而失效）', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-sdk-sep-'))
    try {
      mkdirSync(join(根, 'src'), { recursive: true })
      writeFileSync(join(根, 'src', 'index.ts'), "export { a } from './a.ts'\n")
      writeFileSync(join(根, 'src', 'a.ts'), 'export const a = 1\n')
      const 另一分隔符 = join(根, 'src').replace(/\\/gu, '/')
      const r = 闭包(join(根, 'src', 'index.ts'), 另一分隔符)
      expect(r.文件s, '分隔符不同不该让根内文件被判成越界').toHaveLength(2)
      expect(r.越界 ?? []).toEqual([])
    } finally {
      rmSync(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
})

describe('外壳导入面', () => {
  it('★ 外壳包（web/protocol）引 `@daluo/core/internal` ⇒ 红', () => {
    for (const 包 of SHELL_PACKAGES) {
      expect(判定外壳导入(包, "import { x } from '@daluo/core/internal'\n", 'f.ts')).toHaveLength(1)
      expect(判定外壳导入(包, "import { x } from '@daluo/core'\n", 'f.ts')).toEqual([])
    }
  })

  it('★ 非外壳包（宿主/能力包）引 internal 是**允许**的（那是宿主与能力包的契约面）', () => {
    expect(判定外壳导入('cli', "import { x } from '@daluo/core/internal'\n", 'f.ts')).toEqual([])
    expect(判定外壳导入('server', "import { x } from '@daluo/core/internal'\n", 'f.ts')).toEqual([])
  })
})

describe('包声明', () => {
  it('★ 库包缺 `sideEffects:false` / 缺 exports / 通配 / 指空 ⇒ 各自红', () => {
    const 目录 = mkdtempSync(join(tmpdir(), 'daluo-sdk-pkg-'))
    try {
      expect(判定包声明({ 包: 'x', 目录, 清单: {} }).some((v) => v.why.includes('sideEffects'))).toBe(true)
      expect(判定包声明({ 包: 'x', 目录, 清单: { sideEffects: false } }).some((v) => v.why.includes('缺 `exports`'))).toBe(true)
      expect(判定包声明({ 包: 'x', 目录, 清单: { sideEffects: false, exports: { './*': './src/*.ts' } } }).some((v) => v.why.includes('通配'))).toBe(true)
      writeFileSync(join(目录, 'i.ts'), 'export const a = 1\n')
      expect(判定包声明({ 包: 'x', 目录, 清单: { sideEffects: false, exports: { '.': './i.ts' } } }), '正控').toEqual([])
      expect(判定包声明({ 包: 'x', 目录, 清单: { sideEffects: false, exports: { '.': './nope.ts' } } }).some((v) => v.why.includes('不存在'))).toBe(true)
    } finally {
      rmSync(目录, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ `private` / `bin` 包不受第 4 条约束（应用包不是被 import 的库）', () => {
    expect(判定包声明({ 包: 'x', 目录: '/nope', 清单: { private: true } })).toEqual([])
    expect(判定包声明({ 包: 'x', 目录: '/nope', 清单: { bin: { x: './dist/x.js' } } })).toEqual([])
  })
})

describe('闸自身', () => {
  it('★ 自检：坏样本都要被判出来（自检不过 ⇒ 退出码 2）', () => {
    expect(自检()).toBe(true)
  })

  it('★ 受检面下限：闭包文件数与包数都有下限', () => {
    expect(MIN_CLOSURE_FILES).toBeGreaterThan(100)
    expect(MIN_PACKAGES).toBeGreaterThan(5)
  })

  it('★ 真跑：真仓 ⇒ 0；**夹具里删掉 core 的 sideEffects ⇒ 1**（真变异，不是手记）', () => {
    const 脚本 = join(process.cwd(), 'scripts', 'check-sdk-surface.ts')
    const 跑 = (cwd: string): number => {
      try {
        execFileSync('node', [脚本], { cwd, stdio: 'pipe' })
        return 0
      } catch (error) {
        return (error as { status?: number }).status ?? -1
      }
    }
    expect(跑(process.cwd()), '真仓必须绿').toBe(0)

    /**
     * 夹具：core 的策展闭包要撑过下限（`MIN_CLOSURE_FILES`），包数也要够——否则闸会以 **exit 2**
     * （闸失效）而不是 **1**（违规）退出，那这条判据就证不到「删 sideEffects 会红」。
     */
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-sdk-mut-'))
    try {
      mkdirSync(join(根, 'packages', 'core', 'src'), { recursive: true })
      const 导出s: string[] = []
      for (let i = 0; i < MIN_CLOSURE_FILES + 5; i += 1) {
        // 前三个文件带上**白名单内**的裸导入：闭包要撑过「裸导入数下限」，否则闸以 2（失效）退出
        const 头 = i === 0 ? "import { a } from 'node:fs'\n" : i === 1 ? "import { z } from 'zod'\n" : i === 2 ? "import { Context } from '@daluo/cordis'\n" : ''
        writeFileSync(join(根, 'packages', 'core', 'src', `f${i}.ts`), `${头}export const x = 1\n`)
        导出s.push(`export * from './f${i}.ts'`)
      }
      writeFileSync(join(根, 'packages', 'core', 'src', 'index.ts'), `${导出s.join('\n')}\n`)
      // 违规点：core 声明里**没有** sideEffects
      writeFileSync(join(根, 'packages', 'core', 'package.json'), `${JSON.stringify({ name: '@daluo/core', exports: { '.': './src/index.ts' } }, null, 2)}\n`)
      for (let i = 0; i < MIN_PACKAGES + 2; i += 1) {
        mkdirSync(join(根, 'packages', `p${i}`, 'src'), { recursive: true })
        writeFileSync(join(根, 'packages', `p${i}`, 'package.json'), `${JSON.stringify({ name: `@daluo/p${i}`, private: true }, null, 2)}\n`)
        writeFileSync(join(根, 'packages', `p${i}`, 'src', 'x.ts'), 'export const a = 1\n')
      }
      expect(跑(根), '删掉 sideEffects ⇒ 违规（1），不是闸失效（2）').toBe(1)
    } finally {
      rmSync(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  }, 60_000)
})
