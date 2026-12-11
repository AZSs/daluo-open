/**
 * Electron 主进程（`spec/web-desktop-shell.md` 决策 1/4）。
 *
 * 四段职责，按顺序：
 * 1. 注册 `app://` 为 standard/secure/supportFetchAPI/stream 的自定义协议（让 `'self'` 是真 origin）；
 * 2. 起**启动页**（宿主装配慢：插件/索引/终端），再起桌面宿主（不 bind 端口）；
 * 3. 主窗口 + preload 最小桥（原生目录选择）+ 单实例 + 导航锁；
 * 4. 退出收尾（dispose 幂等）。
 *
 * 本文件**只**在 Electron 里跑，判据不 import 它（纯决策在 carrier/lifecycle/paths，各有单测）。
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, screen, session, shell, Tray } from 'electron'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join as 拼路径 } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 内部请求, 桌面请求 } from './carrier.ts'
import { 允许导航, 该交给系统浏览器 } from './lifecycle.ts'
import { 可揭示 } from './file-ops.ts'
import { 关闭确认文案, 需要确认关闭 } from './close-guard.ts'
import { 关窗该怎么做 } from './close-policy.ts'
import { 记入最近, 解析最近, 序列化最近, 过滤仍存在, 窗口标题, 项目名 } from './projects.ts'
import { 主窗口附加参数, 可切换本机项目, 可记录本机最近, 解析远程入口, 远程模式 } from './remote-mode.ts'
import { 构造菜单 } from './menu.ts'
import { 检查桌面更新 } from './update.ts'
import { 可揭示本机项目, 造窗口槽 } from './window-slot.ts'
import { 造远程Host } from './remote-host.ts'
import { 检查清单权限, 读远程清单, type 远程条目 } from './remotes.ts'
import { 借编号, 还编号, 解析分区登记, 序列化分区登记, type 分区登记 } from './partitions.ts'
import { 本轮结论, 关窗时的在跑, 徽标数字, 新完成, 托盘标题, 通知文案, 该弹通知, type 现场, type 轮询结论 as 轮询结论类型 } from './attention.ts'
import { 托盘图标规格, 托盘图标文件, 托盘菜单, 收进托盘文案, 收进托盘要说一声, 用得上菜单栏标题 } from './tray.ts'
import { 收敛到可见屏, 读窗口状态, 写窗口状态, 窗口状态文件, type 窗口状态 } from './window-state.ts'
import { 处理选择目录 } from './picker.ts'
import { 壳资源, webUiDir } from './paths.ts'

// 必须在 app ready 之前注册：standard 才让 `app://daluo` 有真 origin（CSP 的 'self' 靠它）。
protocol.registerSchemesAsPrivileged([
  /**
   * **不开 `corsEnabled`**（`U-32` 审查）：`app://` 只服务本应用自己的页面，没有跨源需求；
   * 开着等于把 CORS 头放给任何能发请求的一方，与「只碰自己的 origin」这条口径相反。
   */
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])

// 冒烟开关是**命令行参数**，不是 env 旋钮：它只在 `npm run desktop:smoke` 里出现，
// 不该进入配置面（配置闸会要求每个 DALUO_* 都登记，而这不是给用户的开关）。
const 冒烟 = process.argv.includes('--desktop-smoke')
// 隔离宿主：构建产物与 main.cjs 同级（CJS 里 import.meta.url 为空，必须显式注入）
process.env.DALUO_MODS_HOST = join(__dirname, 'mods-host.mjs')
// 桌面 Dock 的 mod 面板是窄栏：按栏宽给 CC 视口，别用 120 列把内容硬塞（否则长行被截断/地图挤爆）
process.env.DALUO_CC_COLUMNS = process.env.DALUO_CC_COLUMNS ?? '44'
process.env.DALUO_CC_ROWS = process.env.DALUO_CC_ROWS ?? '34'
/**
 * **桌面自绘标题栏**（模块 23 帧 11）：macOS 用 `hiddenInset` —— 保留原生红绿灯（内嵌到内容左上角）、
 * 去掉系统标题栏，页面自己画 34px 标题条（项目名 + 根路径 + 原生入口）。
 * 非 macOS 保留原生标题栏：那套系统的窗口控制区布局不同，硬套会画出没有关闭按钮的窗口。
 */
const 自绘标题栏 = process.platform === 'darwin'
  ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 11 } }
  : {}

const 冒烟mods = process.argv.includes('--desktop-smoke-mods')
const 冒烟cc = process.argv.includes('--desktop-smoke-cc')

// 冒烟用独立 userData：否则会与用户正在跑的桌面端抢单实例锁（第二个实例直接退出，冒烟拿不到结果）。
if (冒烟) {
  app.setPath('userData', join(tmpdir(), `daluo-desktop-smoke-${String(process.pid)}`))
}

let 窗口: BrowserWindow | null = null
/** 菜单栏图标（`D-08`）；`null` = 没有托盘（非 macOS 或创建失败）⇒ 关窗即退出的老行为。 */
let 托盘: Tray | null = null
/** 后台在场感的轮询句柄（`D-08`）。 */
let 轮询: NodeJS.Timeout | null = null
/** 正在真退出（托盘菜单/⌘Q）；只有这时才允许关窗销毁。 */
let 正在退出 = false
/** 窗口槽（`D-18` 多窗口）：每窗口一份 session 分区 + 一份 host。**模块级**，因为退出收尾在 ready 之外。 */
interface 槽记录 {
  readonly 序号: number
  窗口: BrowserWindow | null
  host: { fetch(request: Request): Promise<Response>; dispose(): Promise<void> }
  释放: () => Promise<void>
  /** 关窗后是否已收掉 host（幂等标记）。 */
  已收: boolean
  /** 这个窗口连的是远端（`V-09`）：本机路径入口（Finder 等）据此禁用。 */
  远程: boolean
}
const 槽们: 槽记录[] = []
/** 分区编号的借还登记（`D-18` 技术债：不回收会攒出 `win-1..win-999`）。 */
let 分区表: 分区登记 = { 下一个: 1, 回收池: [] }
/** 窗口全关后点 Dock 图标要「补一个窗口」——`开附加窗口` 在 ready 内，这里留一个回调。 */
let 补窗口: (() => void) | null = null
/** 当前工作区根（服务端 `/workspaces` 的 active）；路径闸与「显示当前项目」都用它。 */
let 工作区根: string | null = null
/**
 * **拖到 Dock 图标的文件夹先入队**（`D-09`）：macOS 的 `open-file` 可能在 `ready` 之前触发，
 * 而那时 host/窗口都还没有 —— 所以这里只收不发，等流程走到再消费。
 */
const 待打开项目: string[] = []
app.on('open-file', (event, 路径) => {
  event.preventDefault()
  待打开项目.push(路径)
})
let 收尾: (() => Promise<void>) | null = null

if (!app.requestSingleInstanceLock()) {
  // 第二个实例：不新开窗口，直接把已有窗口前置（second-instance 在**主实例**里触发）。
  app.quit()
} else {
  app.on('second-instance', () => {
    if (窗口 === null) return
    if (窗口.isMinimized()) 窗口.restore()
    窗口.show()
    窗口.focus()
  })

  /**
   * **关窗不再直接退出**（`D-08`）：有托盘时收进菜单栏，进程活着、进行中的回合继续跑 ——
   * 这正是「后台在场感」的意义（关窗 = 结束进程 = 把长任务掐死）。
   * 没托盘（非 macOS / 创建失败）时保持老行为：全关了就是退出。
   */
  app.on('window-all-closed', () => { if (托盘 === null) app.quit() })
  /**
   * 点 Dock 图标（`activate`）把窗口叫回来 —— 有托盘时窗口是**隐藏**而不是销毁的，
   * 所以这里只需要 show/focus。没有这一条，用户点 Dock 会以为应用死了。
   */
  app.on('activate', () => {
    // **多窗口**：托盘驻留期间用户点 Dock 图标，一个窗口都没有时补一个（否则"点了没反应"）
    if (BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length === 0) { 补窗口?.(); return }
    if (窗口 === null) return
    if (窗口.isMinimized()) 窗口.restore()
    窗口.show()
    窗口.focus()
  })

  app.on('before-quit', (event) => {
    正在退出 = true
    if (轮询 !== null) { clearInterval(轮询); 轮询 = null }
    托盘?.destroy()
    托盘 = null
    /**
     * **多窗口**：每份 host 都要收，而且**要等它们收完**（`U-34` 审查 P1）——
     * 第一版只 `void 槽.释放()`，`app.quit()` 会先于附加 host 的 `close()` 完成 ⇒ LSP/MCP 子进程成孤儿。
     */
    const 待收 = 槽们.filter((s) => !s.已收).map((s) => { s.已收 = true; return s.释放().catch(() => undefined) })
    if (待收.length > 0) {
      event.preventDefault()
      void Promise.all(待收).then(() => {
        // 收完再走一次退出流程（此时 已收 全为 true，这一支不会再拦）
        收尾 = null
        app.quit()
      })
      return
    }
    if (收尾 === null) return
    // 先拦下退出：SSE 长连接不断，`handle.close()` 会等不到；收完再真退（AC-6）。
    event.preventDefault()
    const 收 = 收尾
    收尾 = null
    void 收().finally(() => app.quit())
  })

  void 启动()
}

async function 启动(): Promise<void> {
  await app.whenReady()

  /**
   * **Windows 的通知要靠 AppUserModelID**（`决策 27`）：不设的话 `new Notification` 在那边
   * 要么不弹、要么以 `electron.app.…` 的名字出现 —— 而「收进托盘说一声」「任务完成」都靠它。
   * 与打包出来的 `appId`（`com.daluo.desktop`）同一个值，任务栏分组才对得上。
   */
  if (process.platform === 'win32') app.setAppUserModelId('com.daluo.desktop')

  const 仓库根 = join(__dirname, '..', '..', '..') // dist → desktop → packages → 仓根
  // **按文件系统判定打包态**，不用 `app.isPackaged`：手工组装 .app 时（二进制仍叫 Electron）
  // `isPackaged` 是 false，会把 Web 产物指到仓里（实测：窗口起来但页面是一张「产物读不到」错误页）。
  // 打包态的 app 代码在 `Contents/Resources/app/`（__dirname），ui-web 与 main.cjs 同级。
  const 打包态 = existsSync(join(__dirname, 'ui-web'))
  const webDir = webUiDir({ 打包态, 应用目录: __dirname, 仓库根 })
  const 资源 = 壳资源(__dirname)

  // dev 态 Dock 图标不会跟着 .app 走，显式设一下；打包态的 .icns 由打包脚本装。
  if (!打包态 && existsSync(资源.图标Png)) app.dock?.setIcon(资源.图标Png)

  // 启动页：宿主装配期间先给用户一个「真的在起」的画面，而不是几秒空白。
  // `showInactive` + `focusable: false` ⇒ 不抢焦点。
  const 启动窗 = new BrowserWindow({
    width: 420,
    height: 330,
    frame: false,
    transparent: true,
    hasShadow: true,
    resizable: false,
    movable: true,
    focusable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  void 启动窗.loadFile(资源.启动页)
  启动窗.once('ready-to-show', () => { 启动窗.showInactive() })

  const host入口 = join(__dirname, 'host.mjs')
  const { createDesktopHost } = await import(pathToFileURL(host入口).href) as {
    createDesktopHost: (input: {
      cwd: string
      env: Record<string, string | undefined>
      webDir: string
      报?: (line: string) => void
    }) => Promise<{ fetch(request: Request): Promise<Response>; dispose(): Promise<void> }>
  }

  // Finder 双击时 cwd 是 `/`；打包态退到 home（服务端再按「上次选的项目 → cwd」决定工作区）。
  const 启动目录 = 打包态 ? app.getPath('home') : process.cwd()
  /**
   * **远程入口**（`D-19` 第一刀）：`DALUO_REMOTE=user@host:端口:launchToken` 时首个窗口连远端、
   * 本地不造 host（「本地只是客户端」）。**临时入口**（UI 待做），但它是真的：
   * 隧道 + 换 cookie + 带 cookie 请求都走 `remote-host.ts`，判据对着真 server 验过。
   */
  // **单源**（`V-09` P1）：解析与「是不是远端模式」都走 `remote-mode.ts`，避免主窗口漏标/半态。
  const 远程入口 = 解析远程入口(process.env)
  const 远程 = 远程模式(process.env)
  let host: Awaited<ReturnType<typeof createDesktopHost>> | Awaited<ReturnType<typeof 造远程Host>>
  try {
    host = 远程入口 !== null
      ? await 造远程Host({ 配置: { ...远程入口, 本地端口: 0 } })
      : await createDesktopHost({
      cwd: 启动目录,
      env: process.env,
      webDir,
      报: (line) => { process.stderr.write(`${line}\n`) },
    })
  } catch (error) {
    // 启动失败不留一个永远转圈的窗口：把错误画到启动页上，再抛出（外层记日志并退出）。
    if (!启动窗.isDestroyed()) {
      await 启动窗.webContents.executeJavaScript('document.body.dataset.error = "1"').catch(() => undefined)
    }
    throw error
  }
  收尾 = host.dispose

  /**
   * **窗口槽注册表**（`D-18` 多窗口）：每窗口一份 `session` 分区 + 一份 host + 一个 BrowserWindow。
   * 首个窗口的 host 就是上面造好的那个（它跑 defaultSession 的分区，保持既有行为）。
   * 追加窗口各造各的 host —— 这是「每窗口一个项目」能成立的前提（workspace 根是 host 内的 `let`）。
   */

  const 注册协议 = (目标: Electron.Session, 取host: () => { fetch(request: Request): Promise<Response> }): void => {
    目标.protocol.handle('app', async (request) => {
      const 内部 = 桌面请求(request)
      // AC-4：只服务自己；别的 origin 不替人转发（否则等于开了一个任意转发面）。
      if (内部 === null) return new Response('只服务 app://daluo', { status: 403 })
      return 取host().fetch(内部)
    })
  }
  注册协议(session.defaultSession, () => host)

  // 原生目录选择（AC-9）：只认主窗口顶层文档发起的调用；返回绝对路径或 null（取消）。
  ipcMain.handle('daluo:pick-directory', async (event) => {
    const 主 = 窗口
    if (主 === null) return null
    return 处理选择目录(
      { 发送者: event.sender.id, 文档地址: event.senderFrame?.url ?? '', 顶层frame: event.senderFrame === event.sender.mainFrame },
      {
        主窗口: { webContentsId: 主.webContents.id },
        显示: () => dialog.showOpenDialog(主, {
          title: '选择工作区文件夹',
          buttonLabel: '选为工作区',
          properties: ['openDirectory', 'createDirectory'],
          defaultPath: app.getPath('home'),
        }),
      },
    )
  })

  /**
   * **新窗口**（模块 23 帧 11 的原生入口）：页面标题栏/右栏的「新窗口开另一个项目」调它。
   * 与目录选择同一道门：只认主窗口顶层文档发起的调用（iframe / 子 frame 一律拒）。
   */
  ipcMain.handle('daluo:new-window', async (event) => {
    if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) return false
    await 开附加窗口()
    return true
  })

  /**
   * 窗口状态（`D-04`）：读上次的尺寸/位置，**收敛到当前可见屏**再摆 ——
   * 外接屏拔掉后还原到 `x=3200` 会让窗口生在屏幕外（macOS 上只能靠「移到屏幕」抢救）。
   * 读不到/坏状态就用地缺省（`读窗口状态` 已把这两种都归一成 `undefined`）。
   */
  const 应用数据目录 = app.getPath('userData')
  const 屏矩形们 = screen.getAllDisplays().map((d) => d.workArea)
  const 上次状态 = 读窗口状态(应用数据目录)
  const 初始 = 上次状态 === undefined ? undefined : 收敛到可见屏(上次状态, 屏矩形们)
  /**
   * **不再加「在 Finder 中显示 / 用本机应用打开」的桥**（`D-10` 的取舍）：
   * 这两条页面侧**已经**有通道了 —— `ContextMenu` 的「在 Finder 里显示」走
   * `POST /open-external { target: 'finder', reveal: true }`，桌面端同样生效（同一个服务端）。
   * 再加一条 preload 桥就是**两个真相**：两处实现必然在「路径闸」「失败文案」上漂。
   * 所以本轮只补真正缺的那一条：**拖进来的文件拿真实路径**（页面完全没有这个能力）。
   */

  const 主窗口 = new BrowserWindow({
    ...(初始 === undefined
      ? { width: 1280, height: 860 }
      : { x: 初始.x, y: 初始.y, width: 初始.width, height: 初始.height }),
    show: false,
    ...自绘标题栏,
    /**
     * 窗口底色跟**前端暗色 token**（`--bg: #0e0f11`），不是自己另挑一个：
     * 窗口创建到首屏渲染之间会拿这个色铺底，值不一致就会闪一下别的灰。
     * （启动页 `splash.html` 是独立的品牌视觉，刻意不跟 token，见该文件。）
     */
    backgroundColor: '#0e0f11',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 最小桥：只有原生目录选择（见 preload.ts 与 web/desktopBridge.ts 的形状校验）。
      preload: 资源.预加载,
      // `DALUO_REMOTE` 的首个窗口**也是远端窗口**：同样带标记，页面关掉本机路径入口（`V-09` P1-1）。
      ...(主窗口附加参数(远程).length > 0 ? { additionalArguments: [...主窗口附加参数(远程)] } : {}),
    },
  })
  窗口 = 主窗口
  主窗口.once('ready-to-show', () => {
    主窗口.show()
    if (!启动窗.isDestroyed()) 启动窗.close()
  })
  if (初始?.maximized === true) 主窗口.maximize()
  /**
   * 退出时把状态写回。**用 `getNormalBounds()`**（不是 `getBounds()`）：最大化/全屏时
   * `getBounds` 给的是铺满屏幕的矩形，存下来就会让「下次打开」变成一个占满屏的怪窗口，
   * 而 `getNormalBounds` 给的是还原后的位置 —— 那才是用户的窗口形状。
   */
  const 记窗口状态 = (): void => {
    if (主窗口.isDestroyed()) return
    const b = 主窗口.getNormalBounds()
    const 状态: 窗口状态 = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: 主窗口.isMaximized() }
    写窗口状态(应用数据目录, 状态)
  }
  主窗口.on('close', () => { 记窗口状态() })
  主窗口.on('closed', () => { 窗口 = null })

  // AC-5：只允许留在本应用内；外链交给系统浏览器，其它（file: / javascript: 等）直接丢弃。
  /**
   * **`will-redirect` 也要拦**（`U-32` 审查）：规格里写的是「`will-navigate` / `will-redirect` 只放行本应用」，
   * 而实现只挂了 `will-navigate` —— 服务端 302 到外站就绕过了导航锁。两者用同一个判定。
   */
  if (冒烟) {
    // 冒烟诊断：渲染进程的报错默认只进 DevTools，拿不到就无法解释「白屏但 /health 200」
    主窗口.webContents.on('console-message', (_e, level, message, line, source) => {
      process.stderr.write(`[renderer:${String(level)}] ${message} (${source}:${String(line)})\n`)
    })
    主窗口.webContents.on('render-process-gone', (_e, details) => {
      process.stderr.write(`[renderer-gone] ${JSON.stringify(details)}\n`)
    })
  }
  主窗口.webContents.on('will-redirect', (event, url) => {
    if (允许导航(url)) return
    event.preventDefault()
    if (该交给系统浏览器(url)) void shell.openExternal(url)
  })
  主窗口.webContents.on('will-navigate', (event, url) => {
    if (允许导航(url)) return
    event.preventDefault()
    if (该交给系统浏览器(url)) void shell.openExternal(url)
  })
  主窗口.webContents.setWindowOpenHandler(({ url }) => {
    if (该交给系统浏览器(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  /**
   * 应用菜单（`D-04`）：Electron 不给菜单时 macOS 挂的是**英文默认菜单**，且没有大罗自己的项。
   * 动作全部接到真东西上（关于 / 打开工作目录 / 日志目录 / 重载 / DevTools / 缩放 / 全屏）。
   */
  const 打开目录 = async (目标: string, 标题: string): Promise<void> => {
    // 打开目录用**菜单动作**而不是原生选择器：这两项是「去某个已知目录看看」，不是选一个新的。
    const r = dialog.showOpenDialogSync(主窗口, { title: 标题, defaultPath: 目标, properties: ['openDirectory', 'createDirectory'] })
    void r
  }
  /** 检查 GitHub Releases 的桌面版更新（只提示 + 打开下载页；没有证书，不做自动替换）。 */
  let 检查更新中 = false
  const 检查更新 = async (): Promise<void> => {
    if (检查更新中) return
    检查更新中 = true
    try {
      const 结果 = await 检查桌面更新({
        currentVersion: app.getVersion(),
        arch: process.arch === 'arm64' ? 'arm64' : 'x64',
      })
      if (结果.kind === 'update') {
        const 大小 = 结果.size === undefined ? '' : `\n安装包：${(结果.size / 1024 / 1024).toFixed(1)} MB`
        const 摘要 = 结果.notes === '' ? '（这次发布没有写更新说明）' : 结果.notes
        const 选择 = await dialog.showMessageBox(主窗口, {
          type: 'info',
          message: `有新版本 ${结果.version}`,
          detail: `当前版本 ${app.getVersion()} → 最新版本 ${结果.version}${大小}\n\n${摘要}`,
          buttons: ['打开下载页', '稍后'],
          defaultId: 0,
          cancelId: 1,
        })
        if (选择.response === 0) void shell.openExternal(结果.downloadUrl)
        return
      }
      if (结果.kind === 'latest') {
        await dialog.showMessageBox(主窗口, { type: 'info', message: `已是最新版本（${结果.version}）` })
        return
      }
      await dialog.showMessageBox(主窗口, {
        type: 'info',
        message: 结果.kind === 'no-release' ? '还没有可用的桌面安装包' : '检查更新失败',
        detail: 结果.message,
      })
    } finally {
      检查更新中 = false
    }
  }
  const 动作 = {
    关于: () => { void dialog.showMessageBox(主窗口, { type: 'info', message: '大罗', detail: `版本 ${app.getVersion()}` }) },
    检查更新: () => { void 检查更新() },
    设置: () => { void 主窗口.webContents.executeJavaScript('window.dispatchEvent(new CustomEvent("daluo:open-settings"))').catch(() => undefined) },
    打开工作目录: () => { void 打开目录(app.getPath('home'), '工作目录') },
    /** 切到某个最近项目（`D-09`）：走服务端的「按路径切」，成功后重载窗口。 */
    新窗口: () => { void 开附加窗口() },
    连远程: (条: 远程条目) => { void 开远程窗口(条) },
    // **多窗口**（`D-18`）：最近项目在**新窗口**里打开（每窗口一份 host ⇒ 各自的项目根）
    打开最近: (根: string) => { void 开附加窗口(根) },
    打开日志目录: () => { void 打开目录(app.getPath('userData'), '应用数据（日志/窗口状态）') },
    /**
     * **在 Finder 中显示当前项目**（`D-10`）：这是**桌面壳独有的入口**（页面那张菜单里没有「项目」级的一项），
     * 所以走主进程；但**路径闸与页面侧同一个** `可揭示`（只认工作区之内）。
     * 注意：**单个文件**的「在 Finder 中显示」页面侧已有通道（`/open-external`），不在这里重复实现。
     */
    在Finder中显示: () => {
      // **聚焦窗口是远端 ⇒ 拒绝并说明**（`V-09` AC-3）：远端项目在远端机器上，
      // 本机 `showItemInFolder` 揭示的是本机（错的）路径。判定是纯函数（`可揭示本机项目`）。
      const 目标 = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
      const 槽 = 目标 === null ? undefined : 槽们.find((s) => s.窗口 === 目标)
      const 判 = 可揭示本机项目(槽)
      if (!判.ok) {
        void dialog.showMessageBox(目标 ?? 主窗口, { type: 'info', message: 判.message })
        return
      }
      const 根 = 工作区根
      if (根 === null) return
      const 检 = 可揭示(根, 根)
      if (检.ok) shell.showItemInFolder(检.路径)
    },
    重新加载: () => { 对聚焦窗口((w) => { w.webContents.reload() }) },
    开发者工具: () => { 对聚焦窗口((w) => { w.webContents.toggleDevTools() }) },
    退出: () => { app.quit() },
    放大: () => { 对聚焦窗口((w) => { w.webContents.setZoomLevel(w.webContents.getZoomLevel() + 0.5) }) },
    缩小: () => { 对聚焦窗口((w) => { w.webContents.setZoomLevel(w.webContents.getZoomLevel() - 0.5) }) },
    实际大小: () => { 对聚焦窗口((w) => { w.webContents.setZoomLevel(0) }) },
    全屏: () => { 对聚焦窗口((w) => { w.setFullScreen(!w.isFullScreen()) }) },
  }
  const 刷新应用菜单 = (): void => {
    try {
      Menu.setApplicationMenu(Menu.buildFromTemplate(构造菜单(
        动作,
        最近列表,
        远程清单.remotes,
        // **真实平台**（`D-21`）：菜单的加速键与文案按它分支（Windows 上 `Cmd+` 是 Super 键）
        process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : 'darwin',
      ) as Parameters<typeof Menu.buildFromTemplate>[0]))
    } catch {
      // 菜单建不出来不该让应用起不来（此时仍有托盘与快捷键后的默认行为）
    }
  }
  刷新应用菜单()

  /**
   * **关窗口前确认**（`D-04`）：桌面端关窗口 = 结束进程 = 正在跑的回合被打断、日志只剩半截。
   * 「有没有在跑」问**服务端**（`/runs?status=running`）而不是前端状态——前端可能还没收到事件。
   *
   * 用 `preventDefault` + 异步确认：这一帧不能同步等 IPC，所以先拦下、问完再决定真关还是取消。
   */
  let 允许关闭 = false
  // 首个窗口登记为槽 1（它的 host 就是上面那个，跑 defaultSession 分区）
  // 主窗口走 `defaultSession`，**不占分区序号**（第一版让它占掉 1，于是 `persist:win-1` 永远没人用）
  槽们.push({ 序号: 0, 窗口: 主窗口, host, 释放: () => host.dispose(), 已收: false, 远程 })

  /**
   * **开一个追加窗口**（`D-18`）：它有自己的 `session` 分区与自己的 host ⇒ 能开另一个项目。
   * 关窗时**立刻**收掉这份 host（用户选 (a)），否则 LSP/子进程会一直挂着。
   */
  /**
   * 造一份 host（**根必须作为 `workspaceRoot` 传**，不能只塞 `cwd`）。
   *
   * `U-34` 审查的 P0：第一版只传 `cwd: 根`，而服务端的 workspace 根来自 `workspaceRoot`/设置，
   * `cwd` 只用来「就地取材」（`.env`/凭证）⇒ **两个窗口其实开着同一个项目**，
   * 「每窗口一个项目」等于没做。
   */
  const 造host = async (根?: string): Promise<{ fetch(request: Request): Promise<Response>; dispose(): Promise<void> }> =>
    createDesktopHost({
      cwd: 根 ?? 启动目录,
      ...(根 === undefined ? {} : { workspaceRoot: 根 }),
      env: process.env,
      webDir,
      报: (line) => { process.stderr.write(`${line}\n`) },
    })

  const 开附加窗口 = async (根?: string): Promise<void> => {
    const 序号 = 借分区()
    let 槽: Awaited<ReturnType<typeof 造窗口槽>>
    try {
      // **走 `window-slot.ts`**（`U-34` 审查的另一个 P0：第一版主进程里内联了一份，
      // 判据测的是死模块）。它负责：分区名 / 先注册协议再开窗 / `dispose` 幂等（含 unhandle）。
      槽 = await 造窗口槽({
        序号,
        webDir,
        资源: { 图标Icns: 资源.图标Icns, 图标Png: 资源.图标Png, preload: 资源.预加载 },
        造host: () => 造host(根),
        造窗: (opts: Electron.BrowserWindowConstructorOptions) => new BrowserWindow({ ...opts, title: 窗口标题(根 === undefined ? null : 项目名(根)), icon: 资源.图标Icns }),
        窗口选项: { width: 1280, height: 860, show: false, ...自绘标题栏 },
      })
    } catch (error) {
      // **先落 stderr 再弹框**：无头（冒烟）时模态框会把真错因吞掉，
      // 而"窗口起不来"最需要知道的恰恰是那句话。
      process.stderr.write(`[desktop] 附加窗口起不来：${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
      if (!冒烟) {
        await dialog.showMessageBox({ type: 'error', message: '这个窗口起不来', detail: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    const 新窗口 = 槽.窗口
    const 记: 槽记录 = { 序号, 窗口: 新窗口, host: 槽.host, 释放: () => 槽.dispose(), 已收: false, 远程: false }
    槽们.push(记)
    const 收掉 = (): void => {
      if (记.已收) return
      记.已收 = true
      // `槽.dispose()` 幂等且**包含 `protocol.unhandle`** —— 内联版漏了这一步（审查 P1：handler 闭包
      // 会一直持有 host ⇒ LSP/MCP 引用收不掉）
      const 位 = 槽们.indexOf(记)
      if (位 >= 0) 槽们.splice(位, 1)
      /**
       * **等 `dispose` 完成再还号**：`protocol.unhandle` 是异步的，号码提前还回去会被下一个窗口
       * 立刻借走，而那时旧 handler 还在 ⇒ 新窗口注册失败（实测：冒烟里"开第二个窗口失败"）。
       */
      void 槽.dispose().catch(() => undefined).finally(() => {
        还分区(`persist:win-${String(序号)}`, 序号)
      })
    }
    新窗口.on('closed', 收掉)
    新窗口.once('ready-to-show', () => { 新窗口.show() })
    const 锁住导航 = (event: Electron.Event, url: string): void => {
      if (允许导航(url)) return
      event.preventDefault()
      if (该交给系统浏览器(url)) void shell.openExternal(url)
    }
    新窗口.webContents.on('will-navigate', 锁住导航)
    // `will-redirect` 也要拦（审查 P1，安全）：主窗口有这条，附加窗口第一版漏了
    新窗口.webContents.on('will-redirect', 锁住导航)
    新窗口.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
      if (该交给系统浏览器(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    await 新窗口.loadURL('app://daluo/')
  }
  /**
   * **连一台远端**（`D-19`）：走 `造远程Host`（ssh 隧道 + token 换 cookie），窗口槽拿到的
   * host 形状与本地一致 ⇒ 协议/窗口/菜单都不用区分本地还是远端。
   */
  const 开远程窗口 = async (条: 远程条目): Promise<void> => {
    const 序号 = 借分区()
    let 槽: Awaited<ReturnType<typeof 造窗口槽>>
    try {
      槽 = await 造窗口槽({
        序号,
        webDir,
        资源: { 图标Icns: 资源.图标Icns, 图标Png: 资源.图标Png, preload: 资源.预加载 },
        // 远端标记：preload 据此把 `远程: true` 暴露给页面，页面关掉本机路径入口（`V-09`）。
        远程: true,
        造host: () => 造远程Host({ 配置: { 目标: 条.目标, 远端端口: 条.端口, 令牌: 条.令牌, 本地端口: 0 } }),
        造窗: (opts: Electron.BrowserWindowConstructorOptions) => new BrowserWindow({ ...opts, title: `${条.名称}（远程）`, icon: 资源.图标Icns }),
        窗口选项: { width: 1280, height: 860, show: false, ...自绘标题栏 },
      })
    } catch (error) {
      await dialog.showMessageBox({ type: 'error', message: `连不上 ${条.名称}`, detail: error instanceof Error ? error.message : String(error) })
      return
    }
    const 新窗口 = 槽.窗口
    const 记: 槽记录 = { 序号, 窗口: 新窗口, host: 槽.host, 释放: () => 槽.dispose(), 已收: false, 远程: true }
    槽们.push(记)
    新窗口.on('closed', () => {
      if (记.已收) return
      记.已收 = true
      const 位 = 槽们.indexOf(记)
      if (位 >= 0) 槽们.splice(位, 1)
      void 槽.dispose().catch(() => undefined).finally(() => {
        还分区(`persist:win-${String(序号)}`, 序号)
      })
    })
    新窗口.once('ready-to-show', () => { 新窗口.show() })
    const 锁住导航 = (event: Electron.Event, url: string): void => {
      if (允许导航(url)) return
      event.preventDefault()
      if (该交给系统浏览器(url)) void shell.openExternal(url)
    }
    新窗口.webContents.on('will-navigate', 锁住导航)
    新窗口.webContents.on('will-redirect', 锁住导航)
    新窗口.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
      if (该交给系统浏览器(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    await 新窗口.loadURL('app://daluo/')
  }
  补窗口 = () => { void 开附加窗口() }

  /** 收进托盘后的一次性提示（Windows 才说；macOS 菜单栏图标一直看得见）。 */
  const 说一声收进托盘 = (): void => {
    if (!收进托盘要说一声({ 平台: process.platform, 本次进程已说过: 收进托盘说过了 })) return
    收进托盘说过了 = true
    const 文 = 收进托盘文案()
    const n = new Notification({ title: 文.title, body: 文.body })
    n.on('click', 显示主窗口)
    n.show()
  }
  /**
   * **这一刻还有什么在跑**（关窗确认 / 托盘共用）。
   *
   * 走同一个重写函数、并把后台任务真的算进去（`U-32` 审查 P1-1）：原来用裸 `Request`
   * （没有 Host 头 ⇒ 403 ⇒ 当作"没在跑"），且 `后台任务` 恒写 0。查不到就当没在跑 ——
   * **不许因为「问不到」把用户锁在窗口里**。
   */
  const 查在跑 = async (): Promise<{ 运行中回合: number; 后台任务: number }> => {
    try {
      const [任务r, 运行r] = await Promise.all([
        host.fetch(内部请求('/tasks')),
        host.fetch(内部请求('/runs?status=running')),
      ])
      const 结论 = 本轮结论({
        任务: 任务r.ok ? await 任务r.json() : undefined,
        运行: 运行r.ok ? await 运行r.json() : undefined,
        会话: { sessions: [] },
      })
      return 结论.ok ? 关窗时的在跑(结论.现场) : { 运行中回合: 0, 后台任务: 0 }
    } catch {
      return { 运行中回合: 0, 后台任务: 0 }
    }
  }

  /**
   * **关窗三态**（模块 23 帧 12）：
   * - 有托盘且真在跑 ⇒ 问三选「收进托盘 · 仍然关闭 · 取消」，主操作 = 取消；
   * - 有托盘但没在跑 ⇒ 直接收进托盘（隐藏不丢任何东西，问一句是噪音）；
   * - 没托盘 ⇒ 「仍然关闭 · 取消」两选。
   */
  主窗口.on('close', (event) => {
    if (允许关闭 || 正在退出) return
    const 有托盘 = 托盘 !== null
    // 仍然过一遍纯函数：有没有托盘决定「关窗」是隐藏还是真关（判据在 close-policy）。
    const 做法 = 关窗该怎么做({ 有托盘, 正在退出 })
    event.preventDefault()
    void (async () => {
      const 在跑 = await 查在跑()
      if (!需要确认关闭(在跑)) {
        if (做法 === '隐藏') {
          主窗口.hide()
          说一声收进托盘()
          return
        }
        允许关闭 = true
        主窗口.close()
        return
      }
      const 文案 = 关闭确认文案(在跑)
      const 按钮 = 做法 === '隐藏'
        ? [文案.收进托盘, 文案.仍然关闭, 文案.取消]
        : [文案.仍然关闭, 文案.取消]
      const 选择 = await dialog.showMessageBox(主窗口, {
        type: 'warning',
        message: 文案.message,
        detail: 文案.detail,
        buttons: 按钮,
        // 缺省焦点落在**取消**（最后一个）：这是「别手滑」的那一刀。
        defaultId: 按钮.length - 1,
        cancelId: 按钮.length - 1,
      })
      if (做法 === '隐藏') {
        if (选择.response === 0) {
          主窗口.hide()
          说一声收进托盘()
          return
        }
        if (选择.response === 1) {
          允许关闭 = true
          主窗口.close()
        }
        return
      }
      if (选择.response === 0) {
        允许关闭 = true
        主窗口.close()
      }
    })()
  })

  /**
   * **后台在场感**（`D-08`，`spec/web-desktop-shell.md` 决策 12）：托盘常驻 + 原生通知 + Dock 徽标。
   *
   * **数据源是服务端**（`/tasks`、`/runs?status=running`、`/sessions`），不是前端状态 ——
   * 前端可能还没收到事件，而桌面端要回答的是「它到底在不在干活」。
   * **轮询而不是订阅 SSE**：主进程解析 SSE 要多一套状态机，而这三条都是**有界小响应**；
   * 1.5s 的轮询足够「感觉到」，且失败了只需要再轮一次（不用重连）。这是有意的取舍。
   */
  /** 多窗口（`U-34` 审查）：菜单动作作用于**聚焦窗口**；没有聚焦的退回主窗口。 */
  const 对聚焦窗口 = (做: (w: BrowserWindow) => void): void => {
    const 目标 = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
    if (目标 !== null && !目标.isDestroyed()) 做(目标)
  }
  const 显示主窗口 = (): void => {
    if (窗口 === null) return
    if (窗口.isMinimized()) 窗口.restore()
    窗口.show()
    窗口.focus()
  }
  /**
   * **最近项目**（`D-09`）：落 `userData/recent-projects.json`。
   * 它只是**入口列表**（下次从哪打开），工作区登记与切换仍归服务端 —— 不做第二真相。
   */
  const 最近文件 = 拼路径(应用数据目录, 'recent-projects.json')
  const 读最近 = (): string[] => {
    try {
      /**
       * **启动只读 JSON，不 stat 每个路径**：最近项目可能在 `~/Documents` / `~/Desktop`，
       * 启动阶段 `existsSync` 会触发 macOS 的 TCC 授权弹窗——用户还没选任何东西就被问一次。
       * 存在性只在用户真的点某个最近项目时检查（见 `切到项目`）；坏条目点了会给明确错误并清掉。
       */
      return 解析最近(existsSync(最近文件) ? readFileSync(最近文件, 'utf8') : undefined)
    } catch {
      return []
    }
  }
  let 最近列表 = 读最近()
  /** 远程清单（`D-19`）：菜单里列出来，点一条就开远程窗口。 */
  const 远程文件 = 拼路径(应用数据目录, 'remotes.json')
  /**
   * **权限提醒**（`D-19` 技术债）：`remotes.json` 里有明文 token（等于那台远端的完全访问权）。
   * 写时我们 chmod 600，但用户手建/拷贝来的可能是 644 —— **读之前查一眼并明确说出来**，
   * 不静默用一份同机其他用户可读的凭证。（不擅自改属性：共享机器上那可能是有意的。）
   */
  const 权限 = 检查清单权限(远程文件)
  if (权限 === '过宽') {
    process.stderr.write(`[desktop] 警告：${远程文件} 对同组/其他用户可读，而里面是明文 token —— 建议 chmod 600\n`)
  }
  const 远程清单 = 读远程清单(远程文件)
  const 分区文件 = 拼路径(应用数据目录, 'partitions.json')
  分区表 = 解析分区登记(existsSync(分区文件) ? readFileSync(分区文件, 'utf8') : undefined)
  const 存分区表 = (): void => {
    try {
      writeFileSync(分区文件, 序列化分区登记(分区表))
    } catch {
      // 记不住编号最多是多攒几个分区，不该打断开窗
    }
  }
  /** 借一个分区编号（优先复用已释放的）。 */
  const 借分区 = (): number => {
    const 结果 = 借编号(分区表)
    分区表 = 结果.登记
    存分区表()
    return 结果.编号
  }
  /**
   * 还一个分区编号并**清掉它的落盘数据**（`D-18` 技术债）。
   * 只用公开 API（`clearStorageData`），**不去猜** Electron 的内部目录结构去 rm —— 猜错就是删用户缓存。
   */
  const 还分区 = (分区名: string, 编号: number): void => {
    分区表 = 还编号(分区表, 编号)
    存分区表()
    void session.fromPartition(分区名).clearStorageData().catch(() => undefined)
  }
  const 存最近 = (list: string[]): void => {
    // **远端模式不写本机最近项目**（`V-09` P1-2）：远端根在本机不存在，记下来会让下次本地启动
    // 去打开一个错误路径（菜单点开会起本地 host）。
    if (!可记录本机最近(远程)) return
    最近列表 = list
    try {
      mkdirSync(dirname(最近文件), { recursive: true })
      writeFileSync(最近文件, 序列化最近(list))
    } catch {
      // 记不住最近项目不该打断任何事
    }
    刷新应用菜单()
  }
  /** 服务端「按路径切」：成功后重载窗口，让前端拿新工作区重画。 */
  const 切到项目 = async (根: string): Promise<void> => {
    // 远端模式：本机路径不能发给远端（菜单最近项目、Dock 拖目录都走这里；`V-09` P1-2/P1-3）。
    const 判 = 可切换本机项目(远程)
    if (!判.ok) {
      await dialog.showMessageBox(主窗口, {
        type: 'info',
        message: 判.message,
        detail: '本机路径对远端没有意义；请在远端自己的工作区里选择项目。',
      })
      return
    }
    // 存在性检查放在**用户点开这一刻**（启动不碰受保护目录）：目录没了就明确说，并清掉坏条目。
    if (!existsSync(根)) {
      最近列表 = 过滤仍存在(最近列表)
      存最近(最近列表)
      await dialog.showMessageBox(主窗口, {
        type: 'info',
        message: '这个项目目录不在了',
        detail: `${根}\n\n已经从最近项目里移除。`,
      })
      return
    }
    try {
      const r = await host.fetch(内部请求('/workspace', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: 根 }),
      }))
      if (!r.ok) {
        const 文 = await r.text().catch(() => '')
        await dialog.showMessageBox(主窗口, {
          type: 'warning',
          message: '切换项目没成功',
          detail: `${根}\n\n${文.slice(0, 300)}`,
        })
        return
      }
      const v = (await r.json().catch(() => ({}))) as { root?: string; name?: string }
      const 新根 = v.root ?? 根
      主窗口.setTitle(窗口标题(v.name ?? 项目名(新根)))
      存最近(记入最近(最近列表, 新根))
      主窗口.webContents.reload()
    } catch (error) {
      await dialog.showMessageBox(主窗口, {
        type: 'error',
        message: '切换项目出错',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * **托盘图标**（`D-08`，`决策 27` 起两个平台都建）：拿 App 图标缩到托盘区尺寸。
   * macOS 标 template（用 alpha 当遮罩跟随明暗）；Windows **不能**标 —— 模板图在那边是一片黑，
   * 而托盘底色不一定是浅色。尺寸/模板由 `tray.ts` 的纯函数按平台给。
   */
  const 造托盘图标 = (): Electron.NativeImage => {
    const 规格 = 托盘图标规格(process.platform)
    // macOS 用专用透明模板：彩色 App 图标有整块黑底，标成模板后只剩一个白方块。
    const 首选 = 托盘图标文件(process.platform) === 'trayTemplate.png' ? 资源.托盘模板Png : 资源.图标Png
    let 图 = nativeImage.createFromPath(首选)
    // 模板缺失时退回彩色图标（托盘没了会连带改变关窗语义，不能因一张图让托盘消失）。
    let 用模板 = 规格.模板 && !图.isEmpty()
    if (图.isEmpty()) 图 = nativeImage.createFromPath(资源.图标Png)
    if (图.isEmpty()) return 图
    const 小 = 用模板 ? 图 : 图.resize({ width: 规格.尺寸, height: 规格.尺寸 })
    if (用模板) 小.setTemplateImage(true)
    return 小
  }
  const 建托盘 = (): void => {
    try {
      托盘 = new Tray(造托盘图标())
      托盘.on('click', 显示主窗口)
      // Windows 上双击托盘也回窗口（那边的习惯操作；macOS 双击不会被触发成两条路径）
      托盘.on('double-click', 显示主窗口)
      刷新托盘(现场空())
    } catch {
      // 造不出托盘不是致命：退回「关窗即退出」的老行为，但别让整个应用起不来
      托盘 = null
    }
  }
  const 现场空 = (): 现场 => ({ 在跑回合: 0, 等审批: 0, 任务: [] })
  let 上一刻: 现场 = 现场空()
  let 未查看完成 = 0
  /** 「收进托盘」的提示**每次进程只说一次**（`决策 27`：每回关窗都弹就成了噪音）。 */
  let 收进托盘说过了 = false
  const 刷新托盘 = (现在: 现场): void => {
    if (托盘 === null) return
    托盘.setToolTip(托盘标题(现在))
    // `Tray.setTitle` 是 macOS 专属 API；Windows 的托盘图标下面没有文字位，调它是白调
    if (用得上菜单栏标题(process.platform)) {
      // macOS 菜单栏能放文字，但放多了挤；只放"要人管"的那两个数
      托盘.setTitle(现在.在跑回合 === 0 && 现在.等审批 === 0 ? '' : 托盘标题(现在).replace('大罗 · ', ''))
    }
    const 动作: Record<string, () => void> = {
      显示主窗口,
      退出: () => { app.quit() },
    }
    托盘.setContextMenu(Menu.buildFromTemplate(
      托盘菜单(现在).map((项) => {
        if (项.分隔 === true) return { type: 'separator' as const }
        const 回调 = 项.动作 === undefined ? undefined : 动作[项.动作]
        return {
          label: 项.标签 ?? '',
          enabled: 项.禁用 !== true,
          ...(回调 === undefined ? {} : { click: 回调 }),
        }
      }) as Parameters<typeof Menu.buildFromTemplate>[0],
    ))
  }
  const 刷徽标 = (现在: 现场): void => {
    const n = 徽标数字(现在, 未查看完成)
    app.dock?.setBadge(n > 0 ? String(n) : '')
  }
  /**
   * 取现场。**失败不是"空现场"**（`U-32` 审查 P1-2）：三条端点任一取不到就整轮放弃 ——
   * 用 `undefined → 0/[]` 顶替会显示"一切空闲"，还会把失败写进 `上一刻`，下一轮再"发现"
   * 所有任务都完成了、弹一串通知。
   */
  const 取现场 = async (): Promise<轮询结论类型> => {
    const 取 = async (路径: string): Promise<unknown> => {
      const r = await host.fetch(内部请求(路径))
      return r.ok ? await r.json() : undefined
    }
    const [任务, 运行, 会话] = await Promise.all([
      取('/tasks').catch(() => undefined),
      取('/runs?status=running').catch(() => undefined),
      取('/sessions').catch(() => undefined),
    ])
    return 本轮结论({ 任务, 运行, 会话 })
  }
  const 一分钟一轮 = (): void => {
    void (async () => {
      const 结论 = await 取现场().catch(() => ({ ok: false as const, 原因: '取现场抛了' }))
      if (!结论.ok) {
        // **整轮放弃**：不刷新托盘/徽标，也不推进 `上一刻` —— 显示上一条已知状态，好过显示编出来的
        return
      }
      const 现在 = 结论.现场
      const 完成们 = 新完成(上一刻.任务, 现在.任务)
      if (完成们.length > 0) 未查看完成 += 完成们.length
      // 用户在看着窗口 ⇒ 不算"未查看"
      if (窗口 !== null && 窗口.isFocused()) 未查看完成 = 0
      刷新托盘(现在)
      刷徽标(现在)
      // 通知：不在前台才弹（前台弹是噪音）；点了就把窗口叫出来
      if (该弹通知(窗口 !== null && 窗口.isFocused())) {
        for (const t of 完成们) {
          const 文 = 通知文案('任务完成', t)
          const n = new Notification({ title: 文.title, body: 文.body })
          n.on('click', 显示主窗口)
          n.show()
        }
      }
      上一刻 = 现在
    })()
  }

  /**
   * **托盘两个平台都建**（`决策 27`）：macOS 是菜单栏常驻，Windows 是通知区图标。
   * 只在 macOS 建的那版有个说不通的后果 —— 同一份代码，macOS 关窗 = 收进托盘（活儿继续跑），
   * Windows 关窗 = 退出进程（活儿被掐），而 `D-08` 的整个理由就是「别把长任务掐死」。
   * 轮询跟着托盘走（没有托盘就没有地方显示现场，也就不必轮询）。
   */
  if (process.platform === 'darwin' || process.platform === 'win32') {
    建托盘()
    if (托盘 !== null) {
      轮询 = setInterval(一分钟一轮, 1500)
      一分钟一轮()
    }
  }

  /**
   * **截图时先清缓存**（`D-24`）：`persist:` 分区的 HTTP 缓存**跨进程存活**，
   * 所以改完前端再跑冒烟，渲染进程仍会拿旧的 JS/CSS —— 三次截图哈希一模一样就是这么来的。
   * 只在 `--shot` 下清：正常启动应利用缓存（冷启动更快）。
   */
  if (process.argv.includes('--shot')) {
    await 主窗口.webContents.session.clearCache()
    await 主窗口.webContents.session.clearStorageData({ storages: ['cachestorage', 'serviceworkers'] })
  }
  await 主窗口.loadURL('app://daluo/')

  /**
   * **启动后认一次当前项目**（`D-09`）：标题带项目名，并记入最近。
   * 数据从服务端要（`/workspaces` 的 `active`），不在桌面端另猜一个 —— 工作区的真相只有一份。
   */
  /** **必须 await**：冒烟在 `loadURL` 之后立刻读数，抢在它前面就会读到「还没认项目」的旧标题。 */
  const 认项目 = async (): Promise<void> => {
    try {
      const r = await host.fetch(内部请求('/workspaces'))
      if (!r.ok) return
      const v = (await r.json()) as { active?: string; name?: string }
      const 根 = v.active ?? ''
      if (根 !== '') {
        工作区根 = 根
        主窗口.setTitle(窗口标题(v.name ?? 项目名(根)))
        存最近(记入最近(最近列表, 根))
      } else {
        主窗口.setTitle(窗口标题(null))
      }
    } catch {
      // 认不出项目就用产品名当标题：标题不是致命信息
      主窗口.setTitle(窗口标题(null))
    }
  }
  await 认项目()

  // 拖到 Dock 图标的文件夹：一次只处理第一个（同时拖多个时其余忽略并出声）
  if (待打开项目.length > 0) {
    const 首个 = 待打开项目.shift()
    if (待打开项目.length > 0) {
      void dialog.showMessageBox(主窗口, { type: 'info', message: '一次只能打开一个项目', detail: '其余已忽略。' })
      待打开项目.length = 0
    }
    if (首个 !== undefined) {
      try {
        if (statSync(首个).isDirectory()) void 切到项目(首个)
        else void dialog.showMessageBox(主窗口, { type: 'info', message: '这不是一个文件夹', detail: 首个 })
      } catch {
        void dialog.showMessageBox(主窗口, { type: 'warning', message: '打不开这个路径', detail: 首个 })
      }
    }
  }

  // 冒烟（`npm run desktop:smoke`）：在真渲染进程里读 origin / React 挂载 / 服务端健康 / 桌面桥，
  // 因为「窗口起来了」不等于「页面真的挂上了、桥真的通了」。非测试环境不触发。
  if (冒烟) {
    await Promise.race([
      new Promise<void>((resolve可见) => {
        if (主窗口.isVisible()) { resolve可见(); return }
        主窗口.once('ready-to-show', () => { resolve可见() })
      }),
      // 兜底：窗口一直不可见（例如停在某个原生模态上）时也要把现场交出去——否���冒烟只会"没结果"
      new Promise<void>((r) => { setTimeout(() => { r() }, 8000) }),
    ])
    const 结果 = await 主窗口.webContents.executeJavaScript(`(async () => {
      const 睡 = (ms) => new Promise((r) => setTimeout(r, ms))
      const 等 = async (判据, 毫秒 = 6000) => {
        const 起 = Date.now()
        while (Date.now() - 起 < 毫秒) { const v = 判据(); if (v) return v; await 睡(100) }
        return 判据()
      }
      const 起 = Date.now()
      while (Date.now() - 起 < 8000) {
        const 根 = document.querySelector('#root')
        if (根 && 根.childElementCount > 0) break
        await new Promise((r) => setTimeout(r, 100))
      }
      const 根 = document.querySelector('#root')
      let 健康 = -1
      // health 在「新工作区」下会卡住（现场观察；渲染进程空闲、主进程也不忙）——加个上限，
      // 先把现场交出去；-3 = 探针超时（与 -1 未发/ -2 抛错 区分开）
      try {
        健康 = await Promise.race([
          fetch('/health').then((r) => r.status),
          new Promise((r) => { setTimeout(() => { r(-3) }, 3000) }),
        ])
      } catch (e) { 健康 = -2 }
      /**
       * **mods 真窗口证据**（AC-45，仅在带夹具启动时）：面板自动进 Dock、命令页签列得出命令。
       * 不做点击执行（执行面已有 core/server/web 判据；这里只证明「真窗口里画出来了」）。
       */
      const 冒烟mods结果 = ${JSON.stringify(冒烟mods)} ? await (async () => {
        const 面板 = await 等(() => {
          const el = document.querySelector('.dock-body.mod')
          return el && el.textContent && el.textContent.includes('SMOKE-PANE') ? el.textContent : null
        }, 10000)
        // 切到「命令」页签：＋ 菜单 → 命令
        document.querySelector('[aria-label="新增页签"]')?.click()
        // 只找「新增页签」菜单里的项（命令行共用 .dock-add-item，不能全页 find）
        const 命令项 = await 等(() => [...document.querySelectorAll('.dock-add-menu .dock-add-item')].find((b) => (b.textContent ?? '').trim() === '命令'), 10000)
        命令项?.click()
        const 命令文本 = await 等(() => {
          const el = document.querySelector('.dock-body.mod')
          return el && el.textContent && el.textContent.includes('冒烟命令') ? el.textContent : null
        }, 10000)
        const 命令s = await fetch('/mods').then((r) => r.json()).then((j) => j.commands ?? []).catch(() => [])
        const 命令数 = 命令s.reduce((n, c) => n + Object.keys(c.commands ?? {}).length, 0)
        const 有冒烟命令 = 命令s.some((c) => c.id === 'smoke' && c.commands && c.commands.plan !== undefined)
        return {
          面板: 面板 !== null,
          命令页签: 命令文本 !== null,
          命令数,
          有冒烟命令,
          诊断: {
            新增按钮: document.querySelector('[aria-label="新增页签"]') !== null,
            菜单项s: [...document.querySelectorAll('.dock-add-item')].map((b) => b.textContent),
            tabs: [...document.querySelectorAll('.dock-tab')].map((b) => b.textContent),
          },
        }
      })() : null
      const 冒烟cc结果 = ${JSON.stringify(冒烟cc)} ? await (async () => {
        // 先打一轮 /chat 触发 session.start（provider 是死端点，失败无妨）
        await fetch('/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt: 'smoke: 触发 session.start', sessionId: 'smoke-' + String(Date.now()) }),
        }).catch(() => undefined)
        await 睡(800)
        const 命令 = await fetch('/mods/event', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: 'command', id: 'register.ts', key: 'modernize-panel', value: '' }),
        }).then((r) => r.json()).catch(() => null)
        window.dispatchEvent(new CustomEvent('daluo:mods-changed'))
        await 睡(500)
        document.querySelector('[aria-label="新增页签"]')?.click()
        const 面板项 = await 等(() => [...document.querySelectorAll('.dock-add-menu .dock-add-item')].find((b) => (b.textContent ?? '').trim() === '面板'), 10000)
        面板项?.click()
        const 面板文本 = await 等(() => {
          const el = document.querySelector('.dock-body.mod')
          return el && el.textContent && el.textContent.includes('Modernization') ? el.textContent : null
        }, 10000)
        return { 命令, 面板: 面板文本 !== null, 面板文本: 面板文本 === null ? null : 面板文本.slice(0, 160) }
      })() : null
      return {
        cc: 冒烟cc结果,
        mods: 冒烟mods结果,
        origin: location.origin, 挂载节点: 根 ? 根.childElementCount : -1, 标题: document.title, 健康,
        href: location.href, ready: document.readyState, 脚本数: document.scripts.length,
        html: document.documentElement.outerHTML.slice(0, 160),
        桥: typeof window.daluoDesktop?.pickDirectory,
        桥_拖入路径: typeof window.daluoDesktop?.拖入路径,
        桥_pathForFile: typeof window.daluoDesktop?.pathForFile,
      }
    })()`) as {
      origin: string; 挂载节点: number; 标题: string; 健康: number
      href: string; ready: string; 脚本数: number; html: string; 桥: string
      桥_拖入路径: string; 桥_pathForFile: string
    }
    /**
     * **窗口状态要真机验一遍**：`app.exit(0)` 不走 `close` 事件，所以冒烟里显式写一次再回读 ——
     * 否则「窗口状态记下来了」只是源码里的一句话（判据只覆盖纯函数，接线没人验）。
     */
    /**
     * **D-08 的真机证据**：托盘建成了没有、现场能不能从服务端取到。
     * 纯函数判据只能证明「判定对」，证明不了「接线对」——这两条补的就是接线。
     */
    let 现场样本: 现场 | null = null
    let 现场结论 = '取不到'
    try {
      const 结论 = await 取现场()
      if (结论.ok) {
        现场样本 = 结论.现场
        现场结论 = 'ok'
      } else {
        现场结论 = 结论.原因
      }
    } catch (error) {
      现场结论 = error instanceof Error ? error.message : String(error)
    }
    记窗口状态()
    const 状态路径 = 窗口状态文件(应用数据目录)
    const 状态回读 = existsSync(状态路径) ? readFileSync(状态路径, 'utf8') : ''
    const 菜单项数 = Menu.getApplicationMenu()?.items.length ?? 0
    /**
     * **截图**（`D-24` 起点）：UI 改动只看代码是验不出来的，得有前后对比图。
     * `--shot` 时把主窗口截到 `packages/desktop/release/shot.png`，并在冒烟输出里给出路径。
     * 用 `capturePage()`（不是系统截屏）：只截这个窗口，不受桌面其它窗口干扰。
     */
    let 截图 = ''
    /** `--shot-send`：运行中那一张（收尾那张由后面的通用截图覆盖）。 */
    let 截图运行 = ''
    /**
     * **进度行的几何证据**（`D-24`，`--shot-send`）：运行时与收尾时各量一次
     * `getBoundingClientRect()`，用同一份数字回答"位置与高度跳没跳"——不靠肉眼。
     */
    let 进度行: { readonly 运行: Record<string, unknown> | null; readonly 完成: Record<string, unknown> | null } | null = null
    if (process.argv.includes('--shot')) {
      try {
        /**
         * **先等开场动画退场**：开机那 3 秒有一层全屏 boot 遮罩，直接截会得到一张黑图
         * （第一版就是这样 —— 截图里只有「大罗 DALUO」开场字）。这不是抓不到，是抓早了。
         */
        await 主窗口.webContents.executeJavaScript(
          `(async () => {
             const t0 = Date.now()
             while (Date.now() - t0 < 15000) {
               // 实际标记是 data-daluo-boot-anim（启动动画插件自己的属性；这行在模板字符串里，不能用反引号）
               const boot = document.querySelector('[data-daluo-boot-anim],.boot-screen,.boot,#boot-screen')
               if (boot === null) return true
               // 开场动画是「播完自动进 / 点一下提前进」——截图时点掉它（不是改产品行为）
               try {
                 boot.dispatchEvent(new MouseEvent('click', { bubbles: true }))
                 boot.click()
               } catch {}
               await new Promise((r) => setTimeout(r, 200))
             }
             return false
           })()`,
        ).catch(() => undefined)
        /**
         * **截图前可切页签**（`--shot-tab=变更`）：右栏默认停在「开始」，
         * 截不到变更阅读器。只影响截图，不改产品行为。
         */
        const 页签参数 = process.argv.find((a) => a.startsWith('--shot-tab='))
        const 页签名 = 页签参数?.slice('--shot-tab='.length)
        if (页签名 !== undefined && 页签名 !== '') {
          await 主窗口.webContents.executeJavaScript(
            `(() => {
               const 目标 = ${JSON.stringify(页签名)}
               const 全部 = Array.from(document.querySelectorAll('button,[role="tab"],.tab'))
               const 命中 = 全部.find((el) => (el.textContent ?? '').trim().startsWith(目标))
               if (命中 instanceof HTMLElement) { 命中.click(); return true }
               return false
             })()`,
          ).catch(() => undefined)
          await new Promise((r) => setTimeout(r, 700))
        }
        /**
         * **截图前真发一句话**（`--shot-send=<文本>`，只为截图/验收而存在，不改产品行为）：
         * 在输入框里逐字写入并点「发送」，等进度行出现后量几何 + 截「运行中」，
         * 再等它变成「已完成」量第二次 + 截「收尾」。两次数字一起回给冒烟断言。
         *
         * 为什么要真发：`思考中` 只在服务端口径 `running=true` 时出现——伪造 DOM 证明不了接线；
         * `scripts/smoke-desktop.ts` 的 `--shot-run` 会配一个本地桩模型，不碰用户真 provider。
         */
        const 发送参数 = process.argv.find((a) => a.startsWith('--shot-send='))
        if (发送参数 !== undefined) {
          const 文本 = decodeURIComponent(发送参数.slice('--shot-send='.length))
          // **切到空态视图**：截图要的是「从空态发第一句」那条路（也顺带验了 `D-27` 的立刻出标签）。
          // 不切的话会打开工作区里上一个会话（它的历史会污染位置对比）。
          if (!主窗口.webContents.getURL().includes('view=empty')) {
            await 主窗口.loadURL('app://daluo/?view=empty').catch(() => undefined)
            await new Promise((r) => setTimeout(r, 800))
          }
          const 几何脚本 = `
            (() => {
              const el = document.querySelector('.progress-line')
              if (el === null) return null
              const r = el.getBoundingClientRect()
              const prev = el.previousElementSibling
              const p = prev === null ? null : prev.getBoundingClientRect()
              const cs = getComputedStyle(el)
              return {
                y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width),
                gap: p === null ? null : Math.round(r.y - p.bottom),
                态: el.getAttribute('data-progress'), 文案: (el.textContent || '').trim(),
                边框: cs.borderTopWidth, 背景: cs.backgroundColor,
              }
            })()
          `
          const 等条件 = async (条件: string, 超时: number): Promise<boolean> => {
            const 起 = Date.now()
            while (Date.now() - 起 < 超时) {
              const ok = await 主窗口.webContents.executeJavaScript(`!!(${条件})`).catch(() => false)
              if (ok === true) return true
              await new Promise((r) => setTimeout(r, 150))
            }
            return false
          }
          const 发送状态 = await 主窗口.webContents.executeJavaScript(`
            (async () => {
              const ta = document.querySelector('textarea[data-dsh-part]')
              if (!(ta instanceof HTMLTextAreaElement)) return 'NO-TEXTAREA'
              const 描述 = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
              if (描述 === undefined || 描述.set === undefined) return 'NO-SETTER'
              描述.set.call(ta, ${JSON.stringify(文本)})
              ta.dispatchEvent(new Event('input', { bubbles: true }))
              await new Promise((r) => setTimeout(r, 250))
              // 走 Enter（Composer 的 onKeyDown 直接提交）比点按钮稳：按钮在 React 状态更新前是 disabled
              ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
              return 'SENT'
            })().catch((e) => 'ERR ' + String((e && e.stack) || e))
          `).catch((e) => 'ERR ' + String(e))
          if (发送状态 === 'SENT') {
            const 见到思考 = await 等条件(`document.querySelector('.progress-line[data-progress="running"]') !== null`, 20_000)
            // 等**流式正文真的落进 DOM**（两态文字一致，位置才有可比性）：桩模型的回复文字是固定的，
            // 出现在任意 `.md`/live 尾巴里即可。等到之后再量，量到的才是"同一段内容下的进度行"。
            if (见到思考) {
              await 等条件(`document.body.innerText.includes('这是一段用来核对进度行位置的回复')`, 10_000)
            }
            const 运行 = 见到思考 ? await 主窗口.webContents.executeJavaScript(几何脚本).catch(() => null) : null
            if (见到思考) {
              const 图 = await 主窗口.webContents.capturePage()
              截图运行 = 拼路径(app.getPath('temp'), `daluo-shot-running-${String(Date.now())}.png`)
              writeFileSync(截图运行, 图.toPNG())
            }
            const 见到完成 = await 等条件(`document.querySelector('.progress-line[data-progress="done"]') !== null`, 60_000)
            const 完成 = 见到完成 ? await 主窗口.webContents.executeJavaScript(几何脚本).catch(() => null) : null
            进度行 = { 运行, 完成 }
          } else {
            进度行 = { 运行: { 错误: 发送状态 }, 完成: null }
          }
        }
        if (process.argv.includes('--probe-dom')) {
          const 报告 = await 主窗口.webContents.executeJavaScript(
            `(() => {
               const note = document.querySelector('.commit-proposal .cp-note')
               if (note === null) return 'NO-NOTE'
               const r = note.getBoundingClientRect()
               const cx = Math.round(r.x + r.width / 2)
               const cy = Math.round(r.y + r.height / 2)
               const hit = document.elementFromPoint(cx, cy)
               const 描述 = (el) => el === null ? 'null' : (el.tagName + '.' + (el.className || '(none)'))
               const 链 = []
               let 父 = hit
               while (父 !== null && 链.length < 5) { 链.push(描述(父)); 父 = 父.parentElement }
               return JSON.stringify({ note: { x: cx, y: cy }, hit: 描述(hit), 链 })
             })()`,
          ).catch((e) => `ERR ${String(e)}`)
          writeFileSync(拼路径(app.getPath('temp'), 'daluo-dom.txt'), String(报告))
        }
        const 图 = await 主窗口.webContents.capturePage()
        const 目标 = 拼路径(app.getPath('temp'), `daluo-shot-${String(Date.now())}.png`)
        writeFileSync(目标, 图.toPNG())
        截图 = 目标
      } catch (error) {
        截图 = `失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
    process.stdout.write(`DESKTOP_SMOKE ${JSON.stringify({
      ...结果,
      窗口数: BrowserWindow.getAllWindows().length,
      /**
       * **多窗口的真机证据**（`D-18`）：真开一个附加窗口，读回它的三项事实 ——
       * 它是独立分区（不是 defaultSession）、它有独立的 host、两个窗口的 host 不是同一个对象。
       * 只断言"能开两个窗口"是不够的：同一分区会让两个窗口看同一个项目（`protocol.handle` 后者覆盖前者）。
       */
      多窗口: await (async (): Promise<{ 窗口数: number; 分区: string; 独立host: boolean; 第二窗口根: string | null; 分区被复用: boolean } | null> => {
        try {
          // **开一个不同根的窗口**（`U-34` 审查：只开同根窗口证明不了「每窗口一个项目」）
          const 别处 = mkdtempSync(join(tmpdir(), 'daluo-smoke-win-'))
          await 开附加窗口(别处)
          const 末 = 槽们[槽们.length - 1]
          if (末 === undefined || 末.窗口 === null) return null
          /**
           * **经第二窗口自己的 session 发一次请求**，读回它那份 host 的 `active` 根 ——
           * 这一步才证明「协议路由到了第二个 host」；只比对象身份会被「两窗口都指向 host[0]」蒙过去。
           */
          const 二session = 末.窗口.webContents.session
          const 根 = await (async (): Promise<string | null> => {
            try {
              const 回 = await 二session.fetch('app://daluo/workspaces')
              if (!回.ok) return null
              const 体 = (await 回.json()) as { active?: unknown }
              return typeof 体.active === 'string' ? 体.active : null
            } catch {
              return null
            }
          })()
          /**
           * **分区编号会被复用**（`D-18` 技术债的真机证据）：把第二个窗口关掉、再开一个，
           * 新窗口拿到的编号应当是刚还回去的那个（否则长期只开一两个窗口也会攒出 win-1..win-999）。
           */
          /**
           * **关窗前把事实取完**：`BrowserWindow.close()` 之后 `webContents` 会被销毁，
           * 再去读 `末.窗口.webContents.session` 会抛「Object has been destroyed」
           * （第一版就这么写的 —— 真机冒烟当场炸，只是被外层 catch 吞成了 null）。
           */
          const 原序号 = 末.序号
          const 是独立分区 = 末.窗口.webContents.session !== session.defaultSession
          const 是独立host = 末.host !== 槽们[0]?.host
          const 关前数 = 槽们.length
          末.窗口.close()
          // 等「槽表落回去」（`closed` + `dispose` 是异步的；不等就会撞上旧 handler 未 unhandle）
          const 截止2 = Date.now() + 3000
          while (Date.now() < 截止2 && 槽们.length >= 关前数) {
            await new Promise((r) => setTimeout(r, 25))
          }
          await 开附加窗口(别处)
          const 新末 = 槽们[槽们.length - 1]
          const 分区被复用 = 新末 !== undefined && 新末.序号 === 原序号
          return {
            窗口数: BrowserWindow.getAllWindows().length,
            分区: 是独立分区 ? 'own' : 'default',
            独立host: 是独立host,
            第二窗口根: 根,
            分区被复用,
          }
        } catch {
          return null
        }
      })(),
      托盘: 托盘 !== null,
      托盘标题: 托盘 === null ? '' : 托盘标题(现场样本 ?? 现场空()),
      接口状态: await (async (): Promise<Record<string, number>> => {
        const 出: Record<string, number> = {}
        for (const 路径 of ['/workspaces', '/tasks', '/runs?status=running', '/sessions']) {
          try {
            const r = await host.fetch(内部请求(路径))
            出[路径] = r.status
          } catch {
            出[路径] = -1
          }
        }
        return 出
      })(),
      菜单一级项: 菜单项数,
      窗口状态回读: 状态回读.trim(),
      窗口标题: 主窗口.getTitle(),
      最近项目: 最近列表,
      截图,
      ...(截图运行 === '' ? {} : { 截图运行 }),
      ...(进度行 === null ? {} : { 进度行 }),
      现场结论,
    })}\n`)
    app.exit(0)
  }
}
