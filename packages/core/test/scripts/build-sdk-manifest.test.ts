import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { externalDepsOfCore, optionalDepsOfCore, rewriteVendoredSpecifiers, 发布manifestOf } from '../../../../scripts/build-sdk.ts'

/**
 * `scripts/build-sdk.ts` 的**发布 manifest**（`spec/tech-stack.md`「可选依赖」节，GitHub issue #10 的回归）。
 *
 * **这条闸是补出来的**：把 `node-pty` / `@trycua/cua-driver` 挪进 `optionalDependencies` 时，
 * `build-sdk` 只抄 `dependencies`——于是 `@daluo/core` 的发布物**根本不声明** node-pty，
 * 消费者装完终端静默降级（`loadPty()` 返回 null，产品照跑不报错）。
 * 当时是 `verify:sdk` 的真 PTY 探针抓到的（端到端、慢）；本文件是**快判据**，让下一次改这两行时
 * 几毫秒内就红，而不是等一次完整发布验证。
 *
 * **期望值不抄实现**：清单从 `packages/core/package.json` 现读（那才是声明的地方），
 * 产物从 `发布manifestOf` 拿——两边独立，哪边单方面改都会红。
 */
const 仓根 = fileURLToPath(new URL('../../../../', import.meta.url))
const 读manifest = (相对: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(仓根, 相对), 'utf8')) as Record<string, unknown>

const 源 = 读manifest('packages/core/package.json')
const 源可选 = (源.optionalDependencies ?? {}) as Record<string, string>

describe('SDK 发布 manifest（dist/package.json 的唯一真相）', () => {
  it('★ 可选依赖逐字抄进发布物（源有什么抄什么——core 的可选面 2026-11-05 起为空）', () => {
    const 出 = 发布manifestOf({ pkg: 源, dependencies: externalDepsOfCore(), optionalDependencies: optionalDepsOfCore() })
    // 内核边界收敛第 2、3 刀后，core 自身不再声明可选原生依赖（node-pty 随 @daluo/terminal、
    // @trycua/cua-driver 随 @daluo/computer-use 各自发布）。SDK 的 core 发布物 optional 面为空
    // ⇒ dist manifest 不写这个字段（下面的阴性对照钉同一条）；「漏抄 ⇒ 消费者装不到」的守卫
    // 转为：清单与源逐字同源（有则同有、无则同无），而不是点名某个包。
    expect(出.optionalDependencies ?? {}).toEqual(源可选) // ★ 同一份清单，不是手抄的第二份
  })

  it('★ 阴性对照：源里没有可选依赖 ⇒ 发布物不写这个字段（不留空对象）', () => {
    const 出 = 发布manifestOf({ pkg: { name: '@daluo/x', version: '1.0.0' }, dependencies: { zod: '^4.0.0' } })
    expect('optionalDependencies' in 出).toBe(false)
    expect(出.dependencies).toEqual({ zod: '^4.0.0' })
  })

  it('★ `optionalDepsOfCore()` 从真 manifest 取，且剔掉 workspace 包（`@daluo/*` 由 esbuild 内联）', () => {
    expect(Object.keys(optionalDepsOfCore()).sort()).toEqual(Object.keys(源可选).filter((n) => !n.startsWith('@daluo/')).sort())
  })

  it('★ 发布字段一个不少（engines 是唯一有运行时后果的那个）', () => {
    const 出 = 发布manifestOf({ pkg: 源, dependencies: externalDepsOfCore(), optionalDependencies: optionalDepsOfCore() })
    expect(出.engines).toEqual(源.engines)
    expect(出.main).toBe('./index.js')
    expect((出.exports as Record<string, unknown>)['./package.json']).toBe('./package.json')
  })
})

/**
 * 声明树里的 vendored 说明符改写（`spec/tech-stack.md`「vendor 的运行时内联了、声明没内联」）。
 *
 * **这条闸是补出来的**（2026-11-10，0.2.0 发布后验收）：`@daluo/cordis` / `@daluo/cosmokit` 的
 * **运行时**被 esbuild 内联进 `index.js`，`.d.ts` 里却留着裸说明符——那两个包 npm 上不存在，
 * 消费者默认 `tsc`（`skipLibCheck: false`）就是 12 条 `TS2307`。`verify:sdk` 是端到端慢判据，
 * 本文件锁纯函数本身：**每层目录都要算出正确的相对深度**（dist 根 / 子目录 / vendor 内部）。
 */
describe('rewriteVendoredSpecifiers（bare → dist/vendor 的相对路径）', () => {
  const 建树 = (files: Record<string, string>): string => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-vendor-'))
    for (const [相对, 内容] of Object.entries(files)) {
      mkdirSync(dirname(join(根, 相对)), { recursive: true })
      writeFileSync(join(根, 相对), 内容)
    }
    return 根
  }

  it('★ 三层深度各自算对（根 / 子目录 / vendor 内部）', () => {
    const 根 = 建树({
      'index.d.ts': "export { Context, Service } from '@daluo/cordis'\n",
      'agent/runner.d.ts': "import type { Context } from '@daluo/cordis'\n",
      'vendor/cordis/src/fiber.d.ts': "import type { Awaitable } from '@daluo/cosmokit'\nimport type { StandardSchemaV1 } from '@standard-schema/spec'\n",
    })
    try {
      expect(rewriteVendoredSpecifiers(根)).toBe(4)
      expect(readFileSync(join(根, 'index.d.ts'), 'utf8')).toContain("from './vendor/cordis/src/index.js'")
      expect(readFileSync(join(根, 'agent/runner.d.ts'), 'utf8')).toContain("from '../vendor/cordis/src/index.js'")
      const fiber = readFileSync(join(根, 'vendor/cordis/src/fiber.d.ts'), 'utf8')
      expect(fiber).toContain("from '../../cosmokit/src/index.js'")
      expect(fiber).toContain("from '../../standard-schema-spec/index.js'")
    } finally {
      rmSync(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ 阴性对照：外部依赖与 node 内置一个都不动（它们本来就该裸着）', () => {
    const 根 = 建树({ 'index.d.ts': "import { z } from 'zod'\nimport { readFileSync } from 'node:fs'\n" })
    try {
      expect(rewriteVendoredSpecifiers(根)).toBe(0)
      expect(readFileSync(join(根, 'index.d.ts'), 'utf8')).toContain("from 'zod'")
      expect(readFileSync(join(根, 'index.d.ts'), 'utf8')).toContain("from 'node:fs'")
    } finally {
      rmSync(根, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })
})

/**
 * `B-01` 第一轮审查 P0：**`sideEffects: false` 必须出现在发布物里**。
 *
 * 源码树那份写了不算数——宿主装到的是 `dist/package.json`（发布物的唯一真相）。
 * 漏抄 = 打包器拿不到「这张图可以摇」的信号，wave 那次「整个 SDK 图连坐进产物」的问题照样在。
 */
describe('发布 manifest 的 sideEffects（B-01）', () => {
  it('★ 源 manifest 写了 `sideEffects: false` ⇒ 发布物里必须有（且布尔为 false）', () => {
    expect(源.sideEffects, 'packages/core/package.json 必须声明 sideEffects:false').toBe(false)
    const 产物 = 发布manifestOf({ pkg: { ...源, sideEffects: false }, dependencies: {} })
    expect(产物.sideEffects).toBe(false)
  })

  it('★ 源 manifest **没写** ⇒ 发布物里也不许凭空冒出来（不编造声明）', () => {
    const 产物 = 发布manifestOf({ pkg: { name: '@daluo/x', version: '0.0.0' }, dependencies: {} })
    expect('sideEffects' in 产物).toBe(false)
  })
})
