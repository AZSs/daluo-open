#!/usr/bin/env node
/**
 * dsh Web GUI 取证探针（只用 CDP，不引第三方依赖）。
 *
 * 用途（2026-11-03 起的 1:1 样式对齐工作）：
 *   · 读 `<html>` 的 data-* 属性（data-platform 决定 dsh 里的平台条件 token 走哪支）；
 *   · 把 body 上解析出来的 `--dsw-*` token 全量导出（亮/暗两档）→ 可提交的 computed 快照；
 *   · 量一组锚点元素的计算样式（外壳/侧栏/中列/输入区），对账用；
 *   · 截图（亮/暗各一张），人工对照用。
 *
 * 用法：
 *   DSH_WEB_URL='http://127.0.0.1:5099/?token=…' node .scratch/dsh-web-style/probe.mjs [--out /tmp/dsh-style]
 *   CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' 可覆盖浏览器。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const URL_ = process.env.DSH_WEB_URL
if (URL_ === '') {
  console.error('设 DSH_WEB_URL（带 token 的 dsh web 地址）')
  process.exit(2)
}
const CHROME =
  process.env.CHROME ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].find(
    (candidate) => candidate.includes('/') || candidate === 'google-chrome' || candidate === 'chromium',
  )
const outIdx = process.argv.indexOf('--out')
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : '/tmp/dsh-style'
if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true })

const profile = mkdtempSync(join(tmpdir(), 'dsh-probe-'))
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1600,1000',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
)

const wsUrl = await new Promise((resolve, reject) => {
  let buffer = ''
  const timer = setTimeout(() => reject(new Error('等不到 Chrome 的 DevTools 行')), 20_000)
  chrome.stderr.setEncoding('utf8')
  chrome.stderr.on('data', (chunk) => {
    buffer += chunk
    const hit = /DevTools listening on (ws:\/\/\S+)/.exec(buffer)
    if (hit !== null) {
      clearTimeout(timer)
      resolve(hit[1])
    }
  })
  chrome.once('exit', (code) => reject(new Error(`Chrome 提前退出（${code}）`)))
})

const ws = new WebSocket(wsUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

let nextId = 1
const pending = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data))
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) reject(new Error(JSON.stringify(msg.error)))
    else resolve(msg.result)
  }
})
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }))
  })

const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
await send('Page.enable', {}, sessionId)
await send('Runtime.enable', {}, sessionId)
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId)

const evaluate = async (expression) => {
  const result = await send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  )
  if (result.exceptionDetails !== undefined) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result?.value
}

await send('Page.navigate', { url: URL_ }, sessionId)
// 等外壳上屏（dsh 是 React SPA：等 body 有可见子节点 + 1.5s 让主题注入完成）
await new Promise((resolve) => setTimeout(resolve, 6000))


// 首启引导（若已关过则为 none）：找 dialog 内「关闭/Close」按钮点掉
const dialog = await evaluate(`(() => {
  const dialogs = [...document.querySelectorAll('[role="dialog"], dialog')].filter((d) => d.offsetParent !== null)
  if (dialogs.length === 0) return 'none'
  for (const d of dialogs) {
    const close = [...d.querySelectorAll('button')].find((b) => {
      const label = (b.getAttribute('aria-label') ?? '') + ' ' + (b.getAttribute('title') ?? '') + ' ' + b.textContent
      return /关闭|close|dismiss/i.test(label)
    })
    if (close !== undefined) { close.click(); return 'clicked' }
  }
  return 'found-no-close'
})()`)
console.log('dialog:', String(dialog))
await new Promise((resolve) => setTimeout(resolve, 600))

// 打开设置：账号菜单 → 「设置⌥⌘,」（dsh 的入口不在侧栏行里）
const opened = await evaluate(`(() => {
  const more = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '账号菜单')
  if (more === undefined) return 'no-account-button'
  more.click()
  return 'account-menu-opened'
})()`)
console.log('open:', String(opened))
await new Promise((resolve) => setTimeout(resolve, 800))
const menuTexts = await evaluate(`(() => [...document.querySelectorAll('[role="menuitem"], [role="menu"] button, [role="menu"] a')].map((b) => (b.textContent ?? '').trim()))()`)
console.log('menu items:', JSON.stringify(menuTexts))
const settingsClick = await evaluate(`(() => {
  const hit = [...document.querySelectorAll('[role="menuitem"], [role="menu"] button, [role="menu"] a')].find((b) => /^设置/.test((b.textContent ?? '').trim()))
  if (hit === undefined) return 'no-settings-item'
  hit.click()
  return 'settings-clicked'
})()`)
console.log('settings:', String(settingsClick))
await new Promise((resolve) => setTimeout(resolve, 1500))

// 量设置浮层：面板容器 / 标题 / 导航 / 行
const PANEL = `(() => {
  const pick = (el, props) => { if (el === null) return null; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); const out = { rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }; for (const p of props) out[p] = cs[p]; return out }
  const box = ['position','display','flexDirection','gap','padding','margin','borderRadius','backgroundColor','border','color','fontSize','fontWeight','lineHeight','overflow','maxWidth','minWidth','height','width','boxShadow','zIndex','backdropFilter']
  const anyDialog = document.querySelector('[role="dialog"], dialog')
  const root = anyDialog ?? document.body
  const el = (sel) => root.querySelector(sel)
  const out = {}
  out.dialog = pick(anyDialog, box)
  out.root = pick(root, box)
  out.title = pick(el('h1, h2, [role="heading"]'), box)
  const navs = [...root.querySelectorAll('nav, [role="tablist"], [role="navigation"]')].slice(0, 2).map((n) => pick(n, box))
  out.navs = navs
  // 可见行：直接子元素里高度 >= 28 的，取前 12 个
  const rows = [...root.querySelectorAll('button, [role="button"], label, [class*="row"], [class*="Row"]')].filter((n) => n.offsetParent !== null).slice(0, 14)
  out.rows = rows.map((n) => ({ text: (n.textContent ?? '').trim().slice(0, 18), ...pick(n, box) }))
  return JSON.stringify(out)
})()`
const metrics = JSON.parse(String(await evaluate(PANEL)))
writeFileSync(join(OUT, 'dsh-settings.json'), JSON.stringify(metrics, null, 2) + '\n')
const shot = async (file) => { const got = await send('Page.captureScreenshot', { format: 'png' }, sessionId); writeFileSync(file, Buffer.from(got.data, 'base64')) }
await shot(join(OUT, 'dsh-settings-light.png'))
await evaluate(`(() => { document.body.setAttribute('data-ds-dark-theme', ''); return true })()`)
await new Promise((resolve) => setTimeout(resolve, 600))
await shot(join(OUT, 'dsh-settings-dark.png'))
await evaluate(`(() => { document.body.removeAttribute('data-ds-dark-theme'); return true })()`)
writeFileSync(join(OUT, 'dsh-settings-dom.html'), String(await evaluate('document.documentElement.outerHTML')))
console.log('已写 dsh-settings.json / dsh-settings-{light,dark}.png / dsh-settings-dom.html')

try { await send('Browser.close') } catch {}
chrome.kill()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(0)
