/**
 * 架构边界闸（`G10-04` + `G10-12`，spec/architecture-guard.md）：**包与包之间谁可以 import 谁**。
 *
 * 为什么存在：本仓是 npm workspaces monorepo，包之间有事实上的层次，但此前**没有任何机械阻力**
 * —— 谁在 `packages/core/src` 里写一行 `import ... from '@daluo/server'`，今天没有任何东西拦下来。
 * 包内那一面已被 `spec/no-second-truth.md` 的依赖方向守卫覆盖，但它的解析器只跟**相对**说明符，
 * 且 Out of Scope 第 3 条**明确把「跨包」排除在外**（`spec/no-second-truth.md:166`）；
 * 同族的 `spec/source-budget.md:127` 又把这件事**推迟给了本条**。
 *
 * 形态照同族的 `scripts/check-source-budget.ts` 写，不发明新形态：
 *   · 判定逻辑做成**导出的纯函数**，判据直接调它；
 *   · **内建自检**：违规样本必须红、合法样本必须不红，任一不过即 `exit 2`；
 *   · **扫描面塌陷当闸门失效**（`exit 2`）；
 *   · 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 *
 * 说明符抽取**复用** `scripts/code-graph.ts` 的编译器级 `extractFile`：注释是 TS 的 trivia、不进 AST
 * ⇒ 「剥注释后扫字面量」由**结构**保证，不必自写正则。这不是顺手，是必需 —— 实测
 * `packages/core/src/index.ts` 的**注释**里就写着 `@daluo/core`，自写正则会凭空多出 `core → core` 假自环。
 *
 * 判定：
 *   · **P0 未声明层**：边的任一端不在策略的 `layerOrder` 里；
 *   · **P1 层序越界**：边**朝上行**（起点层号 ≤ 终点层号）—— 只能严格从高层依赖低层；
 *   · **P2 依赖成环**：包级图存在环；
 *   · **P3 未公开的深导入**：`@daluo/<pkg>/<sub>` 的 `./<sub>` 不在目标包 `exports` 的键里；
 *   · **P4 禁用依赖**：说明符命中 `forbiddenDeps`（红线「唯一 DI」，`CLAUDE.md:53`）；
 *   · **P5 策略被无声松动**：与 `HEAD` 那一版的策略比，某包从 `layerOrder` 消失 / 某项从
 *     `forbiddenDeps` 消失，却没有对应的 `notes` 条目（对齐 `check-source-budget.ts` 的「静默上调」）。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { extractFile } from './code-graph.ts'

export interface PackageEdge {
  /** 来源包（`packages/<from>/src/...`，即目录名）。 */
  from: string
  /** 目标包（`@daluo/<to>`）。 */
  to: string
  /** 目标入口（裸导入 ⇒ `'.'`；`@daluo/core/internal` ⇒ `'./internal'`）。 */
  subpath: string
  /** 出处（仓根相对路径），供报错点名。 */
  file: string
  /** 原始说明符。 */
  spec: string
}

/** 策略流水的两种「松动」类别：只有这两件事需要留痕（收紧一律自由）。 */
export type PolicyNoteKind = 'drop-layer' | 'allow-dep'

export interface PolicyNote {
  date: string
  kind: PolicyNoteKind
  /** 被松动的对象：包名（`drop-layer`）或依赖名（`allow-dep`）。 */
  target: string
  reason?: string
}

export interface ArchitecturePolicy {
  /** **下标即层号**（下标小 = 更基础）。每个包都必须在里面 —— 否则 P0 报违规。 */
  layerOrder: string[]
  /** 禁用依赖（裸包名或 scope，如 `effect` / `@effect`）。 */
  forbiddenDeps: string[]
  /** 松动策略时**必须**留下的一条记录（P5 的放行凭证）。 */
  notes: PolicyNote[]
}

export type ViolationKind = 'undeclared-package' | 'layer-order' | 'cycle' | 'deep-import' | 'forbidden-dep' | 'policy-relaxed'

export interface Violation {
  kind: ViolationKind
  detail: string
}

/** 包的公开入口表（包目录名 → `exports` 的键集合）。没有 `exports` 的包视作只公开 `'.'`。 */
export type 导出表 = Record<string, string[]>

const 策略路径 = 'scripts/architecture-policy.json'
/** 扫描面下限：低于它就是闸门失效（空集上的「零违规」是真命题，不是检查通过）。 */
const MIN_PACKAGES = 6
const MIN_PACKAGE_EDGES = 5
const MIN_SOURCE_FILES = 200
/** 跳过目录（与 `check-source-budget.ts` 的 `SKIP_DIRS` 同口径）。 */
const SKIP_DIRS = new Set(['node_modules', 'dist'])

/** `@daluo/<pkg>` 或 `@daluo/<pkg>/<sub>` → `{ 包名, subpath }`（非本仓包 ⇒ `undefined`）。 */
export function 归包(说明符: string): { 包名: string; subpath: string } | undefined {
  const m = /^@daluo\/([a-z0-9-]+)(?:\/(.+))?$/.exec(说明符)
  if (m === null) return undefined
  const sub = m[2]
  return { 包名: m[1] as string, subpath: sub === undefined ? '.' : `./${sub}` }
}

/**
 * 抽一个文件里的**全部** import/export 说明符。复用编译器级抽取器：注释不进 AST，
 * `import type` 与类型位置的 `import('x').T` 都在面内（值与类型都算耦合）。
 */
export function 抽说明符(内容: string, 路径 = 'inline.ts'): string[] {
  return extractFile(路径, 内容).imports.map((i) => i.spec)
}

/** 递归列出 `packages/<包>/src` 下的 `.ts`（仓根相对路径；排除 `.d.ts`）。**测试面不在射程**。 */
export function 列源文件(仓根: string): string[] {
  const 出: string[] = []
  const 包目录 = join(仓根, 'packages')
  if (!existsSync(包目录)) return 出
  for (const 名 of readdirSync(包目录).sort()) {
    const src = join(包目录, 名, 'src')
    if (!existsSync(src)) continue
    const 走 = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) {
          if (SKIP_DIRS.has(e.name)) continue
          走(p)
        } else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) {
          出.push(relative(仓根, p).split(sep).join('/'))
        }
      }
    }
    走(src)
  }
  return 出.sort()
}

/** 实扫受检面，得到**包级边**（每条边带出处，供报错点名）。 */
export function 打包级边(仓根: string): PackageEdge[] {
  const 边: PackageEdge[] = []
  for (const file of 列源文件(仓根)) {
    const from = file.split('/')[1] ?? ''
    for (const spec of 抽说明符(readFileSync(join(仓根, file), 'utf8'), file)) {
      const 归 = 归包(spec)
      if (归 === undefined) continue
      边.push({ from, to: 归.包名, subpath: 归.subpath, file, spec })
    }
  }
  return 边
}

/** 读每个包的 `exports` 键（没有 `exports` ⇒ 只公开 `'.'`）。键是**包目录名**（本仓两者同名）。 */
export function 读导出表(仓根: string): 导出表 {
  const 表: 导出表 = {}
  const 包目录 = join(仓根, 'packages')
  if (!existsSync(包目录)) return 表
  for (const 名 of readdirSync(包目录).sort()) {
    const p = join(包目录, 名, 'package.json')
    if (!existsSync(p)) continue
    const j = JSON.parse(readFileSync(p, 'utf8')) as { exports?: Record<string, string> }
    表[名] = j.exports === undefined ? ['.'] : Object.keys(j.exports)
  }
  return 表
}

/** 读策略（仓根相对，“受检面开关”一律不提供 —— 见 spec 的边界第 1 条）。 */
export function 读策略(仓根: string): ArchitecturePolicy {
  return JSON.parse(readFileSync(join(仓根, 策略路径), 'utf8')) as ArchitecturePolicy
}

/** 层号（`undefined` = 该包没在策略里声明层 ⇒ P0）。 */
export function 层号(policy: ArchitecturePolicy, 包名: string): number | undefined {
  const i = policy.layerOrder.indexOf(包名)
  return i === -1 ? undefined : i
}

/** P0 / P1 / P3 / P4：逐边判定。 */
export function 判定边(edges: readonly PackageEdge[], policy: ArchitecturePolicy, 表: 导出表): Violation[] {
  const v: Violation[] = []
  for (const e of edges) {
    const 起 = 层号(policy, e.from)
    const 止 = 层号(policy, e.to)
    if (起 === undefined) {
      v.push({ kind: 'undeclared-package', detail: `来源包 ${e.from} 不在 layerOrder 里（${e.file} 的 ${e.spec}）` })
    }
    if (止 === undefined) {
      v.push({ kind: 'undeclared-package', detail: `目标包 ${e.to} 不在 layerOrder 里（${e.file} 的 ${e.spec}）` })
    }
    if (起 !== undefined && 止 !== undefined && 起 <= 止) {
      v.push({
        kind: 'layer-order',
        detail: `${e.from}(层 ${起}) → ${e.to}(层 ${止}) 不是下行依赖（${e.file} 的 ${e.spec}）：只能从高层指向低层`,
      })
    }
    const 键 = 表[e.to]
    if (键 !== undefined && !键.includes(e.subpath)) {
      v.push({
        kind: 'deep-import',
        detail: `@daluo/${e.to} 的 '${e.subpath}' 不是公开入口（exports = ${JSON.stringify(键)}；${e.file} 的 ${e.spec}）`,
      })
    }
    for (const 禁 of policy.forbiddenDeps) {
      if (e.spec === 禁 || e.spec.startsWith(`${禁}/`)) {
        v.push({ kind: 'forbidden-dep', detail: `${e.spec} 是禁用依赖（${e.file}）：红线见 CLAUDE.md:53` })
      }
    }
  }
  return v
}

/** P2：包级图成环（含自环）。边去重后 DFS，环路径**打印出来供人直接去拆**。 */
export function 判定环(edges: readonly PackageEdge[], _policy: ArchitecturePolicy): Violation[] {
  const 邻 = new Map<string, Set<string>>()
  const 节点 = new Set<string>()
  for (const e of edges) {
    节点.add(e.from)
    节点.add(e.to)
    const s = 邻.get(e.from) ?? new Set<string>()
    s.add(e.to)
    邻.set(e.from, s)
  }
  const 色 = new Map<string, number>() // 1 = 在栈上；2 = 已完成
  const 栈: string[] = []
  const v: Violation[] = []
  const 已报 = new Set<string>()
  const 走 = (u: string): void => {
    色.set(u, 1)
    栈.push(u)
    for (const w of 邻.get(u) ?? []) {
      if (色.get(w) === 1) {
        const 环 = [...栈.slice(栈.indexOf(w)), w]
        const 键 = [...环].sort().join('>')
        if (!已报.has(键)) {
          已报.add(键)
          v.push({ kind: 'cycle', detail: `包级依赖成环：${环.join(' → ')}` })
        }
      } else if (色.get(w) === undefined) {
        走(w)
      }
    }
    栈.pop()
    色.set(u, 2)
  }
  for (const n of [...节点].sort()) if (色.get(n) === undefined) 走(n)
  return v
}

/** P5：与 `HEAD` 那一版策略对照，「松动」了却**没有留痕** ⇒ 违规（收紧一律自由）。 */
export function 判定棘轮(policy: ArchitecturePolicy, previous: ArchitecturePolicy | undefined): Violation[] {
  if (previous === undefined) return []
  const v: Violation[] = []
  const 有痕 = (kind: PolicyNoteKind, target: string): boolean =>
    policy.notes.some((n) => n.kind === kind && n.target === target)
  for (const 包 of previous.layerOrder) {
    if (!policy.layerOrder.includes(包) && !有痕('drop-layer', 包)) {
      v.push({ kind: 'policy-relaxed', detail: `包 ${包} 从 layerOrder 里消失了，但 notes 里没有对应的 drop-layer 条目` })
    }
  }
  for (const 依赖 of previous.forbiddenDeps) {
    if (!policy.forbiddenDeps.includes(依赖) && !有痕('allow-dep', 依赖)) {
      v.push({ kind: 'policy-relaxed', detail: `禁用依赖 ${依赖} 被移除了，但 notes 里没有对应的 allow-dep 条目` })
    }
  }
  return v
}

/** 合取判定（无 I/O 的那几条；`selfTest` 的缺省判定就是它）。 */
export function 判定全部(edges: readonly PackageEdge[], policy: ArchitecturePolicy, 表: 导出表): Violation[] {
  return [...判定边(edges, policy, 表), ...判定环(edges, policy)]
}

/** 判定函数签名（`selfTest` 的注入缝：判据用它证明「自检真的在检查」）。 */
export type 判定函数 = (edges: readonly PackageEdge[], policy: ArchitecturePolicy, 表: 导出表) => Violation[]

/** 内建自检：违规样本必须红、合法样本必须不红。任一不过 ⇒ 闸门失效（`exit 2`）。
 * 这让「违规样本 ⇒ 变红」成为**每次运行的启动条件**，而不是一份口头记录。
 *
 * `判定` 可注入是给判据用的缝（普通函数参数，**不是命令行开关** ⇒ 没法从外部绕过）：
 * 判据传一个「永远判无违规」的坏判定进来，自检**必须**报失败 —— 否则这句自检是空话。 */
export function selfTest(判定: 判定函数 = 判定全部): { ok: boolean; reason?: string } {
  const 样本策略: ArchitecturePolicy = { layerOrder: ['a', 'b'], forbiddenDeps: [], notes: [] }
  const 样本表: 导出表 = { a: ['.'], b: ['.'] }
  const 违规样本 = 判定([{ from: 'a', to: 'b', subpath: '.', file: '(自检样本).ts', spec: '@daluo/b' }], 样本策略, 样本表)
  if (违规样本.length === 0) {
    return { ok: false, reason: '上行依赖样本没有被判违规——闸门已失效，先修闸再跑。' }
  }
  const 合法样本 = 判定([{ from: 'b', to: 'a', subpath: '.', file: '(自检样本).ts', spec: '@daluo/a' }], 样本策略, 样本表)
  if (合法样本.length > 0) {
    return { ok: false, reason: '合规样本（下行依赖）被误报——闸会挡住合法提交，比漏报更糟。' }
  }
  return { ok: true }
}

/**
 * 读**受检根** `HEAD` 那一版的策略；取不到（首次引入 / 副本里没有 .git）⇒ `undefined`，跳过 P5。
 *
 * 为什么必须 `-C <受检根>` **且**剥掉外来的 `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`（2026-10-31）：
 * pre-commit 钩子里 git 会向环境导出 `GIT_DIR`（linked worktree 尤其必然导出），子进程里那句裸
 * `git show` 就会绕过 `cwd` 指向**钩子所在仓**。`check:gates` 的真跑夹具是临时目录（没有 .git），
 * 于是它读到真实仓的 HEAD 策略、与夹具的空 `forbiddenDeps` 一比 ⇒ 被 P5 判成「策略被无声松动」
 * ⇒ 假红（`false-positive`）挡住合法提交。P5 要对照的是**受检根**自己的历史，不是环境变量里的历史。
 */
function 读HEAD策略(受检根: string): ArchitecturePolicy | undefined {
  try {
    const 环境 = { ...process.env }
    for (const 键 of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete 环境[键]
    const text = execFileSync('git', ['-C', 受检根, 'show', `HEAD:${策略路径}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: 环境,
    })
    return JSON.parse(text) as ArchitecturePolicy
  } catch {
    return undefined
  }
}

async function main(): Promise<void> {
  // 自检**每次运行先跑**：违规样本必须红。没过 ⇒ 闸门失效，不是「检查通过」。
  const 自检 = selfTest()
  if (!自检.ok) {
    console.error(`✗ 闸门自检失败：${自检.reason ?? '未知原因'}`)
    process.exit(2)
  }

  const 根 = process.cwd()
  if (!existsSync(join(根, 策略路径))) {
    console.error(`✗ 闸门失效：找不到 ${策略路径}（受检面不含它的那份工作树没法判边界）`)
    process.exit(2)
  }
  const policy = 读策略(根)
  const 表 = 读导出表(根)
  const 文件 = 列源文件(根)
  const 边s = 打包级边(根)
  const 包数 = Object.keys(表).length

  if (包数 < MIN_PACKAGES || 边s.length < MIN_PACKAGE_EDGES || 文件.length < MIN_SOURCE_FILES) {
    console.error(
      `✗ 闸门失效：只扫到 ${包数} 个包 / ${边s.length} 条包级边 / ${文件.length} 个源文件`
        + `（下限 ${MIN_PACKAGES} / ${MIN_PACKAGE_EDGES} / ${MIN_SOURCE_FILES}）——检查受检面与排除规则；`
        + '空集上的「零违规」是真命题，不是检查通过。',
    )
    process.exit(2)
  }

  const 上一版 = 读HEAD策略(根)
  const 全部 = [...判定全部(边s, policy, 表), ...判定棘轮(policy, 上一版)]

  if (全部.length > 0) {
    console.error(`✗ 架构边界闸失败：${全部.length} 处\n`)
    for (const v of 全部) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error(`\n处理：把依赖方向改回「高层 → 低层」；要放开某条边界，改 ${策略路径} 并留一条 notes（P5 的放行凭证）。`)
    process.exit(1)
  }

  console.log(`✓ 架构边界闸通过：已扫 ${包数} 个包 / ${边s.length} 条包级边 / ${文件.length} 个源文件`)
  if (上一版 === undefined) console.log(`· 取不到 HEAD 那一版的策略（HEAD:${策略路径}），本趟跳过「策略被无声松动」这一条判定`)
}

/** 只在**被直接执行**时跑闸（本仓惯用守卫，见 `scripts/build-sdk.ts`）。
 *
 * 为什么必须有这道守卫：判据要 `import` 本模块拿判定函数，而本模块**结尾会 `process.exit`**——
 * 没有守卫时「导入即执行」，收集阶段就被 `process.exit(2)` 打断，整个判据文件报
 * `Error: process.exit unexpectedly called`（判据全都不跑）。 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
