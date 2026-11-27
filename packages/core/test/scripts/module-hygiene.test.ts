import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  MIN_文件数, MIN_包数, 判定, 包名, 收全仓, 解析相对, selfTest, type 包材料 as 材料, type 违规,
} from '../../../../scripts/check-module-hygiene.ts'

/**
 * 模块卫生闸（`G10-09` 的自写半边，`spec/module-hygiene.md`）：**依赖声明 ⇄ 源码 import 双向穷尽**
 * + **消费者检查（孤儿模块）**。这条闸上线**当天就抓出两处真问题**（cli 的 `@daluo/server` 幽灵、
 * core 的 `@daluo/cosmokit` 僵尸）——判据负责让「抓得住」这件事**不靠那天运气**。
 *
 * **P2 的两级口径**也在判据里钉住：workspace 兄弟包按包查；外部 npm 包按**全仓**查
 * （因为 `packages/cli` 的 dependencies 是 `scripts/build.ts` 的 `externalDeps()` 构建期生成的 externals）。
 */
const 仓根 = fileURLToPath(new URL('../../../../', import.meta.url))

const 临时: string[] = []
afterEach(() => {
  for (const d of 临时.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

/** 造一个最小可判的包材料（默认合法）。 */
function 材料(改: Partial<材料> = {}): 材料 {
  return {
    名: '@x/a', 目录: 'packages/a', 声明: ['zod'], 运行时: ['zod'], 可选: [],
    入口: ['packages/a/src/index.ts'],
    源码: ['packages/a/src/index.ts', 'packages/a/src/util.ts'],
    全部: ['packages/a/src/index.ts', 'packages/a/src/util.ts'],
    导入: { 'packages/a/src/index.ts': ['./util.ts', 'zod'], 'packages/a/src/util.ts': [] },
    ...改,
  }
}
function 类(违规: readonly 违规[]): string[] {
  return 违规.map((v) => v.kind)
}

describe('模块卫生：依赖声明 + 消费者检查（G10-09 自写半边）', () => {
  it('★ 当前树上干净：幽灵 0 + 僵尸 0 + 孤儿 0 + 入口都在（零误报是它能进 check 的前提）', () => {
    const 违规 = 判定(收全仓(仓根), (p) => readFileSync(join(仓根, p)) !== undefined)
    expect(违规, `模块卫生有问题：\n${违规.map((v) => `${v.kind}：${v.detail}`).join('\n')}`).toEqual([])
  })

  it('★ 扫描面下限：空集上的「零违规」是真命题，不是检查通过', () => {
    const 包们 = 收全仓(仓根)
    expect(包们.length).toBeGreaterThanOrEqual(MIN_包数)
    expect(包们.reduce((n, p) => n + p.全部.length, 0)).toBeGreaterThanOrEqual(MIN_文件数)
  })

  it('★ P1 幽灵依赖：src 里 import 了没声明的包 ⇒ 红（相对路径 / node: 内建不算）', () => {
    const 坏 = 材料({ 导入: { ...材料().导入, 'packages/a/src/util.ts': ['幽灵包/sub', 'node:fs', './index.ts'] } })
    const v = 判定([坏], () => true)
    expect(类(v)).toContain('unregistered-dep')
    expect(v.find((x) => x.kind === 'unregistered-dep')?.detail).toContain('幽灵包')
    expect(包名('@scope/pkg/a/b')).toBe('@scope/pkg')
    expect(包名('./x.ts')).toBeUndefined()
    expect(包名('node:fs')).toBeUndefined()
  })

  it('★ P2a 僵尸依赖（workspace 兄弟包：按包查）⇒ 红；P2b（外部包：按**全仓**查）也红', () => {
    // 兄弟包声明了却没用
    expect(类(判定([材料({ 声明: ['zod', '@daluo/cosmokit'], 运行时: ['zod', '@daluo/cosmokit'] })], () => true)))
      .toContain('stale-dep')
    // 外部包：全仓都没人用 ⇒ 红
    expect(类(判定([材料({ 声明: ['zod', 'jscpd'], 运行时: ['zod', 'jscpd'] })], () => true))).toContain('stale-dep')
    // **正控**：外部包只要**别的包**在用，就不算僵尸（cli 的 externals 正是这个形态）
    const 别包 = 材料({
      名: '@x/b', 目录: 'packages/b', 声明: ['jscpd'], 运行时: ['jscpd'],
      入口: ['packages/b/src/index.ts'], 源码: ['packages/b/src/index.ts'], 全部: ['packages/b/src/index.ts'],
      导入: { 'packages/b/src/index.ts': ['jscpd'] },
    })
    expect(判定([材料({ 声明: ['zod', 'jscpd'], 运行时: ['zod', 'jscpd'] }), 别包], () => true)).toEqual([])
  })

  it('★ P3 孤儿模块：没人 import 的 src 文件 ⇒ 红（入口 / index.ts / internal.ts 是根，不算孤儿）', () => {
    const 坏 = 材料({ 导入: { 'packages/a/src/index.ts': [], 'packages/a/src/util.ts': [] } })
    const v = 判定([坏], () => true)
    expect(类(v)).toContain('orphan-module')
    expect(v.find((x) => x.kind === 'orphan-module')?.detail).toContain('packages/a/src/util.ts')
    // 正控：`bin`/`main` 指过来的入口（dist/x.js → src/x.ts）不算孤儿 —— CLI 的真入口就是这个形态
    const 有入口 = 材料({
      入口: ['packages/a/src/index.ts', 'packages/a/src/run.ts'],
      源码: ['packages/a/src/index.ts', 'packages/a/src/run.ts'],
      全部: ['packages/a/src/index.ts', 'packages/a/src/run.ts'],
      导入: { 'packages/a/src/index.ts': ['zod'], 'packages/a/src/run.ts': [] },
    })
    expect(判定([有入口], () => true)).toEqual([])
  })

  it('★ P4 入口不存在：exports 指向虚空 ⇒ 红', () => {
    expect(类(判定([材料()], () => false))).toContain('missing-entry')
  })

  /**
   * P5（issue #10）：`node-pty` / `@trycua/cua-driver` 这类**原生/平台二进制**依赖必须是
   * `optionalDependencies`——写进 `dependencies` 就等于「每台机器装它都要 node-gyp」
   * （node-pty 的 prebuilds 只有 darwin/win32，linux 必然现编），headless 容器会用不了。
   *
   * 三条判据缺一不可：①写在 `dependencies` ⇒ 红；②写在 `optionalDependencies` ⇒ **不红**（合规形态）；
   * ③optional 里声明的包被 `import` ⇒ 不算幽灵依赖（否则闸会把人逼回 `dependencies`，正是 ① 防的事）。
   */
  it('★ P5 原生依赖写进 dependencies ⇒ 红（optionalDependencies 才是合规形态）', () => {
    const v = 判定([材料({ 运行时: ['zod', 'node-pty'] })], () => true)
    expect(类(v)).toContain('required-native-dep')
    expect(v.find((x) => x.kind === 'required-native-dep')?.detail).toContain('node-pty')
  })

  it('★ P5 阴性对照：写在 optionalDependencies ⇒ 一个字都不说', () => {
    // 样本里也要**真被 import**：否则 P2b 会按僵尸依赖报（声明了却全仓没人用），那是另一条判据的正确行为
    const 合规 = 材料({
      声明: ['zod', 'node-pty'],
      运行时: ['zod', 'node-pty'],
      可选: ['node-pty'],
      导入: { 'packages/a/src/index.ts': ['./util.ts', 'zod', 'node-pty'], 'packages/a/src/util.ts': [] },
    })
    expect(判定([合规], () => true)).toEqual([])
  })

  it('★ P1 认 optionalDependencies：import 一个只写在 optional 里的包，不是幽灵', () => {
    const 用可选 = 材料({
      声明: ['zod', '@trycua/cua-driver'],
      运行时: ['zod', '@trycua/cua-driver'],
      可选: ['@trycua/cua-driver'],
      导入: { 'packages/a/src/index.ts': ['./util.ts', 'zod', '@trycua/cua-driver'], 'packages/a/src/util.ts': [] },
    })
    expect(判定([用可选], () => true)).toEqual([])
  })

  it('★ 相对说明符解析：`../x.ts` / 同目录 / 目录补 index 都解得对', () => {
    expect(解析相对('packages/a/src/index.ts', './util.ts')).toBe('packages/a/src/util.ts')
    expect(解析相对('packages/a/src/agent/x.ts', '../session/y.ts')).toBe('packages/a/src/session/y.ts')
    expect(解析相对('packages/a/src/index.ts', './agent/tool')).toBe('packages/a/src/agent/tool.ts')
  })

  it('★ 闸自证：坏样本必红、好样本不红', () => {
    expect(selfTest()).toBeUndefined()
  })
})
