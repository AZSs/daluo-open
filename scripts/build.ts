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
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { runNpm } from './npm-run.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(root, 'packages', 'cli')
const outFile = join(cliDir, 'dist', 'run.js')
/** web 前端的产物目录（`vite build` 输出；`spec/web-frontend.md` 决策 5）。 */
const webDistDir = join(root, 'packages', 'web', 'dist')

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
  for (const pkgName of ['cli', 'core', 'cordis', 'cosmokit', 'server']) {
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
 * 页面资源（`packages/server/src/ui/page.{css,js}`）→ `dist/`（**与 `run.js` 同级**）。
 *
 * **为什么产物不再只有一个文件**（2026-09-21）：页面的 CSS 与 JS 此前装在 TS 模板字面量里
 * （67 处转义书写税 + 一道专门看住它的闸），改成**真资源文件**后由运行时读盘 ⇒ 分发物必须带着它们。
 * 拷完**逐字节比对**：这是「交付断点」那道闸的延伸——dist 停在旧提交、或资源漏拷，
 * 都在这里当场报错，而不是等用户在浏览器里看到一张空白页。
 *
 * **为什么是平铺而不是 `dist/ui/`**：esbuild 会把目录结构**拍平**，bundled 之后
 * `import.meta.url` 指向 `dist/run.js`，所以页面侧的「同目录」就是 `dist/` 本身
 * （当时拷进 `dist/ui/` 就是这么错的：真起一次 serve 立刻报「页面资源读不到」）。
 */
async function copyPageAssets(distDir: string): Promise<void> {
  const srcDir = join(root, 'packages', 'server', 'src', 'ui')
  await mkdir(distDir, { recursive: true })
  const names = ['page.css', 'page.js']
  for (const name of names) {
    const src = await readFile(join(srcDir, name))
    await writeFile(join(distDir, name), src)
    const back = await readFile(join(distDir, name))
    if (!back.equals(src)) throw new Error(`页面资源拷贝后不一致：${name}`)
  }
  console.log(`  页面资源：dist/（${names.join(' / ')}，与 run.js 同级）`)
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

/**
 * 构建 web 前端（`packages/web` 的 `vite build`）——`/app` 的页面与 `/app/assets/*` 资源来自这里。
 *
 * 走 `npm run build --workspace @daluo/web`（而不是直接调 vite 的 bin）：workspace 脚本是
 * `package.json` 里的单一来源，独立跑 `npm run build -w @daluo/web` 与接进构建链**同一条命令**，
 * 不会出现「两条路各写一份 vite 参数」。
 */
function buildWeb(): void {
  console.log('  构建 web 前端（vite build）…')
  const out = runNpm(['run', 'build', '--workspace', '@daluo/web'], root)
  for (const line of out.trim().split('\n')) {
    if (line.trim() !== '') console.log(`  ${line.trim()}`)
  }
}

/**
 * web 产物（`packages/web/dist` 整个）→ `dist/ui-web/`（**与 `run.js` 同级**的目录）。
 *
 * **为什么是目录 `ui-web/`、且不能拍平**：`packages/server/src/web.ts` 在打包态按
 * `<run.js 同目录>/ui-web/` 找 `index.html` 与 `assets/`（esbuild 会把目录结构拍平，`import.meta.url`
 * 就是 `dist/run.js`）；目录名用 spec 决策 1 的 `ui-web`，比 `web/` 更明确（旁边还有 `page.css` 那组旧页面资源）。
 *
 * 拷完**逐字节比对**（同 `copyPageAssets`）：这是「交付断点」那道闸的延伸——dist 停在旧提交、
 * 或资源漏拷，都在这里当场报错，而不是等用户在浏览器里看到 `/app` 500。
 */
async function copyWebDist(distDir: string): Promise<void> {
  const dst = join(distDir, 'ui-web')
  let files: string[]
  try {
    files = await listFiles(webDistDir)
  } catch (error) {
    throw new Error(`web 产物目录读不到：${webDistDir}（${(error as Error).message}）—— 先跑一次 \`npm run build -w @daluo/web\``)
  }
  if (!files.includes('index.html')) {
    throw new Error(`web 产物缺 index.html：${join(webDistDir, 'index.html')}（vite 的输出目录被改坏了？）`)
  }
  if (!files.some((rel) => /^assets\/[^/]+\.js$/.test(rel))) {
    throw new Error(`web 产物缺 assets/*.js：${join(webDistDir, 'assets')}（Vite 的 bundle 没产出来？）`)
  }
  await rm(dst, { recursive: true, force: true })
  for (const rel of files) {
    const src = await readFile(join(webDistDir, rel))
    const target = join(dst, rel)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, src)
    const back = await readFile(target)
    if (!back.equals(src)) throw new Error(`web 产物拷贝后不一致：${rel}`)
  }
  // 反方向也要一致：目标里多出文件说明清目录失败（旧 hash 的产物会让「长缓存」发出去的字节不可控）
  const 回读 = await listFiles(dst)
  if (JSON.stringify(回读) !== JSON.stringify(files)) {
    throw new Error(`web 产物拷贝后文件清单不一致：源 ${files.length} 个、目标 ${回读.length} 个`)
  }
  console.log(`  web 产物：dist/ui-web/（${files.length} 个文件，与源逐字节一致）`)
}

/**
 * 把外部依赖写回 cli 包的 dependencies（产物 import 什么，包就声明什么——防漂移）。
 *
 * **两组分开写**（2026-10-23）：`optionalDependencies` 那组是「装不上也能跑」的原生依赖
 * （`node-pty` / `@trycua/cua-driver`）。写进 `dependencies` 会让 `--omit=optional` 失效，
 * 于是 headless 容器又得为它装编译链（GitHub issue #10）；只写在 optional 里则
 * `npm i -g @daluo/cli` 仍会尝试装（npm 的缺省行为），要瘦就得显式 `--omit=optional`。
 */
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

async function main(): Promise<void> {
  // **先构建 web 前端**：它失败时旧 `dist/` 还没被清掉（装配产物不该因为前端没构建而变成半截）。
  buildWeb()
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

  // 页面资源跟着产物走（运行时读盘 ⇒ dist 不再自足；拷完逐字节断言）
  await copyPageAssets(join(cliDir, 'dist'))
  // web 前端产物（`/app` 的页面与 `/app/assets/*`）同样跟着产物走，落点是 `dist/ui-web/`
  await copyWebDist(join(cliDir, 'dist'))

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
