import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { externalDeps } from '../../../../scripts/build.ts'

/**
 * `scripts/build.ts` 的**外部依赖分组**（`spec/tech-stack.md`「可选依赖」节，GitHub issue #10）。
 *
 * 这条判据守的是「安装面」这个决策的另一半：P5（`check-module-hygiene.ts`）管**源码树**的
 * manifest，这里管**构建期同步**——`externalDeps()` 把各包依赖并集分组，`syncCliDependencies`
 * 写回 `packages/cli/package.json`。写错一处，`--omit=optional` 就白省了（用户以为瘦安装了，
 * 实际 manifest 仍要求 node-pty ⇒ 容器里照样 node-gyp）。
 *
 * **期望值不抄实现**：版本号从**声明它的那份 manifest** 现读（node-pty 在 core，
 * `@trycua/cua-driver` 在 computer-use——2026-11-05 拆能力包时跟着搬过去的），
 * 分组结论从 `externalDeps()` 拿——两边独立，哪边单方面改都会红。
 */
const 仓根 = fileURLToPath(new URL('../../../../', import.meta.url))
const 读manifest = (相对: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(仓根, 相对), 'utf8')) as Record<string, unknown>
const 键 = (o: unknown): string[] => Object.keys((o ?? {}) as Record<string, string>)

describe('构建期外部依赖分组（node-pty / @trycua 是 optional）', () => {
  it('★ 两个原生依赖落在 optionalDependencies，且不在 dependencies 里', async () => {
    const 组 = await externalDeps()
    expect(键(组.optionalDependencies).sort()).toEqual(['@trycua/cua-driver', 'node-pty'])
    expect(键(组.dependencies)).not.toContain('node-pty')
    expect(键(组.dependencies)).not.toContain('@trycua/cua-driver')
  })

  it('★ 版本号来自声明它的 manifest（terminal 的 node-pty / computer-use 的 @trycua），不是另写的常量', async () => {
    const 组 = await externalDeps()
    const terminal = 读manifest('packages/terminal/package.json') as {
      optionalDependencies?: Record<string, string>
    }
    const computerUse = 读manifest('packages/computer-use/package.json') as {
      optionalDependencies?: Record<string, string>
    }
    expect(组.optionalDependencies['node-pty']).toBe(terminal.optionalDependencies?.['node-pty'])
    expect(组.optionalDependencies['@trycua/cua-driver']).toBe(computerUse.optionalDependencies?.['@trycua/cua-driver'])
  })

  it('★ 两组不重叠：同时在两处声明的按**必需**算（强声明赢，装不上不能跑就别假装可选）', async () => {
    const 组 = await externalDeps()
    const 交集 = 键(组.dependencies).filter((n) => 键(组.optionalDependencies).includes(n))
    expect(交集).toEqual([])
  })

  it('★ 写回结果同源：cli 的 manifest 与 `externalDeps()` 逐字一致（构建期生成，不许手改）', async () => {
    const 组 = await externalDeps()
    const cli = 读manifest('packages/cli/package.json') as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    expect(cli.optionalDependencies).toEqual(组.optionalDependencies)
    expect(cli.dependencies).toEqual(组.dependencies)
  })
})
