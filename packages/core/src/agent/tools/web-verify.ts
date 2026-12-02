/**
 * `web_verify`（`spec/verify.md` §3）：用**按需加载**的 Playwright 驱动一次网页改动并留证据。
 *
 * 为什么按需加载：Playwright 连同浏览器是几百 MB；把它钉成 daluo 的硬依赖，等于让所有用户为
 * 「偶尔验证一次网页」付安装成本。所以：能 `import('playwright')` 就用（用户自己在项目里装了），
 * 装不上就回**可行动的错误**（给出安装命令），而不是假装验证过。
 *
 * 为什么不用 Playwright MCP / `npx playwright` CLI：
 * - MCP 要在用户侧配一个 server 进程/端口，且工具名随版本变（模型得先知道它叫什么）；
 * - CLI 只能截图/打开，做不了「点一下再截图」这种验证最常用的动作序列。
 * 原生 API 是唯一能「goto → 动作序列 → 截图 → 收控制台错误」一次做完的形态。
 *
 * 输出结构化：`data.screenshot`（落盘路径）、`data.consoleErrors`、`data.title`——呈现层与模型都
 * 不靠解析散文字。路径缺省落 `.daluo/verify/`。
 */
import { mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import type { Tool } from '../tool.ts'
import { WEB_VERIFY } from './names.ts'

export type WebAction =
  | { readonly kind: 'click'; readonly selector: string }
  | { readonly kind: 'fill'; readonly selector: string; readonly value: string }
  | { readonly kind: 'wait'; readonly selector: string }
  | { readonly kind: 'text'; readonly selector: string }

export interface WebVerifyResultData {
  readonly url: string
  readonly title: string
  readonly screenshot: string
  readonly consoleErrors: readonly string[]
  readonly 动作数: number
}

/** 安装提示（模型照抄就能跑；不猜包管理器）。 */
export const WEB_VERIFY_INSTALL_HINT =
  '未找到 Playwright：在项目里 `npm i -D playwright && npx playwright install chromium` 后重试；'
  + '或者直接用 `bash` 工具跑你自己的驱动脚本。'

/** 动作序列的人读描述（摘要与报错都用它）。 */
export function 动作摘要(actions: readonly WebAction[]): string {
  if (actions.length === 0) return '无动作（只打开并截图）'
  return actions
    .map((a) => (a.kind === 'fill' ? `fill(${a.selector} ← ${a.value})` : `${a.kind}(${a.selector})`))
    .join(' → ')
}

function 解析动作(输入: unknown): WebAction[] | { error: string } {
  if (输入 === undefined) return []
  if (!Array.isArray(输入)) return { error: 'web_verify: actions 必须是数组' }
  const 出: WebAction[] = []
  for (const [i, 项] of 输入.entries()) {
    if (typeof 项 !== 'object' || 项 === null) return { error: `web_verify: actions[${String(i)}] 必须是对象` }
    const a = 项 as Record<string, unknown>
    const kind = a.kind
    if (kind !== 'click' && kind !== 'fill' && kind !== 'wait' && kind !== 'text') {
      return { error: `web_verify: actions[${String(i)}].kind 必须是 click/fill/wait/text` }
    }
    if (typeof a.selector !== 'string' || a.selector === '') {
      return { error: `web_verify: actions[${String(i)}].selector 必须是非空字符串` }
    }
    if (kind === 'fill') {
      if (typeof a.value !== 'string') return { error: `web_verify: actions[${String(i)}].value 必须是字符串` }
      出.push({ kind, selector: a.selector, value: a.value })
    } else {
      出.push({ kind, selector: a.selector })
    }
  }
  return 出
}

export interface PlaywrightLike {
  chromium: { launch(opts?: { headless?: boolean }): Promise<{ newPage(): Promise<PageLike>; close(): Promise<void> }> }
}
interface PageLike {
  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown>
  click(selector: string, opts?: { timeout?: number }): Promise<void>
  fill(selector: string, value: string, opts?: { timeout?: number }): Promise<void>
  waitForSelector(selector: string, opts?: { timeout?: number }): Promise<unknown>
  textContent(selector: string): Promise<string | null>
  title(): Promise<string>
  screenshot(opts: { path: string; fullPage?: boolean }): Promise<unknown>
  on(event: 'console', cb: (m: { type(): string; text(): string }) => void): void
  on(event: 'pageerror', cb: (e: Error) => void): void
  close(): Promise<void>
}

/** 动态加载（TS 不要求依赖存在；装不上就返回 undefined）。 */
async function 加载Playwright(): Promise<PlaywrightLike | undefined> {
  for (const 名 of ['playwright', 'playwright-core'] as const) {
    try {
      const m = (await import(名)) as unknown as PlaywrightLike
      if (typeof m.chromium?.launch === 'function') return m
    } catch {
      // 试下一个
    }
  }
  return undefined
}

export interface WebVerifyToolOptions {
  /** 覆盖 Playwright 加载（测试用：本机装了浏览器时也能钉住「缺失路径」）。 */
  readonly load?: () => Promise<PlaywrightLike | undefined>
}

export function createWebVerifyTool(opts: WebVerifyToolOptions = {}): Tool {
  return {
    name: WEB_VERIFY,
    readOnly: false, // 会起浏览器、可能改变被测页面状态（点击/填表）
    // **必须声明 external**：两者都会启动本机进程/读任意 file:// 并写截图。不声明的话 policy 走到末尾
    // 「非路径工具放行」——read-only/workspace 档会不经确认就放行任意 executablePath/args。
    external: true,
    // `cwd` 进 schema 并在 dispatch 里注入执行基点（否则永远落到服务进程 cwd，服务端场景会截错目录）
    cwdScoped: true,
    description:
      '用 Playwright 驱动一次网页并留证据：打开 url → 按顺序 click/fill/wait/text → 截图 → 收集控制台错误。'
      + 'Playwright 按需加载：没装会返回安装命令，不会假装验证过。验证网页改动时优先用它。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要打开的地址（http(s):// 或 file://）' },
        actions: {
          type: 'array',
          description: '按顺序执行的动作：click / fill / wait / text',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['click', 'fill', 'wait', 'text'] },
              selector: { type: 'string', description: 'CSS 选择器' },
              value: { type: 'string', description: 'fill 时填的值' },
            },
            required: ['kind', 'selector'],
          },
        },
        screenshot: { type: 'string', description: '截图落盘路径（缺省 .daluo/verify/<时间戳>.png）' },
        timeoutMs: { type: 'number', description: '单步超时（缺省 15000）' },
      },
      required: ['url'],
    },
    async run(input) {
      const url = typeof input.url === 'string' ? input.url : ''
      if (url === '') return { kind: 'error', message: 'web_verify: 缺 url' }
      const 动作 = 解析动作(input.actions)
      if (!Array.isArray(动作)) return { kind: 'error', message: 动作.error }
      const pw = await (opts.load ?? 加载Playwright)()
      if (pw === undefined) return { kind: 'error', message: WEB_VERIFY_INSTALL_HINT }

      const timeout = typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : 15_000
      const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd()
      const 截图 = typeof input.screenshot === 'string' && input.screenshot !== ''
        ? input.screenshot
        : join('.daluo', 'verify', `${Date.now().toString()}.png`)

      const browser = await pw.chromium.launch({ headless: true })
      const consoleErrors: string[] = []
      try {
        const page = await browser.newPage()
        page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
        page.on('pageerror', (e) => consoleErrors.push(e.message))
        await page.goto(url, { waitUntil: 'load', timeout })
        for (const a of 动作) {
          if (a.kind === 'click') await page.click(a.selector, { timeout })
          else if (a.kind === 'fill') await page.fill(a.selector, a.value, { timeout })
          else if (a.kind === 'wait') await page.waitForSelector(a.selector, { timeout })
          else {
            // `text`：把选中元素的正文读回来（验证文案/计数最常用），不改变页面
            const t = await page.textContent(a.selector)
            consoleErrors.push(`[text] ${a.selector} = ${t ?? '(null)'}`)
          }
        }
        const title = await page.title()
        // 相对路径按 `cwd` 落盘，绝对路径原样用（`join` 会把 `/a` 拼成 `cwd/a`，那是错的）
        const 绝对 = isAbsolute(截图) ? 截图 : join(cwd, 截图)
        await mkdir(dirname(绝对), { recursive: true }).catch(() => undefined)
        await page.screenshot({ path: 绝对, fullPage: true })
        const data: WebVerifyResultData = { url, title, screenshot: 截图, consoleErrors, 动作数: 动作.length }
        return {
          kind: 'success',
          output: `已驱动 ${url}\n标题：${title}\n动作：${动作摘要(动作)}\n截图：${截图}\n控制台错误：${consoleErrors.length === 0 ? '无' : String(consoleErrors.length)}`,
          data,
        }
      } catch (error) {
        return { kind: 'error', message: `web_verify: ${error instanceof Error ? error.message : String(error)}` }
      } finally {
        await browser.close().catch(() => undefined)
      }
    },
  }
}
