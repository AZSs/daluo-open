import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  抽说明符,
  打包级边,
  读导出表,
  判定边,
  判定环,
  判定全部,
  判定棘轮,
  selfTest,
  层号,
  type ArchitecturePolicy,
  type PackageEdge,
} from '../../../../scripts/check-architecture.ts'

/**
 * 闸：`check:architecture`（`scripts/check-architecture.ts`，spec/architecture-guard.md）——
 * **架构边界闸**：包与包之间谁可以 import 谁。
 *
 * 为什么值得有这条闸：**跨包**依赖方向此前**没有任何机械阻力**（`spec/no-second-truth.md:166`
 * 明确把「跨包」排除在它自己之外），而 `spec/source-budget.md:127` 把这件事推迟给了本条。
 *
 * 判据形态照 `packages/core/test/scripts/source-budget.test.ts`（同族闸的既有范式）：
 * **起真子进程跑闸断言退出码** + **调导出的纯函数断言判定**；fixture 一律用临时目录，
 * 不依赖本仓现状。★ = 最关键的那几条。
 */

const 脚本 = join(process.cwd(), 'scripts', 'check-architecture.ts')

function runGate(args: string[] = [], cwd = process.cwd()): { code: number; out: string } {
  try {
    const out = execFileSync('node', [脚本, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

/** 一条包级边；缺省值只为把用例写短，需要点名的用例一律显式给 `file`/`spec`。 */
function 边(from: string, to: string, over: Partial<PackageEdge> = {}): PackageEdge {
  return { from, to, subpath: '.', file: `packages/${from}/src/x.ts`, spec: `@daluo/${to}`, ...over }
}

/** 合法策略骨架（两个包 `a` 在层 0、`b` 在层 1）——各用例只覆盖自己关心的那一处。 */
function 策略(over: Partial<ArchitecturePolicy> = {}): ArchitecturePolicy {
  return { layerOrder: ['a', 'b'], forbiddenDeps: ['effect'], notes: [], ...over }
}

const 导出表: Record<string, string[]> = { a: ['.'], b: ['.'], core: ['.', './internal', './package.json'] }

const 临时目录 = join(tmpdir(), 'daluo-arch')
const 待清: string[] = []
async function 造树(files: Record<string, string>): Promise<string> {
  await mkdir(临时目录, { recursive: true })
  const root = await mkdtemp(join(临时目录, 'run-'))
  待清.push(root)
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel)
    await mkdir(join(p, '..'), { recursive: true })
    await writeFile(p, text)
  }
  return root
}

/**
 * 够过扫描面下限（包 ≥ 6 / 边 ≥ 5 / 文件 ≥ 200）**且合规**的一小片仓：
 * 每包 40 份源文件、每包各带 `package.json`（否则 `读导出表` 得 0 个包 ⇒ 闸判自己失效）；
 * 依赖一律指向**更低层**的包（`cosmokit`/`protocol` 是叶子，不依赖任何包）。
 */
function 足量源文件(): Record<string, string> {
  const 出: Record<string, string> = {}
  const 依赖: Record<string, string> = { cordis: 'cosmokit', core: 'cordis', server: 'core', cli: 'server' }
  for (const 包 of ['cosmokit', 'protocol', 'cordis', 'core', 'server', 'cli']) {
    出[`packages/${包}/package.json`] = `${JSON.stringify({ name: `@daluo/${包}`, exports: { '.': './src/index.ts' } })}\n`
    const dep = 依赖[包]
    for (let i = 0; i < 40; i++) {
      出[`packages/${包}/src/f${i}.ts`] =
        dep === undefined ? `export const x${i} = ${i}\n` : `import { Context } from '@daluo/${dep}'\nexport const x${i} = Context\n`
    }
  }
  return 出
}
const 策略文件 = (层序: string[]): string =>
  `${JSON.stringify({ layerOrder: 层序, forbiddenDeps: ['effect'], notes: [] }, null, 2)}\n`

afterEach(async () => {
  // P5 那几条 fixture 里**真跑 git**：git 可能还有后台写（gc/fsmonitor）落在 `.git` 上，
  // 这时 rmdir 会撞 ENOTEMPTY（全量并发下实测偶发）。`maxRetries` 是 Node 针对这组错误码
  // （ENOTEMPTY/EBUSY/EPERM…）的官方退避重试，不是把失败当成功。
  while (待清.length > 0) await rm(待清.pop() as string, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('闸：架构边界闸', () => {
  it('★ 当前树上干净：退出码 0（零误报是这条闸能进 check 的前提）', () => {
    const r = runGate()
    expect(r.code, '健康树必须绿（闸误报会挡住提交，比漏报更糟）').toBe(0)
    expect(r.out, '报出扫了几个包 / 几条包级边 / 几份源文件（防「空集上的真命题」）').toMatch(/已扫 \d+ 个包/)
    expect(r.out).toMatch(/\d+ 条包级边/)
    expect(r.out).toMatch(/\d+ 个源文件/)
  })

  it('★ 注释不产生边：注释里的 `@daluo/*` 不算依赖（合成样本 + 真源码各钉一次）', () => {
    expect(抽说明符("// 见 @daluo/core 的说明\nimport { Context } from '@daluo/cordis'\nexport const x = Context\n")).toEqual([
      '@daluo/cordis',
    ])
    // 真源码：`packages/core/src/index.ts` 的注释里就写着 `@daluo/core` —— 若注释算数，这里会凭空多出自我边
    const 自我边 = 打包级边(process.cwd()).filter((e) => e.from === e.to)
    expect(自我边.map((e) => `${e.file}: ${e.spec}`), '注释不是依赖：不许有条目自己指向自己的边').toEqual([])
  })

  it('★ 正例对照：真源码里抽得出 `@daluo/*` 包级边，且有一条是 `core` 的 `./internal`（P3 的输入非空）', () => {
    const 边s = 打包级边(process.cwd())
    expect(边s.length).toBeGreaterThanOrEqual(5)
    expect(边s.some((e) => e.to === 'core' && e.subpath === './internal')).toBe(true)
  })

  it('★ P0 未声明层：边的任一端不在 `layerOrder` 里 ⇒ 违规，且点名', () => {
    const 目标 = 判定边([边('a', 'zzz')], 策略(), 导出表)
    expect(目标.some((x) => x.kind === 'undeclared-package')).toBe(true)
    expect(目标.map((x) => x.detail).join('\n')).toContain('zzz')

    const 来源 = 判定边([边('yyy', 'a')], 策略(), 导出表)
    expect(来源.some((x) => x.kind === 'undeclared-package')).toBe(true)
    expect(来源.map((x) => x.detail).join('\n')).toContain('yyy')
  })

  it('★ P1 层序越界：只能严格下行；上行违规，且与「未声明层」是两条不同的判定', () => {
    expect(判定边([边('b', 'a')], 策略(), 导出表), '下行是唯一合法方向').toEqual([])
    const 上行 = 判定边([边('a', 'b')], 策略(), 导出表)
    expect(上行.filter((x) => x.kind === 'layer-order')).toHaveLength(1)
    expect(上行[0]?.detail, '要指出是哪条边、两端的层号').toContain('层 0')
    expect(上行[0]?.detail).toContain('层 1')

    const 未声明 = 判定边([边('a', 'zzz')], 策略(), 导出表)
    expect(未声明.some((x) => x.kind === 'layer-order'), '未声明层不产生 layer-order').toBe(false)
  })

  it('★ P2 依赖成环：包级图有环 ⇒ 违规并打印环路径', () => {
    const p = 策略()
    expect(判定环([边('b', 'a')], p)).toEqual([])
    const 环 = 判定环([边('a', 'b'), 边('b', 'a')], p)
    expect(环, 'a → b → a 必须被判定为环').toHaveLength(1)
    expect(环[0]?.kind).toBe('cycle')
    expect(环[0]?.detail, '要打印环路径（供人直接去拆）').toContain('a')
    expect(环[0]?.detail).toContain('b')
    expect(判定全部([边('a', 'b'), 边('b', 'a')], p, 导出表).some((x) => x.kind === 'cycle')).toBe(true)
  })

  it('★ P3 未公开的深导入：读**真** `exports` 表 —— `./internal` 合规、`./src/foo` 违规', () => {
    const 真表 = 读导出表(process.cwd())
    expect(真表.core, 'core 必须公开 ./internal（本仓 cli/server 都在用）').toContain('./internal')
    const p = 策略({ layerOrder: ['core', 'a', 'b'] }) // core 在层 0，`a` 在层 1 ⇒ a → core 是下行
    expect(判定边([边('a', 'core', { subpath: './internal' })], p, 真表), '公开入口不算深导入').toEqual([])
    const 深 = 判定边([边('a', 'core', { subpath: './src/foo', spec: '@daluo/core/src/foo' })], p, 真表)
    expect(深.filter((x) => x.kind === 'deep-import')).toHaveLength(1)
    expect(深[0]?.detail).toContain('./internal')
  })

  it('★ P4 禁用依赖：命中 forbiddenDeps（含 scoped 前缀）⇒ 违规', () => {
    const v = 判定边([边('a', 'effect', { spec: 'effect', subpath: '.' })], 策略(), 导出表)
    expect(v.some((x) => x.kind === 'forbidden-dep'), '禁止第二套 DI（CLAUDE.md:53）').toBe(true)
    const s = 判定边([边('b', 'a', { spec: '@effect/core' })], 策略({ forbiddenDeps: ['@effect'] }), 导出表)
    expect(s.some((x) => x.kind === 'forbidden-dep'), 'scoped 前缀也要拦').toBe(true)
    expect(判定边([边('b', 'a', { spec: 'zod' })], 策略(), 导出表)).toEqual([])
  })

  it('★ 内建自检不是空话：注入坏判定 ⇒ 必须报 ok:false（否则那句 exit 2 永远不触发）', () => {
    expect(selfTest().ok, '真判定下自检应当通过').toBe(true)
    const 坏 = selfTest(() => [])
    expect(坏.ok, '判定失效时自检必须能报出来').toBe(false)
    expect(坏.reason, '要给出原因，不能只给一个 false').toBeTruthy()
  })

  it('层号：声明过的包给出下标，没声明的给 undefined（P0 的底座）', () => {
    expect(层号(策略(), 'a')).toBe(0)
    expect(层号(策略(), 'b')).toBe(1)
    expect(层号(策略(), 'zzz')).toBeUndefined()
  })

  it('★ 扫描面塌陷 ⇒ exit 2（不是「检查通过」）', async () => {
    const 稀疏 = await 造树({
      'packages/core/src/only.ts': '// x\n',
      'scripts/architecture-policy.json': 策略文件(['core']),
    })
    expect(runGate([], 稀疏).code, '空集上的「零违规」是真命题，必须当闸门失效').toBe(2)
    expect(runGate([], 稀疏).out).toContain('闸门失效')
  })

  it('★ fixture 仓里真跑：合规 ⇒ 0；加一条上行边 ⇒ 1（真退出码，不只是纯函数）', async () => {
    const root = await 造树({
      ...足量源文件(),
      'scripts/architecture-policy.json': 策略文件(['cosmokit', 'protocol', 'cordis', 'core', 'server', 'cli']),
    })
    expect(runGate([], root).code, 'fixture 初始合规 ⇒ 绿').toBe(0)

    // core 去 import server（上行）⇒ 必须红
    await writeFile(join(root, 'packages/core/src/violating.ts'), "import type { X } from '@daluo/server'\nexport type Y = X\n")
    const 红 = runGate([], root)
    expect(红.code, '上行依赖 ⇒ 必须红').toBe(1)
    expect(红.out).toContain('layer-order')
  }, 60_000)

  it('★ P5 策略被无声松动：删包 / 删禁用依赖而无 note ⇒ 违规；留了对应 note ⇒ 放行', () => {
    const 前: ArchitecturePolicy = { layerOrder: ['a', 'b'], forbiddenDeps: ['effect'], notes: [] }
    expect(判定棘轮(前, 前), '策略没变 ⇒ 无话可说').toEqual([])

    // 删掉一个包（等于撤掉它的层声明）而不留痕
    const 删包: ArchitecturePolicy = { layerOrder: ['a'], forbiddenDeps: ['effect'], notes: [] }
    expect(判定棘轮(删包, 前)).toHaveLength(1)
    expect(判定棘轮(删包, 前)[0]?.kind).toBe('policy-relaxed')
    expect(判定棘轮(删包, 前)[0]?.detail).toContain('b')
    expect(
      判定棘轮({ ...删包, notes: [{ date: '2026-10-12', kind: 'drop-layer', target: 'b' }] }, 前),
      'note 是唯一的放行凭证',
    ).toEqual([])

    // 删掉一条禁用依赖（放开第二套 DI）而不留痕
    const 删禁: ArchitecturePolicy = { layerOrder: ['a', 'b'], forbiddenDeps: [], notes: [] }
    expect(判定棘轮(删禁, 前)).toHaveLength(1)
    expect(判定棘轮({ ...删禁, notes: [{ date: '2026-10-12', kind: 'allow-dep', target: 'effect' }] }, 前)).toEqual([])
    // **对不上不算**：note 的 target 不是这次删的那一项 ⇒ 仍算无声松动
    expect(判定棘轮({ ...删禁, notes: [{ date: '2026-10-12', kind: 'allow-dep', target: 'zod' }] }, 前)).toHaveLength(1)
    // 收紧一律自由：新增禁用依赖 / 新增包都不需要 note
    expect(判定棘轮({ layerOrder: ['a', 'b', 'c'], forbiddenDeps: ['effect', 'zod'], notes: [] }, 前)).toEqual([])
    // 首次引入策略（无上一版）⇒ 跳过，不凭空报错
    expect(判定棘轮(删禁, undefined)).toEqual([])
  })

  it('★ P5 的接线真跑过：真 git fixture 仓，删一条禁用依赖不留痕 ⇒ 红、补 note ⇒ 绿', async () => {
    const 层序 = ['cosmokit', 'protocol', 'cordis', 'core', 'server', 'cli']
    const root = await 造树({ ...足量源文件(), 'scripts/architecture-policy.json': 策略文件(层序) })
    const git = (args: string[]): void => {
      execFileSync('git', ['-c', 'core.hooksPath=', '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    }
    git(['init', '-q'])
    git(['add', '-A'])
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'])
    expect(runGate([], root).code, 'fixture 初始策略与 HEAD 一致 ⇒ 应当绿').toBe(0)

    const 写 = (policy: unknown): Promise<void> =>
      writeFile(join(root, 'scripts', 'architecture-policy.json'), `${JSON.stringify(policy, null, 2)}\n`)
    // 删掉唯一那条禁用依赖而不留痕 ⇒ 棘轮必须拦住（这条同时证明闸真的读了 HEAD 那一版策略）
    await 写({ layerOrder: 层序, forbiddenDeps: [], notes: [] })
    const 无声 = runGate([], root)
    expect(无声.code, '松动策略而不留痕 ⇒ 必须红').toBe(1)
    expect(无声.out).toContain('policy-relaxed')

    await 写({ layerOrder: 层序, forbiddenDeps: [], notes: [{ date: '2026-10-12', kind: 'allow-dep', target: 'effect', reason: 'fixture' }] })
    expect(runGate([], root).code, '留了痕 ⇒ 通过').toBe(0)
  }, 60_000)
})
