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
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { runNpm } from './npm-run.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(root, 'packages', 'cli')
const outFile = join(cliDir, 'dist', 'run.js')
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
export async function externalDeps(): Promise<{
  dependencies: Record<string, string>
  optionalDependencies: Record<string, string>
}> {
  const versions = new Map<string, string>()
  const optional = new Map<string, string>()
  // computer-use（2026-11-05 拆出 core 的能力包）：`@trycua/cua-driver` 的 optional 声明跟着它搬了家，
  // 不进这张清单 ⇒ union 里就没有这条 ⇒ 写回会把 cli 的 optionalDependencies 洗掉（瘦安装语义破坏）。
  // terminal（2026-11-05 拆出 core 的能力包）：node-pty 的 optional 声明跟着它搬了家，
  // 与上面 computer-use 那条同款道理——漏了它 union 就缺 node-pty，写回会把瘦安装语义洗掉。
  for (const pkgName of ['cli', 'computer-use', 'core', 'cordis', 'cosmokit', 'lsp', 'memory', 'server', 'team', 'terminal']) {
    const pkg = JSON.parse(await readFile(join(root, 'packages', pkgName, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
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
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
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
async function buildWeb(): Promise<void> {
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
  const target = join(cliDir, 'dist', 'ui-web')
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
  await rm(join(cliDir, 'dist'), { recursive: true, force: true })

  const result = await build({
    entryPoints: [join(cliDir, 'src', 'run.ts')],
    outfile: outFile,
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

  // 产物 import 什么，包就声明什么——自动写回，防手写漂移
  await syncCliDependencies(external, externalGroups.optionalDependencies)

  // 前端产物与服务端同批构建：`GET /` 读的就是它（打包态 `<run.js 同目录>/ui-web/`）。
  await buildWeb()

  const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0
  console.log(`✓ 构建完成：${outFile.replace(root + '/', '')}（${(bytes / 1024).toFixed(1)} KB）`)

  // 构建戳（防交付断点——已三次踩到：dist 停在旧提交、打包带上去的还是旧形态）：
  // 写入构建时的 HEAD，make-cloud-bundle 打包前断言与当前 HEAD 一致，不一致拒绝（先 npm run build）。
  // 必须在 main() 内（构建之后）写——放顶层会和 main 开头的「清 dist」赛跑，戳被清掉（当场抓到）。
  const head = (() => {
    try {
      return execSync('git rev-parse HEAD', { cwd: root }).toString().trim()
    } catch {
      return 'unknown'
    }
  })()
  await writeFile(join(cliDir, 'dist', 'BUILD-STAMP'), `${head}\n`, 'utf8')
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
