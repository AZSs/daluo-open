/**
 * **SDK 公共面 / 宿主边界闸**（`B-01`）：产物与宿主之间那条「谁可以依赖谁」的边界。
 *
 * **来源（有据）**：对齐 wave 的 `scripts/check-sdk-surface.mjs`（`~/Documents/myproject/wave-agent`）。
 * 它的现场是「v1.2.5 一次『为复用两条文案而从桶入口 import』让宿主把整个 SDK 图连坐进产物，
 * 其中 `@vscode/ripgrep` 的 wrapper 在模块求值期抛错，桌面端与插件装出来打不开」。
 * 那次的教训与本仓同构：**策展面一旦被顺手拉宽，代价由每个宿主承担**（多装依赖、多发体积、多一处求值期崩溃面）。
 *
 * **四项判定**（都只看「依赖与入口的形状」，不跑宿主产物）：
 * 1. **导入面**：外壳包（`web` / `protocol`）只许用策展面 `@daluo/core`，**不许**碰 `@daluo/core/internal`
 *    （internal 是「宿主与能力包之间的管道件」，无兼容承诺；外壳引它 = 把内部结构当契约）。
 *    深路径（`@daluo/core/src/...`）由 `check:architecture` 的 P3 管，这里不重复判。
 * 2. **策展面闭包**：从 `packages/core/src/index.ts` 沿**相对**导入走完的闭包里，裸导入只许是
 *    `node:*` 与 `WHITELIST`（cordis / cosmokit / zod）。多一个，就意味着**每个宿主都得多装一份**。
 * 3. **可选能力包必须惰性**：`OPTIONAL_PACKAGES`（lsp/terminal/team/memory/computer-use）不许出现在
 *    那个闭包里——它们由宿主**注入**（`assembleTools({ lsp })` 那种形状），core 顶层 import 就等于强制安装。
 * 4. **声明在位**：可发布包（非 `private`）必须 `sideEffects: false`（让打包器能把整张图摇掉），
 *    `exports` 在位、不许 `./src/*` 通配、`.` 指向真实文件（防「能 import 但文件不存在」）。
 *
 * 形态照同族闸（`check-architecture.ts` / `check-source-budget.ts`）：判定做成**导出的纯函数**、
 * **内建自检**（坏样本必须红）、**扫描面塌陷当闸失效**（exit 2）。
 *
 * 用法：`node scripts/check-sdk-surface.ts [--root=<仓根>]`
 * 退出码：`0` 通过 / `1` 有违规 / `2` 闸自己失效。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { extractFile } from './code-graph.ts'

/** 策展面闭包里允许的**第三方**依赖（其余第三方一律违规：多一个 = 每个宿主多装一份）。 */
export const WHITELIST = ['@daluo/cordis', '@daluo/cosmokit', 'zod'] as const

/** **可选能力包**：必须由宿主注入，不许出现在 core 的策展面闭包里。 */
export const OPTIONAL_PACKAGES = ['@daluo/lsp', '@daluo/terminal', '@daluo/team', '@daluo/memory', '@daluo/computer-use'] as const

/** **外壳包**：只许用策展面，不许碰 `internal`。 */
export const SHELL_PACKAGES = ['web', 'protocol'] as const

/**
 * 扫描面下限（防「空集上的真命题」）。
 *
 * `MIN_CLOSURE_FILES` 贴着实测（241）留 ~4% 余量：留太多（比如 200）就等于「闭包被误删三分之一也不报」。
 * 真要拆文件导致闭包合法缩小，**下调这条常量要写进 review**（与源码预算棘轮同一条纪律）。
 */
export const MIN_CLOSURE_FILES = 230
export const MIN_PACKAGES = 10
/** 裸导入数下限：全是相对导入的闭包说明抽取器坏了（不是「干净」）。 */
export const MIN_BARE_SPECIFIERS = 3

export interface 违规 {
  file: string
  why: string
}

/**
 * 抽一份文件里的**全部**说明符（`static` / `dynamic` / `require` / `type import` / re-export）。
 *
 * **为什么不用行正则**（第一轮独立审查 P0）：行正则跨不过换行，于是
 * `import {\n x,\n} from 'lodash'`、`await import('lodash')`、`require('lodash')` 全都被漏掉——
 * 而它们恰恰是「白名单外依赖混进策展面」的真实写法。这里改用同仓的**编译器级抽取**
 * （`scripts/code-graph.ts` 的 `extractFile`，与 `check:architecture` 同源）：注释是 trivia、不进 AST，
 * 多行与任意表达式位置都由**结构**覆盖。
 */
export function 说明符s(文本: string, 文件名 = 'x.ts'): string[] {
  return extractFile(文件名, 文本).imports.map((i) => i.spec)
}

/** 只留裸说明符（相对/绝对不算）。 */
export function 裸导入(文本: string, 文件名 = 'x.ts'): string[] {
  return 说明符s(文本, 文件名).filter((s) => !s.startsWith('.') && !s.startsWith('/'))
}

/** 只留相对说明符（用来走闭包）。 */
export function 相对导入(文本: string, 文件名 = 'x.ts'): string[] {
  return 说明符s(文本, 文件名).filter((s) => s.startsWith('.'))
}

/**
 * 路径比较前先统一分隔符。
 *
 * **为什么需要**（Windows 上这条闸曾经整条失效，2026-12-06 修）：前缀是用 `/` 拼的，而
 * `node:path.resolve` 在 Windows 上给的是 `\`，`p.startsWith(前缀)` 于是**每条相对导入都判成越界**⇒
 * 闭包只剩入口 1 个文件，闸以 exit 2（「闸失效」）收场。当时的表现是 `npm run check` 在 Windows 上必红，
 * 而不是报了哪条违规——**闸坏掉时它不会告诉你它是坏的**，只会在你看不到的地方放行。
 * 统一成 `/` 只影响比较，真实路径仍用原值（`existsSync` 那边两种分隔符都吃）。
 */
function 同路径(p: string): string {
  return p.replace(/\\/gu, '/')
}

/**
 * 解析一个相对说明符到实际文件。
 *
 * - 容忍不带扩展名（`./a`）与 TS 的 ESM 写法（`./a.js` 实际指 `a.ts`，NodeNext 的常见约定）；
 * - **限制在 `根` 之内**：越界（`../../other-package/src/x.ts`）不跟——那既不是「策展面闭包」，
 *   也会让「可选包必须惰性」那条判定绕道失效（第一轮独立审查 P1）。
 */
export function 解到文件(基点: string, 说明符: string, 根: string): string | undefined {
  const 候选 = resolve(dirname(基点), 说明符)
  const 变体 = [候选, `${候选}.ts`, `${候选}.tsx`, join(候选, 'index.ts'), join(候选, 'index.tsx')]
  // `./a.js` → `./a.ts`（NodeNext 写法）
  if (候选.endsWith('.js')) 变体.push(`${候选.slice(0, -3)}.ts`, `${候选.slice(0, -3)}.tsx`)
  const 前缀 = 同路径(根.endsWith('/') ? 根 : `${根}/`)
  for (const p of 变体) {
    if (同路径(p) !== 同路径(根) && !同路径(p).startsWith(前缀)) continue
    if (existsSync(p) && statSync(p).isFile()) return p
  }
  return undefined
}

/** 这个相对说明符是否指向**根之外**的既有文件（越界）。 */
export function 解析到根之外(基点: string, 说明符: string, 根: string): boolean {
  const 候选 = resolve(dirname(基点), 说明符)
  const 变体 = [候选, `${候选}.ts`, `${候选}.tsx`, join(候选, 'index.ts'), join(候选, 'index.tsx')]
  if (候选.endsWith('.js')) 变体.push(`${候选.slice(0, -3)}.ts`, `${候选.slice(0, -3)}.tsx`)
  const 前缀 = 同路径(根.endsWith('/') ? 根 : `${根}/`)
  return 变体.some((p) => !同路径(p).startsWith(前缀) && existsSync(p) && statSync(p).isFile())
}

export interface 闭包结果 {
  /** 闭包里的文件（绝对路径）。 */
  文件s: string[]
  /** 闭包里出现的全部裸说明符 → 首次出现在哪个文件。 */
  裸: Map<string, string>
  /**
   * **越界的相对导入**（解析到 `根` 之外的既有文件）。
   *
   * 第一轮审查 P1 指出：静默跳过一个越界导入，等于给了一条**同时绕过判定 1/2/3** 的暗道
   * （外壳包或 index 里写 `../../lsp/src/x.ts`，闭包看不到、架构闸也只看裸边）。
   * 所以这里**记下来、报违规**，而不是 `continue`。
   */
  /** 缺省当空：判据与本模块自检会构造「只有裸导入」的最小形状。 */
  越界?: { 说明符: string; 来自: string }[]
}

/** 从入口沿相对导入走闭包，收裸说明符。 */
export function 闭包(入口: string, 根 = dirname(dirname(入口))): 闭包结果 {
  const 见过 = new Set<string>()
  const 栈 = [入口]
  const 裸 = new Map<string, string>()
  const 越界: { 说明符: string; 来自: string }[] = []
  while (栈.length > 0) {
    const 当前 = 栈.pop()!
    if (见过.has(当前)) continue
    见过.add(当前)
    if (!existsSync(当前)) continue
    const 文本 = readFileSync(当前, 'utf8')
    for (const 说明符 of 裸导入(文本)) if (!裸.has(说明符)) 裸.set(说明符, 当前)
    for (const 说明符 of 相对导入(文本)) {
      const 目标 = 解到文件(当前, 说明符, 根)
      if (目标 !== undefined) {
        if (!见过.has(目标)) 栈.push(目标)
        continue
      }
      // 解析不到：要么文件不存在（合法，比如只 import 类型），要么**解析到了根之外**
      if (解析到根之外(当前, 说明符, 根)) 越界.push({ 说明符, 来自: 当前 })
    }
  }
  return { 文件s: [...见过], 裸, 越界 }
}

/** 判定：策展面闭包（允许什么、禁止什么）。 */
export function 判定闭包(闭包结果: 闭包结果): 违规[] {
  const 违规s: 违规[] = []
  for (const 越 of 闭包结果.越界 ?? []) {
    违规s.push({
      file: 越.来自,
      why: `相对导入 \`${越.说明符}\` 越出了策展面根目录——它同时绕过「白名单」与「可选包必须惰性」两条判定，必须改成从公开面导入`,
    })
  }
  for (const [说明符, 来自] of 闭包结果.裸) {
    if (说明符.startsWith('node:')) continue
    if ((OPTIONAL_PACKAGES as readonly string[]).includes(说明符)) {
      违规s.push({ file: 来自, why: `可选能力包 \`${说明符}\` 出现在策展面闭包里——它必须由宿主注入（core 顶层 import = 强制安装）` })
      continue
    }
    if ((WHITELIST as readonly string[]).includes(说明符)) continue
    违规s.push({ file: 来自, why: `策展面闭包引入了白名单外的依赖 \`${说明符}\`——每个宿主都得多装一份（白名单：${WHITELIST.join(' / ')}）` })
  }
  return 违规s
}

/** 判定：某个包（按目录名）能不能引 `@daluo/core/internal`。 */
export function 判定外壳导入(包目录: string, 文本: string, 文件路径: string): 违规[] {
  if (!(SHELL_PACKAGES as readonly string[]).includes(包目录)) return []
  const 违规s: 违规[] = []
  // 跨包**相对**导入（`../../core/src/x.ts`）同样算绕道：它连裸边都不产生，架构闸也看不见
  for (const 说明符 of 相对导入(文本)) {
    if (/(?:^|\/)\.\.\/(?:\.\.\/)*.*packages\//u.test(说明符) || 说明符.includes('../core/')) {
      违规s.push({ file: 文件路径, why: `外壳包（${包目录}）用相对路径跨包导入 \`${说明符}\`——绕过 exports 与架构闸，必须改成包名导入` })
    }
  }
  for (const 说明符 of 裸导入(文本)) {
    if (说明符 === '@daluo/core' || !说明符.startsWith('@daluo/core')) continue
    违规s.push({ file: 文件路径, why: `外壳包（${包目录}）只许用策展面 \`@daluo/core\`，不许引 \`${说明符}\`（internal 无兼容承诺，引它 = 把内部结构当契约）` })
  }
  return 违规s
}

/** 判定：可发布包的声明（`sideEffects` / `exports`）。 */
export function 判定包声明(input: {
  包: string
  目录: string
  清单: { private?: boolean; sideEffects?: boolean; exports?: Record<string, unknown>; bin?: unknown }
}): 违规[] {
  if (input.清单.private === true) return []
  /**
   * **应用包（有 `bin`）不在本条约束内**：它是「被执行的产物」，不是「被 import 的库」——
   * 没人会 `import '@daluo/cli'`，所以 `exports` / `sideEffects` 对它没有意义（wave 那条闸也只查 SDK 包）。
   * 但仍要求它**自报**是应用：`bin` 存在即算（不是靠目录名猜）。
   */
  if (input.清单.bin !== undefined) return []
  const 违规s: 违规[] = []
  const 文件 = join(input.目录, 'package.json')
  if (input.清单.sideEffects !== false) {
    违规s.push({ file: 文件, why: '可发布包必须声明 `"sideEffects": false`——没有它，打包器无法把没被用到的图摇掉（wave 实测 2.16 MB → 9.7 KB）' })
  }
  const 出 = input.清单.exports
  if (出 === undefined || typeof 出 !== 'object') {
    违规s.push({ file: 文件, why: '缺 `exports`：没有它等于把整棵目录当公开面（深路径随便引）' })
    return 违规s
  }
  for (const 键 of Object.keys(出)) {
    if (键.includes('*')) 违规s.push({ file: 文件, why: `\`exports\` 不许通配（\`${键}\`）：通配等于又回到「整棵目录都公开」` })
  }
  const 主 = 出['.']
  if (typeof 主 !== 'string') {
    违规s.push({ file: 文件, why: '`exports["."]` 缺失或不是字符串' })
  } else if (!existsSync(join(input.目录, 主))) {
    违规s.push({ file: 文件, why: `\`exports["."]\` 指向的文件不存在：${主}` })
  }
  return 违规s
}

/** 闸自检：坏样本必须被判出来（否则闸自己坏了）。 */
export function 自检(): boolean {
  const 闭包坏 = 判定闭包({ 文件s: ['a'], 裸: new Map([['lodash', 'a']]), 越界: [] })
  const 闭包可选 = 判定闭包({ 文件s: ['a'], 裸: new Map([['@daluo/lsp', 'a']]), 越界: [] })
  const 闭包好 = 判定闭包({ 文件s: ['a'], 裸: new Map([['node:fs', 'a'], ['zod', 'a']]), 越界: [] })
  const 外壳坏 = 判定外壳导入('web', "import { x } from '@daluo/core/internal'\n", 'w.ts')
  const 外壳好 = 判定外壳导入('cli', "import { x } from '@daluo/core/internal'\n", 'c.ts')
  const 声明坏 = 判定包声明({ 包: 'x', 目录: '/definitely/not/here', 清单: {} })
  const 越界坏 = 判定闭包({ 文件s: ['a'], 裸: new Map(), 越界: [{ 说明符: '../../x.ts', 来自: 'a' }] })
  // 抽取器自检：多行 import / 动态 import / require 都必须被抽出来（行正则会全漏——第一轮审查 P0）
  const 多行 = 裸导入("import {\n  x,\n} from 'lodash'\n")
  const 动态 = 裸导入("const m = await import('lodash')\n")
  const 要求 = 裸导入("const m = require('lodash')\n")
  return 多行.includes('lodash') && 动态.includes('lodash') && 要求.includes('lodash')
    && 越界坏.length > 0 && 闭包坏.length > 0 && 闭包可选.length > 0 && 闭包好.length === 0
    && 外壳坏.length > 0 && 外壳好.length === 0 && 声明坏.length > 0
}

/** 扫一个包目录下所有 .ts/.tsx（跳过 node_modules 与测试）。 */
function 走源(目录: string, 出: string[]): void {
  for (const 项 of readdirSync(目录, { withFileTypes: true })) {
    if (项.name === 'node_modules' || 项.name === 'dist' || 项.name === 'test') continue
    const p = join(目录, 项.name)
    if (项.isDirectory()) 走源(p, 出)
    else if (/\.tsx?$/u.test(项.name)) 出.push(p)
  }
}

function 主(): void {
  const 根参数 = process.argv.find((a) => a.startsWith('--root='))
  const 根 = 根参数 === undefined ? process.cwd() : 根参数.slice('--root='.length)

  if (!自检()) {
    process.stderr.write('✗ SDK 面闸失效：自检没抓到坏样本（闸自己坏了）\n')
    process.exit(2)
  }

  const 违规s: 违规[] = []
  // 判定 2 / 3：策展面闭包
  const 入口 = join(根, 'packages', 'core', 'src', 'index.ts')
  if (!existsSync(入口)) {
    process.stderr.write(`✗ SDK 面闸失效：策展入口不存在（${入口}）\n`)
    process.exit(2)
  }
  const 闭包结果 = 闭包(入口, join(根, 'packages', 'core', 'src'))
  if (闭包结果.文件s.length < MIN_CLOSURE_FILES) {
    process.stderr.write(`✗ SDK 面闸失效：策展面闭包只有 ${String(闭包结果.文件s.length)} 个文件（下限 ${String(MIN_CLOSURE_FILES)}）\n`)
    process.exit(2)
  }
  if (闭包结果.裸.size < MIN_BARE_SPECIFIERS) {
    process.stderr.write(`✗ SDK 面闸失效：策展面闭包里只有 ${String(闭包结果.裸.size)} 个裸导入（下限 ${String(MIN_BARE_SPECIFIERS)}）——抽取器坏了？\n`)
    process.exit(2)
  }
  违规s.push(...判定闭包(闭包结果))

  // 判定 1：外壳包不许引 internal
  const 包s = join(根, 'packages')
  const 包目录s = readdirSync(包s).filter((d) => existsSync(join(包s, d, 'package.json')))
  if (包目录s.length < MIN_PACKAGES) {
    process.stderr.write(`✗ SDK 面闸失效：只看到 ${String(包目录s.length)} 个包（下限 ${String(MIN_PACKAGES)}）\n`)
    process.exit(2)
  }
  for (const 包 of 包目录s) {
    const src = join(包s, 包, 'src')
    if (!existsSync(src)) continue
    const 文件s: string[] = []
    走源(src, 文件s)
    for (const 文件 of 文件s) {
      const 文本 = readFileSync(文件, 'utf8')
      if (!文本.includes('@daluo/core')) continue
      违规s.push(...判定外壳导入(包, 文本, 文件))
    }
  }

  // 判定 4：可发布包的声明
  for (const 包 of 包目录s) {
    const 目录 = join(包s, 包)
    const 清单 = JSON.parse(readFileSync(join(目录, 'package.json'), 'utf8')) as {
      private?: boolean; sideEffects?: boolean; exports?: Record<string, unknown>
    }
    违规s.push(...判定包声明({ 包, 目录, 清单 }))
  }

  if (违规s.length > 0) {
    process.stderr.write(`✗ SDK 公共面 / 宿主边界不合规（${String(违规s.length)} 处）：\n\n`)
    for (const v of 违规s) process.stderr.write(`  ${v.file}  ${v.why}\n`)
    process.exit(1)
  }
  process.stdout.write(
    `✓ SDK 面闸通过：策展面闭包 ${String(闭包结果.文件s.length)} 个文件 / ${String(闭包结果.裸.size)} 个裸导入（全在白名单内）`
      + `；${String(包目录s.length)} 个包的声明与外壳导入面合规\n`,
  )
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL——按文件名后缀比在 Windows 上（`\` 分隔符）恒假，
 * 那会让 `npm run check:sdk-surface` 假装通过（第一轮审查 P1）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) 主()
