/**
 * 桌面端真实冒烟（`spec/web-desktop-shell.md`）：构建 → 起真 Electron 窗口 → 在渲染进程里断言。
 *
 * 为什么不是单测：单测证明不了「页面真的挂上了」——`app://daluo/` 能加载但 React 没挂载、
 * 或 `/health` 被围栏 403，窗口看起来一样是黑的。这条用 `--desktop-smoke` 让主进程
 * 在真窗口里读 `location.origin` / `#root` 子节点数 / `fetch('/health')`。
 *
 * 与提交分离（同 `npm run test:smoke` 的理由）：要 GUI，非 CI 确定性环境。
 */
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDesktop } from './build-desktop.ts'
import { runNpm } from './npm-run.ts'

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
  /**
   * `D-08`：托盘是否建成。**两个平台都应为 true**（`决策 27` 起 Windows 也建；
   * 修之前这里写着「macOS 上应为 true」，于是 Windows 上「没托盘」被判成正常）。
   */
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
  /** `AC-45`：mods 真窗口证据（`--mods` 时非 null）。 */
  mods: { 面板: boolean; 命令页签: boolean; 命令数: number; 有冒烟命令?: boolean; 诊断?: unknown } | null
  /** CC 官方插件真机证据（`--cc` 时非 null）。 */
  cc: { 命令?: { ok?: boolean; error?: string }; 面板: boolean; 面板文本?: string | null } | null
  /** `D-24`：`--shot` 时的截图路径（UI 改动的前后证据）。 */
  截图: string
  /** `--shot-run`：运行中那一张（收尾那张在 `截图`）。 */
  截图运行?: string
  /** `--shot-run`：进度行的两次几何（运行时 / 收尾时）。 */
  进度行?: { 运行: Record<string, unknown> | null; 完成: Record<string, unknown> | null }
  /** `D-18`：真开一个附加窗口后的三项事实（分区/独立 host/窗口数）。 */
  多窗口: { 窗口数: number; 分区: string; 独立host: boolean; 第二窗口根: string | null; 分区被复用: boolean } | null
}

/**
 * **本地桩模型 + 临时 HOME**（`--shot-run`，只给截图验收用）：
 * 「思考中」只在服务端口径 `running=true` 时出现，伪造 DOM 证明不了接线；真发一句话又不想烧用户的
 * provider。所以起一个 OpenAI 兼容的本地桩（先把完整回复一次性推下去、停 4 秒再收尾——这样
 * 「运行中」与「收尾」两态**文字内容一致**，进度行的位置才有可比性），并把 HOME 指到临时目录写一份
 * 配置指向它。全程不碰用户的 `~/.config/daluo`。
 */
/** 截图专用的发送口令（唯一标记）：跑完按它把这次建的会话从工作区里删掉，不污染用户会话。 */
const 截图口令 = 'DALUO_SMOKE_进度行位置探针：请用一句话回答。'

/** 删掉 `--shot-run` 自己建的会话（按口令匹配；只删含这个标记的文件）。 */
function 清理测试会话(): readonly string[] {
  const 目录 = join(仓根, '.daluo', 'sessions')
  const 删了: string[] = []
  try {
    for (const f of readdirSync(目录)) {
      if (!f.endsWith('.jsonl')) continue
      try {
        if (readFileSync(join(目录, f), 'utf8').includes(截图口令)) {
          unlinkSync(join(目录, f))
          删了.push(f)
        }
      } catch {
        // 单条读不了就跳过（删测试会话不该让冒烟失败）
      }
    }
  } catch {
    // 会话目录不存在 = 没有要清的
  }
  return 删了
}

async function 准备桩模型(): Promise<{ home: string; workspace: string; close: () => Promise<void> }> {
  const 目录 = mkdtempSync(join(tmpdir(), 'daluo-shot-'))
  const home = join(目录, 'home')
  // **用仓本身当工作区**：空工作区启动会让冒烟卡在取状态（既有路径，与本次改动无关，已记进交接文档的坑清单）；
  // 截图前页面会切到 `?view=empty`，发送后建的测试会话在跑完由本脚本按 prompt 删掉。
  const workspace = 仓根
  mkdirSync(join(home, '.config', 'daluo'), { recursive: true })
  const 回复 = '这是一段用来核对进度行位置的回复。'
  const 服务 = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => { body += c })
    req.on('end', () => {
      process.stdout.write(`[桩模型] ${req.method ?? ''} ${req.url ?? ''} body=${body.slice(0, 300)}\n`)
      // `/models` 返回 OpenAI 目录形状（否则目录探测可能一直等/重试）
      if ((req.url ?? '').includes('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model', object: 'model' }] }))
        return
      }
      if (body.includes('"stream":true')) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 回复 } }] })}\n\n`)
        const 定时 = setTimeout(() => {
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
        }, 6000)
        res.on('close', () => { clearTimeout(定时) })
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ index: 0, message: { role: 'assistant', content: 回复 }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      }))
    })
  })
  await new Promise<void>((r) => { 服务.listen(0, '127.0.0.1', () => { r() }) })
  const 端口 = (服务.address() as AddressInfo).port
  writeFileSync(join(home, '.config', 'daluo', 'config.json'), JSON.stringify({
    providers: [{
      id: 'stub', name: '本地桩', baseUrl: `http://127.0.0.1:${String(端口)}/v1`, apiKey: 'stub',
      model: 'stub-model', models: [{ name: 'stub-model', contextWindowTokens: 128000 }],
    }],
    activeProviderId: 'stub',
    trustedDirs: [workspace],
  }))
  return {
    home,
    workspace,
    close: async () => {
      await new Promise<void>((r) => { 服务.close(() => { r() }) })
      rmSync(目录, { recursive: true, force: true })
    },
  }
}

async function main(): Promise<void> {
  // 前端产物是桌面端读的那一份；不先重建会跑到旧 UI（P2-1 实测：Dock 新页签没进 dist）
  /**
   * **走 `runNpm`**（`U-42`）：裸 `execFileSync('npm', …)` 在 Windows 上 ENOENT（那边是 `npm.cmd`），
   * 而 `execFileSync('npm.cmd', …)` 又是 EINVAL（Node 20+ 不许无 shell 跑 `.cmd`）——
   * 这条修之前 `npm run desktop:smoke` 在 Windows 上一行都跑不到，于是「托盘只在 macOS 建」
   * 这种平台缺陷没有任何真机闸能发现。`scripts/npm-run.ts` 早就有绕过 shell 的写法，直接用它。
   */
  runNpm(['run', 'build', '--workspace=@daluo/web'], 仓根)
  await buildDesktop()

  /**
   * Windows 上 `node_modules/.bin/electron` 是 **`electron.cmd` 批处理**（没有可执行位这种概念），
   * `spawn` 直接跑它会 ENOENT/EINVAL ——；真正的二进制在 `node_modules/electron/dist/electron.exe`。
   */
  const 可执行 = process.platform === 'win32'
    ? join(仓根, 'node_modules', 'electron', 'dist', 'electron.exe')
    : join(仓根, 'node_modules', '.bin', 'electron')
  if (!existsSync(可执行)) throw new Error('没装 electron：在仓根跑 `npm install`')
  const 应用 = join(仓根, 'packages', 'desktop', 'dist')
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  /**
   * **额外参数转发**（`D-24`）：`npm run desktop:smoke -- --shot` 里的 `--shot` 要真的到 Electron，
   * 否则「加个开关看截图」永远拍不到东西（第一版就是这样，截图字段是空串）。
   */
  const 要运行截图 = process.argv.includes('--shot-run')
  /**
   * **干净工作区通道**（`D-24` 之后的加固）：第一次打开 / 新项目是「没有 `.daluo/`」的路径，
   * 之前在这里观察到过一次冒烟卡住（未能复现）。把它做成可回归选项：跑一次从零建 `.daluo` 的启动。
   */
  const 要干净工作区 = process.argv.includes('--clean-workspace')
  const 干净工作区 = resolve(仓根, '.scratch', 'smoke-clean-workspace')
  if (要干净工作区) {
    rmSync(干净工作区, { recursive: true, force: true })
    mkdirSync(干净工作区, { recursive: true })
  }
  let 桩: Awaited<ReturnType<typeof 准备桩模型>> | null = null
  /**
   * **mods 夹具通道（AC-45）**：`--mods` 时把 XDG_CONFIG_HOME 指到临时目录并写一个插件包，
   * 真窗口里断言「面板自动进 Dock + 命令页签列得出命令」；不碰用户 `~/.config/daluo`。
   */
  const 要冒烟mods = process.argv.includes('--mods')
  /** 官方 CC 插件真机：`--cc`（默认 /tmp/cc-official 的 code-modernization，可用 DALUO_CC_PLUGIN 覆盖）。 */
  const 要cc = process.argv.includes('--cc')
  const 要隔离 = process.argv.includes('--isolate')
  if (要隔离) env.DALUO_MODS_ISOLATE = '1'
  if (要冒烟mods && process.argv.includes('--shot-run')) {
    throw new Error('--mods 与 --shot-run 不能同时用：前者用 XDG 夹具、后者用临时 HOME，配置根会互相覆盖')
  }
  let 临时配置根: string | null = null
  const 透传 = process.argv.slice(2).filter((a) => a.startsWith('--') && a !== '--shot-run' && a !== '--clean-workspace' && a !== '--mods' && a !== '--isolate' && a !== '--cc')
  if (要隔离) process.stdout.write('[mods] 隔离模式：DALUO_MODS_ISOLATE=1（子进程执行）\n')
  if (要冒烟mods) {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-smoke-xdg-'))
    临时配置根 = 根
    env.XDG_CONFIG_HOME = join(根, 'config')
    const 配置 = join(根, 'config', 'daluo')
    mkdirSync(配置, { recursive: true })
    // 最小 provider：冒烟不调模型，但宿主要求有配置；指向本地死端口，真发也只会立刻失败
    // 环境里的 DALUO_LLM_* 优先于配置；不删掉夹具 provider 就被旁路
    delete env.DALUO_LLM_BASE_URL
    delete env.DALUO_LLM_API_KEY
    delete env.DALUO_LLM_MODEL
    writeFileSync(join(配置, 'config.json'), JSON.stringify({
      providers: [{ id: 'smoke', name: 'Smoke', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'smoke-model', models: [{ name: 'smoke-model', contextWindowTokens: 128000 }] }],
      activeProviderId: 'smoke',
    }), 'utf8')
    const 包 = join(配置, 'plugins', 'smoke')
    mkdirSync(join(包, 'commands'), { recursive: true })
    writeFileSync(join(包, 'plugin.json'), JSON.stringify({ name: 'smoke', mods: ['pane.js'] }), 'utf8')
    writeFileSync(join(包, 'pane.js'), `module.exports.register = function ($) {
  $.ui.设面板({ type: 'Text', text: 'SMOKE-PANE' })
  $.ui.status("smoke-status")
}
`, 'utf8')
    writeFileSync(join(包, 'commands', 'plan.md'), '---\ndescription: 冒烟命令\nargument-hint: <目标>\n---\n按 $ARGUMENTS 做计划\n', 'utf8')
    透传.push('--desktop-smoke-mods')
  }
  if (要cc) {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-smoke-cc-'))
    临时配置根 = 根
    env.XDG_CONFIG_HOME = join(根, 'config')
    const 配置 = join(根, 'config', 'daluo')
    mkdirSync(配置, { recursive: true })
    writeFileSync(join(配置, 'config.json'), JSON.stringify({
      providers: [{ id: 'smoke', name: 'Smoke', baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'smoke-model', models: [{ name: 'smoke-model', contextWindowTokens: 128000 }] }],
      activeProviderId: 'smoke',
    }), 'utf8')
    const 源 = process.env.DALUO_CC_PLUGIN ?? '/tmp/cc-official/plugins/code-modernization'
    if (!existsSync(源)) throw new Error(`缺官方插件：${源}（先 sparse clone，或设 DALUO_CC_PLUGIN）`)
    cpSync(源, join(配置, 'plugins', 'code-modernization'), { recursive: true })
    透传.push('--desktop-smoke-cc')
  }
  if (要运行截图) {
    桩 = await 准备桩模型()
    env.HOME = 桩.home
    env.USERPROFILE = 桩.home
    if (!透传.includes('--shot')) 透传.push('--shot')
    透传.push('--shot-send=' + encodeURIComponent(截图口令))
  }
  // **工作区**：会话落在 `<cwd>/.daluo/sessions`。`--clean-workspace` 走「从零建 .daluo」的启动路径；
  // 其余用仓根（截图/冒烟需要稳定环境）。`detached` = 自成进程组，超时时整组收掉（只杀主进程会留 GPU/渲染 helper）。
  let 子进程: ReturnType<typeof spawn> | undefined
  let 输出 = ''
  let 超时了 = false
  let 退出码: number | null = null
  try {
    子进程 = spawn(可执行, [应用, '--desktop-smoke', ...透传], {
      env,
      cwd: 要干净工作区 ? 干净工作区 : 仓根,
      stdio: ['ignore', 'pipe', 'pipe'],
      // **Windows 不许 `detached`**（`U-41`）：那边它是 `DETACHED_PROCESS`，子进程的标准句柄
      // 收不到字节 ⇒ 这行输出（`DESKTOP_SMOKE …`）永远读不回来，冒烟会一律报「没拿到结果」。
      detached: process.platform !== 'win32',
    })
    子进程.stdout.setEncoding('utf8')
    子进程.stderr.setEncoding('utf8')
    子进程.stdout.on('data', (块: string) => { 输出 += 块; process.stdout.write(块) })
    子进程.stderr.on('data', (块: string) => { 输出 += 块; process.stderr.write(块) })

    const 超时 = setTimeout(() => {
      超时了 = true
      // 整组收：只 kill 主进程会留下 GPU/渲染 helper（实测攒出 8–9 个孤儿，见交接文档）
      // Windows 没有进程组（`process.kill(-pid)` 直接抛）：靠 `taskkill /T` 收整棵树
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/PID', String(子进程!.pid!), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 }) } catch { /* 已经退干净了 */ }
      } else {
        try { process.kill(-子进程!.pid!, 'SIGKILL') } catch { 子进程!.kill('SIGKILL') }
      }
    }, 90_000)
    退出码 = await new Promise<number | null>((resolve退出) => {
      子进程!.once('exit', (码) => { resolve退出(码) })
      // spawn 失败（不可执行等）不保证发 exit；不接会挂住并漏临时目录
      子进程!.once('error', (e) => { 输出 += `\nspawn 失败：${e instanceof Error ? e.message : String(e)}\n`; resolve退出(null) })
    })
    clearTimeout(超时)
    await 桩?.close()
  } finally {
    // 所有退出路径都清：临时 XDG（夹具/配置）、干净工作区、Electron 的临时 userData
    if (子进程?.pid !== undefined) {
      try { rmSync(join(tmpdir(), `daluo-desktop-smoke-${String(子进程.pid)}`), { recursive: true, force: true }) } catch { /* 已清 */ }
    }
    if (临时配置根 !== null) rmSync(临时配置根, { recursive: true, force: true })
    if (要干净工作区) rmSync(干净工作区, { recursive: true, force: true })
  }
  const 尾部 = 输出.trim().split('\n').slice(-30).join('\n')
  if (要运行截图) {
    const 删了 = 清理测试会话()
    process.stdout.write(`[清理] 删掉本次截图建的测试会话 ${String(删了.length)} 个${删了.length > 0 ? `（${删了.join(', ')}）` : ''}\n`)
  }

  const 结果行 = 输出.split('\n').find((行) => 行.startsWith('DESKTOP_SMOKE '))
  if (结果行 === undefined) {
    throw new Error(
      `冒烟没拿到结果（exit=${String(退出码)}${超时了 ? '，90s 超时已整组收掉' : ''}）。`
      + '最后 30 行输出：\n' + 尾部
      + '\n（排查：空工作区路径用 `--clean-workspace` 复跑；渲染层错误在主进程 stderr 里搜 [冒烟]）',
    )
  }
  const 结果 = JSON.parse(结果行.slice('DESKTOP_SMOKE '.length)) as 冒烟结果
  // **传了 --mods 就必须真有探针结果**：否则断言被清空、静默判绿（正是「不断言=没闸」）
  if (要cc && 结果.cc === null) throw new Error('传了 --cc 但主进程没跑 CC 探针（--desktop-smoke-cc 没生效/产物旧）')
  if (要冒烟mods && 结果.mods === null) {
    throw new Error('传了 --mods 但主进程没跑 mods 探针（--desktop-smoke-mods 没生效 / 桌面产物是旧的）')
  }

  /**
   * **断言而不是打印**（`U-32` 审查指出的问题：原来 `托盘`/`接口状态`/`现场样本` 只打印，
   * 于是「坏了」和「一切正常」看起来一样）。这里把 D-08/D-09/D-10 的真机证据全部升成断言。
   */
  const 接口们 = Object.entries(结果.接口状态 ?? {})
  const cc断言: readonly (readonly [boolean, string])[] = 结果.cc === null ? [] : [
    [结果.cc.命令?.ok === true, `CC：modernize-panel 命令失败：${String(结果.cc.命令?.error)}`],
    [结果.cc.面板, 'CC：官方插件面板没有出现在 Dock'],
  ]
  const mods断言: readonly (readonly [boolean, string])[] = 结果.mods === null ? [] : [
    [结果.mods.面板, 'mods：mod 面板没有自动出现在 Dock'],
    [结果.mods.命令页签, 'mods：Dock「命令」页签没有列出「冒烟命令」'],
    [结果.mods.有冒烟命令 === true, 'mods：GET /mods 里没有 smoke/plan（commands/*.md 没进命令面）'],
  ]
  const 断言: readonly (readonly [boolean, string])[] = [
    ...mods断言,
    ...cc断言,
    [结果.origin === 'app://daluo', `origin 应为 app://daluo，实际 ${String(结果.origin)}`],
    [结果.挂载节点 > 0, `React 没挂载（#root 子节点数 ${String(结果.挂载节点)}）`],
    [结果.健康 === 200, `/health 应 200，实际 ${String(结果.健康)}`],
    [结果.桥 === 'function', `桌面桥没接上（typeof pickDirectory = ${String(结果.桥)}）`],
    [结果.窗口数 === 1, `启动页没关（窗口数 ${String(结果.窗口数)}，应为 1）`],

    // ── D-08 后台在场感 ──
    [结果.托盘 === true, `托盘没建成（托盘 = ${String(结果.托盘)}）——两个平台都该建（AC-75）`],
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
  /**
   * **`--shot-run` 的几何断言**（`D-24` 验收）：进度行在「运行中」与「收尾」两态必须
   * **同一行高、同一位置**（y 允许内容本身的 ±3px 抖动；与上一位内容的间距差 ≤1px）。
   */
  if (要运行截图) {
    const 进度 = 结果.进度行
    const 运行 = 进度?.运行 ?? null
    const 完成 = 进度?.完成 ?? null
    const 数 = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN)
    const 几何: (readonly [boolean, string])[] = [
      [运行 !== null, '进度行：运行中没量到（--shot-send 没发出去 / 选择器变了）'],
      [完成 !== null, '进度行：收尾后没量到（等 done 超时）'],
      // 探针可能落在「思考中」或「收尾中」——两者是同一根 `.progress-line` 的两个进行态
      // （文案分支由 `progressLine.test.ts` 的 10 条渲染判据各自钉住）；这里要证的是**几何不变量**。
      [['running', 'settling'].includes(String(运行?.态 ?? '')), `进度行：进行态应是 running/settling，实际 ${String(运行?.态)}`],
      [/思考中|收尾中/u.test(String(运行?.文案 ?? '')), `进度行：进行中文案应是「思考中/收尾中」，实际 ${String(运行?.文案)}`],
      [String(完成?.态 ?? '') === 'done', `进度行：收尾后 data-progress 应为 done，实际 ${String(完成?.态)}`],
      [String(完成?.文案 ?? '').includes('已完成'), `进度行：收尾文案应是「已完成…」，实际 ${String(完成?.文案)}`],
      [数(运行?.h) === 数(完成?.h), `进度行：两态行高不一致（${String(运行?.h)} vs ${String(完成?.h)}）`],
      [Math.abs(数(运行?.y) - 数(完成?.y)) <= 3, `进度行：两态 y 跳了（${String(运行?.y)} vs ${String(完成?.y)}）`],
      [
        运行?.gap === null || 完成?.gap === null || Math.abs(数(运行?.gap) - 数(完成?.gap)) <= 1,
        `进度行：两态与上一位内容的间距不一致（${String(运行?.gap)} vs ${String(完成?.gap)}）`,
      ],
      [String(运行?.边框 ?? '') === '0px', `进度行：运行态不该有边框（${String(运行?.边框)}）`],
    ]
    process.stdout.write(`[进度行] 运行=${JSON.stringify(运行)} 完成=${JSON.stringify(完成)}\n`)
    for (const [通过, 消息] of 几何) {
      if (!通过) throw new Error(消息)
    }
  }
  for (const [通过, 消息] of 断言) {
    if (!通过) throw new Error(消息)
  }
  if (结果.截图运行 !== undefined && 结果.截图运行 !== '') console.log(`  运行中截图：${结果.截图运行}`)
  if (结果.截图 !== '') console.log(`  收尾截图：${结果.截图}`)
  console.log(`✓ 桌面冒烟通过（${String(断言.length)} 条断言）：origin=${结果.origin} /health=${String(结果.健康)} 托盘=${String(结果.托盘)} 接口=${JSON.stringify(结果.接口状态)} 标题=${JSON.stringify(结果.窗口标题)} 最近项目=${String(结果.最近项目.length)} 条`)
}

main().catch((error: unknown) => {
  console.error(`✗ 桌面冒烟失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
