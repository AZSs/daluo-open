/**
 * SDK 消费验证（能力差距审计 A3）：证明 `@daluo/core` 的**发布物**真能被第三方消费。
 *
 * **为什么必须有这一步**：workspace 符号链接 + Node 原生直跑 TS 会让
 * `import '@daluo/core'` 在仓库内畅通无阻——但第三方把它装进 `node_modules` 后，Node
 * **拒绝剥离 node_modules 下的 TS**（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）。
 * 「workspace 里能 import」不等于「装出去能 import」。对齐 `scripts/verify-install.ts`
 * 的做法：**从 tarball 内部读 manifest**、**仓库外一次性 consumer**、**净化环境**。
 *
 * 三条断言：
 * ① **载荷**：tarball 里只有 `.js`/`.d.ts`（无 `src/`、无非声明 `.ts`），入口指向 dist，
 *    且 `.d.ts` 里的相对说明符**没有残留 `.ts`**（消费者解析不了）；
 * ② **运行时**：仓库外 consumer 装 tarball 后，**普通 node** 能 import 并拿到具名导出；
 *    **且 `@daluo/core/package.json` 能解析**（读版本/engines 的常规做法——dist 的 `exports`
 *    漏掉这一条就 `ERR_PACKAGE_PATH_NOT_EXPORTED`，2026-10-21 真装 tarball 时撞出过）；
 * ③ **类型**：consumer 里 `tsc --noEmit` 能解析公开类型（这才证明声明树是通的）。
 */
import { execFileSync } from 'node:child_process'
import { cleanEnv, runNpm } from './npm-run.ts'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const coreDir = join(root, 'packages', 'core')
const distDir = join(coreDir, 'dist')

/**
 * 要求发布物必须导出的具名符号（SDK 契约的抽样锚点）。
 *
 * 早先这里列了 `createVerifyWorkTool` / `createDeclareUnverifiableTool`——属「循环内建工具工厂」，
 * 收窄后进 `@daluo/core/internal`（spec/sdk-surface.md），故换成策展面上的代表（runner/装配/提示词）。
 * 抽查目的不变：证明 tarball 装出来能被**普通 node** import 到真货。
 */
const REQUIRED_EXPORTS = [
  'AgentRunner',
  'EventLog',
  'Scheduler',
  'createPolicy',
  'assembleSystemPrompt',
  'assembleTools',
  'loadLlmConfig',
]

function run(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 递归收集文件（相对路径）。 */
function listFiles(dir: string, base = dir): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full, base))
    else out.push(full.slice(base.length + 1).replace(/\\/g, '/'))
  }
  return out
}

function main(): void {
  const packedDir = mkdtempSync(join(tmpdir(), 'daluo-sdk-pack-'))
  const unpackDir = mkdtempSync(join(tmpdir(), 'daluo-sdk-unpack-'))
  const consumerDir = mkdtempSync(join(tmpdir(), 'daluo-sdk-consumer-'))
  try {
    // ⓪ 先构建（一条命令跑完，避免「忘了先 build」的坑）
    console.log('  构建 SDK…')
    execFileSync(process.execPath, [join(root, 'scripts', 'build-sdk.ts')], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: cleanEnv() })

    // ① 从 dist 打包（发布物是 dist，不是源码树）
    const out = runNpm(['pack', '--pack-destination', packedDir], distDir)
    const tarball = out.trim().split('\n').pop()!.trim()
    const tarballPath = join(packedDir, tarball)
    console.log(`  打包：${tarball}`)

    // ② 从 tarball 内部读 manifest
    // GNU tar 会把 `C:\…` 当成远端主机（Cannot connect to C:）——**一律用相对路径 + cwd**
    const manifest = JSON.parse(run('tar', ['-xOzf', tarball, 'package/package.json'], packedDir)) as {
      name: string
      version: string
      main?: string
      types?: string
      engines?: { node?: string }
      exports?: Record<string, { types?: string; import?: string } | string>
      optionalDependencies?: Record<string, string>
      sideEffects?: boolean
    }
    if (manifest.main !== './index.js' || manifest.types !== './index.d.ts') {
      throw new Error(`manifest 入口不对：main=${String(manifest.main)} types=${String(manifest.types)}`)
    }
    const rootExport = manifest.exports?.['.']
    if (rootExport === undefined || typeof rootExport === 'string' || rootExport.import !== './index.js' || rootExport.types !== './index.d.ts') {
      throw new Error(`manifest exports 不对：${JSON.stringify(manifest.exports)}`)
    }
    // dist 的 manifest 是**发布物的唯一真相**：源码树 `exports` 里的 `./package.json` 必须跟着走。
    // 漏了它就等于消费者 `import '@daluo/core/package.json'`（读版本 / engines 的常规做法）拿到
    // ERR_PACKAGE_PATH_NOT_EXPORTED——2026-10-21 真装 tarball 时撞出来的，旧闸只断言 `.` 抓不到。
    /**
     * **`sideEffects: false` 必须出现在发布物里**（`B-01` 第一轮审查 P0）：源码树那份写了不算数——
     * 宿主装到的是 dist 这份 manifest；漏抄 = 打包器拿不到「这张图可以摇」的信号。
     */
    if (manifest.sideEffects !== false) {
      throw new Error(`manifest 缺 "sideEffects": false（宿主打包器摇不掉没用到的图）：${JSON.stringify(manifest.sideEffects)}`)
    }
    if (manifest.exports?.['./package.json'] !== './package.json') {
      throw new Error(`manifest exports 缺 './package.json'（消费者读不到包元数据）：${JSON.stringify(Object.keys(manifest.exports ?? {}))}`)
    }
    /**
     * **可选依赖必须跟着走**（2026-10-23，issue #10 的回归）：dist manifest 是发布物的唯一真相，
     * 漏抄 `optionalDependencies` 就等于消费者装不到 `node-pty` / `@trycua/cua-driver`——
     * 终端**静默**降级、computer-use 不可用，而「能 import」的闸全绿。
     * 按**源 manifest 逐字**比：写死一份清单会在下次改版本号时假红。
     */
    const 源可选 = (JSON.parse(readFileSync(join(distDir, '..', 'package.json'), 'utf8')) as {
      optionalDependencies?: Record<string, string>
    }).optionalDependencies ?? {}
    if (JSON.stringify(manifest.optionalDependencies ?? {}) !== JSON.stringify(源可选)) {
      throw new Error(
        `发布物 manifest 的 optionalDependencies 与源不一致（消费者会装不到它们）：\n` +
        `  源：${JSON.stringify(源可选)}\n  发布物：${JSON.stringify(manifest.optionalDependencies ?? {})}`,
      )
    }

    // 同理：engines 是所有发布字段里唯一**有运行时后果**的（Node 版本不够时装/跑都出事），单独断言。
    if (manifest.engines?.node === undefined) {
      throw new Error(`manifest 缺 engines.node（Node 版本约束没抄进 dist）：${JSON.stringify(manifest.engines ?? null)}`)
    }

    // ③ 解包做载荷断言（比逐个 -xO 更直观）
    run('tar', ['-xzf', tarball, '-C', relative(packedDir, unpackDir)], packedDir)
    const pkgRoot = join(unpackDir, 'package')
    const files = listFiles(pkgRoot)
    const srcFiles = files.filter((f) => f.startsWith('src/'))
    if (srcFiles.length > 0) throw new Error(`tarball 含源码目录（files 手滑）：\n  ${srcFiles.slice(0, 5).join('\n  ')}`)
    const strayTs = files.filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    if (strayTs.length > 0) throw new Error(`tarball 含 ${strayTs.length} 个非声明 .ts（分发物应为 .js）：\n  ${strayTs.slice(0, 5).join('\n  ')}`)
    if (!files.includes('index.js') || !files.includes('index.d.ts')) {
      throw new Error(`tarball 缺少入口产物：${files.slice(0, 8).join(', ')}`)
    }
    // 许可证正文必须真在包里：dist 是独立发布目录，npm 只自动带**包目录**里的 LICENSE，
    // 源码树那份不在搜索路径上（build-sdk 会复制；漏了就只剩 manifest 里一个 "MIT" 字样）。
    if (!files.includes('LICENSE')) throw new Error('tarball 缺 LICENSE（发布物只有 manifest 的 license 字段，没有许可证正文）')
    // README 同理：npm 包页显示的就是它。客户 `npm i` 之后点进包页看到空白，等于没有上手文档。
    if (!files.includes('README.md')) throw new Error('tarball 缺 README.md（npm 包页会是空白）')

    // ④ `.d.ts` 相对说明符不得残留 .ts（消费者解析不了；构建期的改写必须真落地）
    const specifierRe = /(?:from\s+|import\()\s*['"](\.{1,2}\/[^'"]+)\.ts['"]/g
    const badSpecifiers: string[] = []
    for (const file of files.filter((f) => f.endsWith('.d.ts'))) {
      const text = readFileSync(join(pkgRoot, file), 'utf8')
      for (const match of text.matchAll(specifierRe)) badSpecifiers.push(`${file}: ${match[1]}.ts`)
    }
    if (badSpecifiers.length > 0) {
      throw new Error(`.d.ts 里有 ${badSpecifiers.length} 处 .ts 说明符（消费者无法解析）：\n  ${badSpecifiers.slice(0, 5).join('\n  ')}`)
    }

    /**
     * ④b **裸说明符必须解析得到**（2026-11-10 加，0.2.0 发布后验收抓的）：
     * `@daluo/core` 把 `@daluo/cordis` / `@daluo/cosmokit` 的**运行时**内联进 `index.js`，
     * 而 `.d.ts` 里原样留了 `from '@daluo/cordis'`——那两个包 npm 上根本不存在
     * （cordis 是源码直发的 workspace 包），消费者一 `tsc`（默认 `skipLibCheck: false`）
     * 就是 12 条 `TS2307`。这条闸比 ⑦ 更早、更直接：**声明树里出现的每个包名，
     * 要么是发布 manifest 声明的依赖，要么是 `node:` 内置**。vendored 包必须先内联声明
     * 再改写成相对路径（`build-sdk.ts` 的 `rewriteVendoredSpecifiers`）。
     */
    const 声明依赖 = new Set([
      ...Object.keys((manifest.dependencies ?? {}) as Record<string, string>),
      ...Object.keys((manifest.optionalDependencies ?? {}) as Record<string, string>),
      ...Object.keys((manifest.peerDependencies ?? {}) as Record<string, string>),
      // Node 内置模块可省略 `node:` 前缀（`import("fs/promises").FileHandle` 就是这种写法）
      ...builtinModules,
    ])
    const 包名 = (说明符: string): string => {
      const 段 = 说明符.split('/')
      return 说明符.startsWith('@') ? 段.slice(0, 2).join('/') : (段[0] as string)
    }
    // 注释里的示例 import（`import('/abs/x.ts')`）不是真说明符，先剥掉再扫
    const 去注释 = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const bareRe = /(?:from\s+|import\()\s*['"]([^'"]+)['"]/g
    const 未声明 = new Map<string, string[]>()
    for (const file of files.filter((f) => f.endsWith('.d.ts'))) {
      const text = 去注释(readFileSync(join(pkgRoot, file), 'utf8'))
      for (const match of text.matchAll(bareRe)) {
        const specifier = match[1] as string
        if (specifier.startsWith('.') || specifier.startsWith('node:')) continue
        const name = 包名(specifier)
        if (声明依赖.has(name)) continue
        未声明.set(specifier, [...(未声明.get(specifier) ?? []), file])
      }
    }
    if (未声明.size > 0) {
      const 明细 = [...未声明].slice(0, 6).map(([s, fs]) => `${s} ← ${fs.slice(0, 2).join('、')}${fs.length > 2 ? ` 等 ${fs.length} 处` : ''}`)
      throw new Error(`.d.ts 引用了未声明的包（消费者装不到、也没内联声明）：\n  ${明细.join('\n  ')}`)
    }

    // ⑤ 仓库外一次性 consumer
    mkdirSync(join(consumerDir, 'node_modules'), { recursive: true })
    writeFileSync(
      join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'daluo-sdk-consumer', private: true, type: 'module', dependencies: { [manifest.name]: `file:${tarballPath}` } }, null, 2),
    )
    console.log('  安装（仓库外 consumer，依赖走 registry）…')
    // **不 omit optional**（2026-10-23 改）：这里验的是「普通客户 `npm i @daluo/core` 之后能不能跑」，
    // 而普通客户**会**装上 optional。原来带 `--omit=optional` 是为了省时间，代价是下面那条真 PTY 探针
    // 永远量不到「客户装完终端可用」——issue #10 把 node-pty 挪进 optionalDependencies 之后，
    // 这条闸立刻变成了自相矛盾（瘦装必无 PTY，却断言 PTY 起来）。瘦装形态单列一档（⑥c）。
    runNpm(['install', '--no-audit', '--no-fund', '--package-lock=false'], consumerDir)

    // ⑥ 运行时：普通 node 能 import（这一步就是 ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING 的照妖镜）
    //    外加一条**解析**断言：`<包名>/package.json` 必须走得通（走 exports，绕过不了）。
    //    它同时钉住「manifest 里的 engines 真到了消费者手里」——这是发布字段里唯一有运行时后果的。
    const probe = `const m = await import('${manifest.name}');
const missing = ${JSON.stringify(REQUIRED_EXPORTS)}.filter((n) => typeof m[n] === 'undefined');
if (missing.length > 0) { console.error('缺导出：' + missing.join(', ')); process.exit(3) }
const { readFileSync } = await import('node:fs');
const metaUrl = import.meta.resolve('${manifest.name}/package.json');
const meta = JSON.parse(readFileSync(new URL(metaUrl), 'utf8'));
if (!meta.engines || !meta.engines.node) { console.error('发布物 manifest 缺 engines.node'); process.exit(4) }
if (meta.version !== ${JSON.stringify(manifest.version)}) { console.error('版本对不上：' + meta.version); process.exit(5) }
console.log('导出数=' + Object.keys(m).length + ' engines=' + meta.engines.node)`
    const runtimeOut = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: consumerDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv(),
    })
    console.log(`  运行时 import 通过（${runtimeOut.trim()}，抽查 ${REQUIRED_EXPORTS.length} 个具名导出）`)

    // ⑥b 终端真 PTY 探针已**移出本闸**（2026-11-10）：终端能力随内核边界收敛搬到 `@daluo/terminal`
    // （`private`），`@daluo/core` 的发布物不再声明 node-pty，公开面也没有 `TerminalSession`。
    // PTY 的客户侧验证归 `@daluo/cli`——verify-install 断言发布 manifest **真声明**了两个原生可选
    // 依赖（issue #10 的根因：manifest 与 esbuild external 两份清单漏抄 ⇒ 客户静默降级），
    // 真 spawn 由 TUI e2e 覆盖。这里只钉住反方向：**core 别再声明终端依赖**——
    // 否则客户会白装 40M，而核心包里一个对应能力都拿不到。
    for (const 不该有 of ['node-pty', '@trycua/cua-driver']) {
      if (((manifest.optionalDependencies ?? {}) as Record<string, string>)[不该有] !== undefined) {
        throw new Error(`@daluo/core 又声明了 ${不该有}：终端能力已拆到 @daluo/terminal，客户装了也没有对应用法`)
      }
    }

    /**
     * ⑥c **瘦安装**（`--omit=optional`）：core 已没有 optional 依赖（终端/computer-use 都拆走了），
     * 瘦装与普通装应当等价——这条钉住「瘦装也真的能 import、导出面不缩水」。
     * issue #10 那条「终端降级但不崩」的原意已随终端能力迁到 `@daluo/cli`（见 ⑥b 的说明）。
     */
    const 瘦consumer = mkdtempSync(join(tmpdir(), 'daluo-sdk-slim-'))
    mkdirSync(join(瘦consumer, 'node_modules'), { recursive: true })
    writeFileSync(
      join(瘦consumer, 'package.json'),
      JSON.stringify({ name: 'daluo-sdk-slim', private: true, type: 'module', dependencies: { [manifest.name]: `file:${tarballPath}` } }, null, 2),
    )
    runNpm(['install', '--no-audit', '--no-fund', '--package-lock=false', '--omit=optional'], 瘦consumer)
    writeFileSync(
      join(瘦consumer, 'slim-probe.mjs'),
      `const m = await import('${manifest.name}')
const 数 = Object.keys(m).length
if (typeof m.AgentRunner !== 'function') { console.error('瘦安装后 AgentRunner 不可用'); process.exit(8) }
if (数 < 100) { console.error('瘦安装后导出面缩水：' + 数); process.exit(8) }
console.log('瘦安装：能 import，导出面 ' + 数 + ' 个（与普通装一致）')`,
    )
    console.log(`  ${execFileSync(process.execPath, [join(瘦consumer, 'slim-probe.mjs')], {
      cwd: 瘦consumer, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...cleanEnv(), PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: 瘦consumer },
    }).trim()}`)

    // ⑦ 类型：consumer 侧 tsc 解析公开类型（声明树必须自洽）
    //    **不开 `--skipLibCheck`**（2026-11-10 改）：这个开关会把「`.d.ts` 内部解析失败」全咽掉，
    //    于是 ④b 抓的那种裸说明符缺陷在 ⑦ 里永远是绿的——原来那条闸只验了我手写的 `use.ts`，
    //    没验声明树本身。cordis 缺陷（12 条 TS2307）从第一版活到 0.2.0，就是它漏的。
    writeFileSync(
      join(consumerDir, 'use.ts'),
      `import { AgentRunner, EventLog, assembleTools, Context, Service, type RunInput, type SessionEvent } from '${manifest.name}'
const names: string[] = [AgentRunner.name, EventLog.name, assembleTools.name]
const ctx = null as unknown as Context
const svc = null as unknown as typeof Service
const input = null as unknown as RunInput
const event = null as unknown as SessionEvent
export { names, ctx, svc, input, event }
`,
    )
    // consumer 需要 @types/node（core 的公开类型引用 node 类型）——从本仓复制，免得依赖网络。
    // **它的传递依赖也要带**（2026-11-10 踩的）：`@types/node` 自己 `import ... from 'undici-types'`，
    // 只拷一个目录的话，`--skipLibCheck` 一关就是 5 条 TS2307——那是夹具缺件，不是 core 的缺陷。
    mkdirSync(join(consumerDir, 'node_modules', '@types'), { recursive: true })
    cpSync(join(root, 'node_modules', '@types', 'node'), join(consumerDir, 'node_modules', '@types', 'node'), { recursive: true })
    const nodeTypesDeps = Object.keys((JSON.parse(readFileSync(join(root, 'node_modules', '@types', 'node', 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {})
    for (const dep of nodeTypesDeps) {
      cpSync(join(root, 'node_modules', dep), join(consumerDir, 'node_modules', dep), { recursive: true })
    }
    try {
      execFileSync(
        process.execPath,
        [
          join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
          '--noEmit', '--strict', '--types', 'node',
          '--module', 'nodenext', '--moduleResolution', 'nodenext', '--target', 'esnext',
          'use.ts',
        ],
        { cwd: consumerDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() },
      )
    } catch (error) {
      const e = error as { stdout?: string }
      throw new Error(`consumer 侧 tsc 失败（声明树不可消费）：\n${String(e.stdout ?? '').slice(0, 1500)}`)
    }

    console.log(`✓ SDK 消费验证通过：${manifest.name}@${manifest.version}（载荷干净 / 普通 node 可 import / 类型可解析）`)
  } finally {
    rmSync(packedDir, { recursive: true, force: true })
    rmSync(unpackDir, { recursive: true, force: true })
    rmSync(consumerDir, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  console.error(`✗ SDK 消费验证失败：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && 'stderr' in error) {
    console.error(String((error as { stderr?: unknown }).stderr).slice(-1000))
  }
  process.exit(1)
}
