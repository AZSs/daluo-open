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
  /** `D-10`：拖入文件的真路径能力（都应是 'function'）。 */
  桥_拖入路径: string
  桥_pathForFile: string
  /** `D-09`：窗口标题（应含产品名；认得出项目时是 `<项目名> — 大罗`）。 */
  窗口标题: string
  /** `D-09`：最近项目（落 userData；冒烟里至少记下当前根）。 */
  最近项目: string[]
  /** `D-08`：托盘是否建成（macOS 上应为 true）。 */
  托盘: boolean
  /** `D-08`：托盘标题（空闲时就是产品名）。 */
  托盘标题: string
  /**
   * `D-08`/`D-09` 的**内部请求状态码**：主进程自己发的请求必须带 loopback Host，
   * 否则围栏一律 403 —— 而轮询曾把 403 当成「没有数据」，静默失败伪装成「一切空闲」。
   * **这条只打印不断言就等于没闸**（`U-32` 审查的原话）。
   */
  接口状态: Record<string, number>
  /** `D-08`：本轮现场结论（`ok` = 三条端点都取到且形状对）。 */
  现场结论: string
  /** `D-24`：`--shot` 时的截图路径（UI 改动的前后证据）。 */
  截图: string
  /** `D-18`：真开一个附加窗口后的三项事实（分区/独立 host/窗口数）。 */
  多窗口: { 窗口数: number; 分区: string; 独立host: boolean; 第二窗口根: string | null; 分区被复用: boolean } | null
}

async function main(): Promise<void> {
  await buildDesktop()

  const 可执行 = join(仓根, 'node_modules', '.bin', 'electron')
  if (!existsSync(可执行)) throw new Error('没装 electron：在仓根跑 `npm install`')
  const 应用 = join(仓根, 'packages', 'desktop', 'dist')
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  /**
   * **额外参数转发**（`D-24`）：`npm run desktop:smoke -- --shot` 里的 `--shot` 要真的到 Electron，
   * 否则「加个开关看截图」永远拍不到东西（第一版就是这样，截图字段是空串）。
   */
  const 透传 = process.argv.slice(2).filter((a) => a.startsWith('--'))
  const 子进程 = spawn(可执行, [应用, '--desktop-smoke', ...透传], { env, stdio: ['ignore', 'pipe', 'pipe'] })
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

  /**
   * **断言而不是打印**（`U-32` 审查指出的问题：原来 `托盘`/`接口状态`/`现场样本` 只打印，
   * 于是「坏了」和「一切正常」看起来一样）。这里把 D-08/D-09/D-10 的真机证据全部升成断言。
   */
  const 接口们 = Object.entries(结果.接口状态 ?? {})
  const 断言: readonly (readonly [boolean, string])[] = [
    [结果.origin === 'app://daluo', `origin 应为 app://daluo，实际 ${String(结果.origin)}`],
    [结果.挂载节点 > 0, `React 没挂载（#root 子节点数 ${String(结果.挂载节点)}）`],
    [结果.健康 === 200, `/health 应 200，实际 ${String(结果.健康)}`],
    [结果.桥 === 'function', `桌面桥没接上（typeof pickDirectory = ${String(结果.桥)}）`],
    [结果.窗口数 === 1, `启动页没关（窗口数 ${String(结果.窗口数)}，应为 1）`],

    // ── D-08 后台在场感 ──
    [结果.托盘 === true, `托盘没建成（托盘 = ${String(结果.托盘)}）`],
    [结果.托盘标题.startsWith('大罗'), `托盘标题应以产品名开头，实际 ${JSON.stringify(结果.托盘标题)}`],
    [结果.现场结论 === 'ok', `现场取数失败：${String(结果.现场结论)}（内部请求缺 Host 会 403）`],
    [接口们.length === 4, `接口状态应报 4 条，实际 ${String(接口们.length)} 条`],
    [接口们.every(([, 码]) => 码 === 200), `内部请求状态码应全 200，实际 ${JSON.stringify(结果.接口状态)}`],

    // ── D-09 最近项目与窗口标题 ──
    [结果.窗口标题.includes('大罗'), `窗口标题应含产品名，实际 ${JSON.stringify(结果.窗口标题)}`],
    [Array.isArray(结果.最近项目), `最近项目应是数组，实际 ${typeof 结果.最近项目}`],

    // ── D-10 拖入真路径 ──
    [结果.桥_拖入路径 === 'function', `拖入兜底通道没接上（typeof 拖入路径 = ${String(结果.桥_拖入路径)}）`],
    [结果.桥_pathForFile === 'function', `pathForFile 没接上（typeof = ${String(结果.桥_pathForFile)}）`],

    // ── D-18 多窗口 ──
    [结果.多窗口 !== null, '多窗口：真开一个附加窗口失败（见主进程日志）'],
    [结果.多窗口?.窗口数 === 2, `多窗口：应有 2 个窗口，实际 ${String(结果.多窗口?.窗口数)}`],
    [结果.多窗口?.分区 === 'own', '多窗口：附加窗口必须有自己的 session 分区（同一分区 ⇒ `protocol.handler` 后者覆盖前者 ⇒ 两窗口看同一项目）'],
    [结果.多窗口?.独立host === true, '多窗口：附加窗口必须有**独立的 host**（否则"每窗口一个项目"不成立）'],
    [
      结果.多窗口?.第二窗口根 !== null && 结果.多窗口?.第二窗口根 !== undefined && 结果.多窗口.第二窗口根.length > 0,
      `多窗口：经**第二窗口自己的 session** 请求 /workspaces 读不到根（读回 ${String(结果.多窗口?.第二窗口根)}）`,
    ],
    /**
     * **根必须不同**（`U-34` 审查的 P0）：只断言"能开两个窗口"会被「两个窗口都指向 host[0]」蒙过去。
     * 冒烟里开的是临时目录，所以第二窗口的 active 必须是它、而不是仓根。
     */
    [
      结果.多窗口?.第二窗口根 !== undefined && 结果.多窗口?.第二窗口根 !== null && 结果.多窗口.第二窗口根.includes('daluo-smoke-win-'),
      `多窗口：第二窗口的项目根应是自己传进去的那个临时目录，实际 ${String(结果.多窗口?.第二窗口根)}`,
    ],
    [
      结果.多窗口?.分区被复用 === true,
      '分区编号没有被复用（关窗后应还号，否则长期只开一两个窗口也会攒出 win-1..win-999）',
    ],
  ]
  for (const [通过, 消息] of 断言) {
    if (!通过) throw new Error(消息)
  }
  if (结果.截图 !== '') console.log(`  截图：${结果.截图}`)
  console.log(`✓ 桌面冒烟通过（${String(断言.length)} 条断言）：origin=${结果.origin} /health=${String(结果.健康)} 托盘=${String(结果.托盘)} 接口=${JSON.stringify(结果.接口状态)} 标题=${JSON.stringify(结果.窗口标题)} 最近项目=${String(结果.最近项目.length)} 条`)
}

main().catch((error: unknown) => {
  console.error(`✗ 桌面冒烟失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
