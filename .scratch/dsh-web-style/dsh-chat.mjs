#!/usr/bin/env node
/**
 * dsh 真机会话取证：打开 dsh web → 关掉「预览版说明」→ 点开指定会话 →（可选）跑表达式 + 截图。
 *
 * 为什么要它：dsh 的空态能探，但**消息流/工具卡/动作行只存在于真会话里**。本脚本用 dsh 自己的
 * 会话（`~/.dsh/sessions/<workspace>/*.jsonl.zstd`）渲染真实 UI，作为视觉 1:1 的最终判据。
 *
 * 用法：
 *   DSH_WEB_URL='http://127.0.0.1:5100/?token=…' DSH_SESSION='dsh插件适配daluo' \
 *     DSH_APP_ASAR=/tmp/asar-out node .scratch/dsh-web-style/dsh-chat.mjs \
 *     [--out /tmp/dsh-real] [--shot /tmp/dsh-real/chat.png] [--scroll bottom|top] [--eval 'js expr']
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const URL_ = process.env.DSH_WEB_URL
if (URL_ === undefined || URL_ === '') {
  console.error("设 DSH_WEB_URL（带 token 的 dsh web 地址）")
  process.exit(2)
}
const SESSION = process.env.DSH_SESSION ?? ''
const CHROME =
  process.env.CHROME ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].find(
    (candidate) => candidate.includes('/') || candidate === 'google-chrome' || candidate === 'chromium',
  )
const argOf = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const OUT = argOf('--out', '/tmp/dsh-real')
if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true })
const shotPath = argOf('--shot', join(OUT, 'chat.png'))
const scroll = argOf('--scroll', 'top')
const expr = argOf('--eval', 'null')

const profile = mkdtempSync(join(tmpdir(), 'dsh-chat-'))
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
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
  if (result.exceptionDetails !== undefined) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result?.value
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await send('Page.navigate', { url: URL_ }, sessionId)
await wait(6500)

// 1) 关掉「预览版说明」之类的前置浮层（按钮文案含 继续/知道了/关闭）
await evaluate(`(() => {
  const labels = ['继续', '知道了', '关闭', 'close']
  const buttons = [...document.querySelectorAll('button, [role="button"]')].filter((b) => b.offsetParent !== null)
  const hit = buttons.find((b) => {
    const text = (b.getAttribute('aria-label') ?? '') + ' ' + (b.getAttribute('title') ?? '') + ' ' + b.textContent
    return labels.some((label) => text.trim() === label || text.trim().startsWith(label))
  })
  if (hit === undefined) return 'no-overlay'
  hit.click()
  return 'dismissed:' + hit.textContent.trim().slice(0, 10)
})()`)
await wait(900)

// 2) 点开指定会话：优先 `[data-session-id]`，退回到侧栏里文本包含 DSH_SESSION 的可点行
const opened = await evaluate(`(() => {
  const target = ${JSON.stringify(SESSION)}
  if (target === '') return 'no-session-arg'
  const all = [...document.querySelectorAll('a, button, [role="button"], li, div, span')]
    .filter((e) => e.offsetParent !== null && (e.textContent ?? '').includes(target))
  // 取「文本最短」的那个可点元素：文本越长越可能是祖先容器（点它会点到侧栏本身）
  all.sort((a, b) => (a.textContent ?? '').length - (b.textContent ?? '').length)
  const exact = all.find((e) => (e.textContent ?? '').trim() === target)
  const hit = exact ?? all[0]
  if (hit === undefined) return 'not-found'
  hit.click()
  return 'clicked:' + hit.tagName + ':' + (hit.textContent ?? '').trim().slice(0, 30)
})()`)
console.log('open:', opened)
await wait(3500)

// 3) 滚到指定位置（会话默认停在底部）
await evaluate(`(() => {
  const scrollers = [...document.querySelectorAll('*')].filter((e) => {
    const style = getComputedStyle(e)
    return (style.overflowY === 'auto' || style.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 40
  })
  const target = ${JSON.stringify(scroll)}
  for (const s of scrollers) s.scrollTop = target === 'bottom' ? s.scrollHeight : 0
  return scrollers.length
})()`)
await wait(1200)

if (expr !== 'null') {
  const value = await evaluate(expr)
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}
const got = await send('Page.captureScreenshot', { format: 'png' }, sessionId)
writeFileSync(shotPath, Buffer.from(got.data, 'base64'))
console.log('shot:', shotPath)
try { await send('Browser.close') } catch {}
chrome.kill()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(0)
