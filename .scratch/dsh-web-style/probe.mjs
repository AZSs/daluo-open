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

// 首次启动会弹「开始使用」（登录引导）：截空态对照图前先关掉，否则整页盖着一层 mask（灰）。
// 关法是找对话框右上角的关闭按钮（aria-label 各家写法不同，按「在 dialog 内、文本/标签含关/Close」找）。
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
  return 'found-no-close:' + dialogs.map((d) => d.tagName + ':' + (d.textContent ?? '').slice(0, 40)).join('|')
})()`)
await new Promise((resolve) => setTimeout(resolve, 800))
const stillOpen = await evaluate(`(() => [...document.querySelectorAll('[role="dialog"], dialog')].filter((d) => d.offsetParent !== null).length)()`)
console.log(`首启对话框：${String(dialog)}；关闭后仍开：${String(stillOpen)}`)
// 留一份 DOM 供继续对齐时查选择器
writeFileSync(join(OUT, 'dsh-dom.html'), String(await evaluate('document.documentElement.outerHTML')))

const meta = await evaluate(`(() => {
  const html = document.documentElement
  const body = document.body
  const cs = getComputedStyle(body)
  const names = []
  for (let i = 0; i < cs.length; i += 1) { const n = cs[i]; if (n.startsWith('--')) names.push(n) }
  const vars = {}
  for (const n of names) vars[n] = cs.getPropertyValue(n).trim()
  return JSON.stringify({
    url: location.href,
    title: document.title,
    htmlAttrs: Object.fromEntries([...html.attributes].map((a) => [a.name, a.value])),
    bodyAttrs: Object.fromEntries([...body.attributes].map((a) => [a.name, a.value])),
    viewport: { w: innerWidth, h: innerHeight },
    varNames: names.length,
    vars,
  })
})()`)
const light = JSON.parse(String(meta))

// 暗色档：dsh 的暗色是 body[data-ds-dark-theme]
await evaluate(`(() => { document.body.setAttribute('data-ds-dark-theme', ''); return true })()`)
await new Promise((resolve) => setTimeout(resolve, 800))
const darkVars = JSON.parse(
  String(
    await evaluate(`(() => {
      const cs = getComputedStyle(document.body)
      const out = {}
      for (const n of ${JSON.stringify(Object.keys(light.vars))}) out[n] = cs.getPropertyValue(n).trim()
      return JSON.stringify(out)
    })()`),
  ),
)

const shot = async (file) => {
  const got = await send('Page.captureScreenshot', { format: 'png' }, sessionId)
  writeFileSync(file, Buffer.from(got.data, 'base64'))
}
await shot(join(OUT, 'dsh-dark.png'))
await evaluate(`(() => { document.body.removeAttribute('data-ds-dark-theme'); return true })()`)
await new Promise((resolve) => setTimeout(resolve, 800))
await shot(join(OUT, 'dsh-light.png'))

writeFileSync(join(OUT, 'dsh-computed.json'), JSON.stringify({ meta: light, dark: darkVars }, null, 2) + '\n')
console.log(`html 属性：${JSON.stringify(light.htmlAttrs)}`)
console.log(`token 数：${light.varNames}`)
console.log(`已写 ${OUT}/dsh-computed.json、dsh-{light,dark}.png`)

try {
  await send('Browser.close')
} catch {
  // 已关就算
}
chrome.kill()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(0)
