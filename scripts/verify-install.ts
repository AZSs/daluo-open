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
import { execFileSync, spawn } from 'node:child_process'
import { cleanEnv, engineeringEnv, runNpm } from './npm-run.ts'
import { 文件指纹, 锁未被改写 } from './install-lock.ts'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(root, 'packages', 'cli')

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env })
}

/** `--smoke`：装完之后再跑一次**真冒烟**（版本 / doctor / 脚本化会话），证明发布物不只是「能启动」。 */
const 冒烟 = process.argv.includes('--smoke')
/** mock LLM 夹具在**仓库里**（不在发布物里）：它是判据的宿主，不是被测对象。 */
const mockLlm脚本 = join(root, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs')

/**
 * 起脚本化 mock LLM（**独立进程**）：`execFileSync` 会阻塞本进程事件循环，mock 若在本进程里
 * 就永远应答不了（症状是子进程等首字节超时，见 `packages/cli/test/exit-code-e2e.test.ts` 头注）。
 * 就绪由它 stdout 那行确定，不用 sleep 猜。
 */
async function 起mockLlm(): Promise<{ port: number; close: () => Promise<void> }> {
  if (!existsSync(mockLlm脚本)) throw new Error(`缺 mock LLM 夹具：${mockLlm脚本}`)
  const child = spawn(process.execPath, [mockLlm脚本, 'text'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    let buf = ''
    const timer = setTimeout(() => rejectPort(new Error(`mock-llm 没在 15s 内就绪：${buf}`)), 15_000)
    child.stdout!.on('data', (chunk: Buffer) => {
      buf += chunk.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m !== null) {
        clearTimeout(timer)
        resolvePort(Number(m[1]))
      }
    })
    child.on('exit', (code) => rejectPort(new Error(`mock-llm 提前退出：code=${code}`)))
  })
  return {
    port,
    close: () =>
      new Promise<void>((resolveClose) => {
        child.once('exit', () => resolveClose())
        child.kill()
      }),
  }
}

/**
 * 装出来的包的一次**真冒烟**（若存对比吸收 `P0-9`）：
 * ① `--version` 与 tarball manifest 的版本一致（防「装的是别的版本」）；
 * ② `doctor` 在**隔离 HOME** 下退出 0（只读、无需凭证）；
 * ③ 一条**脚本化会话**：真 CLI + 假模型 → 回复非空 + 会话日志真落盘（含 user/assistant 事件）。
 *    这一步是「装包能启动」与「装包真能跑完一轮」的分界。
 */
async function 冒烟装出来的包(installedBin: string, 版本: string): Promise<void> {
  const 家 = mkdtempSync(join(tmpdir(), 'daluo-smoke-home-'))
  const 工程 = mkdtempSync(join(tmpdir(), 'daluo-smoke-proj-'))
  /**
   * 隔离环境（`P1-m`）：**合成 HOME/XDG**（工程命令不碰用户真实配置）+ **先删宿主所有 `DALUO_*`**
   * （判据要与机器无关，不能把宿主已配的 key/模型带进来）。环境构造统一走 `engineeringEnv`。
   */
  const 基环境: NodeJS.ProcessEnv = engineeringEnv({ home: 家 })
  for (const 键 of Object.keys(基环境)) if (键.startsWith('DALUO_')) delete 基环境[键]
  try {
    const 版本输出 = run(process.execPath, [installedBin, '--version'], 工程, 基环境).trim()
    if (!版本输出.includes(版本)) {
      throw new Error(`--version 输出「${版本输出}」与 tarball manifest 版本 ${版本} 不一致`)
    }
    run(process.execPath, [installedBin, 'doctor'], 工程, 基环境) // 非 0 会抛（doctor 只读、无凭证）
    const mock = await 起mockLlm()
    try {
      const 输出 = run(
        process.execPath,
        [installedBin, 'run', 'say hello', '--trust', '--output-format', 'json'],
        工程,
        {
          ...基环境,
          DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
          DALUO_LLM_API_KEY: 'sk-verify-install-fake',
          DALUO_LLM_MODEL: 'deepseek-chat',
        },
      )
      const 结果行 = 输出.trim().split('\n').filter((行) => 行.startsWith('{')).at(-1)
      if (结果行 === undefined) throw new Error(`脚本化会话没有结构化输出：${输出.slice(0, 300)}`)
      const 结果 = JSON.parse(结果行) as { result?: string; log_file?: string; type?: string }
      if (结果.type !== 'result' || 结果.result === undefined || 结果.result === '') {
        throw new Error(`脚本化会话没有回复：${结果行.slice(0, 300)}`)
      }
      if (结果.log_file === undefined || !existsSync(结果.log_file)) {
        throw new Error(`脚本化会话没有落盘会话日志：${String(结果.log_file)}`)
      }
      const 日志 = readFileSync(结果.log_file, 'utf8')
      if (!日志.includes('message/user') || !日志.includes('message/assistant')) {
        throw new Error('会话日志缺 message/user 或 message/assistant —— 装出来的包没跑完一轮')
      }
    } finally {
      await mock.close()
    }
    console.log('  冒烟（--smoke）：--version / doctor / 脚本化会话（真 CLI + 假模型 + 真落盘）都通过')
  } finally {
    rmSync(家, { recursive: true, force: true })
    rmSync(工程, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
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
    /**
     * **BUILD-STAMP 消费**（issue #71）：tarball 里的 `dist` 必须是**当前 HEAD** 构建出来的——
     * 旧 commit 的 dist 被打包上去，功能看着正常却停在旧形态（本仓已三次踩到，见 build.ts 的注释）。
     * 取不到 git（从导出目录发布）时跳过并出声，不假装验过。
     */
    try {
      const stamp = tarIn(['-xOzf', tarball, 'package/dist/BUILD-STAMP']).trim()
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
      if (stamp !== head) {
        throw new Error(`tarball 的 BUILD-STAMP（${stamp}）≠ 当前 HEAD（${head}）—— dist 是旧提交建的；先 npm run build 再打包`)
      }
      console.log(`  构建戳：与当前 HEAD 一致（${head.slice(0, 8)}）`)
    } catch (error) {
      if (error instanceof Error && error.message.includes('BUILD-STAMP')) throw error
      console.log('  · 取不到当前 HEAD（非 git 工作区？）—— 跳过构建戳核对（不假装验过）')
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
    /**
     * **安装必须走 `npm ci`，且 lockfile 不许被改写**（`P2`，spec/tech-stack.md 演进「依赖锁走 npm ci 判据」）。
     *
     * 旧口径 `npm install --package-lock=false` 有两个盲区：①不生成锁，也就从不验证「锁与 manifest 同步」；
     * ②`npm install` 会**按需改写**锁/树——装上了不等于装的是锁里那份。改成：
     * ①先 `--package-lock-only` 由 manifest 生成锁（发布物的依赖闭包）；
     * ②哈希锁文件；
     * ③`npm ci`（lock 与 package.json 不一致会**直接失败**——这正是要的判据）；
     * ④再哈希：**必须一字不差**（ci 若改写锁，说明这次安装改了依赖解析，可复现性不成立）。
     */
    const consumerLock = join(consumerDir, 'package-lock.json')
    console.log('  生成 consumer 锁（--package-lock-only）…')
    runNpm(['install', '--package-lock-only', '--no-audit', '--no-fund'], consumerDir)
    if (!existsSync(consumerLock)) throw new Error('consumer 没生成 package-lock.json：npm ci 判据无从谈起')
    const 锁前 = 文件指纹(consumerLock)
    console.log('  安装（仓库外 consumer，npm ci，依赖走 registry）…')
    runNpm(['ci', '--no-audit', '--no-fund', '--omit=optional'], consumerDir)
    const 锁问题 = 锁未被改写(锁前, 文件指纹(consumerLock))
    if (锁问题 !== undefined) throw new Error(锁问题)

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

    if (冒烟) await 冒烟装出来的包(installedBin, manifest.version)

    console.log(`✓ 装包验证通过：${manifest.name}@${manifest.version} 真装真跑（bin: ${binPath}）`)
  } finally {
    rmSync(packedDir, { recursive: true, force: true })
    rmSync(consumerDir, { recursive: true, force: true })
  }
}

main().catch((error: unknown) => {
  console.error(`✗ 装包验证失败：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && 'stdout' in error) {
    console.error(String((error as { stdout?: unknown }).stdout).slice(-1000))
  }
  process.exit(1)
})
