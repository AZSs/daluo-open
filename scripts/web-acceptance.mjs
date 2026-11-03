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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

/**
 * 假 LLM：验收不跑真模型（只验证渲染与交互链路）。
 *
 * 脚本化分支：prompt 里带 `__ASK_ACCEPT__` 时，第一次请求回一个 `ask_user_question` 工具调用
 * （验收「提问条真的看得见、点得动」）；工具结果回来后回一句正文，让回合正常收尾。
 * 其余请求一律回「好」（既有判据不动）。
 */
/**
 * 假 LLM 的默认回复：带齐 markdown 排印组的判据样本（标题 / 段落 / 粗体 / 列表 / 行内码 / 表格），
 * 让验收闸能在真浏览器里量到 `dsh-ui/styles/markdown.css` 的计算值（对齐 dsh 真机）。
 */
const RICH_MARKDOWN = [
  '开场白。',
  '',
  '## 验收小节',
  '',
  '第一段，含行内 `code` 与 **粗体**。',
  '',
  '- 条目一',
  '- 条目二',
  '',
  '| 列 A | 列 B |',
  '| --- | --- |',
  '| 1 | 2 |',
].join('\n')

function fakeLlm() {
  let 已提问 = false
  let 已工具 = false
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, async (_input, init) => {
    let 触发提问 = false
    let 触发工具 = false
    try {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
      const messages = Array.isArray(body.messages) ? body.messages : []
      // **只认带工具的主循环请求**：旁路调用（记忆提取等）也带同一段会话文本，
      // 对着它回 tool_calls 会把旁路弄坏（而旁路没有工具通道）。
      const 带工具 = Array.isArray(body.tools) && body.tools.length > 0
      const 有工具结果 = messages.some((m) => m?.role === 'tool')
      const 用户文本 = messages
        .filter((m) => m?.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n')
      触发提问 = 带工具 && 用户文本.includes('__ASK_ACCEPT__') && !有工具结果 && !已提问
      // 工具卡验收分支：回一个真工具调用（read_file 现有工具），工具结果回来后再回正文。
      触发工具 =
        带工具 &&
        用户文本.includes('__TOOL_ACCEPT__') &&
        !有工具结果 &&
        messages.every((m) => m?.role !== 'tool') &&
        !已工具
    } catch {
      // 请求体解析不了：按普通回复走（不为验收脚本失败编造分支）
    }
    if (触发提问) 已提问 = true
    if (触发工具) 已工具 = true
    const message = 触发工具
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call-tool-accept',
              type: 'function',
              function: { name: 'read_file', arguments: JSON.stringify({ path: 'package.json' }) },
            },
          ],
        }
      : 触发提问
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call-ask-accept',
              type: 'function',
              function: {
                name: 'ask_user_question',
                arguments: JSON.stringify({
                  question: '验收：请选一个',
                  options: [{ label: '选项甲' }, { label: '选项乙', description: '第二项' }],
                }),
              },
            },
          ],
        }
      : { role: 'assistant', content: 已提问 ? '已收到选择' : RICH_MARKDOWN }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 触发提问 || 触发工具 ? 'tool_calls' : 'stop', message }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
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
/** 验收里新建的那条会话文件（应答后删掉；只删自己建的）。 */
let askSessionFile = ''
try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  chromeSession = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Page.enable', {}, chromeSession)
  await send('Runtime.enable', {}, chromeSession)
  // **固定视口 1600×1000**（与 dsh 取证探针同一档）：headless 默认窗口只有 800×600 → 高 469px，
  // 空态 hero + composer 正好卡在边界上（判据会飘）；token/元素对账也要求两边同一档尺寸。
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false }, chromeSession)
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
  eventHandlers.set('Network.responseReceived', [
    (params) => {
      const response = params.response ?? {}
      if (typeof response.status === 'number' && response.status >= 400) {
        pageErrors.push(`http ${String(response.status)} ${String(response.url)}`)
      }
    },
  ])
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

  // ── token 层逐条对账（dsh 0.2.1-rc.5）：真浏览器里算出来的 190 条三层 token + 其余家族，
  //    dsh 端与 daluo 端**同值**。快照不是抄 CSS 文本，而是在跑起来的 dsh Web GUI 上用
  //    getComputedStyle 读的（`packages/server/test/fixtures/dsh-web-0.2.1-rc.5.computed.json`），
  //    所以这条能抓住「源码看着一样、级联/继承/选择器一变就不一样」的漂移。
  const TOKEN_FIXTURE = JSON.parse(
    readFileSync(join(REPO, 'packages/server/test/fixtures/dsh-web-0.2.1-rc.5.computed.json'), 'utf8'),
  )
  const tokenNames = Object.keys(TOKEN_FIXTURE.light)
  const readTokens = (names) => `(() => {
    // 从 **body** 读（与 dsh 快照同一层）：dsh 的字体链覆盖声明在 body 上，html 上读会丢那一档
    const cs = getComputedStyle(document.body)
    const out = {}
    for (const name of ${JSON.stringify(names)}) out['--daluo-' + name.slice('--dsw-'.length)] = cs.getPropertyValue('--daluo-' + name.slice('--dsw-'.length)).trim()
    return JSON.stringify(out)
  })()`
  const 对账 = (want, got) =>
    tokenNames
      .map((name) => {
        const local = `--daluo-${name.slice('--dsw-'.length)}`
        const value = got[local]
        return value === want[name] ? null : `${local}: dsh=${String(want[name])} daluo=${String(value ?? '(缺)')}`
      })
      .filter((line) => line !== null)
  await evaluate(chromeSession, `(() => { document.documentElement.dataset.theme = 'light'; return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 250))
  const 亮档diff = 对账(TOKEN_FIXTURE.light, JSON.parse(String(await evaluate(chromeSession, readTokens(tokenNames)))))
  check(
    `token 层亮档：${String(tokenNames.length)} 条 --dsw-* 与 dsh 真浏览器同值`,
    亮档diff.length === 0,
    亮档diff.slice(0, 6).join('\n'),
  )
  await evaluate(chromeSession, `(() => { document.documentElement.dataset.theme = 'dark'; return true })()`)
  await new Promise((resolve) => setTimeout(resolve, 250))
  const 暗档diff = 对账(TOKEN_FIXTURE.dark, JSON.parse(String(await evaluate(chromeSession, readTokens(tokenNames)))))
  check(
    `token 层暗档：${String(tokenNames.length)} 条 --dsw-* 与 dsh 真浏览器同值`,
    暗档diff.length === 0,
    暗档diff.slice(0, 6).join('\n'),
  )
  await evaluate(chromeSession, `(() => { document.documentElement.dataset.theme = 'light'; return true })()`)
  // 等 100ms 以上的**过渡**落定：发送钮上有 `transition:background-color 100ms`，紧接着量会读到
  // 暗档旧值（#7aaaff）与亮档新值之间的中间态——这不是配色错，是量得太早。
  await new Promise((resolve) => setTimeout(resolve, 250))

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

  // 外壳/空态度量对账（dsh 0.2.1-rc.5 真浏览器计算值，fixture: dsh-web-0.2.1-rc.5.shell.json）：
  // 宽度/高度/圆角/字号/字重/底色逐条比，验的是「1:1」里最容易被 CSS 一层层改漂的那部分。
  const shellSpec = JSON.parse(readFileSync(join(REPO, 'packages/server/test/fixtures/dsh-web-0.2.1-rc.5.shell.json'), 'utf8'))
  const shellFit = await evaluate(chromeSession, `(async () => {
    const spec = ${JSON.stringify(JSON.stringify(shellSpec.elements))}
    const want = JSON.parse(spec)
    const sel = {
      sidebar: 'main > aside:not(.rightdock)', logoRow: '.logoRow', newSession: '#new-session',
      sessionRow: 'aside button.sess', projectRow: '#wsgroup', settings: '#settings',
      centerCol: '#conv', composerCard: '#composer', heroTitle: '.hero h2',
      composerInput: '#prompt', composerRow: '#composer .crow', attachButton: '#attach',
      sendButton: '#send', modelSeat: '#model',
    }
    const read = (el) => {
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect()
      return { width: Math.round(r.width), height: Math.round(r.height), borderRadius: cs.borderRadius,
        fontSize: cs.fontSize, fontWeight: cs.fontWeight, backgroundColor: cs.backgroundColor, padding: cs.padding, gap: cs.gap,
        hover: el.matches(':hover'), disabled: 'disabled' in el ? el.disabled : undefined, opacity: cs.opacity }
    }
    const bad = []
    for (const [key, expect] of Object.entries(want)) {
      const el = document.querySelector(sel[key]); if (el === null) { bad.push(key + ':missing'); continue }
      const got = read(el)
      for (const [prop, value] of Object.entries(expect)) {
        if (got[prop] !== value) {
          const hint = prop === 'backgroundColor'
            ? ' (hover=' + got.hover + ',disabled=' + String(got.disabled) + ',opacity=' + got.opacity +
              ',theme=' + document.documentElement.dataset.theme +
              ',infoFill=' + getComputedStyle(document.body).getPropertyValue('--daluo-alias-button-info-fill') + ')'
            : ''
          bad.push(key + '.' + prop + ' dsh=' + value + ' daluo=' + got[prop] + hint)
        }
      }
    }
    // hidden 属性的**最终计算样式**守卫：page.css 里那条 [hidden]{display:none!important} 必须真的
    // 在级联里生效（历史上它被样式表里的非 CSS 行弄成无效选择器整条丢掉，见 postmortem/0006）。
    const menus = ['#accessmenu', '#modelmenu', '#taskmenu']
    for (const sel of menus) {
      const el = document.querySelector(sel)
      if (el !== null && el.hidden && getComputedStyle(el).display !== 'none') {
        bad.push(sel + '.display=' + getComputedStyle(el).display + '(hidden 却仍显示)')
      }
    }
    const dock = document.querySelector('#rightdock')
    if (dock !== null && dock.hidden && getComputedStyle(dock).display !== 'none') bad.push('#rightdock 关着却仍显示')
    const chip = document.querySelector('#accesschip')
    if (chip !== null && chip.hidden && getComputedStyle(chip).display !== 'none') bad.push('#accesschip 空档却仍显示')
    return bad.length === 0 ? 'ok' : 'bad|' + bad.slice(0, 6).join('; ')
  })()`)
  check('外壳/空态度量：侧栏/会话行/输入区/空态标题与 dsh 同值', shellFit === 'ok', String(shellFit).slice(0, 300))


  // 打开一个真会话：点侧栏第一条 → 等事件流渲染 → 断言消息/工具卡出现
  // ── 确定性会话底料（第十五批）──────────────────────────────────────────────
  // 会话列表按最近排序；工作树里的历史会话长短不可控（曾出现「首条会话只有 1 条消息 ⇒
  // 滚动器不可滚」让三段结构判据误红）。这里先新建会话、真发三条消息（假 LLM 回 RICH_MARKDOWN）：
  // 前两轮因此**已封口**（有「已完成，用时」行），总高超过一屏（滚动器真可滚），后续判据都落在这份
  // 可预期内容上。
  await evaluate(chromeSession, `(async () => {
    document.querySelector('#new-session')?.click()
    await new Promise((r) => setTimeout(r, 500))
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    for (let n = 1; n <= 3; n++) {
      const i = document.querySelector('#prompt')
      setter.call(i, '第 ' + n + ' 条：请给一段带标题、列表与表格的 markdown')
      i.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 150))
      document.querySelector('#send')?.click()
      const until = Date.now() + 20000
      while (Date.now() < until) {
        const rich = [...document.querySelectorAll('.md')].filter((e) => e.querySelector('h2') !== null && e.querySelector('table') !== null)
        if (rich.length >= n) break
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    return true
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 600))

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

  // 会话体三段结构（第十三批：对齐 dsh ConversationRoot 的 `.body`/`.scrollBody`/`.viewArea`/`.composerSeat`）。
  // 断言的是**结构与度量**，不是外观：真滚动器独立于 845px 居中列、输入区 sticky 贴底且带 36px 渐隐、
  // 列落在 x=514/宽 845（dsh 真机实测同值）。三条任一退回旧布局（#stream 自己滚 / 输入区在滚动器外）即红。
  const 会话体 = JSON.parse(String(await evaluate(chromeSession, `(() => {
    const pick = (s) => document.querySelector(s)
    const scroll = pick('[data-conversation-scroll]')
    const stream = pick('#stream')
    const seat = pick('[data-composer-seat]')
    const card = pick('#composer')
    const rect = (e) => { const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) } }
    const s = scroll === null ? null : getComputedStyle(scroll)
    const st = seat === null ? null : getComputedStyle(seat)
    const sm = stream === null ? null : getComputedStyle(stream)
    return JSON.stringify({
      scroll: s === null ? null : { overflowY: s.overflowY, marginRight: s.marginRight, gutter: s.scrollbarGutter,
        scrollable: scroll.scrollHeight > scroll.clientHeight },
      stream: stream === null ? null : { ...rect(stream), maxWidth: sm.maxWidth },
      seat: st === null ? null : { position: st.position, bottom: st.bottom, zIndex: st.zIndex,
        gradient: st.backgroundImage.startsWith('linear-gradient') },
      card: card === null ? null : rect(card),
    })
  })()`)))
  const 会话体OK =
    会话体.scroll !== null && 会话体.scroll.overflowY === 'auto' && 会话体.scroll.marginRight === '2px' &&
    会话体.scroll.gutter === 'stable' && 会话体.scroll.scrollable === true &&
    会话体.stream !== null && 会话体.stream.w === 845 && 会话体.stream.x === 514 &&
    Math.abs(Number.parseFloat(会话体.stream.maxWidth) - 845) <= 1 &&
    会话体.seat !== null && 会话体.seat.position === 'sticky' && 会话体.seat.bottom === '0px' &&
    会话体.seat.zIndex === '7' && 会话体.seat.gradient === true &&
    会话体.card !== null && 会话体.card.w === 877
  check('会话体三段结构（独立滚动器 / 845 列 @x=514 / sticky 输入区 z7）', 会话体OK, JSON.stringify(会话体))

  // 会话流内部（第十三批之二：dsh 的 user 动作行 / turn-process 行 / turn-tail）。
  // 取真实会话里已封口回合的第一行来量：用户气泡（radius 20、padding 10/16）+ 动作行（13/24 时间 +
  // 复制按钮）、「已完成，用时 …」行（845×33、底部 0.5px l2、14px 三级色、chevron 14）、回合尾动作行。
  const 会话流 = JSON.parse(String(await evaluate(chromeSession, `(() => {
    const rect = (e) => { if (e === null) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width), h: Math.round(b.height) } }
    const css = (e, props) => { if (e === null) return null; const s = getComputedStyle(e); const out = {}; for (const p of props) out[p] = s[p]; return out }
    const user = document.querySelector('[data-chat-flow-kind="user"]')
    const bubble = user === null ? null : user.querySelector('.ububble')
    const startActions = user === null ? null : user.querySelector('.dsh-ma-actions[data-clock="start"]')
    const timeStart = user === null ? null : user.querySelector('.dsh-ma-timeStart')
    const copyStart = user === null ? null : user.querySelector('.dsh-ma-action')
    const process = document.querySelector('.dsh-tp-root')
    const processLabel = process === null ? null : process.querySelector('.dsh-tp-label')
    const tail = document.querySelector('[data-chat-flow-kind="turn-tail"]')
    const tailRoot = tail === null ? null : tail.querySelector('.dsh-tt-root')
    const tailActions = tail === null ? null : tail.querySelector('.dsh-ma-actions[data-clock="end"]')
    return JSON.stringify({
      user: rect(user),
      bubble: { rect: rect(bubble), ...(css(bubble, ['borderRadius', 'padding', 'backgroundColor'])) },
      startActions: rect(startActions),
      timeStart: { rect: rect(timeStart), ...(css(timeStart, ['fontSize', 'lineHeight', 'color', 'paddingRight'])) },
      copyStart: { rect: rect(copyStart), ...(css(copyStart, ['borderRadius', 'padding'])) },
      process: { rect: rect(process), ...(css(process, ['paddingBottom', 'borderBottom', 'fontSize', 'color'])) },
      processLabel: processLabel === null ? null : { text: processLabel.textContent ?? '', rect: rect(processLabel) },
      tail: rect(tail),
      tailRoot: tailRoot === null ? null : { rect: rect(tailRoot), ...(css(tailRoot, ['gap'])) },
      tailActions: rect(tailActions),
    })
  })()`)))
  const 会话流OK =
    会话流.user !== null && 会话流.user.w === 845 &&
    会话流.bubble !== null && 会话流.bubble.rect !== null && 会话流.bubble.rect.h === 42 &&
    会话流.bubble.borderRadius === '20px' && 会话流.bubble.padding === '10px 16px' &&
    会话流.startActions !== null && 会话流.startActions.h === 28 &&
    会话流.timeStart !== null && 会话流.timeStart.fontSize === '13px' && 会话流.timeStart.lineHeight === '24px' &&
    会话流.timeStart.paddingRight === '12px' &&
    会话流.copyStart !== null && 会话流.copyStart.rect.w === 28 && 会话流.copyStart.rect.h === 28 &&
    会话流.process !== null && 会话流.process.rect.w === 845 && 会话流.process.rect.h === 33 &&
    会话流.process.paddingBottom === '8px' && 会话流.process.fontSize === '14px' &&
    会话流.process.borderBottom.includes('solid') &&
    会话流.processLabel !== null && 会话流.processLabel.text.includes('已完成') &&
    会话流.tail !== null && 会话流.tail.w === 845 &&
    会话流.tailRoot !== null && 会话流.tailActions !== null
  check('会话流内部（用户动作行 / 已完成用时行 / 回合尾）', 会话流OK, JSON.stringify(会话流))

  // 输入区组（第十七批）：会话态输入卡片 = dsh 真机 877×98（输入 36 高 + 工具行 42 + 卡片 8 顶距/
  // 12 间距）、seat 128（卡片 98 + 统计 dock 26 + 4 底距，贴视口底）、统计条 = dsh StatsPills
  // （dock 26：padding-top 4 + 22 条目；条目 anchor 12-20、pill padding 1 8 + 8 圆角 + tertiary）。
  const 输入区 = JSON.parse(String(await evaluate(chromeSession, `(() => {
    const r = (el) => { if (el === null) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } }
    const cs = (el, props) => { if (el === null) return null; const s = getComputedStyle(el); const out = {}; for (const p of props) out[p] = s[p]; return out }
    const card = document.querySelector('#composer')
    const ta = document.querySelector('#prompt')
    const row = document.querySelector('#composer .crow')
    const seat = document.querySelector('[data-composer-seat]')
    const dock = document.querySelector('.dsh-stat-dock')
    const anchor = dock === null ? null : dock.querySelector('.dsh-stat-anchor')
    const pill = dock === null ? null : dock.querySelector('.dsh-stat-pill')
    return JSON.stringify({
      card: { rect: r(card), style: cs(card, ['borderRadius', 'paddingTop', 'gap']) },
      ta: { rect: r(ta), style: cs(ta, ['minHeight', 'padding', 'fontSize', 'lineHeight']) },
      row: { rect: r(row), style: cs(row, ['padding']) },
      seat: r(seat),
      dock: { rect: r(dock), style: cs(dock, ['display', 'gap', 'paddingTop', 'justifyContent']) },
      anchor: cs(anchor, ['fontSize', 'lineHeight']),
      pill: cs(pill, ['padding', 'borderRadius', 'fontSize', 'lineHeight']),
      dockCount: dock === null ? 0 : dock.children.length,
    })
  })()`)))
  const 输入区OK =
    输入区.card !== null && 输入区.card.rect.w >= 876 && 输入区.card.rect.w <= 878 && 输入区.card.rect.h === 98 &&
    输入区.card.style.borderRadius === '28px' && 输入区.card.style.paddingTop === '8px' && 输入区.card.style.gap === '12px' &&
    输入区.ta !== null && 输入区.ta.rect.h === 36 && 输入区.ta.style.minHeight === '36px' &&
    输入区.ta.style.padding === '4px 8px 0px 14px' && 输入区.ta.style.fontSize === '14px' &&
    输入区.row !== null && 输入区.row.rect.h === 42 && 输入区.row.style.padding === '2px 8px 6px' &&
    输入区.seat !== null && 输入区.seat.h === 128 && 输入区.seat.w === 1313 && Math.abs(输入区.seat.y + 输入区.seat.h - 1000) <= 1 &&
    输入区.dock !== null && 输入区.dock.rect.h === 26 && 输入区.dock.style.display === 'flex' &&
    输入区.dock.style.gap === '12px' && 输入区.dock.style.paddingTop === '4px' && 输入区.dock.style.justifyContent === 'center' &&
    输入区.dockCount >= 1 &&
    输入区.anchor !== null && 输入区.anchor.fontSize === '12px' && 输入区.anchor.lineHeight === '20px' &&
    输入区.pill !== null && 输入区.pill.padding === '1px 8px' && 输入区.pill.borderRadius === '8px' &&
    输入区.pill.fontSize === '12px' && 输入区.pill.lineHeight === '20px'
  check('输入区（卡片 877×98 / 输入 36 / 工具行 42 / seat 128 / 统计 dock 26 dsh 同值）', 输入区OK, JSON.stringify(输入区))

  // 左栏组（第十八批）：dsh 真机（1600×1000）侧栏 = 280 宽 / rgb(249,250,251)；
  // logoRow 256×60 @12,6（padding 8 0 8 4）、新会话 252×38 @14,70（radius 12、padding 8 12、14/500）、
  // 会话行 256×32（radius 12、padding 0 8、14px）。大罗这四项已逐条同值，这里锁住不漂。
  const 左栏 = JSON.parse(String(await evaluate(chromeSession, `(() => {
    const r = (el) => { if (el === null) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } }
    const cs = (el, props) => { if (el === null) return null; const s = getComputedStyle(el); const out = {}; for (const p of props) out[p] = s[p]; return out }
    const aside = document.querySelector('main > aside:not(.rightdock)')
    const logo = document.querySelector('.logoRow')
    const newBtn = document.querySelector('#new-session')
    const sess = document.querySelector('aside button.sess')
    const settings = document.querySelector('#settings')
    return JSON.stringify({
      aside: { rect: r(aside), style: cs(aside, ['backgroundColor']) },
      logo: { rect: r(logo), style: cs(logo, ['padding']) },
      newBtn: { rect: r(newBtn), style: cs(newBtn, ['borderRadius', 'padding', 'fontSize', 'fontWeight']) },
      sess: { rect: r(sess), style: cs(sess, ['borderRadius', 'padding', 'fontSize']) },
      settings: { rect: r(settings), style: cs(settings, ['borderRadius']) },
    })
  })()`)))
  const 左栏OK = (() => {
    const seg = (obj, want) => {
      if (obj === null || obj === undefined) return false
      const rect = obj.rect ?? null
      const style = obj.style ?? null
      if (rect === null || style === null) return false
      for (const [k, v] of Object.entries(want)) {
        const got = k in rect ? rect[k] : style[k]
        if (got !== v) return false
      }
      return true
    }
    return (
      seg(左栏.aside, { w: 280 }) && 左栏.aside.style?.backgroundColor === 'rgb(249, 250, 251)' &&
      seg(左栏.logo, { w: 256, h: 60, x: 12, y: 6, padding: '8px 0px 8px 4px' }) &&
      seg(左栏.newBtn, { w: 252, h: 38, x: 14, y: 70, borderRadius: '12px', padding: '8px 12px', fontSize: '14px', fontWeight: '500' }) &&
      (左栏.sess === null || 左栏.sess.rect === null || seg(左栏.sess, { w: 256, h: 32, borderRadius: '12px', padding: '0px 8px', fontSize: '14px' })) &&
      seg(左栏.settings, { h: 32, borderRadius: '12px' })
    )
  })()
  check('左栏组（280 栏 / logoRow 256×60 / 新会话 252×38 / 会话行 256×32 dsh 同值）', 左栏OK, JSON.stringify(左栏))

  // 右栏 / 设置 / 轨迹页（第十九批，换壳计划第 7 批）。dsh 真机（1600×1000）：
  // 右栏 dock = 720 宽 @x=880（push 中列到 600）、tab strip 719×38（内高 28、padding 10 6 0 10、gap 4）、
  // 面板钮 28×28；设置浮层 = 800×800 @400,100、r28、左导航 188 宽；轨迹工具栏 = 32 高（dsh runtime
  // `--dsh-trajectory-toolbar-height:32px`）。
  const 右栏 = JSON.parse(String(await evaluate(chromeSession, `(async () => {
    const r = (el) => { if (el === null) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } }
    const cs = (el, props) => { if (el === null) return null; const s = getComputedStyle(el); const out = {}; for (const p of props) out[p] = s[p]; return out }
    const click = (sel) => { const b = document.querySelector(sel); if (b !== null) b.click(); return b !== null }
    click('#files')
    await new Promise((res) => setTimeout(res, 700))
    const dock = { rect: r(document.querySelector('#rightdock')), tabs: { rect: r(document.querySelector('#rightdock .docktabs')), style: cs(document.querySelector('#rightdock .docktabs'), ['padding', 'gap', 'height']) }, tab: r(document.querySelector('#rightdock .docktab')), add: r(document.querySelector('#dock-add')) }
    click('#files')
    await new Promise((res) => setTimeout(res, 400))
    click('#settings')
    await new Promise((res) => setTimeout(res, 700))
    const settings = { panel: { rect: r(document.querySelector('.setpanel')), style: cs(document.querySelector('.setpanel'), ['borderRadius']) }, nav: r(document.querySelector('.setnav')) }
    click('#settings-close')
    await new Promise((res) => setTimeout(res, 500))
    const trajTab = document.querySelector('#tab-traj')
    if (trajTab !== null) { trajTab.click(); await new Promise((res) => setTimeout(res, 700)) }
    const traj = { tool: { rect: r(document.querySelector('.trajtool')), style: cs(document.querySelector('.trajtool'), ['height', 'padding']) }, pane: document.querySelector('.trajpane') !== null }
    const chatTab = document.querySelector('#tab-chat')
    if (chatTab !== null) { chatTab.click(); await new Promise((res) => setTimeout(res, 400)) }
    return JSON.stringify({ dock, settings, traj })
  })()`)))
  const 右栏OK =
    右栏.dock.rect !== null && 右栏.dock.rect.w === 720 && 右栏.dock.rect.x === 880 && 右栏.dock.rect.h === 1000 &&
    右栏.dock.tabs.rect !== null && 右栏.dock.tabs.rect.w === 719 && 右栏.dock.tabs.rect.h === 38 &&
    右栏.dock.tabs.style.height === '38px' && 右栏.dock.tabs.style.padding === '10px 6px 0px 10px' &&
    右栏.dock.tabs.style.gap === '4px' &&
    右栏.dock.tab !== null && 右栏.dock.tab.h === 28 &&
    右栏.dock.add !== null && 右栏.dock.add.w === 28 && 右栏.dock.add.h === 28 &&
    右栏.settings.panel.rect !== null && 右栏.settings.panel.rect.w === 800 && 右栏.settings.panel.rect.h === 800 &&
    右栏.settings.panel.rect.x === 400 && 右栏.settings.panel.rect.y === 100 &&
    右栏.settings.panel.style.borderRadius === '28px' &&
    右栏.settings.nav !== null && 右栏.settings.nav.w === 188 &&
    右栏.traj.tool.rect !== null && 右栏.traj.tool.rect.h === 32 && 右栏.traj.tool.style.height === '32px' &&
    右栏.traj.pane === true
  check('右栏/设置/轨迹（dock 720 + strip 38 + 钮 28 / 设置 800×800 r28 / 轨迹工具栏 32）', 右栏OK, JSON.stringify(右栏))

  // markdown 排印组（第十五批）：量 vendored 排印表的真计算值——根字 14/24 + overflow-wrap:anywhere、
  // h2 19/700/28 + 32/16 边距、strong 600、li 间距 6、行内码 inline-flex pill（0.875em=12.25px、19 行高、
  // 0 5 内边距、8 圆角、0.5px 描边）、表格 wrapper（<4 列 dsh-md-tableFill、overflow-x:auto、max-width:100%）
  // + th/td 的 10px 16px 内边距 / 13-22 字号行高 / th 500 权重 / l3-l2 底边（与 dsh 真机同值）。
  const 排印 = JSON.parse(String(await evaluate(chromeSession, `(() => {
    const css = (e, props) => { if (e === null) return null; const s = getComputedStyle(e); const out = {}; for (const p of props) out[p] = s[p]; return out }
    const all = [...document.querySelectorAll('.md')]
    const md = all.find((e) => e.querySelector('table') !== null) ?? all[0] ?? null
    if (md === null) return JSON.stringify({ error: 'no .md' })
    const h2 = md.querySelector('h2')
    const p1 = md.querySelector('p')
    const strong = md.querySelector('strong')
    const ul = md.querySelector('ul')
    const li2 = md.querySelector('li:nth-child(2)')
    const code = md.querySelector(':not(pre) > code')
    const wrap = md.querySelector('.dsh-md-tableScroll')
    const th = wrap === null ? null : wrap.querySelector('th')
    const td = wrap === null ? null : wrap.querySelector('td')
    return JSON.stringify({
      root: css(md, ['fontSize', 'lineHeight', 'overflowWrap']),
      h2: css(h2, ['fontSize', 'fontWeight', 'lineHeight', 'marginTop', 'marginBottom']),
      p: css(p1, ['fontSize', 'lineHeight', 'marginTop']),
      strong: css(strong, ['fontWeight']),
      ul: css(ul, ['marginTop', 'marginBottom', 'paddingLeft']),
      li2: css(li2, ['marginTop']),
      code: css(code, ['display', 'fontSize', 'lineHeight', 'padding', 'borderRadius', 'borderTopWidth', 'borderTopStyle']),
      wrapClass: wrap === null ? null : wrap.className,
      wrap: css(wrap, ['overflowX', 'maxWidth']),
      th: css(th, ['padding', 'borderBottom', 'fontSize', 'lineHeight', 'fontWeight']),
      td: css(td, ['padding', 'borderBottom', 'fontSize', 'lineHeight']),
      diag: { mdCount: all.length, hasH2: h2 !== null, hasTable: wrap !== null, richTextPresent: document.body.textContent.includes('验收小节') },
    })
  })()`)))
  const 排印OK =
    排印.root !== null && 排印.root.fontSize === '14px' && 排印.root.lineHeight === '24px' && 排印.root.overflowWrap === 'anywhere' &&
    排印.h2 !== null && 排印.h2.fontSize === '19px' && 排印.h2.fontWeight === '700' && 排印.h2.lineHeight === '28px' &&
    排印.h2.marginTop === '32px' && 排印.h2.marginBottom === '16px' &&
    排印.p !== null && 排印.p.fontSize === '14px' && 排印.p.lineHeight === '24px' &&
    排印.strong !== null && 排印.strong.fontWeight === '600' &&
    排印.li2 !== null && 排印.li2.marginTop === '6px' &&
    排印.ul !== null && 排印.ul.paddingLeft === '18px' && 排印.ul.marginTop === '16px' &&
    排印.code !== null && 排印.code.display === 'inline-flex' && 排印.code.fontSize === '12.25px' &&
    排印.code.lineHeight === '19px' && 排印.code.padding === '0px 5px' && 排印.code.borderRadius === '8px' &&
    排印.wrapClass !== null && 排印.wrapClass.includes('dsh-md-tableFill') &&
    排印.wrap !== null && 排印.wrap.overflowX === 'auto' && 排印.wrap.maxWidth === '100%' &&
    排印.th !== null && 排印.th.padding === '10px 16px 10px 0px' && 排印.th.fontSize === '13px' &&
    排印.th.lineHeight === '22px' && 排印.th.fontWeight === '500' && 排印.th.borderBottom.includes('solid') &&
    排印.td !== null && 排印.td.padding === '10px 16px 10px 0px' && 排印.td.fontSize === '13px' && 排印.td.lineHeight === '22px'
  check('markdown 排印（标题/段落/粗体/列表/行内码/表格 dsh 同值）', 排印OK, JSON.stringify(排印))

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

  // ── 审批/提问条真跑（2026-11-03 用户实测缺陷的回归）────────────────────────
  // 缺陷原状：组件只画 `<div id="ask">`、**不带 `on` 类**，而 page.css 的可见态是 `#ask.on` ——
  // 整条永远 display:none。用户在模型提问时「唤起了 ask 工具却看不到卡片」，5 分钟后按拒绝收尾。
  // 这里走真链路：假 LLM 回 ask_user_question 工具调用 → 服务端落 ask/requested → 页面画条 →
  // 点候选 → POST /answer → ask/answered 收起。判据全部读**计算样式**，不再只比结构字符串。
  await evaluate(chromeSession, `(async () => {
    const b = document.querySelector('#new-session'); if (b !== null) b.click();
    await new Promise((r) => setTimeout(r, 300));
    const i = document.querySelector('#prompt');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(i, '__ASK_ACCEPT__');
    i.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    document.querySelector('#send')?.click();
  })()`)
  const 提问条 = JSON.parse(String(await evaluate(chromeSession, `(async () => {
    const until = Date.now() + 20000
    while (Date.now() < until) {
      const bar = document.querySelector('#ask')
      if (bar !== null && bar.classList.contains('on')) {
        const s = getComputedStyle(bar)
        return JSON.stringify({
          display: s.display,
          cls: bar.className,
          mode: bar.getAttribute('data-mode'),
          q: bar.querySelector('#ask-q')?.textContent ?? '',
          buttons: Array.from(bar.querySelectorAll('button')).map((b) => b.textContent),
        })
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    return JSON.stringify({ display: 'none', cls: '', mode: null, q: '', buttons: [] })
  })()`)))
  if (提问条.display !== 'flex') {
    // 失败时把「回合到底走没走到提问」的现场打出来（否则只看到一条 none，分不清是没发出去还是没画）
    const 现场 = await evaluate(chromeSession, `(() => JSON.stringify({
      stream: (document.querySelector('#stream')?.textContent ?? '').slice(0, 400),
      note: (document.querySelector('.note')?.textContent ?? '').slice(0, 200),
      ask: document.querySelector('#ask')?.outerHTML.slice(0, 300) ?? null,
      running: document.querySelector('#send')?.className ?? '',
    }))()`)
    console.log(`提问现场 ${String(现场)}`)
  }
  check(
    '提问条可见（#ask.on 计算样式 display:flex）',
    提问条.display === 'flex' && String(提问条.cls).includes('on'),
    JSON.stringify(提问条),
  )
  check(
    '提问条按事件画候选（data-mode=question + 两项候选）',
    提问条.mode === 'question' && 提问条.buttons.includes('选项甲') && 提问条.buttons.includes('选项乙'),
    JSON.stringify(提问条),
  )
  // 验收会真的建一条会话（/chat 建文件）：记下文件名，收尾时删掉——不留垃圾进用户会话目录。
  askSessionFile = await evaluate(chromeSession, `(() => { try { const raw = localStorage.getItem('daluo.session'); return raw === null ? '' : (JSON.parse(raw).name ?? '') } catch { return '' } })()`)
  const 答后 = await evaluate(chromeSession, `(async () => {
    const b = Array.from(document.querySelectorAll('#ask button')).find((x) => x.textContent === '选项甲')
    if (b === undefined) return 'no-button'
    b.click()
    const until = Date.now() + 15000
    while (Date.now() < until) {
      if (document.querySelector('#ask') === null) return 'gone'
      await new Promise((r) => setTimeout(r, 100))
    }
    return 'still-there'
  })()`)
  check('点了候选 → 应答落盘、提问条收起', 答后 === 'gone', String(答后))

  // 工具卡（第十六批）：真发一条「带工具调用」的回合——假 LLM 回 `read_file` 工具调用、服务端真执行
  // `package.json` 的读取、结果回灌后再回正文。判据读计算样式：dsh ToolRow 的 24px 单行 +
  // 展开后的 generic ioCard（0.5px 边框 / 16 圆角 / code-block 底 / 11px 字号 / 12-16 内边距 /
  // 每段 max-height 150 自滚 / 11-16 caption 标签 / 0.5px l2 分隔线）。
  await evaluate(chromeSession, `(async () => {
    document.querySelector('#new-session')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const i = document.querySelector('#prompt')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(i, '__TOOL_ACCEPT__')
    i.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 200))
    document.querySelector('#send')?.click()
    const until = Date.now() + 30000
    while (Date.now() < until) {
      const card = document.querySelector('.dsh-tool-root[data-state="ok"]')
      if (card !== null) {
        const row = card.querySelector('[data-disclosure-row]')
        if (row !== null && row.getAttribute('aria-expanded') === 'false') row.click()
        return 'ok'
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    return 'timeout'
  })()`)
  const 工具卡 = JSON.parse(String(await evaluate(chromeSession, `(async () => {
    const until = Date.now() + 5000
    let card = null
    while (Date.now() < until) {
      card = document.querySelector('.dsh-tool-root[data-tool="read_file"]')
      if (card !== null && card.querySelector('.dsh-tool-ioCard') !== null) break
      await new Promise((r) => setTimeout(r, 100))
    }
    if (card === null) return JSON.stringify({ missing: true })
    const pick = (e, props) => { if (e === null) return null; const s = getComputedStyle(e); const out = {}; for (const p of props) out[p] = s[p]; return out }
    const row = card.querySelector('[data-disclosure-row]')
    const leading = card.querySelector('.dsh-tool-leading svg')
    return JSON.stringify({
      tool: card.getAttribute('data-tool'),
      state: card.getAttribute('data-state'),
      row: pick(row, ['height', 'fontSize', 'lineHeight']),
      leading: pick(leading, ['width', 'height']),
      title: pick(card.querySelector('.dsh-tool-title'), ['fontSize', 'lineHeight', 'fontWeight']),
      summary: pick(card.querySelector('.dsh-tool-summary'), ['fontSize', 'lineHeight', 'whiteSpace', 'textOverflow']),
      ioCard: pick(card.querySelector('.dsh-tool-ioCard'), ['borderTopWidth', 'borderTopStyle', 'borderRadius', 'backgroundColor', 'fontSize']),
      section: pick(card.querySelector('.dsh-tool-ioSection'), ['padding', 'maxHeight', 'overflowY', 'display', 'columnGap']),
      label: pick(card.querySelector('.dsh-tool-ioLabel'), ['fontSize', 'lineHeight', 'color', 'position']),
      text: pick(card.querySelector('.dsh-tool-ioText'), ['fontSize', 'lineHeight', 'whiteSpace']),
      divider: pick(card.querySelector('.dsh-tool-ioDivider'), ['height']),
    })
  })()`)))
  const 工具卡OK =
    工具卡.missing === undefined &&
    工具卡.tool === 'read_file' &&
    工具卡.state === 'ok' &&
    工具卡.row !== null && 工具卡.row.height === '24px' &&
    工具卡.leading !== null && 工具卡.leading.width === '14px' && 工具卡.leading.height === '14px' &&
    工具卡.title !== null && 工具卡.title.fontSize === '13px' && 工具卡.title.lineHeight === '24px' && 工具卡.title.fontWeight === '400' &&
    工具卡.summary !== null && 工具卡.summary.fontSize === '13px' && 工具卡.summary.whiteSpace === 'nowrap' && 工具卡.summary.textOverflow === 'ellipsis' &&
    工具卡.ioCard !== null && 工具卡.ioCard.borderTopStyle === 'solid' && 工具卡.ioCard.borderRadius === '16px' &&
    工具卡.ioCard.backgroundColor === 'rgb(249, 250, 251)' && 工具卡.ioCard.fontSize === '11px' &&
    工具卡.section !== null && 工具卡.section.padding === '12px 16px' && 工具卡.section.maxHeight === '150px' &&
    工具卡.section.overflowY === 'auto' && 工具卡.section.display === 'grid' && 工具卡.section.columnGap === '14px' &&
    工具卡.label !== null && 工具卡.label.fontSize === '11px' && 工具卡.label.lineHeight === '16px' && 工具卡.label.position === 'sticky' &&
    工具卡.text !== null && 工具卡.text.fontSize === '11px' && 工具卡.text.lineHeight === '16px' && 工具卡.text.whiteSpace === 'pre-wrap' &&
    工具卡.divider !== null && 工具卡.divider.height === '0.5px'
  check('工具卡（dsh ToolRow 24px 行 + generic ioCard dsh 同值）', 工具卡OK, JSON.stringify(工具卡))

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
  // 只删自己建的那条（且内容确实是验收标记）——真会话目录里不留垃圾
  if (askSessionFile !== '') {
    const file = join(REPO, '.daluo', 'sessions', askSessionFile)
    try {
      if (existsSync(file) && readFileSync(file, 'utf8').includes('__ASK_ACCEPT__')) rmSync(file, { force: true })
      const writer = `${file}.writer`
      if (existsSync(writer)) rmSync(writer, { force: true })
    } catch {
      // 清理失败不判验收失败（会话文件是过程产物；报告里会带着名字）
      console.error(`验收会话文件没清掉：${file}`)
    }
  }
}

if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} 项`)
  process.exit(1)
}
console.log('\n全部通过')
// 显式退出：CDP websocket / Chrome 子进程 / 服务端 keeps-alive 里任何一个没收干净时，
// Node 会挂在事件循环上不退出（验收脚本是手动命令，不需要优雅 teardown）。
process.exit(0)
