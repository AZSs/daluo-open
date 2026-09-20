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
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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
async function externalDeps(): Promise<Record<string, string>> {
  const versions = new Map<string, string>()
  for (const pkgName of ['cli', 'core', 'cordis', 'cosmokit', 'server']) {
    const pkg = JSON.parse(await readFile(join(root, 'packages', pkgName, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
      if (!dep.startsWith('@daluo/') && !versions.has(dep)) versions.set(dep, range)
    }
  }
  return Object.fromEntries([...versions].sort(([a], [b]) => a.localeCompare(b)))
}

/** 把外部依赖写回 cli 包的 dependencies（产物 import 什么，包就声明什么——防漂移）。 */
async function syncCliDependencies(deps: Record<string, string>): Promise<void> {
  const pkgPath = join(cliDir, 'package.json')
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const current = JSON.stringify(pkg.dependencies ?? {})
  const next = JSON.stringify(deps)
  if (current === next) return
  pkg.dependencies = deps
  // @daluo/* 源码依赖移到 devDependencies（开发期类型解析用；产物已 inline，运行时不装）
  pkg.devDependencies = {
    '@daluo/core': '0.1.0',
    '@daluo/cordis': '0.1.0',
    ...(pkg.devDependencies ?? {}),
  }
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  console.log(`  同步 dependencies：${Object.keys(deps).join(', ')}`)
}

async function main(): Promise<void> {
  const external = await externalDeps()
  await rm(join(cliDir, 'dist'), { recursive: true, force: true })

  const result = await build({
    entryPoints: [join(cliDir, 'src', 'run.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.js' },
    external: ['node:*', ...Object.keys(external)],
    logLevel: 'warning',
    metafile: true,
  })

  // 产物 import 什么，包就声明什么——自动写回，防手写漂移
  await syncCliDependencies(external)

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

main().catch((error: unknown) => {
  console.error(`构建失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
