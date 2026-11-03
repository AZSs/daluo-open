#!/usr/bin/env node
/**
 * daluo Web GUI 的**元素度量**取证（真 server + 真 Chrome，1600×1000），产出与
 * `/tmp/dsh-spec.json`（dsh 端同口径）可逐字段对比的 JSON。
 *
 * 为什么单独一份而不是并进 `scripts/web-acceptance.mjs`：验收脚本判「过没过」，
 * 这份是**对齐用的原始数据**（296 个元素 × 30 个计算属性），要能随时重跑到同一张表。
 *
 * 用法：node .scratch/dsh-web-style/spec.mjs [--out /tmp/daluo-style] [--theme dark]
 * 前置：npm run build -w @daluo/web
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const outIdx = process.argv.indexOf('--out')
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : '/tmp/daluo-style'
const themeIdx = process.argv.indexOf('--theme')
const THEME = themeIdx >= 0 ? process.argv[themeIdx + 1] : 'light'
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

const profile = mkdtempSync(join(tmpdir(), 'daluo-spec-'))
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
await evaluate(`(() => { document.documentElement.dataset.theme = ${JSON.stringify(THEME)}; return true })()`)
await new Promise((resolve) => setTimeout(resolve, 500))
// --traj：打开轨迹页签（会话头 viewTabs 里的「轨迹」）
if (process.argv.includes('--traj')) {
  let tab = await evaluate(`(() => { const t = [...document.querySelectorAll('.viewTabs [role=tab], .viewTabs button')].find(x => (x.textContent || '').includes('轨迹')); if (!t) return 'none'; t.click(); return 'clicked' })()`)
  if (tab === 'none') {
    await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 3500))
    tab = await evaluate(`(() => { const t = [...document.querySelectorAll('.viewTabs [role=tab], .viewTabs button')].find(x => (x.textContent || '').includes('轨迹')); if (!t) return 'none'; t.click(); return 'clicked' })()`)
  }
  console.log('traj:', tab)
  await new Promise((resolve) => setTimeout(resolve, 2000))
}

// --menu：打开会话头的「更多会话操作」菜单（对照 dsh 菜单材料/菜单行）
if (process.argv.includes('--menu')) {
  let opened = await evaluate(`(() => { const b = document.querySelector('#more'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  if (opened === 'none') {
    await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 3500))
    opened = await evaluate(`(() => { const b = document.querySelector('#more'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  }
  console.log('menu:', opened)
  await new Promise((resolve) => setTimeout(resolve, 900))
}

// --modelmenu：打开模型菜单
if (process.argv.includes('--modelmenu')) {
  let opened = await evaluate(`(() => { const b = document.querySelector('.modelseat'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  if (opened === 'none') {
    await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 3500))
    opened = await evaluate(`(() => { const b = document.querySelector('.modelseat'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  }
  console.log('modelmenu:', opened)
  await new Promise((resolve) => setTimeout(resolve, 900))
}

// --dock：打开右侧栏（对照 dsh 的 720 宽 dock / 38 高 tab strip / 28 图标钮）
if (process.argv.includes('--dock')) {
  // 空态没有会话头（也就没有 #files）：先开一条会话再开右栏
  let opened = await evaluate(`(() => { const b = document.querySelector('#files'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  if (opened === 'none') {
    await evaluate(`(() => { const b = document.querySelector('aside button.sess'); if (b !== null) b.click(); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 3500))
    opened = await evaluate(`(() => { const b = document.querySelector('#files'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  }
  console.log('dock:', opened)
  await new Promise((resolve) => setTimeout(resolve, 1200))
}

// --settings：打开设置面板（对照 dsh 的 800×800 / r28 / 188 导航）
if (process.argv.includes('--settings')) {
  const opened = await evaluate(`(() => { const b = document.querySelector('#settings'); if (b === null) return 'none'; b.click(); return 'clicked' })()`)
  console.log('settings:', opened)
  await new Promise((resolve) => setTimeout(resolve, 1200))
}

// --session：先点开侧栏第一条真会话（消息流/工具卡/思考块的度量只在会话页有）。
// `--pick <标题片段>`：点开标题命中的那条（对齐 dsh 的 `DSH_SESSION=<标题>`），用于量含
// 表格/标题的富 markdown 会话。
const pickIdx = process.argv.indexOf('--pick')
const pickText = pickIdx >= 0 ? process.argv[pickIdx + 1] : null
if (process.argv.includes('--session')) {
  const pick = JSON.stringify(pickText)
  const opened = await evaluate(`(() => {
    const wanted = ${pick}
    const rows = [...document.querySelectorAll('aside button.sess')]
    const hit = wanted === null ? rows[0] : rows.find((b) => (b.textContent ?? '').includes(wanted))
    if (hit === undefined) return 'none'
    hit.click()
    return 'clicked'
  })()`)
  console.log('session:', opened)
  await new Promise((resolve) => setTimeout(resolve, 4000))
  // 展开每个工具行与思考块：ioCard/thinkBody 只在展开态有尺寸，不展开就没度量
  const expanded = await evaluate(`(() => {
    let n = 0
    for (const b of document.querySelectorAll('.tool-head')) { if (b.getAttribute('aria-expanded') === 'false') { b.click(); n++ } }
    for (const b of document.querySelectorAll('.think-head')) { const st = b.closest('.think'); if (st !== null && !st.dataset.expanded) { b.click(); n++ } }
    return n
  })()`)
  console.log('expanded rows:', expanded)
  await new Promise((resolve) => setTimeout(resolve, 1500))
}

// --eval / --shot：一次性表达式取证 + 截图（第十三批起：与 `dsh-chat.mjs` 的 dsh 真机同一口径）
const evalIdx = process.argv.indexOf('--eval')
if (evalIdx >= 0) {
  const value = await evaluate(process.argv[evalIdx + 1])
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
}
const shotIdx = process.argv.indexOf('--shot')
if (shotIdx >= 0) {
  const got = await send('Page.captureScreenshot', { format: 'png' }, sessionId)
  writeFileSync(process.argv[shotIdx + 1], Buffer.from(got.data, 'base64'))
  console.log('shot:', process.argv[shotIdx + 1])
}

const spec = JSON.parse(String(await evaluate(`(() => {
  const PROPS = ['display','position','flexDirection','alignItems','justifyContent','gap','padding','margin',
    'width','height','minWidth','maxWidth','background','backgroundColor','backgroundImage','color',
    'fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','borderRadius','boxShadow','border',
    'opacity','transform']
  const els = []
  let depth = 0
  const walk = (el, d) => {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    const row = { d, tag: el.tagName.toLowerCase(), id: el.id ?? '', cls: String(el.className ?? '').trim().split(/\\s+/).slice(0, 3).join(' '),
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      text: (el.childElementCount === 0 ? (el.textContent ?? '') : '').replace(/\\s+/g, ' ').trim().slice(0, 60) }
    for (const prop of PROPS) row[prop] = cs[prop]
    els.push(row)
    for (const child of el.children) if (depth < 2000) { depth += 1; walk(child, d + 1); depth -= 1 }
  }
  walk(document.body, 0)
  const vars = {}
  const bodyStyle = getComputedStyle(document.body)
  for (let i = 0; i < bodyStyle.length; i += 1) { const n = bodyStyle[i]; if (n.startsWith('--')) vars[n] = bodyStyle.getPropertyValue(n).trim() }
  return JSON.stringify({ viewport: { w: innerWidth, h: innerHeight }, theme: ${JSON.stringify(THEME)}, vars, els })
})()`)))

// 变体字段与 dsh-spec.json 对齐（dsh 那份的键就叫这些名字）
const wanted = ['d', 'tag', 'id', 'cls', 'x', 'y', 'w', 'h', 'text', 'display', 'position', 'flexDirection',
  'alignItems', 'justifyContent', 'gap', 'padding', 'margin', 'width', 'height', 'minWidth', 'maxWidth',
  'background', 'backgroundColor', 'backgroundImage', 'color', 'fontFamily', 'fontSize', 'fontWeight',
  'lineHeight', 'letterSpacing', 'borderRadius', 'boxShadow', 'border', 'opacity', 'transform']
spec.els = spec.els.map((row) => Object.fromEntries(wanted.map((key) => [key, row[key] ?? ''])))
writeFileSync(join(OUT, `daluo-spec-${THEME}.json`), JSON.stringify(spec, null, 1) + '\n')
console.log(`元素 ${String(spec.els.length)} 个，写 ${OUT}/daluo-spec-${THEME}.json`)

try {
  await send('Browser.close')
} catch {
  // 已关就算
}
chrome.kill()
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
server.close()
process.exit(0)
