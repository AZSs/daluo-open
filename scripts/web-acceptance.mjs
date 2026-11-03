/**
 * 真浏览器验收（手动跑，**不进 `npm run check`**）：真 server（真会话日志 + 假 LLM）+ 真 Chrome（CDP）。
 *
 * 为什么要有它：`spec/web-frontend.md` Testing Decisions 2 要求「`vite build` → 真 server → 真浏览器打开」。
 * 本会话没有交互式浏览器，但机器上有 Google Chrome ⇒ 用 `--remote-debugging-port=0` 起 headless，
 * 经 CDP 拿**真 DOM**（`Runtime.evaluate`）与截图（`Page.captureScreenshot`），并能读页面的
 * `Runtime.exceptionThrown` / `console` —— 这样「React 挂没挂、数据画没画、有没有运行时异常」
 * 三件事都有机验证据，而不是只看 HTTP 字节。
 *
 * 为什么不用 `--dump-dom`：它在「先 /auth 种 cookie、再开 /」的两步流程里会挂住（实测 ETIMEDOUT），
 * 而 CDP 的 `Network.setCookie` 一步到位、还能点元素做交互判据。
 *
 * 前置：`npm run build -w @daluo/web`（要读真产物 `packages/web/dist/index.html`）。
 * 用法：
 *   npm run verify:web                 # 等价 `node scripts/web-acceptance.mjs`
 *   node scripts/web-acceptance.mjs [--url=/] [--screenshot=/tmp/x.png]
 * 环境变量：`CHROME` 指定浏览器可执行文件（缺省找 macOS Google Chrome / PATH 上的
 * google-chrome / chromium）；`DALUO_REPO` 一般不用设（按本文件位置推仓根）。
 * 退出码 0 = 断言全过；1 = 有失败（打印失败项 + 页面异常）；2 = 没构建过 web 产物。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = process.env.DALUO_REPO ?? dirname(dirname(fileURLToPath(import.meta.url)))
const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'google-chrome',
  'chromium',
].filter((value) => value !== undefined && value !== '')
const CHROME = CHROME_CANDIDATES.find((candidate) => candidate.includes('/') ? existsSync(candidate) : true)
if (CHROME === undefined) {
  console.error('找不到 Chrome：设 CHROME=<可执行文件路径> 再跑（真浏览器验收需要 CDP）。')
  process.exit(2)
}
const args = process.argv.slice(2)
const urlPath = args.find((a) => a.startsWith('--url='))?.slice(6) ?? '/'
const screenshotPath = args.find((a) => a.startsWith('--screenshot='))?.slice(13) ?? ''

const WEB_DIST = join(REPO, 'packages/web/dist')
if (!existsSync(join(WEB_DIST, 'index.html'))) {
  console.error('缺少 web 产物：先跑 `npm run build -w @daluo/web`（验收必须对真产物，不对源码）。')
  process.exit(2)
}

const { createDaluoServer } = await import(pathToFileURL(join(REPO, 'packages/server/src/server.ts')).href)
const { LlmClient } = await import(pathToFileURL(join(REPO, 'packages/core/src/llm/client.ts')).href)

/** 假 LLM：验收不跑真模型（只验证渲染与交互链路）。 */
function fakeLlm() {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
}

const failures = []
const pageErrors = []
function check(name, ok, detail) {
  if (ok) console.log(`✓ ${name}`)
  else {
    failures.push({ name, detail })
    console.log(`✗ ${name}${detail === undefined ? '' : `\n${detail}`}`)
  }
}

// ── 1. 真 server ─────────────────────────────────────────────────────────────
const server = createDaluoServer({
  llm: fakeLlm(),
  cwd: REPO,
  guardian: false,
  webDir: WEB_DIST,
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const base = `http://127.0.0.1:${port}`

const auth = await fetch(`${base}/auth`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: server.launchToken }),
})
const setCookie = auth.headers.get('set-cookie') ?? ''
const [cookieName, cookieValue] = setCookie.split(';')[0].split('=')
if (cookieName === undefined || cookieValue === undefined) {
  console.error('拿不到会话 cookie（/auth 响应没有 set-cookie）')
  process.exit(1)
}

// ── 2. 真 Chrome + CDP ──────────────────────────────────────────────────────
const profile = mkdtempSync(join(tmpdir(), 'daluo-accept-'))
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
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer)
    if (match !== null) {
      clearTimeout(timer)
      resolve(match[1])
    }
  })
  chrome.on('exit', (code) => reject(new Error(`Chrome 提前退出（${String(code)}）`)))
})

const ws = new WebSocket(wsUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = () => reject(new Error('CDP WebSocket 连不上'))
})

let nextId = 0
const pending = new Map()
const eventHandlers = new Map()
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id !== undefined) {
    const waiter = pending.get(message.id)
    if (waiter === undefined) return
    pending.delete(message.id)
    if (message.error !== undefined) waiter.reject(new Error(message.error.message))
    else waiter.resolve(message.result)
    return
  }
  const handlers = eventHandlers.get(message.method) ?? []
  for (const handler of handlers) handler(message.params)
}

function send(method, params = {}, sessionId) {
  nextId += 1
  const id = nextId
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }))
  })
}

function once(method, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等不到 CDP 事件 ${method}`)), timeoutMs)
    const handlers = eventHandlers.get(method) ?? []
    const handler = (params) => {
      clearTimeout(timer)
      eventHandlers.set(method, (eventHandlers.get(method) ?? []).filter((h) => h !== handler))
      resolve(params)
    }
    eventHandlers.set(method, [...handlers, handler])
  })
}

async function evaluate(sessionId, expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)
  return result.result?.value
}

let chromeSession
try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  chromeSession = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Page.enable', {}, chromeSession)
  await send('Runtime.enable', {}, chromeSession)
  eventHandlers.set('Runtime.exceptionThrown', [
    (params) =>
      pageErrors.push(
        'exception: ' + (params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? '?'),
      ),
  ])
  // CSP 拦截不走 console.error，而是 Log 域（source:'security'）；只收 error 级
  await send('Log.enable', {}, chromeSession)
  eventHandlers.set('Log.entryAdded', [
    (params) => {
      const entry = params.entry ?? {}
      if (entry.level === 'error') pageErrors.push(`log(${String(entry.source)}): ${String(entry.text)}`)
    },
  ])
  eventHandlers.set('Runtime.consoleAPICalled', [
    (params) => {
      if (params.type === 'error') pageErrors.push('console.error: ' + params.args.map((a) => a.value ?? a.description ?? '').join(' '))
    },
  ])
  await send('Network.enable', {}, chromeSession)
  await send('Network.setCookie', { name: cookieName, value: cookieValue, url: base, path: '/' }, chromeSession)

  const loaded = once('Page.loadEventFired')
  await send('Page.navigate', { url: `${base}${urlPath}` }, chromeSession)
  await loaded
  // 等异步数据落地（会话列表 / 事件流 / 偏好），再读 DOM
  await new Promise((resolve) => setTimeout(resolve, 3500))

  const dom = await evaluate(chromeSession, 'document.documentElement.outerHTML')
  writeFileSync('/tmp/daluo-accept-dom.html', dom)
  console.log(`DOM 已存 /tmp/daluo-accept-dom.html（${dom.length} 字节）`)

  // ── 3. 断言（P0 主链路的「画出来了」判据）────────────────────────────────
  check('外壳挂了 React 根', dom.includes('id="root"'))
  // 页面就绪接缝（`spec/plugin-page.md`：插件覆盖层靠它交棒；旧页在 page.js 末尾同语义派发）
  const 就绪 = JSON.parse(String(await evaluate(chromeSession, `(() => JSON.stringify({
    flag: window.__DALUO_PAGE_READY__ === true,
    modules: Array.from(document.scripts).filter((s) => s.type === 'module').length,
  }))()`)))
  check('页面派发了就绪接缝（window.__DALUO_PAGE_READY__）', 就绪.flag === true, JSON.stringify(就绪))
  check('composer 在（textarea#prompt）', dom.includes('id="prompt"'))
  check('侧栏在（aside）', /<aside[\s>]/.test(dom))
  check('会话区在（#conv）', dom.includes('id="conv"'))
  check('侧栏列出了真会话（.sessrow）', /class="[^"]*\bsessrow\b/.test(dom))
  check('主题数据集已落到 <html data-theme>', /data-theme="(light|dark)"/.test(dom))
  check(
    '界面缩放变量已发布（--ui-scale）',
    (await evaluate(chromeSession, 'getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim()')) !== '',
  )

  // 首屏视口约束：真会话可能有几十上百条，侧栏内容**不能**把中列撑出视口。
  // 这条是 2026-11-03 真跑抓到的缺陷的回归判据：body > #root > main 少了高度链时，
  // `main{flex:1}` 失效 ⇒ 中列高度 = 侧栏内容高（实测 86 条会话时 3141px），
  // 空态 hero/composer 被 `justify-content:center` 顶到 y≈1430（视口外）⇒ 用户看到的是一整片空白。
  const 视口 = JSON.parse(String(await evaluate(chromeSession, `(() => {
    const rect = (sel) => { const e = document.querySelector(sel); if (e === null) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height } }
    return JSON.stringify({
      innerHeight: window.innerHeight,
      conv: rect('#conv'),
      hero: rect('.hero'),
      prompt: rect('#prompt'),
    })
  })()`)))
  check(
    '首屏中列高度 = 视口高（不随侧栏会话条数长高）',
    Math.abs(视口.conv.height - 视口.innerHeight) <= 1,
    `#conv=${String(视口.conv.height)}px innerHeight=${String(视口.innerHeight)}px`,
  )
  check(
    '首屏 hero 与 composer 都在视口内（空态不是一片空白）',
    视口.hero !== null && 视口.prompt !== null && 视口.hero.top >= 0 && 视口.prompt.bottom <= 视口.innerHeight + 1,
    JSON.stringify(视口),
  )

  // 打开一个真会话：点侧栏第一条 → 等事件流渲染 → 断言消息/工具卡出现
  const clicked = await evaluate(
    chromeSession,
    `(() => { const b = document.querySelector('.sessrow'); if (b === null) return null; b.click(); return b.textContent; })()`,
  )
  check('能点到一条会话', typeof clicked === 'string' && clicked.length > 0, String(clicked))
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const after = await evaluate(chromeSession, 'document.documentElement.outerHTML')
  writeFileSync('/tmp/daluo-accept-session-dom.html', after)
  check('会话头出现（.sesshead）', after.includes('class="sesshead"'))
  check('对话流画出了消息/卡片（.msg）', after.includes('class="msg'))
  check('会话头有导出链接（/sessions/export）', after.includes('/sessions/export?session='))

  // 会话头 ⋯ → 动作菜单（重命名/分支/归档/删除）必须真的弹出来
  const menu = await evaluate(chromeSession, `(async () => {
    const b = document.querySelector('#more'); if (b === null) return null; b.click();
    await new Promise((r) => setTimeout(r, 250));
    const m = document.querySelector('.sessmenu'); return m === null ? null : m.textContent
  })()`)
  check('会话头动作菜单可打开（4 项）', typeof menu === 'string' && ['重命名', '分支', '归档', '删除'].every((t) => menu.includes(t)), String(menu))
  await evaluate(chromeSession, `(() => { document.body.click() })()`)

  // 侧栏搜索：输入一个不存在的词 → 列表空且不报错
  const filtered = await evaluate(chromeSession, `(async () => {
    const i = document.querySelector('#filter'); if (i === null) return 'no-filter'
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(i, '__no_such_session__')
    i.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 250))
    return 'ok'
  })()`)
  check('侧栏搜索框可用（#filter）', filtered === 'ok', String(filtered))

  if (screenshotPath !== '') {
    const shoot = async (file) => {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, chromeSession)
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
      console.log(`截图已存 ${file}`)
    }
    await shoot(screenshotPath)
    // 右栏 + 全部面板展开后的形态（P0 视觉对照用）
    await evaluate(chromeSession, `(async () => {
      const b = document.querySelector('#files'); if (b !== null) b.click();
      await new Promise((r) => setTimeout(r, 700))
    })()`)
    await shoot(screenshotPath.replace(/\.png$/, '-dock.png'))
    await evaluate(chromeSession, `(async () => {
      const s = document.querySelector('#settings'); if (s !== null) s.click();
      await new Promise((r) => setTimeout(r, 600))
    })()`)
    await shoot(screenshotPath.replace(/\.png$/, '-settings.png'))
  }

  // 轨迹页签：会话头出现「对话/轨迹」，切到轨迹 → #stream.traj-mode + .trajpane，切回来 → 对话流还在
  const traj = await evaluate(chromeSession, `(async () => {
    const tab = document.querySelector('#tab-traj')
    if (tab === null) return 'no-tab'
    tab.click()
    await new Promise((r) => setTimeout(r, 700))
    const stream = document.querySelector('#stream')
    const pane = document.querySelector('.trajpane')
    const ok = stream !== null && stream.classList.contains('traj-mode') && pane !== null
    const chat = document.querySelector('#tab-chat')
    if (chat !== null) chat.click()
    await new Promise((r) => setTimeout(r, 500))
    return (ok ? 'ok' : 'bad') + '|' + (document.querySelector('#stream')?.className ?? '') + '|' + (pane?.textContent ?? '').slice(0, 60)
  })()`)
  check('轨迹页签可切换（.trajpane + #stream.traj-mode）', typeof traj === 'string' && traj.startsWith('ok'), String(traj).slice(0, 160))

  // 权限档芯片 / 侧栏任务段：P1-C 的两处接线（有档位才画芯片，空任务则不画 #tasks）
  const p1Chrome = await evaluate(chromeSession, `(() => {
    const values = {
      accesschip: document.querySelector('#accesschip') !== null,
      taskarea: document.querySelector('#taskarea') !== null || document.querySelector('.taskArea') !== null,
      committer: document.querySelector('#composer') !== null,
    }
    return JSON.stringify(values)
  })()`)
  const chromeFlags = JSON.parse(String(p1Chrome))
  check('权限档芯片在工具条（#accesschip）', chromeFlags.accesschip === true, String(p1Chrome))
  check('侧栏任务段在（#taskarea）', chromeFlags.taskarea === true, String(p1Chrome))

  // 右栏 dock：点会话头 #files → #rightdock 出现 + 标签条；再点 #dock-collapse 收起
  const dock = await evaluate(chromeSession, `(async () => {
    const b = document.querySelector('#files'); if (b === null) return 'no-files-button'
    const read = () => { const a = document.querySelector('#rightdock'); return a === null ? 'no-rightdock' : (a.hidden ? 'hidden' : 'open') }
    // 已经开着就先不点（点击是**切换**，由当前状态决定；断言的是「最终能打开」）
    if (read() !== 'open') b.click()
    const until = Date.now() + 3000
    while (Date.now() < until && read() !== 'open') await new Promise((r) => setTimeout(r, 100))
    const aside = document.querySelector('#rightdock')
    return read() + '|' + (aside === null ? '' : aside.textContent.slice(0, 80))
  })()`)
  check('右栏可打开（#rightdock 显示）', typeof dock === 'string' && dock.startsWith('open'), String(dock).slice(0, 200))
  // dock ＋菜单：四条入口（文件/终端/变更/开始），终端在（终端面板不在验收里真开 shell）
  const dockMenu = await evaluate(chromeSession, `(async () => {
    const add = document.querySelector('#dock-add'); if (add === null) return 'no-add'
    add.click()
    await new Promise((r) => setTimeout(r, 300))
    const menu = document.querySelector('.dockmenu')
    const text = menu === null ? '' : menu.textContent
    const hit = ['文件', '终端', '变更', '开始'].every((t) => text.includes(t))
    return (hit ? 'ok' : 'bad') + '|' + text.slice(0, 80)
  })()`)
  check('dock ＋菜单含终端入口（旧页四入口）', typeof dockMenu === 'string' && dockMenu.startsWith('ok'), String(dockMenu).slice(0, 160))
  await evaluate(chromeSession, `(async () => {
    const b = document.querySelector('#dock-collapse'); if (b !== null) b.click();
    await new Promise((r) => setTimeout(r, 300))
  })()`)

  // 设置浮层：点侧栏「设置」→ 浮层出现 + 四个页签（通用/模型/提供方/插件）
  const settingsDom = await evaluate(chromeSession, `(async () => {
    const b = document.querySelector('#settings'); if (b === null) return null; b.click();
    await new Promise((r) => setTimeout(r, 400));
    const panel = document.querySelector('#settings-panel');
    return panel === null ? null : panel.outerHTML.length + '|' + panel.textContent
  })()`)
  check('设置浮层可打开（#settings-panel）', typeof settingsDom === 'string', String(settingsDom).slice(0, 200))
  check('四个页签都在（通用/模型/提供方/插件）', typeof settingsDom === 'string' && ['通用', '模型', '提供方', '插件'].every((t) => settingsDom.includes(t)), String(settingsDom).slice(0, 300))
  await evaluate(chromeSession, `(() => { const m = document.querySelector('.setmask'); if (m !== null) m.click() })()`)
  await new Promise((resolve) => setTimeout(resolve, 300))

  // 页面没有任何运行时异常（React 报错 / CSP 拒绝 / 资源 404 都会在这）
  check('页面无运行时异常 / console.error', pageErrors.length === 0, pageErrors.join('\n'))
} finally {
  try {
    await send('Browser.close')
  } catch {
    // 已经关了就算了
  }
  chrome.kill()
  await new Promise((resolve) => {
    if (chrome.exitCode !== null) return resolve()
    const timer = setTimeout(resolve, 3000)
    chrome.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Chrome 还在收尾（profile 锁）就留着 temp 目录，不因此判失败
  }
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} 项`)
  process.exit(1)
}
console.log('\n全部通过')
// 显式退出：CDP websocket / Chrome 子进程 / 服务端 keeps-alive 里任何一个没收干净时，
// Node 会挂在事件循环上不退出（验收脚本是手动命令，不需要优雅 teardown）。
process.exit(0)
