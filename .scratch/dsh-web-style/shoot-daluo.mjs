#!/usr/bin/env node
/**
 * daluo Web GUI 截图取证（真 server + 真 Chrome，1600×1000，亮/暗两张）。
 *
 * 与 `scripts/web-acceptance.mjs` 的分工：那份是**断言**（退出码 = 过没过），本脚本只出**对照图**
 * （token 层逐批对账时，人工看一眼「亮/暗两档有没有串味」）。前置：`npm run build -w @daluo/web`。
 *
 * 用法：node .scratch/dsh-web-style/shoot-daluo.mjs [--out /tmp/daluo-style]
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const outIdx = process.argv.indexOf('--out')
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : '/tmp/daluo-style'
if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true })

const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].find(
  (candidate) => !candidate.includes('/') || existsSync(candidate),
)
if (CHROME === undefined) {
  console.error('找不到 Chrome')
  process.exit(2)
}

const { createDaluoServer } = await import(pathToFileURL(join(REPO, 'packages/server/src/server.ts')).href)
const server = createDaluoServer({ cwd: REPO, guardian: false, webDir: join(REPO, 'packages/web/dist') })
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${String(server.address().port)}`
const auth = await fetch(`${base}/auth`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: server.launchToken }),
})
const [cookieName, cookieValue] = (auth.headers.get('set-cookie') ?? '').split(';')[0].split('=')

const profile = mkdtempSync(join(tmpdir(), 'daluo-shots-'))
const chrome = spawn(
  CHROME,
  [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-sandbox',
    '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', 'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
)
const wsUrl = await new Promise((resolve, reject) => {
  let buffer = ''
  const timer = setTimeout(() => reject(new Error('等不到 DevTools 行')), 20_000)
  chrome.stderr.setEncoding('utf8')
  chrome.stderr.on('data', (chunk) => {
    buffer += chunk
    const hit = /DevTools listening on (ws:\/\/\S+)/.exec(buffer)
    if (hit !== null) {
      clearTimeout(timer)
      resolve(hit[1])
    }
  })
})
const ws = new WebSocket(wsUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})
let nextId = 1
const pending = new Map()
const eventHandlers = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data))
  if (msg.id !== undefined) {
    const waiter = pending.get(msg.id)
    if (waiter !== undefined) {
      pending.delete(msg.id)
      if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
      else waiter.resolve(msg.result)
    }
  } else if (msg.method !== undefined) {
    for (const handler of eventHandlers.get(msg.method) ?? []) handler(msg.params)
  }
})
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }))
  })
const once = (method, timeoutMs = 15_000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等不到 ${method}`)), timeoutMs)
    const handlers = eventHandlers.get(method) ?? []
    const handler = (params) => {
      clearTimeout(timer)
      eventHandlers.set(method, (eventHandlers.get(method) ?? []).filter((h) => h !== handler))
      resolve(params)
    }
    eventHandlers.set(method, [...handlers, handler])
  })
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result?.value

const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
await send('Page.enable', {}, sessionId)
await send('Runtime.enable', {}, sessionId)
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId)
await send('Network.enable', {}, sessionId)
await send('Network.setCookie', { name: cookieName, value: cookieValue, url: base, path: '/' }, sessionId)
const loaded = once('Page.loadEventFired')
await send('Page.navigate', { url: `${base}/` }, sessionId)
await loaded
await new Promise((resolve) => setTimeout(resolve, 3500))
if (process.argv.includes('--traj')) {
  await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 3500))
  await evaluate(`(() => { const t = [...document.querySelectorAll('.viewTabs [role=tab], .viewTabs button')].find(x => (x.textContent || '').includes('轨迹')); if (t !== null) t.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 2000))
}
if (process.argv.includes('--menu')) {
  await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 3500))
  await evaluate(`(() => { const b = document.querySelector('#more'); if (b !== null) b.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 900))
}
if (process.argv.includes('--dock')) {
  // 右栏只在会话页有入口：先开会话再点 #files
  await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 3500))
  await evaluate(`(() => { const b = document.querySelector('#files'); if (b !== null) b.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 1500))
}
if (process.argv.includes('--settings')) {
  await evaluate(`(() => { const b = document.querySelector('#settings'); if (b !== null) b.click(); return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 1200))
}
if (process.argv.includes('--session')) {
  // `--pick <标题片段>`：点开标题命中的那条会话（与 spec.mjs 的 --pick 同义），默认第一条。
  const pickIdx = process.argv.indexOf('--pick')
  const pick = JSON.stringify(pickIdx >= 0 ? process.argv[pickIdx + 1] : null)
  await evaluate(`(() => {
    const wanted = ${pick}
    const rows = [...document.querySelectorAll('aside button.sess')]
    const hit = wanted === null ? rows[0] : rows.find((b) => (b.textContent ?? '').includes(wanted))
    if (hit === undefined) return false
    hit.click()
    return true
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 4000))
}
// 展开工具行：截图要能看到 ioCard（圆角/底/边框/代码字体）本身
if (process.argv.includes('--session')) {
  await evaluate(`(() => {
    for (const b of document.querySelectorAll('.dsh-tool-root [data-disclosure-row]')) {
      if (b.getAttribute('aria-expanded') === 'false') b.click()
    }
    return true
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 800))
}

const shot = async (file) => {
  const got = await send('Page.captureScreenshot', { format: 'png' }, sessionId)
  writeFileSync(file, Buffer.from(got.data, 'base64'))
  console.log(`已写 ${file}`)
}
await evaluate(`(() => { document.documentElement.dataset.theme = 'light'; return true })()`)
await new Promise((resolve) => setTimeout(resolve, 500))
await shot(join(OUT, process.argv.includes('--session') ? 'daluo-light-session.png' : process.argv.includes('--settings') ? 'daluo-light-settings.png' : process.argv.includes('--dock') ? 'daluo-light-dock.png' : process.argv.includes('--menu') ? 'daluo-light-menu.png' : process.argv.includes('--traj') ? 'daluo-light-traj.png' : 'daluo-light.png'))
await evaluate(`(() => { document.documentElement.dataset.theme = 'dark'; return true })()`)
await new Promise((resolve) => setTimeout(resolve, 500))
await shot(join(OUT, process.argv.includes('--session') ? 'daluo-dark-session.png' : process.argv.includes('--settings') ? 'daluo-dark-settings.png' : process.argv.includes('--dock') ? 'daluo-dark-dock.png' : process.argv.includes('--menu') ? 'daluo-dark-menu.png' : process.argv.includes('--traj') ? 'daluo-dark-traj.png' : 'daluo-dark.png'))

try {
  await send('Browser.close')
} catch {
  // 已关就算
}
chrome.kill()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
server.close()
process.exit(0)
