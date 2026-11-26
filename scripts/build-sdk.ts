/**
 * SDK 构建（能力差距审计 A3）：把 `@daluo/core` 打成**第三方可消费**的发布物。
 *
 * **为什么必须构建**：core 现在 `exports` 指向源码（`./src/index.ts`），第三方把它装进
 * `node_modules` 后，Node **拒绝剥离 node_modules 下的 TS**
 * （`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）——只有 workspace 内能跑。这正是
 * CLI 必须 bundle 的同一个理由（见 `scripts/build.ts` 头注释）。
 *
 * **两个关键决定**
 * 1. **从 `dist/` 目录打包**（在 dist 里生成一份只含入口的 `package.json`），
 *    **不改源码树的 `exports`**——开发期保持「Node 原生直跑 TS」（`check:erasable` 的价值），
 *    发布物则只有 `.js` + `.d.ts`。这样不必依赖 npm `publishConfig` 对 `exports` 的覆盖语义
 *    （各版本行为不一致），发布/校验口径由我们自己写死。
 * 2. **workspace 包内联、外部依赖外置**：`@daluo/cordis`/`@daluo/cosmokit` 打进产物
 *    （它们不单独发布），`zod` 等公共依赖留给 npm 安装（避免同一依赖在宿主出现两份实例）。
 * 3. **内联必须连声明一起内联**（2026-11-10，0.2.0 发布后验收抓的）：只把 `.js` 打进去、`.d.ts`
 *    里留裸说明符，消费者一 `tsc`（默认 `skipLibCheck: false`）就是 12 条
 *    `TS2307: Cannot find module '@daluo/cordis'`——那三个包在 npm 上根本不存在。
 *    所以 `tsconfig.vendor.json` 把 cordis/cosmokit 的声明一起 emit 到 `dist/vendor/`，
 *    再把裸说明符改写成相对路径（见 `rewriteVendoredSpecifiers`）。
 *    **为什么不改成「发布 cordis 并声明成 dependency」**：运行时那份已经 inline 在 `index.js` 里，
 *    再装一份就是两个 `Context` 类 ⇒ `instanceof` 失效、插件注册表分叉。内联必须两面对齐。
 */
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const coreDir = join(root, 'packages', 'core')
const outDir = join(coreDir, 'dist')

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

/** 外部依赖 = core 声明的公共依赖（`@daluo/*` 由 esbuild 内联，不进 external）。 */
export function externalDepsOfCore(): Record<string, string> {
  const pkg = readJson(join(coreDir, 'package.json'))
  const deps = (pkg.dependencies ?? {}) as Record<string, string>
  return Object.fromEntries(Object.entries(deps).filter(([name]) => !name.startsWith('@daluo/')))
}

/**
 * core 声明的**可选**依赖（`optionalDependencies`，`@daluo/*` 照旧剔掉）。
 *
 * 2026-10-23 加（GitHub issue #10 的回归，`verify:sdk` 的真 PTY 探针抓的）：`node-pty` /
 * `@trycua/cua-driver` 从 `dependencies` 挪进 `optionalDependencies` 之后，只读 `dependencies`
 * 的两个地方同时瞎了——esbuild 不知道该外置它们，发布 manifest 也不声明它们 ⇒ 消费者
 * `npm i @daluo/core` 装不到 node-pty ⇒ 终端**静默**降到管道档（`loadPty()` 返回 null，产品照跑）。
 * 这种「少了能力但不报错」的发布缺陷最难发现，所以两个面都要用同一份清单。
 */
export function optionalDepsOfCore(): Record<string, string> {
  const pkg = readJson(join(coreDir, 'package.json'))
  const deps = (pkg.optionalDependencies ?? {}) as Record<string, string>
  return Object.fromEntries(Object.entries(deps).filter(([name]) => !name.startsWith('@daluo/')))
}

/**
 * 把 dist 下 `.d.ts` 里的相对说明符 `./x.ts` / `../y.ts` 改写成 `.js`。
 * 只碰**相对**且以 `.ts` 结尾的（不含 `.d.ts`）——bare specifier 与已正确的 `.js` 不动。
 * @returns 改写的说明符数量（0 表示无需改写）
 */
export function rewriteDeclarationSpecifiers(dir: string): number {
  let count = 0
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.endsWith('.d.ts')) continue
      const before = readFileSync(full, 'utf8')
      const after = before.replace(/(["'])(\.\.?\/[^"']*?)\.ts(["'])/g, (_all, open: string, path: string, close: string) => {
        count += 1
        return `${open}${path}.js${close}`
      })
      if (after !== before) writeFileSync(full, after, 'utf8')
    }
  }
  walk(dir)
  return count
}

/**
 * vendored 内部包 → `dist/` 内的声明入口（相对 `dist`）。
 *
 * 三个包都不在 npm 上：`@daluo/cordis`、`@daluo/cosmokit` 是 workspace 包（源码直发），
 * `@standard-schema/spec` 只有 cordis 的两处 `import type` 在用（运行时零需求，不值得让客户多装一个包）。
 * 它们的**运行时**早已被 esbuild 内联进 `index.js`，这里补齐**声明**那一半。
 */
const VENDORED_DECLARATIONS: Record<string, string> = {
  '@daluo/cordis': 'vendor/cordis/src/index.js',
  '@daluo/cosmokit': 'vendor/cosmokit/src/index.js',
  '@standard-schema/spec': 'vendor/standard-schema-spec/index.js',
}

/**
 * 把 `.d.ts` 里的 vendored 裸说明符改写成**指向 `dist/vendor/` 的相对路径**。
 *
 * 与 `rewriteDeclarationSpecifiers` 是同一件事的两半：那边管「相对 `.ts` → `.js`」，
 * 这边管「bare → 相对」。两条都做完，声明树才是自洽的（消费者不需要任何额外安装）。
 * @returns 改写的说明符数量（0 表示无需改写）
 */
export function rewriteVendoredSpecifiers(dir: string): number {
  const pattern = new RegExp(`(["'])(${Object.keys(VENDORED_DECLARATIONS).map((n) => n.replace('/', '\\/')).join('|')})(["'])`, 'g')
  let count = 0
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.endsWith('.d.ts')) continue
      const before = readFileSync(full, 'utf8')
      const after = before.replace(pattern, (_all, open: string, specifier: string, close: string) => {
        count += 1
        const target = join(dir, VENDORED_DECLARATIONS[specifier] as string)
        const rel = relative(dirname(full), target).replaceAll('\\', '/')
        return `${open}${rel.startsWith('.') ? rel : `./${rel}`}${close}`
      })
      if (after !== before) writeFileSync(full, after, 'utf8')
    }
  }
  walk(dir)
  return count
}


/** ③ 的产物 manifest（抽成纯函数：判据直接喂它，不跑构建）。 */
export interface 发布manifest入参 {
  pkg: Record<string, unknown>
  dependencies: Record<string, string>
  optionalDependencies?: Record<string, string>
}

/**
 * 组装 `dist/package.json`。**可选依赖必须抄**：漏了就等于发布物没声明它（见 `optionalDepsOfCore`）。
 * 空组**整字段不写**——留个空对象会让 `--omit=optional` 的语义凭空多一层，也让读的人以为有东西。
 */
export function 发布manifestOf(input: 发布manifest入参): Record<string, unknown> {
  const pkg = input.pkg
  const optional = input.optionalDependencies ?? {}
  return {
    name: pkg.name,
    version: pkg.version,
    ...(pkg.description ? { description: pkg.description } : {}),
    ...(pkg.license ? { license: pkg.license } : {}),
    ...(pkg.repository ? { repository: pkg.repository } : {}),
    ...(pkg.homepage ? { homepage: pkg.homepage } : {}),
    ...(pkg.bugs ? { bugs: pkg.bugs } : {}),
    ...(pkg.engines ? { engines: pkg.engines } : {}),
    ...(pkg.keywords ? { keywords: pkg.keywords } : {}),
    ...(pkg.publishConfig ? { publishConfig: pkg.publishConfig } : {}),
    type: 'module',
    /**
     * **`sideEffects: false` 必须抄进发布物**（`B-01` 第一轮审查 P0）：源码树那份写了不算数——
     * 宿主装到的是 **dist 这份 manifest**，漏抄就等于打包器拿不到「这张图可以摇」的信号，
     * wave 那次「整个 SDK 图连坐进产物」的问题照样在。
     */
    ...(pkg.sideEffects === false ? { sideEffects: false } : {}),
    main: './index.js',
    types: './index.d.ts',
    // `./package.json` 必须显式暴露：源码树的 exports 里有它，dist 这份漏了就等于消费者
    // `import '@daluo/core/package.json'`（读版本 / engines 的常规做法）拿 ERR_PACKAGE_PATH_NOT_EXPORTED。
    // 2026-10-21 真装 tarball 时撞出来的——现有闸只断言 `.`，抓不到。
    exports: { '.': { types: './index.d.ts', import: './index.js' }, './package.json': './package.json' },
    ...(Object.keys(input.dependencies).length > 0 ? { dependencies: input.dependencies } : {}),
    ...(Object.keys(optional).length > 0 ? { optionalDependencies: optional } : {}),
    files: ['index.js', 'index.d.ts', '**/*.d.ts', 'package.json', 'LICENSE', 'README.md'],
  }
}

async function main(): Promise<void> {
  const external = externalDepsOfCore()
  const optional = optionalDepsOfCore()
  // 发版字段（2026-10-21）：npm 页面与安装期约束（repository/homepage/engines/keywords）只写在
  // 源码树那份 manifest 里 —— 而 tarball 里只有 dist 那份，所以下面 ③ 必须把它们抄一遍。
  // **dist 的 manifest 是发布物的唯一真相**：漏抄就等于「包里没写要 Node >= 22.18」。
  const pkg = readJson(join(coreDir, 'package.json')) as {
    name: string
    version: string
    description?: string
    license?: string
    repository?: unknown
    homepage?: string
    bugs?: unknown
    engines?: unknown
    keywords?: string[]
    publishConfig?: unknown
  }
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  // ① JS：单入口 bundle（ESM）
  const result = await build({
    entryPoints: [join(coreDir, 'src', 'index.ts')],
    outfile: join(outDir, 'index.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // 可选依赖同样必须外置：原生/平台二进制 inline 不进产物（esbuild 现在没报错只是因为
    // `loadPty` 走 `createRequire` 动态解析、静态分析看不到它；这份清单是让「看不到」也有兜底）。
    external: ['node:*', ...Object.keys(external), ...Object.keys(optional)],
    logLevel: 'warning',
    metafile: true,
  })

  // ② 类型：tsc 只出声明。**用 tsconfig.build.json**（继承仓库基线）而不是拼命令行——
  //    手拼会漏 `types: ["node"]` 等上下文，出现本不存在的类型错误（实测踩过）。
  execFileSync(
    process.execPath,
    [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(coreDir, 'tsconfig.build.json')],
    { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] },
  )

  // ②b **vendored 内部包的声明**（cordis / cosmokit）：它们的 `.js` 被 ① 内联进 index.js 了，
  //     声明必须跟着进来，否则消费者解析 `dist/index.d.ts` 的 `from '@daluo/cordis'` 直接失败
  //     ——那三个包在 npm 上不存在，装不到、也没法声明成依赖（两份 Context ⇒ instanceof 失效）。
  execFileSync(
    process.execPath,
    [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(coreDir, 'tsconfig.vendor.json')],
    { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] },
  )

  // ②c `@standard-schema/spec` 只被 cordis 的两处 `import type` 用到（运行时零需求，
  //     不值得让客户多装一个包）：它是单文件声明、内部零 import，直接抄进 vendor。
  const specDts = join(root, 'node_modules', '@standard-schema', 'spec', 'dist', 'index.d.ts')
  if (!existsSync(specDts)) throw new Error('找不到 @standard-schema/spec 的声明：vendored 声明树会缺一环')
  mkdirSync(join(outDir, 'vendor', 'standard-schema-spec'), { recursive: true })
  copyFileSync(specDts, join(outDir, 'vendor', 'standard-schema-spec', 'index.d.ts'))

  // ②d 说明符后处理：相对 `.ts` → `.js`，再把 vendored 的裸说明符改写成指向 `dist/vendor/` 的相对路径。
  //     两条都做完，声明树才自洽（消费者不需要任何额外安装）。
  const rewritten = rewriteDeclarationSpecifiers(outDir)
  if (rewritten > 0) console.log(`  说明符改写：${rewritten} 处 .ts → .js（.d.ts 树）`)
  const vendored = rewriteVendoredSpecifiers(outDir)
  if (vendored > 0) console.log(`  说明符改写：${vendored} 处 bare → dist/vendor/（cordis / cosmokit / standard-schema）`)

  // ③ 发布 manifest（只含入口；消费者拿到的就是 .js + .d.ts）
  writeFileSync(
    join(outDir, 'package.json'),
    `${JSON.stringify(发布manifestOf({ pkg, dependencies: external, optionalDependencies: optional }), null, 2)}\n`,
    'utf8',
  )

  // ③b LICENSE 跟着发布物走：dist 是**独立的发布目录**（`npm publish ./packages/core/dist`），
  //     npm 只会自动带上**它所在目录**的 LICENSE——源码树里那份根本不在 tarball 的搜索路径上。
  //     不复制的话，包里写 MIT 却没有许可证正文（法律上等于没给授权条款）。
  const licenseSrc = join(coreDir, 'LICENSE')
  if (!existsSync(licenseSrc)) throw new Error('packages/core/LICENSE 不存在：发布物不能只有 manifest 里的 license 字段')
  copyFileSync(licenseSrc, join(outDir, 'LICENSE'))

  // ③c README 同理：npm 页面显示的是**包目录**里的 README，dist 里没有就是一张空白页。
  //     客户 `npm i @daluo/core` 之后点进来的第一屏就是它，不能空。
  const readmeSrc = join(coreDir, 'README.md')
  if (!existsSync(readmeSrc)) throw new Error('packages/core/README.md 不存在：npm 页会是空白')
  copyFileSync(readmeSrc, join(outDir, 'README.md'))

  const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0
  console.log(`✓ SDK 构建完成：packages/core/dist（index.js ${(bytes / 1024).toFixed(1)} KB + 类型声明）`)
}

// 仅当作为脚本直跑时执行（可被测试 import 复用 rewriteDeclarationSpecifiers）
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`SDK 构建失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
