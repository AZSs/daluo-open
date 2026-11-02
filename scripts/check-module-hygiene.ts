/**
 * 模块卫生闸（`G10-09` 收窄后的**自写半边**，`spec/module-hygiene.md`）：
 * **依赖声明 ⇄ 源码 import 双向穷尽** + **消费者检查（孤儿模块）**。
 *
 * 为什么自写而不是引第三方（`publint` / `jscpd` / 覆盖率器）：本仓 `dependencies` 为空、devDeps 只有
 * 工具链五个 —— 「不轻易引依赖」是既有取向（`spec/tech-stack.md` 连 tree-sitter 都否掉、改用已有的
 * TS 编译器 API）。这条闸要的两件事用**已有**的编译器级抽取器就够（`scripts/code-graph.ts` 的
 * `extractFile` —— 架构闸 `check-architecture.ts:102` 已经在复用它）。
 *
 * 五条判定：
 *   · **P1 未声明依赖**（幽灵依赖）：`packages/<包>/src` 里 import 了一个**没写进该包 package.json** 的包；
 *   · **P2 僵尸依赖**（**分两级**，见下）；
 *   · **P3 孤儿模块**：`src` 下的文件既**不是入口**、也**没被任何文件 import**（没人读的代码）；
 *   · **P4 入口不存在**：`package.json` 的 `exports` 指向的文件不在磁盘上（指针指向虚空）；
 *   · **P5 原生依赖必须可选**：`原生可选依赖` 那几个**原生/平台二进制**包不许写进 `dependencies`。
 *
 * **P5 为什么要有**（issue #10 的那个实测）：它们写进 `dependencies` 时 npm 会在**每一台**机器上装，
 * 跟着 node-gyp 一起（node-pty 的 prebuilds 只有 darwin/win32，linux 必然现编 ⇒ 要 python + 编译链）。
 * 而产品本来就按「缺失可容忍」写的（`pty.ts` 返回 null 降级、`cua-driver.ts` 报错指路），
 * 所以「想省掉原生依赖的人」只该付 `--omit=optional` 的代价。这条闸同时管住另一半：
 * 谁哪天为了省事把它们挪回 `dependencies`，闸会红（否则「安装面」这个决策会被无声改掉）。
 *
 * **P2 为什么分两级**：`packages/cli` 的 `dependencies` 不是手写的 —— `scripts/build.ts` 的
 * `externalDeps()` 算出「bundle 后产物真正会 import 的外部包」并**自动写回**（`syncCliDependencies`）。
 * 那些外部包**在 cli 自己的源码里当然找不到**（它们是被 bundle 进来的 core/cordis 在用）。
 * 所以：**workspace 兄弟包（`@daluo/*`）按包查**（人手写的，没用到就是没用到）；
 * **外部 npm 包按全仓查**（全仓都没人 import 才算僵尸 —— 既避开 bundle-externals 的机制，又照样抓死重量）。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import { extractFile } from './code-graph.ts'

/** 受检面下限（塌陷即闸门失效）。真实值：6 个包 / ~280 个源文件。 */
export const MIN_包数 = 6
export const MIN_文件数 = 200

/**
 * **P5 的清单**：原生 / 平台二进制依赖，只能是 optional（见文件头 P5）。
 *
 * 加新条目要同时改两个包的 `package.json` 与 `spec/tech-stack.md` 的发版节——
 * 这条判据只认「名字在清单里却写在 dependencies」，不替你判断「它算不算原生」。
 */
export const 原生可选依赖: readonly string[] = ['node-pty', '@trycua/cua-driver']

export interface 违规 {
  kind:
    | 'unregistered-dep'
    | 'stale-dep'
    | 'orphan-module'
    | 'missing-entry'
    | 'required-native-dep'
    | 'collapsed'
  detail: string
}

/** 一个包的受检素材（纯数据：判定函数不碰盘）。 */
export interface 包材料 {
  /** 包名（`@daluo/core`）。 */
  名: string
  /** 包目录（仓根相对）。 */
  目录: string
  /** `dependencies` ∪ `devDependencies` ∪ `peerDependencies` ∪ `optionalDependencies`（P1 认这个全集）。 */
  声明: string[]
  /** `dependencies` ∪ `optionalDependencies`（P2：devDeps 是工具链，可以是「构建期用」）。 */
  运行时: string[]
  /** 只算 `optionalDependencies`（P5：必须可选的那几个原生包就住这儿）。 */
  可选: string[]
  /** `exports` 里声明过的**源码文件**入口（仓根相对）。 */
  入口: string[]
  /** `src` 下的 `.ts`。 */
  源码: string[]
  /** 该包**全部** `.ts`（含 `test`：只看 `src` 会把「只被测试消费的模块」误判成孤儿）。 */
  全部: string[]
  /** 文件（仓根相对）→ 它 import 的说明符。 */
  导入: Record<string, string[]>
}

/** 裸说明符 → 包名：`@scope/pkg/a/b` → `@scope/pkg`；`pkg/a` → `pkg`；相对 / `node:` → `undefined`。 */
export function 包名(spec: string): string | undefined {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return undefined
  const 段 = spec.split('/')
  if (spec.startsWith('@')) return 段.length >= 2 && 段[0] !== '' ? `${段[0]}/${段[1]}` : undefined
  return 段[0] === '' ? undefined : 段[0]
}

/**
 * 相对说明符 → 仓根相对文件路径（带 `.ts` / `.tsx` 补全；目录说明符补 `/index.ts`）。
 *
 * 2026-11-02：`.tsx` 与 `.ts` 同等（React 前端）。`./App.tsx` 若不认 `.tsx` 会被补成
 * `App.tsx.ts` ⇒ 所有 `.tsx` 都被判成孤儿（误报的代价是逼人把组件塞进 `.ts`）。
 */
export function 解析相对(from: string, spec: string): string {
   const 基 = from.split('/').slice(0, -1)
  const 要处理的 = spec.split('/')
  for (const 段 of 要处理的) {
    if (段 === '.' || 段 === '') continue
    if (段 === '..') 基.pop()
    else 基.push(段)
  }
  const 拼 = 基.join('/')
  if (拼.endsWith('.ts') || 拼.endsWith('.tsx')) return 拼
  return `${拼}.ts`
}

/** 判定（纯函数）。`存在` 可注入（只为 P4 的存在性检查）。 */
export function 判定(包们: readonly 包材料[], 存在: (相对: string) => boolean): 违规[] {
  const 出: 违规[] = []
  /** 全仓级「被 import 过的包名」：外部 npm 依赖的僵尸判定看这个（见文件头「P2 为什么分两级」）。 */
  const 全仓用过 = new Set<string>()
  for (const p of 包们) for (const f of p.全部) for (const spec of p.导入[f] ?? []) {
    const n = 包名(spec)
    if (n !== undefined) 全仓用过.add(n)
  }
  for (const p of 包们) {
    // P1 幽灵依赖（只看 src：测试里 import 的测试库不算运行时依赖）
    const 声明集 = new Set(p.声明)
    for (const f of p.源码) {
      for (const spec of p.导入[f] ?? []) {
        const n = 包名(spec)
        if (n === undefined || n === p.名) continue
        if (!声明集.has(n)) {
          出.push({ kind: 'unregistered-dep', detail: `${p.名}：${f} import 了 \`${n}\`（\`${spec}\`），但它不在该包 package.json 的 dependencies/devDependencies 里 —— 幽灵依赖（别人机器上就看运气了）` })
        }
      }
    }
    // P2a 僵尸依赖（workspace 兄弟包：按包查）
    const 本包用过 = new Set<string>()
    for (const f of p.全部) for (const spec of p.导入[f] ?? []) {
      const n = 包名(spec)
      if (n !== undefined) 本包用过.add(n)
    }
    for (const n of p.运行时) {
      if (!n.startsWith('@daluo/')) continue // 外部包走 P2b（构建期生成的 externals）
      if (!本包用过.has(n)) 出.push({ kind: 'stale-dep', detail: `${p.名}：依赖声明里的 \`${n}\` 在该包（src + test）里一处都没 import —— 僵尸依赖（删掉它）` })
    }
    // P2b 僵尸依赖（外部 npm 包：按全仓查——cli 的 deps 是构建期从「bundle externals」生成的）
    for (const n of p.运行时) {
      if (n.startsWith('@daluo/')) continue
      if (!全仓用过.has(n)) 出.push({ kind: 'stale-dep', detail: `${p.名}：依赖声明里的 \`${n}\` 在**全仓**（所有包的 src + test）里都没人 import —— 僵尸依赖（删掉它）` })
    }
    // P5 原生依赖必须可选（写在 optionalDependencies 里就算合规：npm 的语义是 optional 优先）
    for (const n of 原生可选依赖) {
      if (p.运行时.includes(n) && !p.可选.includes(n)) {
        出.push({ kind: 'required-native-dep', detail: `${p.名}：\`${n}\` 写在 dependencies 里 —— 原生/平台二进制依赖必须是 optionalDependencies（否则每台机器装它都要 node-gyp；见 spec/tech-stack.md 发版节）` })
      }
    }
    // P3 孤儿模块
    const 根 = new Set([...p.入口, ...p.源码.filter((f) => f.endsWith('/index.ts') || f.endsWith('/internal.ts'))])
    const 被指向 = new Set<string>()
    for (const f of p.全部) {
      for (const spec of p.导入[f] ?? []) {
        if (!spec.startsWith('.')) continue
        被指向.add(解析相对(f, spec))
      }
    }
    for (const f of p.源码) {
      if (根.has(f) || 被指向.has(f)) continue
      出.push({ kind: 'orphan-module', detail: `${p.名}：${f} 既不是入口、也没被任何文件 import —— 没人读的代码（接上消费方，或删掉）` })
    }
    // P4 入口存在
    for (const e of p.入口) {
      if (!存在(e)) 出.push({ kind: 'missing-entry', detail: `${p.名}：package.json 的 exports 指向 ${e}，磁盘上没有这个文件` })
    }
  }
  return 出
}

// ---------------------------------------------------------------- 收材料（读盘）

function 走(目录: string, 出: string[]): void {
  if (!existsSync(目录)) return
  for (const e of readdirSync(目录, { withFileTypes: true })) {
    const p = join(目录, e.name)
    if (e.isDirectory()) { 走(p, 出); continue }
    // `.tsx` 与 `.ts` 同等对待（2026-11-02：`packages/web` 是 React 前端，组件全是 `.tsx`；
    // 只扫 `.ts` 会把「只被 `.tsx` import 的模块」误判成孤儿——`useStore.ts` 就是这么红的）。
    if (e.name.endsWith('.ts') || e.name.endsWith('.tsx')) 出.push(p)
  }
}

/** 收一个包的受检素材（读盘）。 */
export function 收包(仓根: string, 包目录: string): 包材料 {
  const pkgJson = JSON.parse(readFileSync(join(仓根, 包目录, 'package.json'), 'utf8')) as {
    name: string
    bin?: Record<string, string> | string
    main?: string
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    exports?: Record<string, string>
  }
  /**
   * `optionalDependencies` 也算**声明**（P1）：`import` 一个 optional 包是正当写法——
   * 加载失败由调用方降级（`pty.ts:48` 的 `loadPty` 就靠这条）。不算进来会把它误报成幽灵依赖，
   * 而误报的代价是「逼人把它写回 dependencies」——正好是 P5 要防的那件事。
   */
  const 可选 = Object.keys(pkgJson.optionalDependencies ?? {})
  const 声明 = [...Object.keys(pkgJson.dependencies ?? {}), ...Object.keys(pkgJson.devDependencies ?? {}), ...Object.keys(pkgJson.peerDependencies ?? {}), ...可选]
  const 运行时 = [...Object.keys(pkgJson.dependencies ?? {}), ...可选]
  /**
   * 入口 = `exports` 里指向源码的目标 + `bin`/`main`（后者写的是**产物**路径 `./dist/run.js`，
   * 按 `dist/x.js → src/x.ts` 映射回源码 —— 否则 CLI 的真入口 `run.ts` 会被误判成孤儿）。
   */
  const 入口候选 = [
    ...Object.values(pkgJson.exports ?? {}),
    ...(typeof pkgJson.bin === 'string' ? [pkgJson.bin] : Object.values(pkgJson.bin ?? {})),
    ...(pkgJson.main === undefined ? [] : [pkgJson.main]),
  ]
  const 入口 = 入口候选
    .map((v) => (v.startsWith('./dist/') && v.endsWith('.js') ? `./src/${v.slice('./dist/'.length, -'.js'.length)}.ts` : v))
    .filter((v) => v.startsWith('./src/') && (v.endsWith('.ts') || v.endsWith('.tsx')))
    .map((v) => `${包目录}/${v.slice(2)}`)
  const srcAbs: string[] = []
  走(join(仓根, 包目录, 'src'), srcAbs)
  const testAbs: string[] = []
  走(join(仓根, 包目录, 'test'), testAbs)
  const 全部Abs = [...srcAbs, ...testAbs].sort()
  const 导入: Record<string, string[]> = {}
  for (const f of 全部Abs) {
    const rel = relative(仓根, f).replace(/\\/g, '/')
    导入[rel] = extractFile(f, readFileSync(f, 'utf8')).imports.map((i) => i.spec)
  }
  return {
    名: pkgJson.name,
    目录: 包目录,
    声明,
    运行时,
    可选,
    入口,
    源码: srcAbs.map((f) => relative(仓根, f).replace(/\\/g, '/')).sort(),
    全部: 全部Files(仓根, 全部Abs),
    导入,
  }
}

function 全部Files(仓根: string, abs: string[]): string[] {
  return abs.map((f) => relative(仓根, f).replace(/\\/g, '/')).sort()
}

/** 收全仓的包清单（`packages/*` 下有 `package.json` 的）。 */
export function 收全仓(仓根: string): 包材料[] {
  const 出: 包材料[] = []
  const 包根 = join(仓根, 'packages')
  if (!existsSync(包根)) return 出
  for (const name of readdirSync(包根).sort()) {
    if (!existsSync(join(包根, name, 'package.json'))) continue
    出.push(收包(仓根, `packages/${name}`))
  }
  return 出
}

/** 内建自检：坏样本必须红、好样本必须不红（任一不过 ⇒ 闸门自身失效）。 */
export function selfTest(): string | undefined {
  const 好: 包材料 = {
    名: '@x/a', 目录: 'packages/a', 声明: ['zod'], 运行时: ['zod'], 可选: [],
    入口: ['packages/a/src/index.ts'],
    源码: ['packages/a/src/index.ts', 'packages/a/src/util.ts'],
    全部: ['packages/a/src/index.ts', 'packages/a/src/util.ts'],
    导入: {
      'packages/a/src/index.ts': ['./util.ts', 'zod'],
      'packages/a/src/util.ts': [],
    },
  }
  if (判定([好], () => true).length !== 0) return '自检失败：合法样本被误报 —— 闸会挡住合法提交'
  if (!判定([{ ...好, 导入: { ...好.导入, 'packages/a/src/index.ts': ['./util.ts', '幽灵包'] } }], () => true).some((v) => v.kind === 'unregistered-dep')) {
    return '自检失败：幽灵依赖没被判违规 —— 闸门已失效'
  }
  if (!判定([{ ...好, 导入: { 'packages/a/src/index.ts': ['./util.ts'] } }], () => true).some((v) => v.kind === 'stale-dep')) {
    return '自检失败：僵尸依赖没被判违规 —— 闸门已失效'
  }
  /**
   * **P2a 与 P2b 必须在自检里分得开**：兄弟包被**别的包**用着（P2b 全仓查 ⇒ 通过），
   * 但本包自己没用（P2a 按包查 ⇒ 必须报）。少了这条，P2a 悄悄失效时自检**照样过**
   * —— 这正是本片实测到的洞（M2：去掉 P2a，闸自跑竟然 exit 0）。
   */
  const 别包用兄弟 = {
    名: '@x/b', 目录: 'packages/b', 声明: ['@daluo/cosmokit'], 运行时: ['@daluo/cosmokit'], 可选: [],
    入口: ['packages/b/src/index.ts'], 源码: ['packages/b/src/index.ts'], 全部: ['packages/b/src/index.ts'],
    导入: { 'packages/b/src/index.ts': ['@daluo/cosmokit'] },
  }
  const 本包声明未用 = { ...好, 声明: ['zod', '@daluo/cosmokit'], 运行时: ['zod', '@daluo/cosmokit'] }
  if (!判定([本包声明未用, 别包用兄弟], () => true).some((v) => v.kind === 'stale-dep')) {
    return '自检失败：workspace 兄弟包的僵尸依赖没被判违规（P2a 已失效）—— 闸门已失效'
  }
  /**
   * **optional 与 P5 的两条自检**（issue #10）：
   * ①optional 里声明的包被 import ⇒ **绝不是幽灵**（原来 `声明` 不含 optional，一挪过去闸就误红，
   *   而误报的后果是「逼人挪回 dependencies」——正好是 P5 要防的）；
   * ②原生依赖写进 `dependencies` ⇒ **必须红**（否则「安装面」这个决策会被无声改回去）；
   * ③阴性对照：同一批名字写在 optionalDependencies 里 ⇒ 一个字都不说（判据得认得出「合规形态」）。
   */
  const 幽灵误报 = 判定([{
    ...好,
    声明: ['zod', 'node-pty'],
    运行时: ['zod', 'node-pty'],
    可选: ['node-pty'],
    导入: { 'packages/a/src/index.ts': ['./util.ts', 'zod', 'node-pty'], 'packages/a/src/util.ts': [] },
  }], () => true)
  if (幽灵误报.some((v) => v.kind === 'unregistered-dep')) {
    return '自检失败：optionalDependencies 里的包被当成幽灵依赖 —— 会把可选依赖逼回 dependencies'
  }
  if (!判定([{ ...好, 运行时: ['zod', 'node-pty'] }], () => true).some((v) => v.kind === 'required-native-dep')) {
    return '自检失败：原生依赖写进 dependencies 没被判违规（P5 已失效）—— 闸门已失效'
  }

  // 没人 import 的 util.ts ⇒ 孤儿（入口 index.ts 不再指向它）
  if (!判定([{ ...好, 导入: { 'packages/a/src/index.ts': [], 'packages/a/src/util.ts': [] } }], () => true).some((v) => v.kind === 'orphan-module')) {
    return '自检失败：孤儿模块没被判违规 —— 闸门已失效'
  }
  if (!判定([好], () => false).some((v) => v.kind === 'missing-entry')) {
    return '自检失败：入口不存在没被判违规 —— 闸门已失效'
  }
  return undefined
}

async function main(): Promise<void> {
  const 自检错 = selfTest()
  if (自检错 !== undefined) {
    console.error(`✗ 闸门失效：${自检错}`)
    process.exit(2)
  }
  const 根 = process.cwd()
  const 包们 = 收全仓(根)
  const 文件数 = 包们.reduce((n, p) => n + p.全部.length, 0)
  if (包们.length < MIN_包数 || 文件数 < MIN_文件数) {
    console.error(`✗ 闸门失效：只扫到 ${包们.length} 个包 / ${文件数} 个 ts 文件（下限 ${MIN_包数} / ${MIN_文件数}）——空集上的「零违规」是真命题，不是检查通过。`)
    process.exit(2)
  }
  const 全部 = 判定(包们, (p) => existsSync(join(根, p)))
  if (全部.length > 0) {
    console.error(`✗ 模块卫生闸失败：${全部.length} 处\n`)
    for (const v of 全部) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error('\n处理：幽灵依赖 → 在 package.json 声明；僵尸依赖 → 删；孤儿模块 → 接消费方或删；入口 → 修 exports。')
    process.exit(1)
  }
  console.log(`✓ 模块卫生闸通过：已扫 ${包们.length} 个包 / ${文件数} 个 ts 文件（依赖声明双向穷尽 + 无孤儿模块 + 入口都在）`)
}

/** 只在**被直接执行**时跑闸（判据要 import 本模块拿纯函数）。 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
