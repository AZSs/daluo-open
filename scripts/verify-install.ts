/**
 * 装包验证（spec/tech-stack.md「分发」节）：证明**打出来的 tarball 真能装、真能跑**。
 *
 * 为什么必须有这一步：workspace 符号链接会让 `node packages/cli/src/run.ts` 绕过
 * `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`——**开发期跑通 ≠ 分发包能跑**。
 * 只有真装一次，才能证明 `files` 选全了、bin 指向对、依赖声明齐。
 *
 * 对齐 dsh `scripts/release/verify-packed-install.ts` 的两个关键做法：
 * ① **从 tarball 内部读 manifest**（不是读 checkout）——否则验的是仓库当前状态而非发布物；
 * ② **仓库外的一次性 consumer + 净化环境**（删 NODE_OPTIONS/NODE_PATH）——避免宿主钩子
 *    或 checkout 里的东西替一个缺失文件顶班。
 */
import { execFileSync } from 'node:child_process'
import { cleanEnv, runNpm } from './npm-run.ts'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(root, 'packages', 'cli')

function run(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function main(): void {
  const packedDir = mkdtempSync(join(tmpdir(), 'daluo-pack-'))
  const consumerDir = mkdtempSync(join(tmpdir(), 'daluo-consumer-'))
  try {
    // ① 打包（产出 tarball 到仓库外临时目录）
    const out = runNpm(['pack', '--pack-destination', packedDir], cliDir)
    const tarball = out.trim().split('\n').pop()!.trim()
    const tarballPath = join(packedDir, tarball)
    // GNU tar 会把 `C:\…` 当远端主机（Cannot connect to C:）——传相对名 + cwd
    const tarIn = (args: string[]): string => run('tar', args, packedDir)
    console.log(`  打包：${tarball}`)

    // ② 从 tarball 内部读 manifest（不是读 checkout）
    const manifestRaw = tarIn(['-xOzf', tarball, 'package/package.json'])
    const manifest = JSON.parse(manifestRaw) as {
      name: string
      version: string
      bin?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    const binPath = manifest.bin?.daluo
    if (!binPath) throw new Error('tarball 的 package.json 缺 bin.daluo')

    // ③ 载荷校验：src 与 map 不得进包（防 files 手滑把源码发出去）
    const files = run('tar', ['-tzf', tarballPath], root).trim().split('\n')
    const forbidden = files.filter((f) => /(^|\/)src\//.test(f) || /\.(js|d\.ts)\.map$/.test(f))
    if (forbidden.length > 0) {
      throw new Error(`tarball 含不该发布的文件：\n  ${forbidden.slice(0, 5).join('\n  ')}`)
    }
    const srcCount = files.filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).length
    if (srcCount > 0) throw new Error(`tarball 含 ${srcCount} 个 .ts 源文件（分发物应为 .js）`)
    // 许可证正文：npm 只自动带包根目录的 LICENSE（`files` 白名单不影响它），但**前提是那个文件真存在**。
    // 漏了的症状是包能装、能跑，只是没有授权条款——装的时候看不出来，所以在这里钉住。
    if (!files.includes('package/LICENSE')) throw new Error('tarball 缺 LICENSE（包里只有 manifest 的 license 字段，没有许可证正文）')
    // README 是 npm 包页的第一屏：缺了客户看到的是一片空白（2026-10-21 才知道 core 那份一直是空的）。
    if (!files.includes('package/README.md')) throw new Error('tarball 缺 README.md（npm 包页会是空白）')

    // ④ Web 页面资源必须在包里。**形态按 2026-11-10 的实况**（`598717c9` 之后页面由
    // `dist/ui-web/` 承载：`run.js` 同级的 `ui-web/`，静态资源在 `assets/` 下带 hash）。
    // 旧口径 `dist/page.js` / `page.css`（2026-09-21 的单文件形态）已不存在——它会让发版卡在
    // 「tarball 缺页面资源」，而真实产物三件都在。漏拷的症状是 `daluo serve` 白屏、构建期看不出来，
    // 所以钉住「入口 + 带 hash 的 js/css + 外壳真引用 /assets/」三件。
    const 页面 = files.filter((f) => f.startsWith('package/dist/ui-web/'))
    if (!页面.includes('package/dist/ui-web/index.html')) {
      throw new Error(`tarball 缺 Web 入口页（dist/ui-web/index.html）——daluo serve 会 404`)
    }
    for (const 后缀 of ['.js', '.css'] as const) {
      if (!页面.some((f) => f.startsWith('package/dist/ui-web/assets/') && f.endsWith(后缀))) {
        throw new Error(`tarball 缺 dist/ui-web/assets/*${后缀}（页面会白屏）`)
      }
    }
    const 外壳 = tarIn(['-xOzf', tarball, 'package/dist/ui-web/index.html'])
    if (!外壳.includes('/assets/')) {
      throw new Error('dist/ui-web/index.html 没有引用 /assets/：打包态的静态路由与它不同源，页面一定 404')
    }
    // ⑤ 仓库外一次性 consumer：用 file: 指向本地 tarball（其余依赖走 registry）
    mkdirSync(join(consumerDir, 'node_modules'), { recursive: true })
    writeFileSync(
      join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'daluo-verify-consumer', private: true, type: 'module', dependencies: { [manifest.name]: `file:${tarballPath}` } }, null, 2),
    )
    console.log('  安装（仓库外 consumer，依赖走 registry）…')
    runNpm(['install', '--no-audit', '--no-fund', '--package-lock=false', '--omit=optional'], consumerDir)

    /**
     * ⑤b 瘦装必须**真瘦**（GitHub issue #11）：`--omit=optional` 会被 npm 悄悄忽略（全局模式就是），
     * 而那种失败**装得下来、跑得起来**——只是多 100M、且 linux 上照样要编译链。
     * 不看文件在不在，「装包验证通过」会一直绿着骗人。
     */
    const 原生可选依赖 = ['node-pty', '@trycua/cua-driver'] as const
    /**
     * ⑤a 反面的那条：普通装必须**装得到**这两个（GitHub issue #10）。它们只在
     * `optionalDependencies` 里，而发布 manifest 与 esbuild 的 external 是两份清单——任何一份漏抄，
     * 客户装完终端就**静默**降级到管道档（装得上、跑得动、只是能力少三样）。
     * 直接对 tarball 内的 manifest 断言，不额外装一遍 130M。
     */
    const 声明了 = (manifest.optionalDependencies ?? {}) as Record<string, string>
    const 缺声明 = 原生可选依赖.filter((名) => 声明了[名] === undefined)
    if (缺声明.length > 0) {
      throw new Error(`发布 manifest 没声明原生可选依赖（${缺声明.join('、')}）：客户装完终端会静默降级到管道档`)
    }
    const 漏进来的 = 原生可选依赖.filter((名) =>
      [join(consumerDir, 'node_modules', 名), join(consumerDir, 'node_modules', '@daluo', 'cli', 'node_modules', 名)].some((处) => existsSync(处)),
    )
    if (漏进来的.length > 0) {
      throw new Error(`--omit=optional 没生效（${漏进来的.join('、')} 被装进来了）：瘦装的前提不成立`)
    }

    // ⑥ 真跑 bin：证明装出来的命令能启动（ls 在空目录下输出提示文案）
    const installedBin = join(consumerDir, 'node_modules', ...manifest.name.split('/'), binPath)
    const lsOut = run(process.execPath, [installedBin, 'ls'], consumerDir)
    if (!lsOut.includes('无历史会话') && !lsOut.includes('.jsonl')) {
      throw new Error(`bin 启动异常，输出：${lsOut.slice(0, 200)}`)
    }
    /**
     * ⑥c **README 给的容器命令必须真成立**（issue #11）：`-g` 会忽略 `--omit=optional`，
     * 所以文档改成了 `npm install --prefix <dir> … --omit=optional` + 用 `.bin/` 里的命令。
     * 这条判据钉的就是那两条承诺：装出来**真瘦**、`.bin` 里的命令**真能跑**。
     * （不在每次 CI 里再验一遍 `-g`：那要额外下载 130M，而「npm 全局忽略 omit」是外部事实，
     *  记在 `spec/tech-stack.md` 的演进节里，npm 改行为时按那条注释回来复核。）
     */
    const 前缀目录 = mkdtempSync(join(tmpdir(), 'daluo-prefix-'))
    try {
      // 直接给 tarball（那个目录里没有 package.json，`npm install --prefix <空目录>` 会报 ENOENT）
      runNpm(['install', '--prefix', 前缀目录, '--no-audit', '--no-fund', '--package-lock=false', '--omit=optional', tarballPath], 前缀目录)
      const 前缀漏 = 原生可选依赖.filter((名) => existsSync(join(前缀目录, 'node_modules', 名)))
      if (前缀漏.length > 0) throw new Error(`--prefix 瘦装没生效（${前缀漏.join('、')} 被装进来了）`)
      const 命令 = join(前缀目录, 'node_modules', '.bin', process.platform === 'win32' ? 'daluo.cmd' : 'daluo')
      if (!existsSync(命令)) throw new Error('--prefix 装完没有 .bin/daluo（README 的软链方案就落空了）')
      const 前缀输出 = execFileSync(命令, ['ls'], { cwd: 前缀目录, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() })
      if (!前缀输出.includes('无历史会话') && !前缀输出.includes('.jsonl')) {
        throw new Error(`--prefix + .bin 启动异常，输出：${前缀输出.slice(0, 200)}`)
      }
      console.log('  容器形态（--prefix + omit）：真瘦 + .bin/daluo 真跑')
    } finally {
      rmSync(前缀目录, { recursive: true, force: true })
    }

    console.log(`✓ 装包验证通过：${manifest.name}@${manifest.version} 真装真跑（bin: ${binPath}）`)
  } finally {
    rmSync(packedDir, { recursive: true, force: true })
    rmSync(consumerDir, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  console.error(`✗ 装包验证失败：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && 'stdout' in error) {
    console.error(String((error as { stdout?: unknown }).stdout).slice(-1000))
  }
  process.exit(1)
}
