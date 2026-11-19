/**
 * 构建脚本（spec/tech-stack.md「分发」节）：把 CLI 源码 bundle 成可发布的 .js。
 *
 * **为什么必须构建**：Node 硬性拒绝剥离 `node_modules` 下的 `.ts`
 * （`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），而 `npm i -g` 的 bin 正是那个位置。
 * 开发期可 Node 原生直跑 TS（见 check:erasable），**分发必须产出 .js**。
 *
 * 对齐 claudecode 的做法（单文件 bundle 后由 node 跑），用 esbuild 而非 bun。
 *
 * 外部化策略：
 * - `node:*` 内置模块——运行时提供，不打进产物。
 * - `dependencies` 里声明的运行时依赖（react/ink/zod 等）——由 npm 装，不 inline。
 *   （inline 会让 cordis 的 Context augmentation 重复注册、tarball 体积膨胀。）
 * 其余（@daluo/* workspace 包 + 本仓源码）全部打进单文件。
 */
import { build } from 'esbuild'
import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { runNpm } from './npm-run.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(root, 'packages', 'cli')
const distDir = join(cliDir, 'dist')
const outFile = join(distDir, 'run.js')
/** 原子构建的临时/旧目录（issue #71）：成功才换、失败就删，旧 dist 一字不动。 */
const tmpDist = join(cliDir, 'dist.tmp')
const oldDist = join(cliDir, 'dist.old')
/**
 * **不打包进 CLI** 的包（issue #71：包列表改成扫目录，例外只剩真正解释得通的）。
 * `web`：前端由 vite 单独构建、按文件拷进 `dist/ui-web`；server 不 import 它，所以它的
 * react/vite 依赖不进产物依赖并集。例外必须 private（不是发布物）——见 `externalDeps` 的自检。
 */
const 不打包进CLI: Readonly<Record<string, string>> = {
  web: '前端由 vite 单独构建（产物是静态文件），不进 node bundle',
}
/**
 * 收集产物需要的**全部外部依赖**（所有 workspace 包的 dependencies 并集，排除 @daluo/*）。
 *
 * 为什么是并集：bundle 把 `@daluo/*` inline 进产物后，那些包原本的 npm 依赖
 * （zod / @standard-schema/spec…）会变成**产物的直接 import**——但它们不在
 * `@daluo/cli` 的 deps 里，装包时就会 `ERR_MODULE_NOT_FOUND`。
 * 所以必须把并集**提升**到 cli 包的 dependencies（下面 syncCliDependencies 自动写回，不靠手写）。
 *
 * 同时这些名字也是 esbuild 的 external 列表：它们由 npm 安装，不打进产物
 * （inline 会让体积翻 3 倍，且同一依赖可能在宿主出现两份实例）。
 */
export async function externalDeps(仓根: string = root): Promise<{
  dependencies: Record<string, string>
  optionalDependencies: Record<string, string>
}> {
  const versions = new Map<string, string>()
  const optional = new Map<string, string>()
  /**
   * **扫目录而不是硬编码包名**（issue #71）：旧实现是一行写死的包名数组，新增一个带外部依赖的
   * `packages/foo` 忘了改它 ⇒ 产物缺依赖，只有手跑 `verify-install` 才暴露。扫目录 + 例外表之后
   * 「忘记登记」变成不可能；例外只允许 `不打包进CLI` 里写了理由、且**不是发布物**（private）的包。
   */
  const 包们 = (await readdir(join(仓根, 'packages'), { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
  for (const pkgName of 包们) {
    const pkgPath = join(仓根, 'packages', pkgName, 'package.json')
    if (!existsSync(pkgPath)) continue
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
      private?: boolean
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    if (不打包进CLI[pkgName] !== undefined) {
      if (pkg.private !== true) throw new Error(`包 ${pkgName} 在「不打包进 CLI」例外表里但不是 private —— 它可能是发布物：${不打包进CLI[pkgName]}`)
      continue
    }
    for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
      if (!dep.startsWith('@daluo/') && !versions.has(dep)) versions.set(dep, range)
    }
    for (const [dep, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (!dep.startsWith('@daluo/') && !optional.has(dep)) optional.set(dep, range)
    }
  }
  // 同时在两处的按**必需**算（声明的更强者赢）；`optionalDependencies` 不是「也许要用」，
  // 而是「装不上也能跑」——见 `node-pty` / `@trycua/cua-driver` 的那两条注释。
  for (const dep of [...optional.keys()]) if (versions.has(dep)) optional.delete(dep)
  const sort = (m: Map<string, string>): Record<string, string> =>
    Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)))
  return { dependencies: sort(versions), optionalDependencies: sort(optional) }
}

/**
 * **依赖并集 ⇄ cli/package.json 一致性**（issue #71 的闸）：`externalDeps()` 扫出来的并集必须
 * 与已提交的 `packages/cli/package.json` 声明一致——新增一个带外部依赖的包却忘了 `npm run build`，
 * 这里立刻红（而不是等发布时装包失败）。
 * @returns 问题列表（空 = 一致）。
 */
export function 依赖并集不一致(
  并集: { dependencies: Record<string, string>; optionalDependencies: Record<string, string> },
  cliManifest: unknown,
): string[] {
  const pkg = (cliManifest ?? {}) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
  const 问题: string[] = []
  const 比 = (组: 'dependencies' | 'optionalDependencies', 期望: Record<string, string>): void => {
    const 实际 = pkg[组] ?? {}
    for (const [dep, range] of Object.entries(期望)) {
      if (实际[dep] === undefined) 问题.push(`${组} 缺 ${dep}@${range} —— 新增/改动了带外部依赖的包，跑一次 npm run build`)
      else if (实际[dep] !== range) 问题.push(`${组} 的 ${dep} 版本不一致（manifest ${实际[dep]}，并集 ${range}）`)
    }
    for (const dep of Object.keys(实际)) if (期望[dep] === undefined) 问题.push(`${组} 多出 ${dep} —— 已不再被任何包依赖，跑一次 npm run build 收敛`)
  }
  比('dependencies', 并集.dependencies)
  比('optionalDependencies', 并集.optionalDependencies)
  return 问题
}

/**
 * 递归列出目录里的**普通文件**（相对路径、`/` 分隔、排序）。
 * 复制要按清单走而不是「拷个大概」：漏一个 `assets/*.js` 的症状是页面 500，构建期看不出来。
 */
async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await listFiles(join(dir, entry.name), rel)))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

async function syncCliDependencies(
  deps: Record<string, string>,
  optionalDeps: Record<string, string>,
): Promise<void> {
  const pkgPath = join(cliDir, 'package.json')
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const current = JSON.stringify(pkg.dependencies ?? {})
  const next = JSON.stringify(deps)
  const currentOptional = JSON.stringify(pkg.optionalDependencies ?? {})
  const nextOptional = JSON.stringify(optionalDeps)
  if (current === next && currentOptional === nextOptional) return
  pkg.dependencies = deps
  // 组里空了就**删掉字段**（留一个空对象会让 `npm i --omit=optional` 的语义凭空多一层；读回自检也会报）
  if (Object.keys(optionalDeps).length > 0) pkg.optionalDependencies = optionalDeps
  else delete pkg.optionalDependencies
  // @daluo/* 源码依赖移到 devDependencies（开发期类型解析用；产物已 inline，运行时不装）
  pkg.devDependencies = {
    // `*` 而不是写死版本：这些包**从不单独发布**（产物已 inline），写成版本号只会让每次发版
    // 都要同步 5 个 manifest，且 `npm version` 一改发布包版本，这里的不匹配会让 npm 去 registry
    // 抓旧副本（`packages/*/node_modules/@daluo/core` 两份 EventLog 的伪红就是这么来的）。
    '@daluo/core': '*',
    '@daluo/cordis': '*',
    ...(pkg.devDependencies ?? {}),
  }
  // **原子写**（issue #71）：先写临时文件再 rename——写到一半失败不会留下半个 manifest。
  const tmpPath = `${pkgPath}.tmp`
  await writeFile(tmpPath, JSON.stringify(pkg, null, 2) + '\n')
  await rename(tmpPath, pkgPath)
  /**
   * **写回后读回自检**（2026-10-23）：`optionalDependencies` 这一组是 issue #10 的立身之本
   * ——写丢它，`--omit=optional` 就白省了（用户以为瘦安装了，实际 manifest 还要求它）。
   * 读回比对而不是信任 `writeFile`：并发写（另一个会话正跑 build）与手改 manifest 都会在这一步露出来。
   */
  const 回读 = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
  }
  const 期望Optional = Object.keys(optionalDeps).length > 0 ? optionalDeps : undefined
  if (JSON.stringify(回读.dependencies ?? {}) !== next) throw new Error('写回 cli dependencies 后读回不一致（build 与 manifest 不同步）')
  if (JSON.stringify(回读.optionalDependencies) !== JSON.stringify(期望Optional)) {
    throw new Error('写回 cli optionalDependencies 后读回不一致 —— --omit=optional 会失效')
  }
  console.log(`  同步 dependencies：${Object.keys(deps).join(', ')}`)
  if (Object.keys(optionalDeps).length > 0) {
    console.log(`  同步 optionalDependencies：${Object.keys(optionalDeps).join(', ')}（装不上也能跑；要瘦安装用 --omit=optional）`)
  }
}

/**
 * 构建 Web 前端（`packages/web` → `packages/web/dist`），并把产物逐文件拷到
 * **`<run.js 同目录>/ui-web/`**（`packages/server/src/web.ts` 的 `resolveWebDir` 打包态口径）。
 *
 * 为什么按清单复制而不是整目录 cp：漏一个 `assets/*.js` 的症状是页面 500/白屏，构建期看不出来；
 * 复制清单 + 数量断言让「产物不完整」当场失败。
 */
async function buildWeb(目标dist: string): Promise<void> {
  const webDir = join(root, 'packages', 'web')
  const distDir = join(webDir, 'dist')
  console.log('  构建 Web 前端（vite build）…')
  const 输出 = runNpm(['run', 'build'], webDir)
  process.stdout.write(输出)
  const files = await listFiles(distDir)
  if (files.length === 0) throw new Error(`web 产物为空：${distDir}`)
  if (!files.includes('index.html')) throw new Error(`web 产物缺 index.html：${distDir}`)
  if (!files.some((file) => file.startsWith('assets/') && file.endsWith('.js'))) {
    throw new Error(`web 产物缺 assets/*.js：${distDir}`)
  }
  const target = join(目标dist, 'ui-web')
  await rm(target, { recursive: true, force: true })
  for (const rel of files) {
    const to = join(target, rel)
    await mkdir(dirname(to), { recursive: true })
    await copyFile(join(distDir, rel), to)
  }
  console.log(`✓ Web 产物：dist/ui-web/（${String(files.length)} 个文件）`)
}

async function main(): Promise<void> {
  const externalGroups = await externalDeps()
  const external = externalGroups.dependencies
  /**
   * **原子构建**（issue #71）：先建到 `dist.tmp`，全部成功（bundle + web + 构建戳 + manifest 写回）
   * 才 `dist → dist.old`、`dist.tmp → dist` 原子换名；中途任何一步失败 ⇒ 删临时目录、旧 dist 一字不动。
   * 旧实现是「先 rm -rf dist 再建」，失败就留下半成品，且 manifest 可能已被写回。
   */
  await rm(tmpDist, { recursive: true, force: true })
  await rm(oldDist, { recursive: true, force: true })
  try {
  const result = await build({
    entryPoints: [join(cliDir, 'src', 'run.ts')],
    outfile: join(tmpDist, 'run.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.js' },
    // external 必须**同时**含 optional 那组：原生模块（node-pty）不能 inline，且装不上时
    // 要在运行期走到「降级」而不是在构建期被吞进产物。
    external: ['node:*', ...Object.keys(external), ...Object.keys(externalGroups.optionalDependencies)],
    logLevel: 'warning',
    metafile: true,
  })

  // 前端产物与服务端同批构建：`GET /` 读的就是它（打包态 `<run.js 同目录>/ui-web/`）。
  await buildWeb(tmpDist)

  // 构建戳（防交付断点）：写**构建时的 HEAD**；`verify-install` 打包前会消费它（与当前 HEAD 不一致即拒，
  // 见 issue #71 —— 旧实现只有 `.scratch/serve-public/make-cloud-bundle.mjs` 一个消费者，等于空转）。
  const head = (() => {
    try {
      return execSync('git rev-parse HEAD', { cwd: root }).toString().trim()
    } catch {
      return 'unknown'
    }
  })()
  await writeFile(join(tmpDist, 'BUILD-STAMP'), `${head}\n`, 'utf8')

  // **构建全部成功之后**再写回依赖并集（旧实现在构建前写：失败会留下已被改写的 manifest）。
  await syncCliDependencies(external, externalGroups.optionalDependencies)

  // 原子换名：旧 dist 备份 → 新 dist 就位 → 删除备份。任一步失败都停在「旧 dist 还在」的状态。
  if (existsSync(distDir)) await rename(distDir, oldDist)
  await rename(tmpDist, distDir)
  await rm(oldDist, { recursive: true, force: true })

  const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0
  console.log(`✓ 构建完成：${outFile.replace(root + '/', '')}（${(bytes / 1024).toFixed(1)} KB）`)
  } catch (error) {
    // 失败就删临时目录；旧 dist（若已备份）还原。
    await rm(tmpDist, { recursive: true, force: true }).catch(() => undefined)
    if (!existsSync(distDir) && existsSync(oldDist)) await rename(oldDist, distDir).catch(() => undefined)
    throw error
  }
}

/**
 * **只在被直接执行时**跑构建（判据要 import `externalDeps` 验分组 —— 同 `check-module-hygiene.ts`
 * 的守卫）。少了它，`import '../../../../scripts/build.ts'` 的那一行会当场开始构建并清 `dist/`。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`构建失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
