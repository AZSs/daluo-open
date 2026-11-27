/**
 * Electron 主进程（`spec/web-desktop-shell.md` 决策 1/4）。
 *
 * 三段职责，按顺序：
 * 1. 注册 `app://` 为 standard/secure/supportFetchAPI/stream 的自定义协议（让 `'self'` 是真 origin）；
 * 2. 起桌面宿主（`createDesktopHost`，不 bind 端口），把所有 `app://daluo/*` 请求重写后交给它；
 * 3. 窗口、单实例、导航锁、退出收尾。
 *
 * 本文件**只**在 Electron 里跑，判据不 import 它（纯决策在 carrier/lifecycle/paths，各有单测）。
 */
import { app, BrowserWindow, protocol, session, shell } from 'electron'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 桌面请求 } from './carrier.ts'
import { 允许导航, 该交给系统浏览器 } from './lifecycle.ts'
import { webUiDir } from './paths.ts'

// 必须在 app ready 之前注册：standard 才让 `app://daluo` 有真 origin（CSP 的 'self' 靠它）。
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
])

// 冒烟开关是**命令行参数**，不是 env 旋钮：它只在 `npm run desktop:smoke` 里出现，
// 不该进入配置面（配置闸会要求每个 DALUO_* 都登记，而这不是给用户的开关）。
const 冒烟 = process.argv.includes('--desktop-smoke')

// 冒烟用独立 userData：否则会与用户正在跑的桌面端抢单实例锁（第二个实例直接退出，冒烟拿不到结果）。
if (冒烟) {
  app.setPath('userData', join(tmpdir(), `daluo-desktop-smoke-${String(process.pid)}`))
}

let 窗口: BrowserWindow | null = null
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

  app.on('window-all-closed', () => { app.quit() })

  app.on('before-quit', (event) => {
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

  const 仓库根 = join(__dirname, '..', '..', '..') // dist → desktop → packages → 仓根
  // **按文件系统判定打包态**，不用 `app.isPackaged`：手工组装 .app 时（二进制仍叫 Electron）
  // `isPackaged` 是 false，会把 Web 产物指到仓里（实测：窗口起来但页面是一张「产物读不到」错误页）。
  // 打包态的 app 代码在 `Contents/Resources/app/`（__dirname），ui-web 与 main.cjs 同级。
  const 打包态 = existsSync(join(__dirname, 'ui-web'))
  const webDir = webUiDir({ 打包态, 应用目录: __dirname, 仓库根 })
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
  const 启动目录 = app.isPackaged ? app.getPath('home') : process.cwd()
  const host = await createDesktopHost({
    cwd: 启动目录,
    env: process.env,
    webDir,
    报: (line) => { process.stderr.write(`${line}\n`) },
  })
  收尾 = host.dispose

  session.defaultSession.protocol.handle('app', async (request) => {
    const 内部 = 桌面请求(request)
    // AC-4：只服务自己；别的 origin 不替人转发（否则等于开了一个任意转发面）。
    if (内部 === null) return new Response('只服务 app://daluo', { status: 403 })
    return host.fetch(内部)
  })

  const 主窗口 = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    backgroundColor: '#101014',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  窗口 = 主窗口
  主窗口.once('ready-to-show', () => { 主窗口.show() })
  主窗口.on('closed', () => { 窗口 = null })

  // AC-5：只允许留在本应用内；外链交给系统浏览器，其它（file: / javascript: 等）直接丢弃。
  主窗口.webContents.on('will-navigate', (event, url) => {
    if (允许导航(url)) return
    event.preventDefault()
    if (该交给系统浏览器(url)) void shell.openExternal(url)
  })
  主窗口.webContents.setWindowOpenHandler(({ url }) => {
    if (该交给系统浏览器(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  await 主窗口.loadURL('app://daluo/')

  // 冒烟（`npm run desktop:smoke`）：在真渲染进程里读 origin / React 挂载 / 服务端健康，
  // 因为「窗口起来了」不等于「页面真的挂上了」。非测试环境不触发。
  if (冒烟) {
    const 结果 = await 主窗口.webContents.executeJavaScript(`(async () => {
      const 起 = Date.now()
      while (Date.now() - 起 < 8000) {
        const 根 = document.querySelector('#root')
        if (根 && 根.childElementCount > 0) break
        await new Promise((r) => setTimeout(r, 100))
      }
      const 根 = document.querySelector('#root')
      let 健康 = -1
      try { 健康 = (await fetch('/health')).status } catch (e) { 健康 = -2 }
      return {
        origin: location.origin, 挂载节点: 根 ? 根.childElementCount : -1, 标题: document.title, 健康,
        href: location.href, ready: document.readyState, 脚本数: document.scripts.length,
        html: document.documentElement.outerHTML.slice(0, 160),
      }
    })()`) as {
      origin: string; 挂载节点: number; 标题: string; 健康: number
      href: string; ready: string; 脚本数: number; html: string
    }
    await host.dispose()
    process.stdout.write(`DESKTOP_SMOKE ${JSON.stringify(结果)}\n`)
    app.exit(0)
  }
}
