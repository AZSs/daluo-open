/**
 * 桌面端真实冒烟（`spec/web-desktop-shell.md`）：构建 → 起真 Electron 窗口 → 在渲染进程里断言。
 *
 * 为什么不是单测：单测证明不了「页面真的挂上了」——`app://daluo/` 能加载但 React 没挂载、
 * 或 `/health` 被围栏 403，窗口看起来一样是黑的。这条用 `--desktop-smoke` 让主进程
 * 在真窗口里读 `location.origin` / `#root` 子节点数 / `fetch('/health')`。
 *
 * 与提交分离（同 `npm run test:smoke` 的理由）：要 GUI，非 CI 确定性环境。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDesktop } from './build-desktop.ts'

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '..')

interface 冒烟结果 {
  origin: string
  挂载节点: number
  标题: string
  健康: number
  /** preload 桥暴露的 `typeof pickDirectory`（应为 'function'）。 */
  桥: string
  /** 主进程侧的窗口数：启动页应已关闭，只剩主窗口（1）。 */
  窗口数: number
}

async function main(): Promise<void> {
  await buildDesktop()

  const 可执行 = join(仓根, 'node_modules', '.bin', 'electron')
  if (!existsSync(可执行)) throw new Error('没装 electron：在仓根跑 `npm install`')
  const 应用 = join(仓根, 'packages', 'desktop', 'dist')
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  const 子进程 = spawn(可执行, [应用, '--desktop-smoke'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let 输出 = ''
  子进程.stdout.setEncoding('utf8')
  子进程.stderr.setEncoding('utf8')
  子进程.stdout.on('data', (块: string) => { 输出 += 块; process.stdout.write(块) })
  子进程.stderr.on('data', (块: string) => { 输出 += 块 })

  const 超时 = setTimeout(() => { 子进程.kill('SIGKILL') }, 90_000)
  const 退出码 = await new Promise<number | null>((resolve退出) => { 子进程.on('exit', resolve退出) })
  clearTimeout(超时)

  const 结果行 = 输出.split('\n').find((行) => 行.startsWith('DESKTOP_SMOKE '))
  if (结果行 === undefined) throw new Error(`冒烟没拿到结果（exit=${String(退出码)}）`)
  const 结果 = JSON.parse(结果行.slice('DESKTOP_SMOKE '.length)) as 冒烟结果

  const 断言: readonly (readonly [boolean, string])[] = [
    [结果.origin === 'app://daluo', `origin 应为 app://daluo，实际 ${String(结果.origin)}`],
    [结果.挂载节点 > 0, `React 没挂载（#root 子节点数 ${String(结果.挂载节点)}）`],
    [结果.健康 === 200, `/health 应 200，实际 ${String(结果.健康)}`],
    [结果.桥 === 'function', `桌面桥没接上（typeof pickDirectory = ${String(结果.桥)}）`],
    [结果.窗口数 === 1, `启动页没关（窗口数 ${String(结果.窗口数)}，应为 1）`],
  ]
  for (const [通过, 消息] of 断言) {
    if (!通过) throw new Error(消息)
  }
  console.log(`✓ 桌面冒烟通过：origin=${结果.origin} 挂载节点=${String(结果.挂载节点)} /health=${String(结果.健康)} 标题=${结果.标题} 桥=${结果.桥} 窗口数=${String(结果.窗口数)}`)
}

main().catch((error: unknown) => {
  console.error(`✗ 桌面冒烟失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
