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
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliDir = join(root, 'packages', 'cli')

function run(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 净化环境：宿主 Node 钩子不得替缺失文件顶班（对齐 dsh 的做法）。 */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  delete env.npm_config_user_agent
  return env
}

function main(): void {
  const packedDir = mkdtempSync(join(tmpdir(), 'daluo-pack-'))
  const consumerDir = mkdtempSync(join(tmpdir(), 'daluo-consumer-'))
  try {
    // ① 打包（产出 tarball 到仓库外临时目录）
    const out = run('npm', ['pack', '--pack-destination', packedDir], cliDir)
    const tarball = out.trim().split('\n').pop()!.trim()
    const tarballPath = join(packedDir, tarball)
    console.log(`  打包：${tarball}`)

    // ② 从 tarball 内部读 manifest（不是读 checkout）
    const manifestRaw = run('tar', ['-xOzf', tarballPath, 'package/package.json'], root)
    const manifest = JSON.parse(manifestRaw) as { name: string; version: string; bin?: Record<string, string> }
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

    // ④ 仓库外一次性 consumer：用 file: 指向本地 tarball（其余依赖走 registry）
    mkdirSync(join(consumerDir, 'node_modules'), { recursive: true })
    writeFileSync(
      join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'daluo-verify-consumer', private: true, type: 'module', dependencies: { [manifest.name]: `file:${tarballPath}` } }, null, 2),
    )
    console.log('  安装（仓库外 consumer，依赖走 registry）…')
    run('npm', ['install', '--no-audit', '--no-fund', '--package-lock=false', '--omit=optional'], consumerDir)

    // ⑤ 真跑 bin：证明装出来的命令能启动（ls 在空目录下输出提示文案）
    const installedBin = join(consumerDir, 'node_modules', ...manifest.name.split('/'), binPath)
    const lsOut = run(process.execPath, [installedBin, 'ls'], consumerDir)
    if (!lsOut.includes('无历史会话') && !lsOut.includes('.jsonl')) {
      throw new Error(`bin 启动异常，输出：${lsOut.slice(0, 200)}`)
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
