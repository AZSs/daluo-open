/**
 * `desktop_verify`（`spec/verify.md` §3）：用 Playwright 的 **Electron 驱动**（`_electron`）启动桌面应用、
 * 驱动窗口、截图留证据。
 *
 * 为什么不另找一套桌面自动化：daluo 的桌面壳就是 Electron，Playwright 自带 `_electron` 协议
 * （启动 main 进程、拿 window、点击/填表/截图），与 `web_verify` 共用同一个按需加载的依赖与同一套
 * 「装不上就给安装命令」的诚实降级。
 *
 * 不选 CUA（`cua_driver__*`）：那是给「任意原生界面」的通用驱动（需要宿主开启 + 原生 SDK），
 * 验证自己的 Electron 应用用 `_electron` 更直接，也不要求用户先开一个子系统。
 *
 * 前置：项目里装了 `electron`（dev dependency），且 `appPath` 指向 main 入口。
 */
import { mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import type { Tool } from '../tool.ts'
import { DESKTOP_VERIFY } from './names.ts'
import type { WebAction } from './web-verify.ts'

export const DESKTOP_VERIFY_INSTALL_HINT =
  '未找到 Playwright：`npm i -D playwright`（Electron 驱动随包提供，无需额外浏览器下载）；'
  + '还需要项目里有 `electron` 依赖，且 appPath 指向应用 main 入口。'

export interface DesktopVerifyResultData {
  readonly appPath: string
  readonly screenshot: string
  readonly consoleErrors: readonly string[]
  readonly title: string
  readonly 动作数: number
}

interface ElectronWindowLike {
  click(selector: string, opts?: { timeout?: number }): Promise<void>
  fill(selector: string, value: string, opts?: { timeout?: number }): Promise<void>
  waitForSelector(selector: string, opts?: { timeout?: number }): Promise<unknown>
  textContent(selector: string): Promise<string | null>
  title(): Promise<string>
  screenshot(opts: { path: string }): Promise<unknown>
  on(event: 'console', cb: (m: { type(): string; text(): string }) => void): void
  on(event: 'pageerror', cb: (e: Error) => void): void
}
interface ElectronAppLike {
  firstWindow(opts?: { timeout?: number }): Promise<ElectronWindowLike>
  close(): Promise<void>
}
export interface ElectronLoaderLike {
  _electron: {
    launch(opts: {
      args: readonly string[]
      cwd?: string
      executablePath?: string
      env?: Record<string, string>
    }): Promise<ElectronAppLike>
  }
}

async function 加载Playwright(): Promise<ElectronLoaderLike | undefined> {
  for (const 名 of ['playwright', 'playwright-core'] as const) {
    try {
      const m = (await import(名)) as unknown as ElectronLoaderLike
      if (typeof m._electron?.launch === 'function') return m
    } catch {
      // 试下一个
    }
  }
  return undefined
}

/** 复用 `web_verify` 的动作集合（同一套 click/fill/wait/text 语义）。 */
export function 解析桌面动作(输入: unknown): WebAction[] | { error: string } {
  if (输入 === undefined) return []
  if (!Array.isArray(输入)) return { error: 'desktop_verify: actions 必须是数组' }
  const 出: WebAction[] = []
  for (const [i, 项] of 输入.entries()) {
    if (typeof 项 !== 'object' || 项 === null) return { error: `desktop_verify: actions[${String(i)}] 必须是对象` }
    const a = 项 as Record<string, unknown>
    const kind = a.kind
    if (kind !== 'click' && kind !== 'fill' && kind !== 'wait' && kind !== 'text') {
      return { error: `desktop_verify: actions[${String(i)}].kind 必须是 click/fill/wait/text` }
    }
    if (typeof a.selector !== 'string' || a.selector === '') {
      return { error: `desktop_verify: actions[${String(i)}].selector 必须是非空字符串` }
    }
    if (kind === 'fill') {
      if (typeof a.value !== 'string') return { error: `desktop_verify: actions[${String(i)}].value 必须是字符串` }
      出.push({ kind, selector: a.selector, value: a.value })
    } else {
      出.push({ kind, selector: a.selector })
    }
  }
  return 出
}

export interface DesktopVerifyToolOptions {
  /** 覆盖 Playwright 加载（测试用：不依赖本机是否装了它）。 */
  readonly load?: () => Promise<ElectronLoaderLike | undefined>
}

export function createDesktopVerifyTool(opts: DesktopVerifyToolOptions = {}): Tool {
  return {
    name: DESKTOP_VERIFY,
    readOnly: false, // 会起桌面应用、可能改变应用状态
    // **必须声明 external**：两者都会启动本机进程/读任意 file:// 并写截图。不声明的话 policy 走到末尾
    // 「非路径工具放行」——read-only/workspace 档会不经确认就放行任意 executablePath/args。
    external: true,
    // `cwd` 进 schema 并在 dispatch 里注入执行基点（否则永远落到服务进程 cwd，服务端场景会截错目录）
    cwdScoped: true,
    description:
      '用 Playwright 的 Electron 驱动启动桌面应用（appPath=main 入口）：等首窗 → click/fill/wait/text → 截图，'
      + '收集控制台错误。Playwright 按需加载，没装给安装命令。验证桌面端改动时用它。',
    parameters: {
      type: 'object',
      properties: {
        appPath: { type: 'string', description: '应用 main 入口（如 packages/desktop/dist/main.js）' },
        args: { type: 'array', items: { type: 'string' }, description: '传给应用的命令行参数' },
        actions: {
          type: 'array',
          description: '按顺序执行：click / fill / wait / text',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['click', 'fill', 'wait', 'text'] },
              selector: { type: 'string' },
              value: { type: 'string' },
            },
            required: ['kind', 'selector'],
          },
        },
        executablePath: { type: 'string', description: 'Electron 可执行文件路径（缺省由 Playwright 自己解析 `electron` 包）' },
        screenshot: { type: 'string', description: '截图落盘路径（缺省 .daluo/verify/desktop-<ts>.png）' },
        cwd: { type: 'string', description: '执行基点（缺省进程 cwd；服务端由 dispatch 注入当前工作区）' },
        timeoutMs: { type: 'number', description: '单步/首窗超时（缺省 20000）' },
      },
      required: ['appPath'],
    },
    async run(input) {
      const appPath = typeof input.appPath === 'string' ? input.appPath : ''
      if (appPath === '') return { kind: 'error', message: 'desktop_verify: 缺 appPath（应用 main 入口）' }
      const 动作 = 解析桌面动作(input.actions)
      if (!Array.isArray(动作)) return { kind: 'error', message: 动作.error }
      const pw = await (opts.load ?? 加载Playwright)()
      if (pw === undefined) return { kind: 'error', message: DESKTOP_VERIFY_INSTALL_HINT }

      const timeout = typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : 20_000
      const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd()
      const 截图 = typeof input.screenshot === 'string' && input.screenshot !== ''
        ? input.screenshot
        : join('.daluo', 'verify', `desktop-${Date.now().toString()}.png`)
      const 绝对 = isAbsolute(截图) ? 截图 : join(cwd, 截图)
      const 参数 = Array.isArray(input.args) ? (input.args as unknown[]).filter((a): a is string => typeof a === 'string') : []

      const executablePath = typeof input.executablePath === 'string' && input.executablePath !== '' ? input.executablePath : undefined
      /**
       * **必须剥掉 `ELECTRON_RUN_AS_NODE`**：从 Electron 应用（如 daluo 桌面端）里起的子进程会继承它，
       * 于是 Electron 可执行文件把自己当 node 跑——Playwright 传的 `--remote-debugging-port` 会被
       * 当成未知选项（报错是 `bad option`，完全看不出根因）。这是实跑踩到的。
       */
      const 干净env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) {
        if (v === undefined || k === 'ELECTRON_RUN_AS_NODE') continue
        干净env[k] = v
      }
      const app = await pw._electron.launch({
        args: [appPath, ...参数],
        cwd,
        env: 干净env,
        ...(executablePath === undefined ? {} : { executablePath }),
      })
      const consoleErrors: string[] = []
      try {
        const win = await app.firstWindow({ timeout })
        win.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
        win.on('pageerror', (e) => consoleErrors.push(e.message))
        for (const a of 动作) {
          if (a.kind === 'click') await win.click(a.selector, { timeout })
          else if (a.kind === 'fill') await win.fill(a.selector, a.value, { timeout })
          else if (a.kind === 'wait') await win.waitForSelector(a.selector, { timeout })
          else {
            const t = await win.textContent(a.selector)
            consoleErrors.push(`[text] ${a.selector} = ${t ?? '(null)'}`)
          }
        }
        const title = await win.title()
        await mkdir(dirname(绝对), { recursive: true }).catch(() => undefined)
        await win.screenshot({ path: 绝对 })
        const data: DesktopVerifyResultData = { appPath, screenshot: 截图, consoleErrors, title, 动作数: 动作.length }
        return {
          kind: 'success',
          output: `已驱动桌面应用 ${appPath}\n窗口标题：${title}\n动作：${String(动作.length)} 步\n截图：${截图}\n控制台错误：${consoleErrors.length === 0 ? '无' : String(consoleErrors.length)}`,
          data,
        }
      } catch (error) {
        return { kind: 'error', message: `desktop_verify: ${error instanceof Error ? error.message : String(error)}` }
      } finally {
        await app.close().catch(() => undefined)
      }
    },
  }
}
