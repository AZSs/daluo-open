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

    // ⑥b 真 PTY：客户装完，**终端还能不能起**（2026-10-21 补）。
    // 背景：node-pty 上游 tarball 里 `spawn-helper` 就是 644，靠它自己的 postinstall 补 +x；
    // 而 npm 11 的 allow-scripts **默认不跑 install 脚本**（`npm i` 只打印一行 warn）。不自己补执行位，
    // 首次 `pty.spawn` 就是 `posix_spawnp failed`——「能 import」离「能用」差的就是这一步。
    // core 在 `loadPty` 里自己做 best-effort chmod；**这条判据就是钉它真生效**。
    // 判据要求落到 **PTY 档**（不是管道档）：临时 consumer 目录可写，自愈应当成功；只读安装
    // （全局 npm 等）退化成管道是设计行为，不在本闸覆盖范围。
    if (process.platform === 'win32') {
      console.log('  真 PTY 探针：win32 跳过（node-pty 走 conpty，无 spawn-helper 执行位这档事；本仓无 Windows CI 证据）')
    } else {
      writeFileSync(
        join(consumerDir, 'pty-probe.mjs'),
        `const { createRequire } = await import('node:module')
const { TerminalSession } = await import('${manifest.name}')
const s = await TerminalSession.create({ id: 'probe', shell: '/bin/bash', cols: 80, rows: 24 })
const pty = s.screenView() !== null
let hit = false
try {
  s.write('echo PROBE-PTY-OK\\n')
  const t0 = Date.now()
  while (Date.now() - t0 < 15000) {
    if (s.read({ count: 50 }).text.includes('PROBE-PTY-OK')) { hit = true; break }
    await new Promise((r) => setTimeout(r, 200))
  }
} finally { await s.dispose() }
if (!pty) {
  // 两种原因分开报（2026-10-23）：'执行位没补上' 与 '模块根本没装' 的下一步动作完全不同
  // （前者重装/自查 chmod，后者是**发布物 manifest 少声明**——issue #10 那次就是把 node-pty
  // 挪进 optionalDependencies 而 dist manifest 没抄，探针只说'执行位'，把排查带偏了一轮）。
  let 装了 = true
  try { createRequire(import.meta.url).resolve('node-pty') } catch { 装了 = false }
  console.error(装了
    ? '落到管道档（PTY 没起来：spawn-helper 执行位没补上）'
    : '落到管道档（node-pty 不在：发布 manifest 的 optionalDependencies 漏抄了？见 build-sdk 的 发布manifestOf）')
  process.exit(6)
}
if (!hit) { console.error('PTY 起来了但命令没有输出'); process.exit(7) }
console.log('真 PTY 起来且命令有输出')`,
      )
      try {
        const ptyOut = execFileSync(process.execPath, [join(consumerDir, 'pty-probe.mjs')], {
          cwd: consumerDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          // cleanEnv 会摘掉 HOME/PATH：交互式 bash 两样都要（没有 HOME 时它会抱怨且提示符异常）
          env: { ...cleanEnv(), PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: consumerDir, SHELL: '/bin/bash' },
          timeout: 120_000,
        })
        console.log(`  ${ptyOut.trim()}`)
      } catch (error) {
        const e = error as { stderr?: unknown; stdout?: unknown }
        throw new Error(`真 PTY 探针失败（客户装完终端用不了）：\n${String(e.stderr ?? '')}\n${String(e.stdout ?? '')}`.slice(0, 1500))
      }
    }

    /**
     * ⑥c **瘦安装**（`--omit=optional`）：issue #10 的立身之本——没有原生依赖也**能装能跑**，
     * 降的只是能力（终端退成管道档），不是「装不上」或「一用就崩」。
     * 与 ⑥b 是一对：那边钉「普通客户终端起来」，这边钉「瘦装客户不会崩」。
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
      `const { TerminalSession } = await import('${manifest.name}')
const s = await TerminalSession.create({ id: 'slim', shell: '/bin/bash', cols: 80, rows: 24 })
const pty = s.screenView() !== null
await s.dispose()
if (pty) { console.error('瘦安装竟然起了 PTY：--omit=optional 没生效？'); process.exit(8) }
console.log('瘦安装：能 import 且终端如实降级到管道档（不抛）')`,
    )
    console.log(`  ${execFileSync(process.execPath, [join(瘦consumer, 'slim-probe.mjs')], {
      cwd: 瘦consumer, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...cleanEnv(), PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: 瘦consumer },
    }).trim()}`)

    // ⑦ 类型：consumer 侧 tsc 解析公开类型（声明树必须自洽）
    writeFileSync(
      join(consumerDir, 'use.ts'),
      `import { AgentRunner, EventLog, assembleTools, type RunInput, type SessionEvent } from '${manifest.name}'
const names: string[] = [AgentRunner.name, EventLog.name, assembleTools.name]
const input = null as unknown as RunInput
const event = null as unknown as SessionEvent
export { names, input, event }
`,
    )
    // consumer 需要 @types/node（core 的公开类型引用 node 类型）——从本仓复制，免得依赖网络
    mkdirSync(join(consumerDir, 'node_modules', '@types'), { recursive: true })
    cpSync(join(root, 'node_modules', '@types', 'node'), join(consumerDir, 'node_modules', '@types', 'node'), { recursive: true })
    try {
      execFileSync(
        process.execPath,
        [
          join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
          '--noEmit', '--strict', '--skipLibCheck', '--types', 'node',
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
