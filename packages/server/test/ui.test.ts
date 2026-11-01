import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { UI_JS, uiHtml } from '../src/ui.ts'
import { BRAND_FAVICON_DARK, BRAND_FAVICON_LIGHT, BRAND_MARK_BOX, BRAND_MARK_PATH } from '../src/brand.ts'
import * as coreExports from '@daluo/core/internal'
import { configFilePath, saveUserConfig } from '@daluo/core/internal'

/**
 * Web UI 第一片（spec/web-ui.md）：页面与脚本真的发得出来、**真的接了那几个端点**、
 * 且**结构上不可能**偷偷联网或注入（零外部引用 / 零 innerHTML / CSP）。
 */

/**
 * 页面三段的**原文**（2026-09-21）：`ui/html.ts` 是**模板字面量**（骨架 + 插值，三段里唯一还在模板里的一段）；
 * `ui/page.css` / `ui/page.js` 是**真资源文件**（同日从模板字面量改过来，消掉 67 处转义书写税）。
 * 有几条判据扫的是**未求值的源码**（转义纪律、结构门），不是求值后的字符串——它们必须读文件，
 * 且**必须读到那一段**：读错文件对**否定式**断言（`not.toContain`）当场变成永真的空判据。
 */
/** 读文件并归一化行尾：`core.autocrlf=true` 的 Windows 检出是 CRLF，而判据里的片段是按 LF 写的。 */
const uiText = (url: URL): string => readFileSync(url, 'utf8').replace(/\r\n/g, '\n')
const UI_RAW = {
  html: uiText(new URL('../src/ui/html.ts', import.meta.url)),
  css: uiText(new URL('../src/ui/page.css', import.meta.url)),
  js: uiText(new URL('../src/ui/page.js', import.meta.url)),
}

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ui-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true })))
  homes.length = 0
})

const homes: string[] = []
/** 隔离的用户目录（注入 configHome 用）。**为什么必须有**：/provider 写的是用户级凭证文件。 */
async function tempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ui-home-'))
  homes.push(dir)
  return dir
}
/**
 * 断言 HOME 隔离**真的生效**（不是「我以为隔离了」）。两条讲究：
 * ① 比的是产品真正读的那个 API——`os.homedir()`（Windows 上它读 **USERPROFILE** 而不是 HOME）；
 *    拿 `process.env.HOME` 比只是把刚赋的值再读一遍 ⇒ 恒为真，什么也抓不到（2026-09-20 之前就是这样）；
 * ② 两侧都过 `realpath()`：macOS 上 `/var` 被解成 `/private/var`，只解一边会得到**恒假的假红**
 *    （同日另一处守卫正是这么在 macOS 上卡死了 12 条判据）。
 */
async function assertIsolatedHome(期望: string): Promise<void> {
  const 实到 = await realpath(homedir()).catch(() => homedir())
  const 应到 = await realpath(期望).catch(() => 期望)
  if (实到 !== 应到) throw new Error(`HOME 未隔离：homedir()=${实到}，期望 ${应到}（否则会写到真实配置）`)
}
async function startServer(
  cwd: string,
  extra: { configHome?: string } = {},
): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false, ...extra })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

/** 判据 11 里那条守卫的**逐字**形状（阳性对照要按它替换成会翻盘的规则）。 */
const GUARD = '[hidden]{display:none!important}'

/**
 * 判据 11 的检查器：从发出去的 HTML 里切出 `<style>`，看 `hidden` 会不会被作者样式翻盘。
 *
 * 完备性：`!important` 的作者声明 > 普通作者声明 > UA 声明。所以「守卫在 + 没有 `!important` 的
 * 反向 display」两条就足以保证 `[hidden]` 赢——不需要（也不该）去枚举哪些选择器可能命中元素。
 */
function hiddenCssAudit(html: string): { guard: boolean; offenders: string[] } {
  const open = html.indexOf('<style>')
  const raw = open < 0 ? '' : html.slice(open + 7, html.indexOf('</style>', open))
  // **必须剥注释再扫**：注释是惰性的，但注释里写着 display:block 会把规则切得乱七八糟
  // （本仓 tool-names.test.ts 记过同一条教训：判据不跳过注释就会自己骗自己）。
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = css.match(/[^{}]+\{[^{}]*\}/g) ?? []
  return {
    guard: /\[hidden\]\s*\{\s*display\s*:\s*none\s*!important/.test(css),
    // 排除 `none` 自己的 `!important`（守卫那条），只抓「非 none 且 !important」的 display
    offenders: rules
      .filter((r) => /display\s*:\s*(?!none\s*[;!}])[^;}]*!important/.test(r))
      .map((r) => r.split('{')[0]!.trim()),
  }
}

describe('Web UI：页面与脚本（spec/web-ui.md 判据 1–4）', () => {
  it('★ 判据 1：`/` 带 cookie → 200 + html + CSP；无 cookie → 401', async () => {
    const h = await startServer(await tempDir())
    try {
      expect((await fetch(`${h.base}/`)).status).toBe(401)
      const res = await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      const csp = res.headers.get('content-security-policy') ?? ''
      expect(csp).toContain("script-src 'self'")
      expect(csp).toContain("connect-src 'self'")
      expect(csp).toContain("default-src 'none'")
      // favicon 是 data URI ⇒ 必须放行 img-src data:；但**不放 'self' / https: / 通配**，
      // 「从网络取图」那条路照旧堵死（判据只认 data: 这一种 img 来源）。
      expect(csp, 'favicon 的 data URI 需要 img-src data:').toContain('img-src data:')
      expect(csp, 'img 来源只放 data:').toMatch(/img-src data:(;|$)/)
      expect(await res.text()).toContain('/ui.js')
      // **不许缓存**（2026-09-18 决策 62 的现场产物）：单文件 UI 的 URL 没有版本指纹，
      // 缺 cache-control 时浏览器按启发式缓存 ⇒「重装/重启后刷新还是旧界面」。踩到的那次：
      // 新构建 + 新进程，页面里仍是旧 CSS（读不到 `--ui-scale`）。脚本同一条（否则页面新、脚本旧）。
      expect(res.headers.get('cache-control'), '/ 不许被缓存').toBe('no-store')
      const js = await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })
      expect(js.status).toBe(200)
      expect(js.headers.get('cache-control'), '/ui.js 不许被缓存').toBe('no-store')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 2：`/ui.js` 发得出来，且**真的接了**那三个端点（不是长得像 UI）', async () => {
    const h = await startServer(await tempDir())
    try {
      const res = await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('application/javascript')
      const js = await res.text()
      expect(js).toContain("new EventSource('/events?session=") // 实时流（M1-1b）
      expect(js).toContain("'/answer'") // 审批应答（M2-12）
      expect(js).toContain("'/sessions/export?session='") // 导出（M2-13）
      expect(js).toContain("fetch('/chat'") // 发消息
      // 列会话（**按工作区分组** + 归档开关：缺省只要未归档的，`&archived=1` 连归档一起给）
      // 列会话（`G10-39` 起还带增量 revision：同一档筛选时才带 —— 换档必须重取）
      expect(js).toContain("fetch('/sessions?grouped=1' + (showArchived ? '&archived=1' : '') + 带rev)")
      // 审批条：ask/requested → 就地拍板（否则这一片就白接了 M2-12）
      expect(js).toContain("ev.type === 'ask/requested'")
      expect(js).toContain('showAsk')
      // 对话区（spec/web-ui.md 决策 5）：assistant 文本真走 Markdown、工具真降级成卡片——
      // 判据跑的是 UI_JS 那份字符串，这里证明**发出去的就是它**（否则那套判据测的是别的东西）
      expect(js).toBe(UI_JS)
      expect(js).toContain('mdRender(md, mdParse(part.text))')
      expect(js).toContain('toolCard(part)')
      expect(js).toContain("setAttribute('data-state', failed ? 'err' : 'ok')")
      expect(js).toContain("card.body.hidden = false; card.caret.textContent = '▾'") // 失败默认展开
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 40：结构化权限的呈现（spec/permission-response.md）——选项来自事件、改后批准走输入、授予可数可撤', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()

      // ① 选项表与输入**都从事件取**（决策 1）：页面不猜该给哪几个按钮——那是请求方（policy）的事
      //    （2026-09-24 词面更新：showAsk 多了第五参 `ev.riskLevel`——S-03 的风险档同样**从事件取**，性质没变）
      //    （2026-09-24 再次词面更新：第六参 `ev.origin`——S-06 的来源同样**从事件取**，性质没变）
      expect(js).toContain("return showAsk(ev.id, ev.question, ev.permissionOptions, ev.input, ev.riskLevel, ev.origin)")
      expect(js).toContain('function renderAskOptions()')
      expect(js, '按钮由选项表渲染').toContain("b.setAttribute('data-option', o.optionId)")
      // 没有选项表的旧会话 ⇒ 回落固定那两枚（`data-opts` 只在有表时置位）
      expect(js).toContain("askOptions = Array.isArray(options) && options.length > 0 ? options : null")
      expect(js).toContain("$('ask').setAttribute('data-opts', askOptions ? '1' : '')")

      // ② 应答只送服务端认得的字段（页面**不解释**选项语义——语义在 core 的投影里）
      expect(js).toContain('function answerDecision(decision)')
      expect(js).toContain('if (decision && decision.optionId) 载荷.optionId = decision.optionId')
      expect(js).toContain('if (decision && decision.modifiedInput !== undefined) 载荷.modifiedInput = decision.modifiedInput')
      expect(js, '固定那两枚仍走 allow 布尔（旧路兜底）').toContain('function answer(allow) { answerDecision({ allow: allow }) }')

      // ③ 改后批准（决策 2）：切输入态、**改写后的输入是一整份**（复制原输入换掉 command），
      //    不是补丁——core 的 resolvePermissionAnswer 就是这么收的
      expect(js).toContain("$('ask').setAttribute('data-mode', 'modify')")
      expect(js).toContain('改写.command = text')
      expect(js).toContain("return answerDecision({ optionId: 'modify', modifiedInput: 改写 })")

      // ④ 会话授予（决策 3）：可枚举 + 可撤销；且**只画此刻仍放行的**（面板写的是「本会话已允许」，
      //    而 /grants 是账本视图——撤销过的会带着 allowed:false 报出来）
      expect(js).toContain("fetch('/grants?session=' + encodeURIComponent(session))")
      expect(js).toContain("fetch('/grants/revoke'")
      expect(js).toContain('var 在用 = (rows || []).filter(function (r) { return r.allowed === true })')
      expect(js).toContain("b.setAttribute('data-tool', row.toolName)")
      expect(js, '换会话/应答后/新会话都重取（账本是每会话一份）').toContain('loadGrants()')

      // ⑤ 容器与样式：有选项表时固定那两枚**收起**（同一件事不许有两套入口）；授予条没有授予就 hidden
      expect(html).toContain('<span id="ask-opts"></span>')
      expect(html).toContain('id="ask-grants" hidden')
      expect(html).toContain('#ask[data-opts="1"] #ask-allow,#ask[data-opts="1"] #ask-deny{display:none}')

      // ⑥ 风险分层（S-03）：档**从事件取**（`ev.riskLevel`，见①）、审批条按 `data-risk` 分层着色 + 徽章；
      //    事件没带档 ⇒ 无徽章不着色（不猜）；hideAsk 要复位（下一条确认不带上一条的档）
      expect(html).toContain('id="ask-risk" hidden')
      expect(js).toContain("$('ask').setAttribute('data-risk', riskLevel)")
      expect(js).toContain("$('ask').setAttribute('data-risk', '')")
      expect(js).toContain("var 档名 = { low: '低', medium: '中', high: '高', critical: '严重' }")
      expect(html).toContain('#ask[data-risk="high"]')
      expect(html).toContain('#ask[data-risk="critical"]')

      // ⑦ 来源徽章（S-06，spec/permission-provenance.md 决策 4）：谁在问**从事件取**（见①）；
      //    子代理 / 工作流节点 / 团队成员三态各有人话名；主代理自己的询问**没有**来源 ⇒ 无徽章（不猜）；
      //    hideAsk 要复位（下一条确认不带上一条的来源）
      expect(html).toContain('id="ask-origin" hidden')
      expect(js).toContain("var 来源名 = { subagent: '子代理', 'workflow-node': '工作流节点', teammate: '团队成员' }")
      expect(js).toContain('if (origin && 来源名[origin.kind] && origin.agentId)')
      expect(js).toContain("$('ask-origin').setAttribute('hidden', '')")
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 3+4：**零外部引用**、**零 innerHTML**（结构门，不靠 CSP 兜）', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      for (const [what, text] of [['html', html], ['js', js]] as const) {
        // SVG 命名空间是**常量标识符**（不是可抓取的地址），但它是唯一允许出现的一个 http(s) 字面量——
        // 所以判据收紧成「先把它摘掉，剩下的必须一个 http(s) 都没有」，而不是放松成 /http.*不查/。
        // 2026-09-17 加文件树图标（createElementNS）时撞上这条，选择了钉住计数而不是放宽。
        const withoutSvgNs = text.split('http://www.w3.org/2000/svg').join('')
        expect(text.match(/http:\/\/www\.w3\.org\/2000\/svg/g)?.length ?? 0, `${what}：SVG 命名空间字面量出现次数`).toBeLessThanOrEqual(1)
        expect(withoutSvgNs, `${what} 不得有外部地址`).not.toMatch(/https?:\/\//)
        expect(text, `${what} 不得用 innerHTML`).not.toContain('innerHTML')
      }
      // 阳性对照：这断言不是「因为文里什么都没有」——正文里确实有可渲染内容
      expect(html).toContain('daluo')
      expect(js).toContain('createElement')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 回归样本（浏览器验收抓到的两条）：导出链接**不带死链**、审批条**先问在跑否**', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      // ① 未选会话时不得出现 `href="#"` 这种死链（spec 里明令不做的「灰按钮/占位」形态）
      expect(html).not.toContain('href="#"')
      expect(html).toContain('id="export" hidden')
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // ② 审批条要先问「这个会话在跑吗」——历史里的 ask 早已失效，弹一条注定 409 的条子是误导
      expect(js).toContain("fetch('/running?session='")
      expect(js).toContain("'on stale'") // 失效态的那个 class（历史 ask 不给按钮）
      expect(html).toContain('#ask.stale button{display:none}') // 失效态样式在 HTML 的 <style> 里（把按钮藏了）
      // ③ `/running` 这个端点真的在（源码里有接线，端点也要真答）
      const res = await fetch(`${h.base}/running?session=..%2Fetc%2Fpasswd`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(400) // 同一道路径门
      expect(((await (await fetch(`${h.base}/running?session=s-nope.jsonl`, { headers: { cookie: h.cookie } })).json()) as { running: boolean }).running).toBe(false)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 侧栏呈现（spec/web-ui.md 决策 7）：分组可收起、有「新会话」入口——且**不预建空文件**', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 分组头是按钮语义（键盘可达 + aria），收起走 logo 行的专用钮（#collapse），不再由分组头兼职
      expect(html).toContain('id="wsgroup" role="button" tabindex="0" aria-haspopup="menu"')
      expect(html).toContain('id="collapse"')
      expect(html).toContain('aside.collapsed .regionArea')
      // 2026-09-19 决策 63 翻面：那条 38px 的「新会话」大按钮换成**顶部动作列**（三行并列动作）。
      // 「新会话」仍是第一行动作，id 与处理函数不动——换的是形态，不是入口。
      expect(html, '顶部动作列').toContain('class="navList"')
      expect(html, '新建会话是其中一行（id 不变）').toContain('class="navRow" id="new-session"')
      expect(js).toContain('function newSession')
      expect(js).toContain("localStorage.setItem('daluo.wsCollapsed'")
      // **空壳红线**：新会话只是清掉选中，不得凭空创建一个日志文件（没有 POST/创建端点参与）
      const before = (await (await fetch(`${h.base}/sessions`, { headers: { cookie: h.cookie } })).json()) as { sessions: unknown[] }
      expect(before.sessions).toEqual([])
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 文件面板（spec/web-files.md 呈现侧）：真接 `/files` 与 `/file`，错误显示服务端的 code', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'packages'), { recursive: true })
    await writeFile(join(dir, 'README.md'), '# 标题\n正文\n')
    const h = await startServer(dir)
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // dock 骨架是**真的**：标签条（role=tablist）+ 页容器 + 三类页的模板（页由模板克隆）
      expect(html).toContain('id="rightdock"')
      expect(html).toContain('id="dockstrip"')
      expect(html).toContain('role="tablist"')
      expect(html).toContain('aria-controls="rightdock"')
      expect(html).toContain('id="tpl-files"')
      expect(html).toContain('id="tpl-preview"')
      expect(html).toContain('id="tpl-guide"')
      expect(html, '树容器在文件页模板里（页是克隆出来的，不再有全局 id）').toMatch(/id="tpl-files"[\s\S]*?class="ftree"/)
      expect(html, '预览容器在预览页模板里').toMatch(/id="tpl-preview"[\s\S]*?class="fview"/)
      // 真接线（两个端点都要用上：树用 /files、预览用 /file）
      expect(js).toContain("fetch('/files?path='")
      expect(js).toContain("fetch('/file?path='")
      expect(js).toContain('function loadDir')
      expect(js).toContain('function openFile')
      expect(js).toContain('载入更多行') // 分页不是一次拉完
      // 错误按服务端给的 code 显示（UI 不猜措辞：太大/不是文本/越界不会显示成同一句）
      expect(js).toContain("res.j.code")
      // 截断要**说出来**
      expect(js).toContain('条目已截断')
      // 页面真能拿到数据（走一遍真请求，证明这两个端点与这个 cwd 对得上）
      const list = (await (await fetch(`${h.base}/files`, { headers: { cookie: h.cookie } })).json()) as { entries: { name: string }[] }
      // API 是**稳定的名字序**（目录在前是 UI 的呈现排序，不是 API 的承诺）——这里钉住的正是这个分工
      expect(list.entries.map((e) => e.name)).toEqual(['README.md', 'packages'])
      const page = (await (await fetch(`${h.base}/file?path=README.md`, { headers: { cookie: h.cookie } })).json()) as { text: string; eof: boolean }
      expect(page.text).toBe('# 标题\n正文')
      expect(page.eof).toBe(true)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 全量按名搜索（2026-09-17）：过滤框打字走 `/refs` 搜**整个工作区**（不只已展开层），点目录下钻、点文件开预览、截断如实说', async () => {
    const dir = await tempDir()
    // 深处且**未展开**的文件：旧「只过滤已展开层」在这里必然搜不到——这是本判据的分辨输入
    await mkdir(join(dir, 'packages', 'deep', 'deeper'), { recursive: true })
    await writeFile(join(dir, 'packages', 'deep', 'deeper', 'needle-in-haystack.ts'), '// x\n')
    await writeFile(join(dir, 'README.md'), '# t\n')
    const h = await startServer(dir)
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 端点真答：目录一页没展开过，/refs 也能搜到深处的文件（决策 36 的核心）
      const found = (await (await fetch(`${h.base}/refs?query=needle`, { headers: { cookie: h.cookie } })).json()) as {
        candidates: { path: string; kind: string }[]
        truncated: boolean
      }
      expect(found.candidates.map((c) => c.path)).toContain('packages/deep/deeper/needle-in-haystack.ts')
      // 接线：过滤框 → 防抖 → /refs → 结果容器（树让位、空词还原）
      expect(js).toContain("fetch('/refs?query=' + encodeURIComponent(q))")
      expect(html, '搜索结果容器在文件页模板里（与树同一个盒位）').toMatch(/id="tpl-files"[\s\S]*?class="fsearch"/)
      expect(js).toContain('ctx.tree.hidden = true')
      expect(js).toContain('ctx.tree.hidden = false')
      // 行渲染是纯函数（search-core 区段，判据拿这段源码跑真输入）
      const start = js.indexOf('/* search-core:start')
      const end = js.indexOf('/* search-core:end */')
      expect(start, '标记在').toBeGreaterThan(0)
      const core = new Function(`${js.slice(start, end)}\nreturn { searchRowOf: searchRowOf }`)() as {
        searchRowOf: (c: { path: string; kind: string }) => { name: string; dir: string; isDir: boolean; drill: string }
      }
      expect(core.searchRowOf({ path: 'packages/deep/a.ts', kind: 'file' })).toEqual({ name: 'a.ts', dir: 'packages/deep/', isDir: false, drill: '' })
      expect(core.searchRowOf({ path: 'src', kind: 'directory' })).toEqual({ name: 'src', dir: '', isDir: true, drill: 'src/' })
      // 点文件 → openPreview（按地址开预览标签那条真路）；点目录 → 下钻（query 变成目录前缀）
      expect(js).toContain('openPreview(c.path)')
      expect(js, '搜索结果的目录行带下钻词').toContain("drill: isDir ? candidate.path + '/' : ''")
      // 查询带斜杠 = 点名看目录：走 /files 单层 + 片段过滤（dsh listDirectory 的语义），不是 /refs 递归子树
      expect(js).toContain('if (slash >= 0) return browseDir(q.slice(0, slash), q.slice(slash + 1), seq, box, ctx)')
      expect(js).toContain("fetch('/files?path=' + encodeURIComponent(dir)")
      // 截断/零命中都要说出来（不装成看全了）
      expect(js).toContain('没有命中')
      expect(js).toContain('扫描已截断')
      // placeholder 换口径：不再宣称「已展开的层」
      expect(html).not.toContain('已展开的层')
      expect(html).toContain('placeholder="搜整个工作区：文件名（@ 引用同款引擎）"')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 结构门：发出去的 `/ui.js` **必须先能解析**（它是字符串，编译器不管它）', () => {
    // 为什么单列一条：UI_JS 是 TS 模板字面量里的**字符串**——编译期只检查外层 TS，不检查这段 JS，
    // 而所有「必须包含某段源码」的判据都只看子串，**一个语法错误能让整页脚本静默失效却依然全绿**。
    // 实战（2026-09-16）：面板代码里写了 '\n'，被模板煮成真换行、把字符串截断；判据全绿，
    // 是浏览器里「点了没反应」才暴露的。
    expect(() => new Function(UI_JS)).not.toThrow()
    // 阳性对照：这条断言必须**能红**（不是恒绿的摆设）
    expect(() => new Function(`${UI_JS}\nfunction (`)).toThrow()
    // **同一族的第二个坑**（2026-09-18 又栽一次）：TS 源码里写 `'\n'`，模板字面量会把它**煮成真换行**
    // ⇒ 页面脚本里字符串当场截断（`'` 开、真换行、`'` 闭），症状同样是「整页静默失效」而判据全绿。
    // 所以扫的是**未求值的源码**（不是求值后的 UI_JS：那里 `\n` 正是我们要的样子）——
    // 模板体里要写字面量转义，源码必须写两个反斜杠。扫描范围含 CSS/HTML 段（同一族模板）。
    // **2026-09-21 收窄到 `html.ts`**：这条纪律成立的前提是「源码里的 `\n` 会被模板煮熟」，
    // 那只对**还在模板字面量里**的那一段（现在是 HTML 骨架）成立。`page.js` 是真 JS 文件，
    // 里面的 `\n` 本来就该是一个反斜杠（6 处正当写法）——再拿这条去扫它就是**误伤正当写法**。
    const source = UI_RAW.html
    // **覆盖面**：只收「煮出来是**行终止符**」的那几种——`\n \r \t`（tab 也算：模板里它会变成真 tab，
    // 落在字符串里无害，但落在注释/正则里就把行搅了）与 `\x0a/\x0d`。**其余 `\xNN`\uNNNN 不收**：
    // 煮成的是那个真字符，而「本意就是要那个字符」的写法（例如 join 用的 \u2002 分隔符）是正当的
    // ——收进来只会逼人给合法写法让路（第一版就误报了 ui.ts 里那条 join）。
    const singleEscapes = source.match(/(?<!\\)\\[nrt]|(?<!\\)\\x0[adAD]/g) ?? []
    expect(singleEscapes, `源码里的模板体不许有单反斜杠转义（要写 '\\\\n' / '\\\\x1b'）：${singleEscapes.join(' ')}`).toEqual([])
    // 阳性对照：一个反斜杠必须报，两个反斜杠不报（不是恒绿的摆设）。
    // String.raw 才能拿到「真·一个反斜杠」——普通字面量里它已经被本文件这一层煮掉了。
    const oneBackslash = String.raw`var a = '\n'`
    const twoBackslashes = String.raw`var a = '\\n'`
    expect(oneBackslash.length, '对照输入确实是一个反斜杠 + n').toBe(12)
    expect((oneBackslash.match(/(?<!\\)\\[nrt]/g) ?? []).length, '检查器对「一个反斜杠」必须报').toBe(1)
    expect(twoBackslashes.match(/(?<!\\)\\[nrt]/g) ?? [], '两个反斜杠是正确写法，不报').toEqual([])
    expect((String.raw`'\x0a'`.match(/(?<!\\)\\x0[adAD]/g) ?? []).length, 'x0a/x0d（煮出来是换行）必须报').toBe(1)
    expect(String.raw`join(u2002 分隔符)`.match(/(?<!\\)\\[nrt]|(?<!\\)\\x0[adAD]/g) ?? [], '其余写法不报（那一族不收）').toEqual([])
  })

  it('★ 结构门：**过程诊断不进会话流**（`note()` 只许报结果/失败，不许报进度）', () => {
    // 用户实测（截图）问「为啥要展示这个」：流里挂着「已发送，等待第一帧…」与「本轮结束：<回复前 200 字>」。
    // 两条都是我铺流式时留下的过程诊断——一条不消失、直接赖在正文里，另一条把回复又抄了一遍。
    // 规则：`note()` 是**给读者看的结果与失败**（「已落盘…」「失败：…」「已中断这一轮」），
    // 进度感的东西走**会消失**的那条（临时气泡里的 .statusline），不进流。
    const notes = [...UI_JS.matchAll(/note\('([^']*)'/g)].map((m) => m[1]!)
    expect(notes.length, '门自己得先有输入（这条门读的是真调用点）').toBeGreaterThan(20)
    const 进度词 = /等待|上传中|本轮结束|已发送|进行中|正在|处理中/
    const 违规 = notes.filter((n) => 进度词.test(n))
    expect(违规, `这些 note 是过程诊断（该走会消失的状态行）：${违规.join(' | ')}`).toEqual([])
    // 阳性对照：把那条真出现过的诊断喂给同一个判据，必须命中
    expect(进度词.test('已发送，等待第一帧…'), '检查器对真诊断必须报').toBe(true)
    expect(进度词.test('已落盘 a.txt（12 字节）并插入提及'), '结果类不许误报').toBe(false)
    expect(进度词.test('失败：见服务端输出'), '失败类不许误报').toBe(false)
  })

  it('★ 回执要落在**用户正看着的那个面**上（设置里点保存，回执不许跑进会话流）', () => {
    // 用户实测截图（2026-09-19）：在设置面板里保存提供方，回执「提供方已保存（立刻生效…）」
    // 出现在**面板背后的主页面**（hero 与 composer 之间）；关掉面板它还挂着，
    // 因为改前 `note()` 无条件 `add()` 到 `#stream` —— 设置里的动作跟「这一轮对话」没关系，
    // 它的回执没理由进聊天记录（那条纪律原本只钉了**措辞**，没钉**落点**，于是漏了这个洞）。
    // 取源与上一条同款：**未求值的源码**（markup 与 CSS 都在同一个模板里）。
    // 2026-09-21 拆文件后 markup 在 `ui/html.ts`、CSS 在 `ui/css.ts`：两条断言各要一段，故两段都读。
    const source = `${UI_RAW.html}\n${UI_RAW.css}`
    expect(source, '面板里有回执槽').toContain('id="setnote" role="status" aria-live="polite"')
    expect(source, '回执槽是面板内的一条横幅').toContain('.setnote{flex:none;margin:0 24px 10px;padding:8px 12px')
    // **断言限定在 `note()` 的函数体里**（第一版写成全文 toContain，结果是**假绿**：
    // `if (!$('settings-panel').hidden) {` 这句在「设置按钮的开关逻辑」里也有一份，
    // 把 note() 里那半整个删掉、判据照样绿——变异当场证明。范围不限定就是这种下场。）
    const 体起 = UI_JS.indexOf('function note(text) {')
    const 体止 = UI_JS.indexOf('\n  }', 体起)
    expect(体起, 'note() 只该有一处').toBe(UI_JS.lastIndexOf('function note(text) {'))
    const 体 = UI_JS.slice(体起, 体止)
    expect(体, '面板开着 ⇒ 写面板，不进流').toContain("if (!$('settings-panel').hidden) {")
    expect(体, '写的是面板里那个槽').toContain("var box = $('setnote')")
    expect(体, '面板里那条是**会消失**的（操作确认，不是留档正文）').toContain("setNoteTimer = null; $('setnote').hidden = true }, 6000)")
    // 阴性对照：不在面板里时回执照旧进流（别把这条修成「所有回执都进面板」）——同一函数体里的兜底那条
    expect(体, '不在面板里时仍进流').toContain("add(el('div', 'note', text))")
    expect(UI_JS, '打开面板先清掉上一次的回执（别把上次那句读成这次也成了）').toContain("$('setnote').hidden = true\n    if (setNoteTimer !== null) { clearTimeout(setNoteTimer); setNoteTimer = null }")
  })

  it('★ 判据 11：`hidden` 不被作者样式翻盘（弹窗/面板常驻那个坑）', async () => {
    // 为什么单列一条：`[hidden]` 的 `display:none` 在 **UA 样式**里，级联中作者样式永远赢过 UA 样式
    // （与特异性无关）——一条 `.modal{display:block}` 就能**静默废掉** `hidden`，`el.hidden = true`
    // 一路「成功」而用户看见弹窗还在。实战 2026-09-16：项目选择器与文件面板双双常驻。
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const audit = hiddenCssAudit(html)
      expect(audit.guard, '样式表里必须有 [hidden]{display:none!important} 守卫').toBe(true)
      expect(audit.offenders, '不得有 !important 的 display 盖过守卫').toEqual([])
      // 中招那两类元素：**初态必须在骨架里就带着 hidden**（不靠脚本事后补）
      expect(html).toContain('id="picker" hidden')
      expect(html).toContain('id="rightdock" hidden')
      // 内联 `style.display` 是同一坑的另一条路（内联样式同样赢过 UA 规则）——一律不用
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      expect(js).not.toContain('style.display')
      // 阳性对照①：把守卫换成一条真会翻盘的规则 ⇒ 检查器必须转红（不是恒绿的摆设）
      const broken = html.replace(GUARD, '.modal{display:block!important}')
      expect(hiddenCssAudit(broken).guard).toBe(false)
      expect(hiddenCssAudit(broken).offenders.length).toBeGreaterThan(0)
      // 阳性对照②：这次的真实形状——守卫还在、但多一条**不带** `!important` 的 display ⇒ 仍须绿
      // （证明这条判据卡的是「谁赢」，不是「有没有出现过 display」）
      const restored = html.replace('.modal{position:fixed', '.modal{display:block;position:fixed')
      expect(restored).not.toBe(html) // 替换真的发生了（否则下面两条是空转）
      expect(hiddenCssAudit(restored)).toEqual({ guard: true, offenders: [] })
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 12：输入法组合中的按键不许被当成发送（中文用户的头号坑）', () => {
    // 判据跑的是**发出去的那段字节**（UI_JS）切出的 `ime-core` 纯函数，喂真形状的按键事件。
    // 为什么单列：这是**只有中文用户才天天碰到**的交互——打「你好」按回车选词会把消息直接发出去；
    // 而它跟样式无关、Node 侧任何既有判据都看不见（对齐 dsh 的 input/editor/keymap.ts 三重判据）。
    const start = UI_JS.indexOf('/* ime-core:start')
    const end = UI_JS.indexOf('/* ime-core:end */')
    expect(UI_JS.indexOf('/* ime-core:start'), '标记必须恰好一处').toBe(UI_JS.lastIndexOf('/* ime-core:start'))
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    expect(src.length, '切出来的必须是真源码（不是空串）').toBeGreaterThan(300)
    const load = (code: string) => new Function(`${code}\nreturn enterAction`)() as (e: Record<string, unknown>, until: number, now: number) => string
    const enter = load(src)
    const ev = (o: Record<string, unknown> = {}) => ({ key: 'Enter', ...o })
    // 三重判据各挡一类引擎：现代引擎、老引擎（无 isComposing 时发 keyCode 229）、Safari（收尾 keydown 在 compositionend 之后）
    expect(enter(ev({ isComposing: true }), 0, 1000)).toBe('ime')
    expect(enter(ev({ keyCode: 229 }), 0, 1000)).toBe('ime')
    expect(enter(ev(), 1010, 1005), 'compositionend（时刻 1000）之后 10ms 窗口内仍属输入法').toBe('ime')
    // 其余姿态：Shift+Enter 换行、非回车键、按住回车
    expect(enter(ev({ shiftKey: true }), 0, 1000)).toBe('pass')
    expect(enter({ key: 'a' }, 0, 1000)).toBe('pass')
    expect(enter(ev({ repeat: true }), 0, 1000)).toBe('ignore')
    // **阳性对照**：这条断言必须能红——普通回车（不组合、不在窗口内、没按住）**要**发出去
    expect(enter(ev(), 0, 1000)).toBe('send')
    expect(enter(ev(), 1000, 1000), '窗口边界：等于不加（不漏不误）').toBe('send')
    // 变异对照：把三重判据那行**改成恒假** ⇒ 组合中的回车必须变成 send（证明上面三条不是恒真）。
    // 锚点跟着实现走：2026-09-18 把这条规则抽成 `isComposingKey`（composer 与终端共用一份），
    // 旧锚点当场失配 ⇒ 判据自己报了「变异没真的改到源码」（这正是那条断言存在的意义）。
    const naked = src.replace(
      'return e.isComposing === true || e.keyCode === 229 || now < composingUntil',
      'return false',
    )
    expect(naked, '变异必须真的改到源码').not.toBe(src)
    expect(load(naked)(ev({ isComposing: true }), 0, 1000)).toBe('send')
    // **接线**：纯函数再对，没被 keydown 调也是白搭（这条是「真的接上了」的判据）
    expect(UI_JS).toContain('var act = enterAction(e, composingUntil, Date.now())')
    expect(UI_JS).toContain("$('prompt').oncompositionend = function () { composingUntil = Date.now() + 10 }")
    expect(UI_JS).toContain("if (act === 'send') send(e)")
  })

  it('★ 判据 13：消息头有时间戳，复制只拿正文（不混工具参数）', () => {
    // 判据跑的是发出去的 `copy-core` 纯函数区段。两条不变量：
    // ① 时间戳按「今天/今年/跨年」三档退化（当天不该被年份噪音淹没）；
    // ② **复制只拿正文**——工具参数混进剪贴板只会更看不懂（assistant 的多段文本按空行拼）。
    const start = UI_JS.indexOf('/* copy-core:start')
    const end = UI_JS.indexOf('/* copy-core:end */')
    expect(UI_JS.indexOf('/* copy-core:start'), '标记必须恰好一处').toBe(UI_JS.lastIndexOf('/* copy-core:start'))
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    expect(src.length, '切出来的必须是真源码').toBeGreaterThan(400)
    type Core = { stampOf: (iso: string, now: Date) => string; messageText: (ev: Record<string, unknown>) => string }
    const load = (code: string) => new Function(`${code}\nreturn { stampOf: stampOf, messageText: messageText }`)() as Core
    const core = load(src)
    const now = new Date(2026, 8, 16, 15, 30, 0) // 本地时间固定，避免判据随运行时刻漂
    const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString()
    expect(core.stampOf(at(2026, 9, 16, 9, 5), now)).toBe('09:05') // 今天：只有时分
    expect(core.stampOf(at(2026, 8, 3, 8, 7), now)).toBe('8/3 08:07') // 今年：月/日 + 时分
    expect(core.stampOf(at(2025, 12, 31, 23, 59), now)).toBe('2025/12/31') // 跨年才带年份
    expect(core.stampOf('不是时间', now)).toBe('') // 坏时间戳不炸、留空
    // 阳性对照：真时间戳必须给得出东西（否则上面几条可能是「恒空」蒙对的）
    expect(core.stampOf(at(2026, 9, 16, 0, 0), now)).not.toBe('')
    // 复制口径
    expect(core.messageText({ type: 'message/user', content: '把这段拿走' })).toBe('把这段拿走')
    expect(core.messageText({
      type: 'message/assistant',
      content: [
        { type: 'text', text: '第一段' },
        { type: 'tool-call', toolCallId: 't1', name: 'bash', arguments: { command: 'rm -rf /' } },
        { type: 'text', text: '   ' }, // 纯空白不当一段
        { type: 'text', text: '第二段' },
      ],
    })).toBe('第一段\n\n第二段')
    expect(core.messageText({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 't1', name: 'bash' }] })).toBe('')
    // **变异对照**：去掉「只要 text 部分」这半条 ⇒ 工具参数必须漏进正文（证明这个过滤是承重的）
    const naked = src.replace("if (p.type === 'text' && p.text && p.text.trim() !== '') parts.push(p.text)", 'parts.push(String(p.text === undefined ? "" : p.text))')
    expect(naked, '变异必须真的改到源码').not.toBe(src)
    const leaky = load(naked).messageText({ type: 'message/assistant', content: [{ type: 'text', text: '正文' }, { type: 'tool-call', toolCallId: 't1' }] })
    expect(leaky).not.toBe('正文')
    // 接线：动作行真的被挂上、复制真的走剪贴板、失败真的说出来（2026-09-17：文字按钮 → 图标按钮）
    expect(UI_JS).toContain('u.appendChild(actionsRow({ user: true, ts: ev.ts, copy: messageText(ev) }))')
    expect(UI_JS).toContain('block.appendChild(turnTail)')
    expect(UI_JS).toContain('navigator.clipboard.writeText(text)')
    expect(UI_JS).toContain("'复制失败'")
    expect(UI_JS, '复制是图标按钮（dsh .action），不是文字').toContain("iconButton('copy', '复制这条消息的正文'")
    // **动作行在内容之后**（对齐 dsh：时间/动作在消息下方）。源码顺序即装配顺序——两条断言顺序相反，
    // 谁把动作行挪回气泡顶部就会红。
    const userContentAt = UI_JS.indexOf("u.appendChild(el('div', 'ububble', ev.content))")
    const headAfterUser = UI_JS.indexOf('u.appendChild(actionsRow({ user: true')
    expect(userContentAt, '用户消息的气泡那行必须在').toBeGreaterThan(0)
    expect(headAfterUser, '动作行必须排在气泡之后').toBeGreaterThan(userContentAt)
    // 折回合的「空壳气泡」判定改成找 .actions（动作行的类名换了，同一件事仍只有一处判据）
    expect(UI_JS).toContain('.md, .actions')
  })

  it('★ 任务面板：todo/update 驱动 composer 上方的 dock 卡，且**不往流里塞重复的一行**', async () => {
    const html = uiHtml('', '')
    expect(html).toContain('class="tododock" id="tododock" hidden')
    expect(UI_JS, '事件驱动（画完就 return：工具行已经说过同一件事，流里不再来一行 dup）').toContain(
      "if (ev.type === 'todo/update') { todoList = (ev.todos || []).slice(); renderTodoDock(); return }",
    )
    // **页面里不许出现工具名**：工具名单一来源是 core 的 names.ts（结构门 package 级扫描拦的就是
    // 这个——我第一版写 `TODO_TOOL_NAME = 'todo_write'` 当场被拦下）。行标题由**工具自己**的
    // present 给（spec/tool-registry.md 的约定），页面只负责画。
    expect(UI_JS, '页面不认工具名，只认事件与工具给的标题').not.toContain("'todo_write'")
    expect(UI_JS, '标题来自事件的 present（工具自己声明）').toContain('card.sum.textContent = cardTitle(ev.present, card.input)')
  })

  it('★ 判据 14：回合过程折叠的口径（最少两个才折、失败不折、跳转命中不折）', () => {
    // 判据跑发出去的 `fold-core` 纯函数区段。三条口径都是「宁可摊开」的保守选择，
    // **每一条都要能单独否决折叠**——否则折起来就会把「炸过」或「你刚跳过来的那一条」藏掉。
    const start = UI_JS.indexOf('/* fold-core:start')
    const end = UI_JS.indexOf('/* fold-core:end */')
    expect(UI_JS.indexOf('/* fold-core:start'), '标记必须恰好一处').toBe(UI_JS.lastIndexOf('/* fold-core:start'))
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    expect(src.length, '切出来的必须是真源码').toBeGreaterThan(300)
    type Core = {
      turnSummary: (t: number, f: number, m: number, ms: number) => string
      fmtDuration: (ms: number) => string
      shouldFold: (t: number, f: number, j: boolean, mode: string) => boolean
    }
    const core = new Function(`${src}\nreturn { turnSummary: turnSummary, fmtDuration: fmtDuration, shouldFold: shouldFold }`)() as Core
    expect(core.turnSummary(3, 0, 0, 0)).toBe('3 个工具调用')
    expect(core.turnSummary(3, 1, 0, 0), '失败要点名（否则折起来把炸过藏了）').toBe('3 个工具调用（含 1 个失败）')
    // 补口径（对比清单第一梯队第 4 条，对齐 dsh 的「18 tool calls · 2 messages」）：消息数与用时
    expect(core.turnSummary(3, 0, 2, 0), '要报这个回合产出多少条消息').toBe('3 个工具调用 · 2 条消息')
    // 用时单位走 dsh 中文 locale（'{minutes}分{seconds}秒'）——2026-09-17 随动作行一起改的
    expect(core.turnSummary(3, 1, 2, 94000)).toBe('3 个工具调用 · 2 条消息（含 1 个失败） · 1分34秒')
    // **缺项不占位**：消息数为 0 不写「0 条消息」、用时太短不写「0s」（空话比没有更烦）
    expect(core.turnSummary(3, 0, 0, 900)).toBe('3 个工具调用')
    expect(core.turnSummary(0, 0, 5, 1000), '没有工具调用的回合不折，也就没有摘要').toBe('')
    // 用时的人话（三档，单位走 dsh 中文 locale：'{seconds}秒' / '{minutes}分{seconds}秒' / '{hours}小时…'；
    // 秒一律两位补零——dsh 的 pad2，'1分05秒' 而不是 '1分5秒'）
    expect(core.fmtDuration(12000)).toBe('12秒')
    expect(core.fmtDuration(94000)).toBe('1分34秒')
    expect(core.fmtDuration(120000)).toBe('2分00秒')
    expect(core.fmtDuration(3_840_000)).toBe('1小时04分00秒')
    expect(core.fmtDuration(0)).toBe('')
    // 折的三条口径
    expect(core.shouldFold(2, 0, false, 'fold')).toBe(true)
    expect(core.shouldFold(1, 0, false, 'fold'), '一个卡片本来就够紧凑，折了反而多一次点击').toBe(false)
    expect(core.shouldFold(0, 0, false, 'fold')).toBe(false)
    expect(core.shouldFold(2, 1, false, 'fold'), '有失败不折（错误就该吵）').toBe(false)
    expect(core.shouldFold(5, 0, true, 'fold'), '检索刚跳过来的那回合不折（折了等于没跳）').toBe(false)
    // 设置里选了「全摊开」⇒ 连失败都不折（用户明确要看过程，这是他的选择）
    expect(core.shouldFold(9, 3, true, 'expand')).toBe(false)
    // **变异对照**①：把 shouldFold 改成恒真 ⇒ 「一个也折 / 失败也折 / 跳转也折」三条必须同时红
    const always = src.replace(/return total >= 2 && failed === 0 && jumped !== true/, 'return true')
    expect(always, '变异必须真的改到源码').not.toBe(src)
    const lenient = new Function(`${always}\nreturn { turnSummary: turnSummary, shouldFold: shouldFold }`)() as Core
    expect(lenient.shouldFold(1, 0, false, 'fold')).toBe(true)
    expect(lenient.shouldFold(2, 1, false, 'fold')).toBe(true)
    expect(lenient.shouldFold(5, 0, true, 'fold')).toBe(true)
    // **变异对照**②：摘要不再点名失败 ⇒ 失败信息丢
    const quietSrc = src.replace("if (failed > 0) text += '（含 ' + failed + ' 个失败）'", "/* 变异：不点名失败 */")
    expect(quietSrc, '变异必须真的改到源码（否则这条对照是假的）').not.toBe(src)
    const quiet = new Function(`${quietSrc}\nreturn { turnSummary: turnSummary }`)() as Core
    expect(quiet.turnSummary(3, 2, 1, 94000), '去掉失败点名 ⇒ 摘要里再看不到炸过（消息数与用时不受影响）').toBe('3 个工具调用 · 1 条消息 · 1分34秒')
    // 接线：结账时机是「下一条 user 消息」（=只折已经过去的回合）、卡片进账、跳转要记 seq
    expect(UI_JS).toContain('function sealTurn()')
    expect(UI_JS).toContain("if (ev.type === 'message/user') {")
    expect(UI_JS).toMatch(/if \(ev\.type === 'message\/user'\) \{\s*sealTurn\(\)/) // 折上已过去的回合
    expect(UI_JS).toContain('if (队列可能变了(ev)) loadQueue()') // 队列单点：投递与 inbox/* 都走这一处
    expect(UI_JS).toContain('turnCards.push({ node: c.card, bubble: block })')
    expect(UI_JS).toContain('turnMsgs.push(block)') // 摘要的「N 条消息」靠它
    expect(UI_JS).toContain('turnEnd = Date.parse(ev.ts)') // 用时靠它（每个事件都更新）
    expect(UI_JS).toContain('lastJumpSeq = seq')
    // 换会话要把「已见集合 / 卡片表 / 事件原文」一起清（原文那份是详情面板的「原始内容」用的）。
    // 2026-09-17 翻面：这几样连同统计/导航条/回到最新**收进了共用的 resetSessionView()**
    //（原来散在 subscribe 里，于是「＋ 新会话」那条路漏了统计与按钮——用户实测），
    // 所以这里断言**那段复位体**，而不是 subscribe 里某一行的原样。
    const 复位 = UI_JS.slice(UI_JS.indexOf('function resetSessionView()'))
    const 复位体 = 复位.slice(0, 复位.indexOf('\n  }'))
    expect(复位体).toContain("seen = new Set(); tools = new Map(); rawBySeq = {}; cmdRows = {}")
    expect(复位体).toContain('turnCards = []; turnThink = []; turnMsgs = []; turnStart = null; turnEnd = null')
  })

  it('★ 判据 15：进行中的气泡把思维链单独画一块（thinking 可见，但不假装能翻历史）', () => {
    // 这一条是**接线判据**：思维链的渲染是 DOM 代码（不是纯函数），判据能钉的是「帧被分开处理了」+
    // 「真的建了那一块」+「气泡收掉时一起清」。管线与契约由 core 的流式判据和
    // `live.test.ts` 判据 4（思维链走 /live、**一个字节不进日志**）各自钉住。
    expect(UI_JS).toContain("if (typeof frame.reasoning === 'string')")
    expect(UI_JS).toContain("liveThink = el('div', 'think streaming-think')")
    // 2026-09-17 翻面：推理行改成 dsh ReasoningRow 的形状（折叠成一行 + 一行摘要 + chevron），
    // 标题不再是「think-head 的整段文本」而是它里面的 `.think-title` 一格。
    expect(UI_JS).toContain("th.appendChild(el('span', 'think-title', '思考中…'))")
    expect(UI_JS, '折叠态那一行摘要跟着尾部').toContain("liveThinkSummary.textContent = shortTail(frame.reasoning)")
    expect(UI_JS, '结束态：标题改成完成措辞 + 停掉扫光（dsh 只在 running 时扫）').toContain("if (t) t.textContent = '思考了一会儿'")
    expect(UI_JS).toContain("liveThink.classList.remove('streaming-think')")
    expect(UI_JS).toContain('liveThinkBody.textContent += frame.reasoning')
    expect(UI_JS, '气泡收掉时要一起清（否则下次流式继承上一轮的思维链）').toContain('liveThink = null; liveThinkBody = null')
    // **决策改判（2026-09-16）**：思维链会落日志，所以**历史里也该画出来**（刷新后还在，点开可读）——
    // 这一段从前断言的是「历史里不许有 reasoning」，随契约一起翻了。
    // 2026-09-20 顺序翻面：历史渲染改成**两趟**——Think 块一律先画（阅读顺序=先想后答，
    // 与数组顺序解耦，历史日志里 reasoning 曾是追加在末尾的）。旧断言钉的单趟 `} else if
    // (part.type === 'reasoning')` 随契约一起翻；这里顺带钉住**顺序**（先 reasoning 趟、后正文趟）。
    expect(UI_JS, '历史渲染独立认 reasoning 分片（两趟渲染的第一趟）').toContain("if (part.type !== 'reasoning') return")
    expect(UI_JS, 'Think 块先画、正文后画').toContain("parts.forEach(function (part) {\n        if (part.type !== 'reasoning') return")
    expect(UI_JS, '历史 Think 块默认收起（它是过程，不该盖过正文）').toContain('var head = el(\'button\', \'think-head\')')
    expect(UI_JS, '历史块也是「标题 + 一行摘要 + chevron」的形状').toContain("head.appendChild(el('span', 'think-summary', shortTail(text)))")
    expect(UI_JS).toContain('body.hidden = true')
    expect(UI_JS, '回合结账时思维链跟着一起收').toContain('turnThink.push(think.node)')
  })

  it('★ 判据 16：输入队列面板——两档要分得清、运行中发送走队列而不是 /chat', async () => {
    // 判据跑发出去的 `queue-core` 纯函数区段（文案），加接线断言（面板/操作/运行态语义）。
    const start = UI_JS.indexOf('/* queue-core:start')
    const end = UI_JS.indexOf('/* queue-core:end */')
    expect(UI_JS.indexOf('/* queue-core:start'), '标记必须恰好一处').toBe(UI_JS.lastIndexOf('/* queue-core:start'))
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    expect(src.length, '切出来的必须是真源码').toBeGreaterThan(300)
    type Core = { queueLabel: (p: string) => string; queueRowText: (i: { placement: string; content: string }) => string }
    const load = (code: string) => new Function(`${code}\nreturn { queueLabel: queueLabel, queueRowText: queueRowText }`)() as Core
    const core = load(src)
    // **两档必须分得清**：措辞含糊会让人以为「排队」也能立刻生效
    expect(core.queueLabel('queued')).toBe('排队')
    expect(core.queueLabel('steering')).toBe('插话')
    expect(core.queueLabel('steering')).not.toBe(core.queueLabel('queued'))
    expect(core.queueRowText({ placement: 'steering', content: '记得看第二行' })).toBe('插话：记得看第二行')
    // **变异对照**：两档文案合并 ⇒ 上面那条「分得清」必须红
    const merged = src.replace("return placement === 'steering' ? '插话' : '排队'", "return '排队'")
    expect(merged, '变异必须真的改到源码').not.toBe(src)
    const bad = load(merged)
    expect(bad.queueLabel('steering')).toBe(bad.queueLabel('queued'))
    // 接线：骨架（面板/插话键在 HTML 里）+ 四个操作 + 运行态语义（在 /ui.js 里）
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      expect(html).toContain('id="queue-panel"')
      expect(html).toContain('id="interject"')
      expect(js).toBe(UI_JS)
      expect(js).toContain("fetch('/queue?session='")
      expect(js).toContain("fetch('/queue', {")
      for (const op of ['add', 'edit', 'remove', 'steer']) expect(js).toContain(`op: '${op}'`)
      expect(js, '跑着的时候发送=入队（/chat 会 409），且走**当前档位的主动作**').toContain(
        'if (isRunning) return enqueueFromComposer(busyActions(prefs.sendWhileBusy).main)',
      )
      expect(js).toContain('queueLabel(item.placement)')
      expect(js, '运行态决定发送键的文案（跑着时显示当前档位的动作；钮是 34px 圆+白箭头，文案走标签）').toContain(
        "$('send-label').textContent = isRunning ? queueLabel(acts.main) : ''",
      )
      expect(js, 'done 帧回落运行态').toContain('setRunning(false)')
      expect(js, '投递/队列变更（含别的标签做的）都刷新待发列表').toContain('if (队列可能变了(ev)) loadQueue()')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 18：设置面板——五项都挂真行为，越界值靠纯函数夹住', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 骨架：面板 + 三个分段控件 + 字号步进 + 只读权限档 + 配置文件路径
      for (const id of ['settings-panel', 'set-theme', 'set-busy', 'set-process', 'font-dec', 'font-inc', 'set-profile', 'set-file', 'set-copy']) {
        expect(html, `缺 ${id}`).toContain(`id="${id}"`)
      }
      // 字号步进是**纯函数区段**：夹在区间内、非数字回落缺省
      const start = js.indexOf('/* pref-core:start')
      const end = js.indexOf('/* pref-core:end */')
      expect(js.indexOf('/* pref-core:start'), '标记必须恰好一处').toBe(js.lastIndexOf('/* pref-core:start'))
      expect(start).toBeGreaterThan(0)
      expect(end).toBeGreaterThan(start)
      const src = js.slice(start, end)
      expect(src.length, '切出来的必须是真源码').toBeGreaterThan(300)
      type Core = { stepFont: (c: unknown, d: number) => number; busyActions: (m: unknown) => { main: string; alt: string } }
      const core = new Function(`${src}\nreturn { stepFont: stepFont, busyActions: busyActions }`)() as Core
      expect(core.stepFont(14, 1)).toBe(15)
      expect(core.stepFont(18, 1), '上界夹住').toBe(18)
      expect(core.stepFont(12, -1), '下界夹住').toBe(12)
      expect(core.stepFont('乱写', 1), '非数字回落缺省').toBe(15)
      // **两档必须互补**（主键做一档、副键就做另一档；同一件事不该有两个按钮）
      expect(core.busyActions('queued')).toEqual({ main: 'queued', alt: 'steering' })
      expect(core.busyActions('steering')).toEqual({ main: 'steering', alt: 'queued' })
      expect(core.busyActions('乱写'), '乱写回落不打断').toEqual({ main: 'queued', alt: 'steering' })
      // 变异对照：两档不互补（主副同档）⇒ 上面的断言必须红
      const same = src.replace("return { main: main, alt: main === 'queued' ? 'steering' : 'queued' }", 'return { main: main, alt: main }')
      expect(same, '变异必须真的改到源码').not.toBe(src)
      const bad = new Function(`${same}\nreturn { busyActions: busyActions }`)() as Core
      expect(bad.busyActions('queued').alt).toBe(bad.busyActions('queued').main)
      // 接线：四个键都真的 POST，字号只挂 #stream，面板收起纪律
      expect(js).toContain("fetch('/settings')")
      expect(js).toContain("fetch('/settings', { method: 'POST'")
      for (const key of ['theme', 'fontSize', 'sendWhileBusy', 'processDisplay']) expect(js).toContain(`patch[key]`)
      // 字号走 dsh 的机制：**字号与行高一起走**（行高 = 22px + delta，非比例行高）
      expect(js).toContain("setProperty('--daluo-content-font-size'")
      expect(js, 'delta 必须一起写（否则行高不跟着字号走）').toContain("setProperty('--daluo-content-font-delta'")
      expect(js).toContain('prefs.fontSize - 14')
      expect(html, '字号只影响对话内容').toContain('#stream{font-size:var(--daluo-content-font-size,14px);line-height:calc(22px + var(--daluo-content-font-delta,0px))}')
      expect(js).toContain("if (!shouldFold(cards.length, failed, jumped, prefs.processDisplay)) return")
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 17：会话行操作（悬停菜单 / 行内改名 / 归档开关 / 删除要两步）', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 骨架：归档开关在侧栏（带 aria-pressed），会话行操作由脚本生成
      expect(html).toContain('id="show-archived"')
      expect(html).toContain('aria-pressed="false"')
      // 接线：悬停菜单 + 三项 + 行内改名
      expect(js).toContain('function openRowMenu')
      expect(js).toContain("el('button', 'sessmore', '⋯')")
      expect(js).toContain("el('button', '', '重命名')")
      expect(js).toContain("meta.archived === true ? '取回归档' : '归档'")
      expect(js).toContain('function renameRow')
      expect(js).toContain("el('input', 'sessname')")
      // **删除要两步**：第一次点击只是「武装」，再点才发——不可逆的操作不许一击生效
      expect(js).toContain("删除.getAttribute('data-armed') !== '1'")
      expect(js).toContain("删除.textContent = '确认删除？（不可恢复）'")
      // 三个端点真的被调；归档开关真的改查询串
      for (const path of ['/sessions/rename', '/sessions/archive', '/sessions/delete']) expect(js).toContain(`'${path}'`)
      // 列会话（`G10-39` 起还带增量 revision：同一档筛选时才带 —— 换档必须重取）
      expect(js).toContain("fetch('/sessions?grouped=1' + (showArchived ? '&archived=1' : '') + 带rev)")
      // 点外面 / Esc 收起菜单
      expect(js).toContain('function closeRowMenu')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 20：工作区菜单式切换 + 侧栏按工作区分组（别的根只读，点它=先切根）', async () => {
    const dir = await tempDir()
    // **隔离 HOME**：工作区登记表在 `<HOME>/.config/daluo/` 下，不隔离就会读到**本机真实的**登记表，
    // 于是「活动根排最前」这种断言会被别人的工作区搅乱（同日的教训：碰 HOME 的判据必须先隔离）。
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    // 假 HOME **就设成项目根自己**：这样「允许浏览的根」= [dir]，`POST /workspace` 才能把当前这个根
    // **显式登记**上（2026-09-17 翻面后要两个登记根，而自动登记已经不收临时目录了）。
    // 设成 `dir/home` 时 dir 在允许根之外，显式登记会被那道门 400 拦下。
    process.env.HOME = dir
    process.env.USERPROFILE = dir
    await assertIsolatedHome(dir)
    const h = await startServer(dir)
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 菜单：骨架在 + 读已登记列表 + 「浏览目录…」才是 picker
      expect(html).toContain('id="wsmenu"')
      expect(js).toContain("fetch('/workspaces')")
      expect(js).toContain('function toggleWorkspaceMenu')
      expect(js).toContain("el('button', '', '浏览目录…')")
      expect(js, '点头部项目名开菜单（不再直接弹目录浏览器）').toContain("$('wsgroup').onclick = function () { toggleWorkspaceMenu() }")
      // 分组：走 grouped 端点、活动组在 app、别的根只读且**不给行操作**、点别的根=先切根
      expect(js).toContain("fetch('/sessions?grouped=1'")
      expect(js).toContain('function renderGroup(rows, opts)')
      expect(js).toContain('rememberSession(row.name, opts.root)')
      expect(js).toContain('switchWorkspaceTo(opts.root, row.name)')
      expect(js, '别的根不给行操作（给了也只会 400，那是假按钮）').toContain('if (opts.active === true) {')
      // 端点真答。**顺序有讲究**：先问分组（此时登记表是空的）——这样「列出活动根」这件事
      // 必须由**这一次请求自己**把活动根补登记上（否则切走之后菜单里就再也找不到它了）；
      // 若先问 `/workspaces`，它的补登记会把这个洞盖住（变异②不红就是因为这个）。
      const { realpath } = await import('node:fs/promises')
      const 单组 = (await (await fetch(`${h.base}/sessions?grouped=1`, { headers: { cookie: h.cookie } })).json()) as { groups: { active: boolean; root: string; sessions: unknown[] }[] }
      expect(单组.groups.length).toBe(1)
      expect(单组.groups[0]!.active, '登记表空时也把活动根列出来（否则菜单/分组里连当前都没有）').toBe(true)
      expect(await realpath(单组.groups[0]!.root)).toBe(await realpath(dir))
      // **2026-09-17 翻面**：`dir` 在系统临时目录里 ⇒ **自动登记不收它**（这条规则是事故换来的：
      // 本机真实注册表攒了 143 个测试临时根）。所以「列出活动根」这一半照旧成立（上面的断言），
      // 但「切走之后它还留在菜单里」这一半对临时根**不再成立**——要两个登记根就得**显式**登记：
      // 先显式登记自己那个根（POST /workspace 到活动根 = 登记 + 原地切换），再切到第二个。
      const 自己 = await fetch(`${h.base}/workspace`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify({ path: dir }) })
      expect(自己.status, '显式登记照收（不受临时目录那条限制——那是用户显式挑的项目）').toBe(200)
      // 注意放在**假 HOME 之内**：切换目标要过「允许浏览的根」那道门（缺省 `[$HOME]`），
      // 放到外面会被 400 拦下——那道门是对的，是判据自己站错了地方。
      const 第二 = join(dir, 'home', 'proj2')
      await mkdir(第二, { recursive: true })
      const 切 = await fetch(`${h.base}/workspace`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify({ path: 第二 }) })
      expect(切.status).toBe(200)
      const 分组 = (await (await fetch(`${h.base}/sessions?grouped=1`, { headers: { cookie: h.cookie } })).json()) as { groups: { active: boolean; root: string; exists: boolean; sessions: unknown[] }[] }
      expect(分组.groups.length, '两个根都要在列表里（跨根只读列出）').toBe(2)
      expect(分组.groups[0]!.active, '活动工作区排最前（用户在看的是它）').toBe(true)
      expect(await realpath(分组.groups[0]!.root)).toBe(await realpath(第二))
      expect(分组.groups[1]!.active).toBe(false)
      expect(await realpath(分组.groups[1]!.root), '另一个根也如实列出').toBe(await realpath(dir))
      const 菜单2 = (await (await fetch(`${h.base}/workspaces`, { headers: { cookie: h.cookie } })).json()) as { active: string; workspaces: { root: string; active: boolean }[] }
      expect(await realpath(菜单2.active), '报的就是活动根（macOS 上 /var 与 /private/var 是同一处，按规范路径比）').toBe(await realpath(第二))
      expect(菜单2.workspaces.length, '菜单里两个根都在（两个都是显式登记的）').toBe(2)
      expect(菜单2.workspaces.filter((w) => w.active === true).length).toBe(1)
    } finally {
      await h.close()
      process.env.HOME = realHome
      process.env.USERPROFILE = realUserProfile
    }
  }, 60_000)

  it('★ 判据 19：刷新后回到刚才那个会话（视图态存这台浏览器，找不到就安静停在空态）', async () => {
    const h = await startServer(await tempDir())
    try {
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 选中会话时记住；加载后恢复；「新会话」清掉记忆（那一按的意思就是不再回到它）
      expect(js).toContain("function rememberSession(name, root)")
      expect(js, '记忆连根一起记（文件名跨工作区会重名）').toContain("JSON.stringify({ root: root, name: name })")
      expect(js).toContain("localStorage.getItem('daluo.session')")
      expect(js).toContain("localStorage.removeItem('daluo.session')")
      expect(js).toContain('function restoreSession()')
      // **只在列表里真有它时才订**：会话可能已被删除/归档——那种情况下不许订一个不存在的日志，
      // 也不许报错（安静停在空态并把记忆清掉）
      expect(js).toContain('var 在列表里 = ')
      expect(js, '**根要对上**才恢复（在 daluo 里刷新不该把 changxi 的同名会话捞出来）').toContain("var 根对上 = want.root === ($('wsgroup').title || '')")
      expect(js).toContain('if (根对上 && 在列表里) subscribe(want.name)')
      // 视图态就该是视图态：存 localStorage，**不写进服务端设置**（那是用户的偏好，不是「这台机器看到哪」）
      const prefs = await (await fetch(`${h.base}/settings`, { headers: { cookie: h.cookie } })).json() as { values: Record<string, unknown> }
      expect(Object.keys(prefs.values)).not.toContain('session')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 21：工具卡优先用**工具自带**的人话标题，没给才回退到「从参数猜」', () => {
    const start = UI_JS.indexOf('/* present-core:start')
    const end = UI_JS.indexOf('/* present-core:end */')
    expect(UI_JS.indexOf('/* present-core:start'), '标记必须恰好一处').toBe(UI_JS.lastIndexOf('/* present-core:start'))
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    expect(src.length, '切出来的必须是真源码').toBeGreaterThan(400)
    type Core = { cardTitle: (p: unknown, i: unknown) => string; cardKind: (p: unknown) => string }
    // 借 tool-core 区段里的 toolSummary（同一份字节，判据不另写等价实现）
    const toolCore = UI_JS.slice(UI_JS.indexOf('/* tool-core:start'), UI_JS.indexOf('/* tool-core:end */'))
    const core = new Function(`${toolCore}\n${src}\nreturn { cardTitle: cardTitle, cardKind: cardKind }`)() as Core
    const 参数 = { command: 'npm test' }
    expect(core.cardTitle({ title: '运行命令：npm test', kind: 'shell' }, 参数), '工具有话说 → 听工具的').toBe('运行命令：npm test')
    expect(core.cardTitle(undefined, 参数), '工具没给 → 回退到从参数猜（老行为）').toBe('$ npm test')
    expect(core.cardTitle({ title: '' }, 参数), '空标题不算「有话说」').toBe('$ npm test')
    expect(core.cardKind({ kind: 'shell' })).toBe('shell')
    expect(core.cardKind(undefined)).toBe('')
    expect(core.cardKind({ kind: '' }), '没有 kind 就不显示（不拿工具名冒充类型）').toBe('')
    // **变异对照**：无视工具给的标题（一律自己猜）⇒ 第一条断言必须红
    const 变异 = src.replace("if (present && typeof present.title === 'string' && present.title !== '') return present.title", '')
    expect(变异, '变异必须真的改到源码').not.toBe(src)
    const bad = new Function(`${toolCore}\n${变异}\nreturn { cardTitle: cardTitle }`)() as Core
    expect(bad.cardTitle({ title: '运行命令：npm test' }, 参数)).toBe('$ npm test')
    // 接线：结果到了就换成工具给的标题（并带上 kind）
    expect(UI_JS).toContain('if (card && ev.present !== undefined && ev.present.title)')
    // **节点建了必须真的挂上**：2026-09-17 我改这段时把 `head.appendChild(sumSpan)` 弄丢过一次——
    // 建了没挂 ⇒ 所有工具行的摘要都不显示，而所有文本判据仍然全绿（只有活体看得见）。
    expect(UI_JS, '摘要 span 必须真的 append 到行头').toContain('head.appendChild(sumSpan)')
    expect(UI_JS).toContain("card.card.setAttribute('data-kind', 类)")
  })

  it('★ 判据 26：工具调用**只占一行**（去掉卡片框、展开体走缩进），失败仍吵', () => {
    const html = uiHtml('', '')
    // 取 `.tool{...}` 那条规则：**不许再有边框/底色**（那是"卡片"与"一行"的分界）
    const rule = (() => {
      // 锚点按**行首**匹配：裸 indexOf('.tool{') 会命中 `.kindtag.kt-tool{` 这类更长的选择器
      // （2026-09-17 轨迹区加徽章类时就是这么把这条判据撞红的——红的原因不是工具行有了底色）
      const at = html.indexOf('\n.tool{')
      expect(at, '找不到 .tool 规则').toBeGreaterThan(0)
      return html.slice(at + '\n.tool{'.length, html.indexOf('}', at))
    })()
    expect(rule, '工具行不该有边框（旧版是卡片）').not.toContain('border:1px solid')
    expect(rule, '工具行不该有底色').not.toContain('background:')
    // 阳性对照：**"有面"的东西仍在**——代码块照旧是一块「内容」，别把"工具去框"做成"全局去面"。
    // （用 indexOf 切片取规则体：这里踩过一次"python→文件→正则"三层转义，别再用正则取源码片段）
    const ruleBody = (selector: string): string => {
      const at = html.indexOf('\n' + selector + '{')
      expect(at, `找不到规则 ${selector}`).toBeGreaterThan(0)
      return html.slice(at + selector.length + 2, html.indexOf('}', at))
    }
    // 2026-09-20（spec/web-ui.md 决策 66）翻面：这条原钉 `border:1px solid var(--line)`，
    // 但 dsh 真源的 CodeBlock **全文件没有 border**（`ui-primitives/src/markdown/CodeBlock.module.css:4-18`）——
    // 代码块靠「12px 圆角 + markdown-code-block 专用底」成立，不靠描边。阳性对照换成那两样，
    // 并且**显式断言没有描边**（否则改回描边也没人管）。
    const codeblock = ruleBody('.md .codeblock')
    expect(codeblock, '代码块必须有面（它是"内容"）').toContain('background:var(--daluo-alias-markdown-code-block)')
    expect(codeblock, 'dsh 的 12px 圆角').toContain('border-radius:12px')
    expect(codeblock, 'dsh 的代码块没有描边（改回 1px 边框必须红）').not.toContain('border:1px')
    // 展开体：缩进 + 左侧细线（从属关系），而不是"卡片内的分隔线"
    const bodyRule = (() => {
      const at = html.indexOf('.tool-body{')
      expect(at, '找不到 .tool-body 规则').toBeGreaterThan(0)
      return html.slice(at + '.tool-body{'.length, html.indexOf('}', at))
    })()
    expect(bodyRule).toContain('border-left:2px solid')
    expect(bodyRule).toContain('margin:.1rem 0 .45rem 1rem')
    // 失败仍然吵：错误态把工具名与状态都染红（不改判据 5 的"失败默认展开"那条）
    expect(html).toContain('.tool[data-state="err"] .tname,.tool[data-state="err"] .tstat{color:var(--danger)}')
    // 可点仍然看得出来：hover 有反馈、键盘有焦点环（收起/展开是唯一入口）
    expect(html).toContain('.tool-head:hover{background:var(--soft)}')
    expect(html).toContain('.tool-head:focus-visible{outline:2px solid var(--accent)')
  })

  it('★ 判据 39：设置面板的「目标模式」（缺省关，开了才有目标那一步）', () => {
    const html = uiHtml('', '')
    expect(html).toContain('id="set-goal"')
    expect(html, '两档且缺省高亮"关"').toContain('<button class="seg" data-v="off">关</button><button class="seg" data-v="on">开</button>')
    expect(html, '说明要写清缺省与理由').toContain('缺省关')
    // 接线：读取/应用/写入三处都带上它（漏一处就会"改了没反应"或"刷新回旧值"）
    expect(UI_JS).toContain("goalMode: 'off' }")
    expect(UI_JS).toContain("setSeg('set-goal', prefs.goalMode)")
    expect(UI_JS).toContain('prefs.goalMode = j.values.goalMode')
    expect(UI_JS).toContain('prefs.goalMode = res.j.values.goalMode')
    expect(UI_JS).toContain("segClick('set-goal', 'goalMode')")
  })

  it('★ 判据 38：右侧栏可拖宽（宽度夹取是纯函数；只记这台浏览器；键盘也能调）', () => {
    const start = UI_JS.indexOf('/* dockw-core:start')
    const end = UI_JS.indexOf('/* dockw-core:end */')
    expect(UI_JS.indexOf('/* dockw-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* dockw-core:start'))
    const src = UI_JS.slice(start, end)
    const core = new Function(`${src}\nreturn { clampDockWidth: clampDockWidth }`)() as { clampDockWidth: (px: number, w: number) => number }
    expect(core.clampDockWidth(600, 1600), '区间内原样').toBe(600)
    expect(core.clampDockWidth(10, 1600), '太窄夹到下限（读不了）').toBe(240)
    expect(core.clampDockWidth(1900, 1600), '太宽夹到窗口的 60%（别把对话区挤没）').toBe(960)
    // 语义在 2026-09-18 变严：上限取「窗口 60%」与「可用 − 对话列底线」的**更小者**。
    // 600px 窗口、左栏按 0 算：min(360, 600−320=280) = 280（真实左栏 280 时形态会直接判成占满）
    expect(core.clampDockWidth(400, 600), '窄屏：上限跟着窗口走，且给对话列留底线').toBe(280)
    // 坏值/没存过 ⇒ 落到**缺省宽度**（352 = 22rem，与 CSS 的 var(--dock-w,22rem) 同值），不是 NaN 也不是下限
    expect(core.clampDockWidth(NaN, 1600), '坏值给缺省而不是 NaN').toBe(352)
    expect(core.clampDockWidth(0, 1600), '没存过（0）同样给缺省').toBe(352)

    // 接线：宽度走 CSS 变量、拖拽条与面板同显隐、拖完记住、键盘也能调
    const html = uiHtml('', '')
    expect(html, '右栏：宽度走变量 + 有「可用 − 对话列底线」的上限').toContain(
      'aside.rightdock{--dock-chat-floor:320px;display:flex;flex-direction:column;width:var(--dock-w,22rem)',
    )
    expect(html).toContain('id="fresize"')
    expect(html).toMatch(/id="fresize"[^>]*hidden/)
    expect(html).toContain('.fresize{width:5px')
    expect(html).toContain('cursor:col-resize')
    expect(UI_JS).toContain("document.documentElement.style.setProperty('--dock-w', px + 'px')")
    expect(UI_JS, '收起时（或占满时）拖拽条不留——看不见还能拖的窄缝是假 affordance').toContain("$('fresize').hidden = $('rightdock').hidden || full")
    expect(UI_JS).toContain("localStorage.setItem('daluo.dockW'")
    expect(UI_JS, '键盘也要能调（拖拽不是唯一入口）').toContain("e.key !== 'ArrowLeft' && e.key !== 'ArrowRight'")
    expect(UI_JS).toContain('setupDockResize()')
    // **形态只有一处算**（载入/改窗/收展左栏/切全屏/收起展开/拖完都走 applyDockLayout）——散着必漂移
    expect(UI_JS).toContain('function applyDockLayout()')
    expect(UI_JS, '改窗重算（浏览器放大 ⇒ CSS 视口变窄）').toContain("window.addEventListener('resize', function () { applyUiScale(); applyDockLayout() })")
    // **顺序是承重的**（决策 62）：形态按布局空间的窗口宽判，而缩放决定那个宽度 ⇒ 先缩放再算形态
    expect(UI_JS, '改窗时先重算缩放，再算形态').toContain('applyUiScale(); applyDockLayout()')
    expect(UI_JS, '收展左栏 ⇒ 可用宽度跟着变').toContain("if (typeof applyDockLayout === 'function') applyDockLayout()")
    expect(UI_JS, '载入第一次就定形态').toContain('applyDockLayout() // 形态（并排/占满）与宽度一起定一次')
    // 2026-09-18 决策 62 翻面：视口宽从裸 `100vw` 改成 `--ui-vw`（= 100vw ÷ 缩放）。
    // 裸 100vw 会被 root zoom 再乘一次（实测 150% 下 100vw = 3840、窗口才 2560）⇒ 整页横向溢出。
    expect(UI_JS, '全屏宽度减的是**当前左栏宽**（写死 56 那版左栏展开时必然溢出）').toContain("'calc(var(--ui-vw) - var(--rail-w, 280px))'")
    expect(UI_JS, '窗口装不下两个列时全屏钮收起来（没有可选形态）').toContain("$('dock-full').hidden = 装不下两个")
  })

  it('★ 判据 37：侧栏拖拽排序（移动一格是纯函数；只有活动组能拖；存的是用户动过的顺序）', () => {
    const start = UI_JS.indexOf('/* order-core:start')
    const end = UI_JS.indexOf('/* order-core:end */')
    expect(UI_JS.indexOf('/* order-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* order-core:start'))
    const src = UI_JS.slice(start, end)
    const core = new Function(`${src}\nreturn { reorderNames: reorderNames }`)() as { reorderNames: (n: string[], f: number, t: number) => string[] }
    const base = ['a', 'b', 'c', 'd']
    expect(core.reorderNames(base, 0, 2), '往下拖：插到目标之后').toEqual(['b', 'c', 'a', 'd'])
    expect(core.reorderNames(base, 3, 0), '往上拖：插到目标之前').toEqual(['d', 'a', 'b', 'c'])
    expect(core.reorderNames(base, 1, 1), '拖到自己身上 = 没动（不该产生一次写）').toEqual(base)
    expect(core.reorderNames(base, -1, 2)).toEqual(base)
    expect(core.reorderNames(base, 0, 9)).toEqual(base)
    expect(base, '**不许改原数组**（调用方要拿返回值发给服务端）').toEqual(['a', 'b', 'c', 'd'])

    // 接线：只有活动组可拖、拖拽中有视觉提示、落下即存（以服务端为准：失败如实说并重列）
    expect(UI_JS).toContain('wrap.draggable = true')
    expect(UI_JS).toContain("wrap.setAttribute('data-drop', e.clientY < box.top + box.height / 2 ? 'above' : 'below')")
    expect(UI_JS).toContain('saveOrder(reorderNames(names, from, to))')
    expect(UI_JS).toContain("fetch('/sessions/order'")
    expect(UI_JS).toContain("note('顺序没存上：'")
    // from < to 时要补偿"移除自己让目标前移一位"（不补偿就会少挪一格——这种错很难在眼里看出来）
    expect(UI_JS).toContain('if (from < to) to -= 1')
    const html = uiHtml('', '')
    expect(html).toContain('.sessrow[data-dragging]{opacity:.45}')
    expect(html).toContain('.sessrow[data-drop="above"]{box-shadow:inset 0 2px 0 var(--accent)}')
  })

  it('★ 判据 36：消息动作行里的「分支」——从这条分叉，失败照实转出（core 的锚点提示）', () => {
    // 2026-09-17 翻面：分支是**图标按钮**（dsh .action），文字只留 tooltip
    expect(UI_JS).toContain("iconButton('branch', '从这条消息分叉")
    // 只在**有当前会话**且有 seq 时才给（没有会话时"从这条分叉"没有意义）
    expect(UI_JS).toContain('seq: current !== null && typeof ev.seq === \'number\' ? ev.seq : null')
    expect(UI_JS).toContain('forkAt(opts.seq, e.currentTarget)')
    // **先问合法锚点再切**（消息自己的 seq 不一定能当锚点：它可能紧跟一次还没拿到结果的工具调用），
    // 且锚点判定只有一份（core 的 selfContainedBoundaries 经 /sessions/anchors 给出来，页面不重算）
    expect(UI_JS).toContain("fetch('/sessions/anchors?session='")
    expect(UI_JS).toContain('a <= seq')
    expect(UI_JS).toContain('body: JSON.stringify({ session: session, at: anchor })')
    // 实际切的位置与用户点的那条不一致时**如实说**（悄悄换位置会让人以为切在自己点的地方）
    expect(UI_JS).toContain('实际切在第 ')
    // 前面没有可切的位置也要如实说（不装作成功）
    expect(UI_JS).toContain("note('这条之前还没有可切的位置")
    // 建成即切过去 + 失败如实说（core 的报错里带最近的合法锚点，是可行动信息，不许吞）
    expect(UI_JS).toContain("note('这条分不了：' + (out.j.error")
    expect(UI_JS).toContain('subscribe(res.j.session)')
    // 防连点：请求在飞时禁用那颗按钮
    expect(UI_JS).toContain('btn.disabled = true')
    expect(UI_JS).toContain('btn.disabled = false')
  })

  it('★ 判据 35：语法高亮是**自写词法**（零外部依赖），认不出的语言不着色', () => {
    const start = UI_JS.indexOf('/* hl-core:start')
    const end = UI_JS.indexOf('/* hl-core:end */')
    expect(UI_JS.indexOf('/* hl-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* hl-core:start'))
    const src = UI_JS.slice(start, end)
    type Tok = { t: string; v: string }
    // 这个区段用到页面级的换行常量 `NL`（定义在 md-core，不在本区段内）——把它**喂进去**，
    // 而不是在区段里另写一份（那样就成了两份真相，判据也就测不到真源码了）。
    const core = new Function('NL', `${src}\nreturn { highlight: highlight, hlLangOf: hlLangOf }`)(String.fromCharCode(10)) as {
      highlight: (t: string, lang: string) => Tok[][] | null
      hlLangOf: (l: string) => string | null
    }
    const kinds = (line: Tok[]): string[] => line.map((x) => x.t)
    const textOf = (line: Tok[]): string => line.map((x) => x.v).join('')

    // ts：关键字 / 数字 / 注释 / 字符串四类都命中
    const ts = core.highlight('const n = 42 // 说明\nconst s = "hi"', 'ts')!
    expect(ts.length, '按行切').toBe(2)
    expect(textOf(ts[0]!), '**不许吃掉字符**（着色是"换个画法"，不是重写内容）').toBe('const n = 42 // 说明')
    // 相邻的 plain 会**合并**成一个 token（与 mdInline 同款）——断言带上值，把这层行为也钉住
    expect(ts[0]!.map((x) => x.t + ':' + x.v)).toEqual(['kw:const', 'plain: n = ', 'num:42', 'plain: ', 'com:// 说明'])
    expect(kinds(ts[1]!).filter((k) => k !== 'plain'), '字符串要着色').toContain('str')

    // bash：`#` 是注释（不是 ts 的 `//`）——同一段文本换个语言结论就该变
    expect(kinds(core.highlight('# 注释', 'bash')![0]!)).toEqual(['com'])
    expect(kinds(core.highlight('# 注释', 'ts')![0]!), 'ts 里 # 不是注释').not.toEqual(['com'])

    // 转义引号不许把字符串截断（只看前一个字符是不是反斜杠）
    const esc = core.highlight('const s = "a\\"b"', 'ts')![0]!
    expect(textOf(esc)).toBe('const s = "a\\"b"')
    expect(esc.filter((x) => x.t === 'str').length, '转义引号仍属于同一个字符串 token').toBe(1)

    // 语言别名归一 + **认不出返回 null**（阳性对照：不许假装会高亮）
    expect(core.hlLangOf('TS')).toBe('ts')
    expect(core.hlLangOf('py')).toBe('python')
    expect(core.hlLangOf('yml')).toBe('yaml')
    expect(core.hlLangOf('brainfuck')).toBe(null)
    expect(core.highlight('SELECT 1', 'brainfuck')).toBe(null)
    expect(core.highlight('SELECT 1', '')).toBe(null)

    // 渲染侧：逐行建 span（用 textContent/createTextNode，不拼 HTML），且四类样式都在
    expect(UI_JS).toContain("codeEl.appendChild(el('span', 'hl-' + tk.t, tk.v))")
    // **渲染也要原样画**：上面那些断言只证明"词法没吃掉字符"，渲染里截断 token 一样会丢内容
    // （变异"只画首字符"就是绿的那条）——所以这里断言它逐字画 `tk.v` 本体。
    expect(UI_JS).toContain('createTextNode(tk.v)')
    expect(UI_JS).toContain('var lines = highlight(b.text, b.lang) // 认不出的语言返回 null')
    const html = uiHtml('', '')
    for (const cls of ['.hl-kw{', '.hl-str{', '.hl-com{', '.hl-num{']) expect(html).toContain(cls)
    // 高亮色**不再各写一套**：四类短名是**别名**，值来自 dsh shiki 调色板（--daluo-code-*），
    // 而调色板自己亮暗各一套 ⇒ 暗色仍有自己的高亮色，只是不再重复写在两处。
    expect(html, '短名必须是别名而不是字面色').toContain('--hl-kw:var(--daluo-code-keyword)')
    expect(html).toContain('--hl-num:var(--daluo-code-constant)')
    expect(html, '亮色高亮值').toContain('--daluo-code-keyword:#d6336c')
    expect(html, '暗色高亮值（shiki 暗档）').toContain('--daluo-code-keyword:#faa2c1')
  })

  it('★ 判据 34：会话行菜单里的「分支」（复制成新会话，源原样保留）', () => {
    expect(UI_JS).toContain("el('button', '', '分支（复制成新会话）')")
    expect(UI_JS).toContain("fetch('/sessions/fork'")
    // 建成即**切过去**（分支的意义就是在新的那条上继续），并刷新列表让它显出来
    expect(UI_JS).toContain('subscribe(res.j.session)')
    expect(UI_JS).toContain("'已分支：' + res.j.session")
    // 失败如实说（409 是"正在跑，等这轮结束"——那是可行动的信息，不能吞）
    expect(UI_JS).toContain("note('分支没建成：' + (res.j.error")
    // **2026-09-18 翻面**：动作按钮从两个菜单里各写一遍，收进了共用的 `sessionMenuButtons`
    //（会话头 ⋯ 也要用同一份；各写一遍必漂）。所以顺序与接线改在**构造器内**判：
    // 构造器返回的顺序数组就是菜单顺序，删掉一处 append 也会在这里露出来。
    const at = UI_JS.indexOf('function sessionMenuButtons(meta, onRename)')
    expect(at, '共用构造器在').toBeGreaterThan(0)
    const builder = UI_JS.slice(at, UI_JS.indexOf('\n  }', at))
    const order = (builder.match(/return \[(.*)\]/) ?? [])[1] ?? ''
    expect(order.replace(/\s/g, ''), '顺序：改名 → 分支 → 归档 → 删除（删除不可逆，永远最后）').toBe('改名,分支,归档,删除')
    // 两处菜单都按这个顺序渲染（不再各写一份 append 序列）
    expect(UI_JS, '侧栏行菜单按它渲染').toContain('.forEach(function (b) { menu.appendChild(b) })')
    expect(UI_JS, '会话头菜单按它渲染').toContain('.forEach(function (b) { box.appendChild(b) })')
  })

  it('★ 判据 33：在**存量会话**里说话 = 续跑它（用户实测反馈的真 bug：此前会另开一个新会话）', () => {
    // 接线：发送时按"有没有当前会话"决定文件名——有就沿用，没有才新建
    expect(UI_JS).toContain('var isNew = current === null')
    expect(UI_JS).toContain("var name = isNew ? 's-' + Date.now() + '.jsonl' : current")
    expect(UI_JS).toContain('if (isNew) subscribe(name)')
    // **续跑时不该再编一个 sessionId**（服务端续跑会用日志自己那个；编了反而会让第一次的 id 被改写）。
    // 这里按**位置取片段**而不是整串匹配：那一行里有正则的反斜杠，而 UI_JS 是模板煮过的一道字符串，
    // 在判据里写它要再数一层转义（当天已经在两处栽过），位置断言既躲开转义又能说清"它挂在 isNew 里"。
    const sidAt = UI_JS.indexOf('sessionId: name.replace(')
    expect(sidAt, '续跑/新建那条路上的 sessionId 拼接必须在').toBeGreaterThan(0)
    expect(UI_JS.slice(sidAt - 40, sidAt), '它必须挂在 isNew 条件里（续跑不编 id）').toContain('isNew ?')
    // 阳性对照：空态仍然要新建（别把"续跑"做成"永远复用同一个文件"）
    expect(UI_JS, '空态新建那条路必须还在').toContain("'s-' + Date.now() + '.jsonl'")
    // 提示语随处境变：空态说"这句会开一个新会话"，选了会话说"接着说"
    expect(UI_JS).toContain("'问点什么——这句会开一个新会话")
    expect(UI_JS).toContain("'接着说（发到这个会话里")
    // **连调用点一起断**：只断函数名的话，删掉某一处调用照样绿（当天第二次栽在这上面）
    expect(UI_JS).toContain('syncPlaceholder() // 提示语改成"接着说"')
    expect(UI_JS).toContain('syncPlaceholder() // 初始提示语按')
    // 续跑也要**重开**实时流并断言它是无条件调用（`if (isNew) openLive(...)` 会让续跑看不到流式输出）
    expect(UI_JS).toContain('\n    openLive(name) //')
    expect(UI_JS, '续跑那条路不能被 isNew 挡住').not.toContain('if (isNew) openLive(')
  })

  it('★ 判据 32：会话行状态点（等你拍板 > 运行中 > 不画）', () => {
    const html = uiHtml('', '')
    expect(html).toContain('.dot{width:6px;height:6px')
    expect(html).toContain('.dot.wait{background:var(--warn)}')
    expect(html).toContain('.dot.run{background:var(--accent)')
    expect(html, '运行中的呼吸要在 prefers-reduced-motion 下停').toContain('@media (prefers-reduced-motion: reduce){.dot.run{animation:none}}')
    // 优先级：等拍板压过运行中（要人介入的排前面）；两者都没有 → 不画（不占位）
    expect(UI_JS).toContain("var kind = row.waiting === true ? 'wait' : row.running === true ? 'run' : ''")
    expect(UI_JS).toContain("if (kind === '') return null")
    // **颜色之外要有文字线索**（读屏读得到，且鼠标悬停有说明）——只有颜色就是"看得见的人才知道"
    expect(UI_JS).toContain("d.setAttribute('aria-label', text)")
    expect(UI_JS).toContain("d.title = text")
    // 接线：行里真的挂了、状态变化时会重列（否则点亮的格子不会灭）
    expect(UI_JS).toContain('var dot = statusDot(row)')
    expect(UI_JS).toContain('loadSessions() // 侧栏那格"等你拍板"要及时亮')
  })

  it('★ 判据 31：GFM 表格（模型经常吐表格；此前原样显示竖线）', () => {
    const start = UI_JS.indexOf('/* md-core:start')
    const end = UI_JS.indexOf('/* md-core:end */')
    expect(UI_JS.indexOf('/* md-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* md-core:start'))
    const src = UI_JS.slice(start, end)
    type Seg = { t: string; v: string }
    type Block = { kind: string; head?: Seg[][]; align?: string[]; rows?: Seg[][][]; inline?: Seg[] }
    const core = new Function(`${src}\nreturn { mdParse: mdParse }`)() as { mdParse: (t: string) => Block[] }
    const text = (segs: Seg[]): string => segs.map((x) => x.v).join('')

    // 基本形态 + 对齐（分隔行定义列数与对齐）
    const t1 = core.mdParse('| 名字 | 数量 |\n| --- | ---: |\n| 甲 | 2 |')
    expect(t1.length).toBe(1)
    expect(t1[0]!.kind, '三段应当解析成**一个**表格块').toBe('table')
    expect(t1[0]!.align).toEqual(['', 'right'])
    expect(t1[0]!.head!.map(text)).toEqual(['名字', '数量'])
    expect(t1[0]!.rows!.map((r) => r.map(text))).toEqual([['甲', '2']])

    // 居中 / 左对齐
    expect(core.mdParse('| a |\n| :--: |\n| 1 |')[0]!.align).toEqual(['center'])
    expect(core.mdParse('| a |\n| :-- |\n| 1 |')[0]!.align).toEqual(['left'])

    // 列数按**分隔行**对齐：多的截掉、少的补空（GFM 口径）
    const ragged = core.mdParse('| a | b | c |\n| - | - |\n| 1 |')
    expect(ragged[0]!.head!.length, '表头多出的列按分隔行截掉').toBe(2)
    expect(ragged[0]!.rows![0]!.map(text), '缺的列补空').toEqual(['1', ''])

    // 单元格里仍然走行内（粗体在前几十行里就有）
    expect(core.mdParse('| **粗** |\n| - |')[0]!.head![0]!.some((x) => x.t === 'b'), '单元格内行内格式照常').toBe(true)

    // **阳性对照**：散文里出现竖线（没有分隔行）**不是**表格——只看竖线就会把这类文本吃掉
    const prose = core.mdParse('a | b 这种写法\n下一行也有 | 竖线')
    expect(prose.length).toBe(1)
    expect(prose[0]!.kind).toBe('p')
    // 段落后面接表格：段落必须在这里断开（否则表格被吞进段落文本里）
    const split = core.mdParse('上面是正文\n| a |\n| - |\n| 1 |')
    expect(split.map((b) => b.kind)).toEqual(['p', 'table'])

    // 渲染侧：真的建 table/th/td，且对齐走 class（不用行内 style）
    expect(UI_JS).toContain("el('table', 'mtable')")
    expect(UI_JS).toContain("el('th', cellAlign(b.align[c]))")
    expect(UI_JS).toContain("el('td', cellAlign(b.align[c]))")
    const html = uiHtml('', '')
    expect(html).toContain('.md .mtable{border-collapse:collapse')
    expect(html).toContain('.md .mtable .al-r{text-align:right}')
  })

  it('★ 判据 30：会话顶栏与对话/轨迹页签（会话级控件从全局头部搬进会话自己的栏）', () => {
    const html = uiHtml('', '')
    // **全局头部整个没了**（2026-09-17 骨架对齐）：侧栏全高、会话头在中列——
    // 标题/页签/导出/文件角钮都在会话自己的栏里，模型在 composer、设置在侧栏底、主题在设置面板
    expect(html, '全局 header 不该再存在').not.toContain('<header>')
    const sessBlock = html.slice(html.indexOf('class="sesshead"'), html.indexOf('</div>', html.indexOf('id="tab-traj"')))
    expect(html).toContain('class="sesshead" id="sesshead" hidden')
    // **搬到了会话顶栏**：76px 双行——titleRow（标题簇+右侧动作）在上、页签行（dsh ConversationRoot）在下
    expect(sessBlock, '标题行').toContain('class="titleRow"')
    expect(sessBlock, '标题簇').toContain('class="titleCluster"')
    expect(sessBlock, '右侧动作').toContain('class="headerUtilities"')
    expect(sessBlock, '文件角钮跟进会话头（不再挂在全局条上）').toContain('id="files"')
    expect(sessBlock, '页签容器要在会话顶栏里').toContain('role="tablist"')
    expect(sessBlock).toContain('id="tab-chat" role="tab" aria-selected="true"')
    expect(sessBlock).toContain('id="tab-traj" role="tab" aria-selected="false"')
    expect(sessBlock).toContain('id="title"')
    expect(sessBlock).toContain('id="export" hidden download')
    expect(html).toContain('.tab[aria-selected="true"]{')
    // 全局控件的新家（阳性对照：搬走≠消失）：设置在侧栏底、模型在 composer、主题只留设置面板的分段钮
    expect(html, '设置在侧栏底部（dsh .footArea）').toContain('class="panelRow" id="settings"')
    expect(html, '模型选择在 composer 行里（dsh .select）').toContain('id="model"')
    expect(html, '头部主题快捷钮撤了（改主题走设置面板）').not.toContain('id="theme"')

    // 接线：两个页签各自真调 setMode、aria-selected 由 syncTabs 统一管、顶栏随选中会话显隐
    expect(UI_JS).toContain("$('tab-chat').onclick = function () { setMode('events') }")
    expect(UI_JS).toContain("$('tab-traj').onclick = function () { setMode('trajectory') }")
    // **两个页签都要同步**：只断言其中一个的话，删掉另一个的同步照样绿（判据的洞，当天被变异抓出来）
    expect(UI_JS).toContain("$('tab-chat').setAttribute('aria-selected', mode === 'events' ? 'true' : 'false')")
    expect(UI_JS).toContain("$('tab-traj').setAttribute('aria-selected', mode === 'trajectory' ? 'true' : 'false')")
    expect(UI_JS).toContain("$('sesshead').hidden = false")
    expect(UI_JS).toContain("$('sesshead').hidden = true")
    expect(UI_JS, '旧按钮的绑定要清干净').not.toContain("$('mode')")
  })

  it('★ 判据 29：回合导航条 + 回到最新浮标（刻度按**真实**用户消息数，浮标只在滚上去时出现）', () => {
    const start = UI_JS.indexOf('/* rail-core:start')
    const end = UI_JS.indexOf('/* rail-core:end */')
    expect(UI_JS.indexOf('/* rail-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* rail-core:start'))
    expect(start).toBeGreaterThan(0)
    const src = UI_JS.slice(start, end)
    type Core = { activeTurnIndex: (tops: number[], scrollTop: number) => number; shouldShowToBottom: (atBottom: boolean, overflow: boolean) => boolean }
    const core = new Function(`${src}\nreturn { activeTurnIndex: activeTurnIndex, shouldShowToBottom: shouldShowToBottom }`)() as Core

    // 没有回合就没有 active（返回 -1，调用方据此不给任何刻度上色）
    expect(core.activeTurnIndex([], 0)).toBe(-1)
    const tops = [0, 100, 200]
    expect(core.activeTurnIndex(tops, 0)).toBe(0)
    expect(core.activeTurnIndex(tops, 98), '还差 2px 没到 ⇒ 仍是上一格').toBe(0)
    // 边界（**容差是刻意的**）：差 1px 之内算"到达了"——浏览器给的 rect 有子像素误差，
    // 严格比较会让某几格永远点不亮（第一版判据就是把这个容差当成了 bug，写反了期望）。
    expect(core.activeTurnIndex(tops, 99)).toBe(1)
    expect(core.activeTurnIndex(tops, 99.6)).toBe(1)
    expect(core.activeTurnIndex(tops, 100), '正好到第二轮的顶 ⇒ 第二格亮').toBe(1)
    expect(core.activeTurnIndex(tops, 250), '滚到最后 ⇒ 最后一格亮（不是越界）').toBe(2)

    // 浮标：没得滚不出现、已在底部不出现、滚上去了才出现
    expect(core.shouldShowToBottom(true, true)).toBe(false)
    expect(core.shouldShowToBottom(false, false)).toBe(false)
    expect(core.shouldShowToBottom(false, true)).toBe(true)

    // 接线：容器在（缺省 hidden）、样式在、按真实用户消息建刻度、滚动时更新、active 走 aria-current
    const html = uiHtml('', '')
    expect(html).toContain('id="rail"')
    expect(html).toMatch(/id="rail"[^>]*hidden/)
    expect(html).toContain('id="tobottom"')
    expect(html).toMatch(/id="tobottom"[^>]*hidden/)
    expect(html).toContain('.railmark{')
    expect(html).toContain('.railmark[aria-current="true"]')
    expect(html).toContain('.tobottom{')
    // **按真实用户消息建刻度**（系统注入是 .sysline，不是 .msg.user——别把 harness 的话算成一"轮"）
    expect(UI_JS).toContain("querySelectorAll('.msg.user')")
    expect(UI_JS).toContain('buildRail()')
    expect(UI_JS).toContain("addEventListener('scroll', updateRail)")
    expect(UI_JS).toContain("m.setAttribute('aria-current', i === idx ? 'true' : 'false')")
  })

  it('★ 判据 28：会话统计行——数据全从已收到的事件来（轮/步/tokens/缓存命中），空会话不画', () => {
    // 纯函数区段（判据拿发出去的那段源码跑真输入）
    const start = UI_JS.indexOf('/* stats-core:start')
    const end = UI_JS.indexOf('/* stats-core:end */')
    expect(UI_JS.indexOf('/* stats-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* stats-core:start'))
    expect(start).toBeGreaterThan(0)
    const src = UI_JS.slice(start, end)
    type Core = {
      statPills: (s: { turns: number; steps: number; promptTokens: number; completionTokens: number; cachedTokens: number | null }) => string[]
      fmtTokens: (n: number) => string
    }
    const core = new Function(`${src}\nreturn { statPills: statPills, fmtTokens: fmtTokens }`)() as Core

    // 空会话**不画**（没数据就别占地方——空壳红线）。
    // 注意要挑一个"能分辨"的输入：全 0 时就算没那条守卫，pills 也是空的、输出同样是 []（判据会假绿）。
    // 所以这里用「有 tokens 但没有轮也没有步」（比如从中段跳进来的视图）——那种状态没有可描述的意义。
    expect(core.statPills({ turns: 0, steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null })).toEqual([])
    expect(core.statPills({ turns: 0, steps: 0, promptTokens: 100, completionTokens: 50, cachedTokens: null })).toEqual([])
    // 两枚胶囊（对齐 dsh StatsPills 的「1 turns 10 steps」「297K tok · Cache hit 87%」那种分法）：
    // 左 = 轮/步，右 = tok + 缓存命中
    expect(core.statPills({ turns: 3, steps: 12, promptTokens: 8000, completionTokens: 410, cachedTokens: 6960 })).toEqual([
      '3 轮 · 12 步',
      '8.4K tok · 缓存命中 87%',
    ])
    // **缺项不占位**：provider 没回 cachedTokens ⇒ 不写命中率（不编）；只有轮没有步 ⇒ 不写「0 步」
    expect(core.statPills({ turns: 1, steps: 0, promptTokens: 100, completionTokens: 20, cachedTokens: null })).toEqual(['1 轮', '120 tok'])
    // 人话 token 数三档 + 边界
    expect(core.fmtTokens(999)).toBe('999')
    expect(core.fmtTokens(1234)).toBe('1.2K')
    expect(core.fmtTokens(12345)).toBe('12K')
    expect(core.fmtTokens(2_000_000)).toBe('2.0M')
    expect(core.fmtTokens(0)).toBe('0')
    // **不做 tok/s 是刻意的**（日志里没有 per-request 时间戳，编不出诚实的速率）——
    // 判据用**行为**而不是扫源码：注释里就写着 "tok/s" 这个词，扫子串会误伤解释（同类坑：早先那条
    // 也栽在"注释里的 innerHTML"上）。这里给一个"最诱人算速率"的输入，断言输出里没有速率。
    expect(
      core.statPills({ turns: 5, steps: 20, promptTokens: 500_000, completionTokens: 20_000, cachedTokens: null }),
      '编不出诚实的速率就别写速率',
    ).not.toContain('tok/s')

    // 接线：容器在（缺省 hidden）、三处累加都在、换会话清零、样式在
    const html = uiHtml('', '')
    expect(html).toContain('id="stats"')
    expect(html).toMatch(/id="stats"[^>]*hidden/)
    // 2026-09-17 翻面：一条线改成 dsh StatsPills 的两枚胶囊（13/20 tertiary、圆角 24、tabular-nums）
    expect(html).toContain('.stats{display:flex;justify-content:center;gap:12px;')
    expect(html).toContain('font-variant-numeric:tabular-nums')
    expect(html, '胶囊是 .pill').toContain('.stats .pill{')
    // 连**守卫**一起断（只断 `stats.turns += 1` 的话，去掉 isSystemInjected 判断也照样绿）
    expect(UI_JS).toContain('if (!isSystemInjected(ev.content)) { stats.turns += 1; renderStats() }')
    expect(UI_JS).toContain('stats.steps += 1')
    expect(UI_JS).toContain('addUsage(ev.usage)')
    expect(UI_JS).toContain('resetStats()')
  })

  it('★ 判据 27：跑着的时候有「停止」按钮，且它真接 /interrupt', () => {
    const html = uiHtml('', '')
    expect(html, '停止按钮必须在（缺了就只能等或杀进程）').toContain('id="stop"')
    // **缺省是 hidden**：空闲时点它只会拿到 409——不给假 affordance
    expect(html).toMatch(/id="stop"[^>]*hidden/)
    expect(html).toContain('title="中断这一轮（待发队列不丢')
    // 接线三条：跑起来才显示 / 真发 /interrupt / 失败如实说 / 被中断的 run 如实标注
    expect(UI_JS).toContain("$('stop').hidden = !now")
    expect(UI_JS).toContain("fetch('/interrupt'")
    expect(UI_JS).toContain('停止没生效：')
    expect(UI_JS).toContain("res.j.interrupted === true")
    expect(UI_JS).toContain('已中断这一轮')
  })

  it('★ 判据 24：系统注入的用户消息**不画成人的气泡**（与 core 的前缀同源、判据钉住）', () => {
    // 纯函数区段：判据拿发出去的那段源码跑真输入（前几片的同款做法）
    const start = UI_JS.indexOf('/* sysline-core:start')
    const end = UI_JS.indexOf('/* sysline-core:end */')
    expect(UI_JS.indexOf('/* sysline-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* sysline-core:start'))
    expect(start).toBeGreaterThan(0)
    const src = UI_JS.slice(start, end)
    type Core = { isSystemInjected: (t: unknown) => boolean; SYSTEM_PREFIX: string }
    const core = new Function(`${src}\nreturn { isSystemInjected: isSystemInjected, SYSTEM_PREFIX: SYSTEM_PREFIX }`)() as Core
    // 完成门那句就是真实样本（`completion-guard` 追加的）
    expect(core.isSystemInjected('[system 纠正] 本轮执行了实际动作，却没有显式声明完成')).toBe(true)
    // **阳性对照**：普通用户消息不能被判成注入（否则每个人说的话都被打成系统行）
    expect(core.isSystemInjected('读一下 README.md 的前 5 行')).toBe(false)
    // 边界（**宁可窄**）：前缀带空格，所以用户自己打的 `[system]` 不算注入——别把人打的方括号认成系统行
    expect(core.isSystemInjected('[system]')).toBe(false)
    expect(core.isSystemInjected('[system] 这是啥')).toBe(false)
    expect(core.isSystemInjected('前面提到了 [system 纠正] 吗？')).toBe(false) // 中段出现不算
    expect(core.isSystemInjected(undefined)).toBe(false)
    // **与 core 同源**：页面是独立字符串、import 不了 core，所以这一份复制由判据钉住——
    // core 那边改前缀（或页面自己改）都会让这条红。core 侧的单一来源是 CORRECTION_PREFIX。
    expect(coreExports.CORRECTION_PREFIX).toBe('[system 纠正]')
    expect(core.SYSTEM_PREFIX, '页面判定的前缀必须与 core 的 CORRECTION_PREFIX 同源').toBe(coreExports.CORRECTION_PREFIX.slice(0, '[system '.length))
    expect(coreExports.CORRECTION_PREFIX.startsWith(core.SYSTEM_PREFIX), 'core 的前缀要以页面那个更宽的前缀开头').toBe(true)
    // 接线与样式：分流真的接上、且这一行有自己的样子
    expect(UI_JS).toContain('isSystemInjected(ev.content)')
    expect(UI_JS).toContain("el('div', 'sysline')")
    expect(uiHtml('', ''), '这一行要有自己的样子（左侧色条＋小字标签），CSS 在页面里而不是 UI_JS 里').toContain('.sysline{max-width:52rem;border-left')
  })

  it('★ 判据 25：assistant 正文**不装气泡**（文档式排版），而用户消息仍有气泡', () => {
    const html = uiHtml('', '')
    expect(html).toContain('.msg.assistant{background:none;border:0;padding:0}')
    // 阳性对照：用户气泡必须**还在**（别把「去气泡」做成"所有消息都没背景"——那是另一种错）。
    // 底色从 --user 短名换成 dsh 的 specific-bubble（2026-09-17 外观层第②片），判据跟着翻成更严的：
    // 断言的是**具体那个语义位**，而不是任意一个 var()。
    expect(html).toMatch(/\.msg\.user \.ububble\{[^}]*background:var\(--daluo-specific-bubble\)/)
    // 流式那半截仍要有可辨的样式（它没有时间戳、没有过程卡片，全靠这一小块区分）
    expect(html).toContain('.msg.streaming{')
  })

  it('★ 判据 23：插件行——页面**只画**，值读写都走 /plugin-ui（没有插件就不画那一块）', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = (await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text())
      // 容器在，且缺省是 hidden（没有插件行时整块不出现——空的标题区也是空壳）
      expect(html).toContain('id="plugin-rows"')
      expect(html).toMatch(/id="plugin-rows"[^>]*hidden/)
      const js = (await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text())
      expect(js).toContain("fetch('/plugin-ui')") // 读
      expect(js).toContain("'/plugin-ui', { method: 'POST'") // 写
      expect(js).toContain('renderPluginRows')
      expect(js).toContain('loadPluginRows') // 设置面板打开时现问
      // 页面不认识的行**如实说**，不猜（本片只画两种形状）
      expect(js).toContain('这个控件本页不认')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 22：外观层——品牌/图标/空状态 hero，且**不含任何外部资源**（图标一律内联 SVG）', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 品牌 + 图标（内联 SVG）——品牌在侧栏 logo 行（dsh .logoRow），主题快捷钮已随全局 header 撤掉
      expect(html).toContain('class="logoRow"')
      expect(html).toContain('class="brand"')
      expect(html).toContain('<svg viewBox="0 0 16 16"')
      expect(html, '头部主题钮撤了（改主题走设置面板的三段钮）').not.toContain('id="theme"')
      // ── 品牌标记（大罗祥云，2026-09-17）────────────────────────────────────────
      // 三处（侧栏 logo 行 / 空态 hero / favicon）**逐字同一份几何**，判据按同一段 path 数据钉住；
      // 变体各写一份（甚至只改一个数）都会在这里红。
      expect(html, '侧栏品牌标记（内联 SVG）').toContain('class="brandMark"')
      expect(html, '标记是 32 格画板').toContain(`viewBox="0 0 ${BRAND_MARK_BOX} ${BRAND_MARK_BOX}"`)
      expect(html, '侧栏标记与 brand.ts 同源').toContain(BRAND_MARK_PATH)
      expect(js, 'hero 的标记与 brand.ts 同源（不是另画一份）').toContain(BRAND_MARK_PATH)
      expect(html, '旧的圆脸占位标记已撤').not.toContain('M5 10.5c2-3.5')
      expect(js, 'hero 里空渐变块已撤（那个 div 是壳，没有形）').not.toContain("el('div', 'hero-mark')")
      // favicon：data URI（零请求）+ **自带暗档**（标签条颜色由浏览器定，不是页内 data-theme）
      const iconHref = /<link rel="icon" href="([^"]+)">/.exec(html)?.[1] ?? ''
      expect(iconHref, 'favicon 是内联 data URI').toMatch(/^data:image\/svg\+xml,/)
      const iconSvg = decodeURIComponent(iconHref.replace('data:image/svg+xml,', ''))
      expect(iconSvg, 'favicon 与另外两处同源').toContain(BRAND_MARK_PATH)
      expect(iconSvg, 'favicon 自带暗档').toContain('@media (prefers-color-scheme:dark)')
      expect(iconSvg, '亮档色').toContain(BRAND_FAVICON_LIGHT)
      expect(iconSvg, '暗档色').toContain(BRAND_FAVICON_DARK)
      // 空状态 hero：交代下一步 + 能做什么（对齐 dsh 的「空状态别只是空白」）
      expect(js).toContain('function showHero(headline)')
      expect(js).toContain("showHero('开一个新会话')")
      expect(js).toContain("showHero('开始一个会话')")
      expect(html).toContain('.hero')
      // 2026-09-17 翻面（用户要求与 dsh 保持一致）：hero 从「长段落 + 四颗提示条」改成 dsh 的三件——
      // 品牌 + 一句话 + **两个上下文 chip**（工作区/模型）。提示条与输入框 placeholder 是重复的，撤掉了。
      expect(js, 'hero 里的提问入口').toContain("showHero('开一个新会话')")
      expect(js).toContain("el('div', 'hero-chips')")
      expect(js, '工作区 chip 是入口，不另存状态').toContain("wsChip.onclick = function () { toggleWorkspaceMenu() }")
      // 2026-09-20 翻面（决策 70「hero 单芯片」）：hero 的模型芯片**撤了**——它与 composer 的模型座
      // 是同一控件印两遍，点了只是把焦点扔过去。这条跟着翻成更严的否定式：mdChip 接线与
      // hero-model-chip 异步回填一并不许再出现（契据翻面要全仓翻判据——他们漏了这一处）。
      expect(js, 'hero 模型芯片已撤（决策 70）').not.toContain('mdChip')
      expect(js, 'hero-model-chip 的异步回填补丁一并撤').not.toContain('hero-model-chip')
      expect(js, '旧的提示条已撤').not.toContain("tips.appendChild(el('span', '', t))")
      // **外观不许引入外部资源**（CSP 之外再加一道静态防线）：没有 <img>/背景图/远程字体
      expect(html).not.toMatch(/<img\b/i)
      expect(html).not.toMatch(/url\(\s*['"]?https?:/i)
      expect(html).not.toMatch(/@import/i)
      expect(html, '字体一律系统字体栈').not.toMatch(/fonts\.googleapis|@font-face/i)
      // 圆角按 dsh 的**分档**给（它每个角色一个值，不是单一 --radius）：普通按钮 14、
      // 气泡与 composer 卡片 22、代码块 6、正圆控件（发送/附件/状态点）999、侧栏新会话条 12。
      // 判据断言**具体角色的值**——比"有个 token"严，也比"有个 8px"有意义。
      for (const r of ['border-radius:14px', 'border-radius:22px', 'border-radius:6px', 'border-radius:999px', 'border-radius:12px']) {
        expect(html, r).toContain(r)
      }
      expect(html, '单一 --radius 已退场（圆角按角色分档）').not.toContain('--radius:8px')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 轨迹视图：`/trajectory` 真答**派生投影**（只读、重算、每格带 seq），页面真的接了它', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      // 造一个会话（跑一轮 mock LLM）——轨迹要有东西可派
      const session = 's-traj.jsonl'
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '说句话', logFile: session }),
      })
      const res = await fetch(`${h.base}/trajectory?session=${session}`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      const t = (await res.json()) as { preamble: unknown[]; turns: { fromSeq: number; cells: { kind: string; fromSeq: number }[]; steps: unknown[] }[] }
      expect(t.turns.length).toBe(1) // 一条真实 user 消息 ⇒ 一个回合
      expect(t.turns[0]!.cells.map((c) => c.kind)).toContain('user')
      // **每格只带指针 + 有界摘录**（2026-09-17 翻面：对齐 dsh 的轨迹表后，行要有一行内容可看）：
      // 全文仍不许出现——`label` 是 `shortLabel` 归一过的摘录，不是正文复制品。
      const cells = t.turns[0]!.cells as { label?: string }[]
      expect(cells[0]!.label, 'user 行要有摘录').toBe('说句话')
      // 反例：一条**很长**的正文只许留下有界开头（这条比原来的"一个字符都不许有"更贴合现在的契约）
      expect(JSON.stringify(t).length, '投影体积有界').toBeLessThan(2000)
      // 门与认证：越界 400、无 cookie 401、不存在 404
      expect((await fetch(`${h.base}/trajectory?session=..%2Fx.jsonl`, { headers: { cookie: h.cookie } })).status).toBe(400)
      expect((await fetch(`${h.base}/trajectory?session=${session}`)).status).toBe(401)
      expect((await fetch(`${h.base}/trajectory?session=s-nope.jsonl`, { headers: { cookie: h.cookie } })).status).toBe(404)
      // 页面真的接了它
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      expect(js).toContain("fetch('/trajectory?session='")
      expect(js).toContain('renderTrajectory')
    } finally {
      await h.close()
    }
  }, 60_000)
})

describe('变更条（spec/web-files.md 决策 7，2026-09-17）', () => {
  it('★ 探针判定是纯函数：same/changed/gone/unknown 四档，探不到不谎报', () => {
    const start = UI_JS.indexOf('/* version-core:start')
    const end = UI_JS.indexOf('/* version-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { probeVerdict: probeVerdict }`)() as {
      probeVerdict: (status: number, version: unknown, loaded: unknown) => string
    }
    expect(core.probeVerdict(200, 5, 5)).toBe('same')
    expect(core.probeVerdict(200, 6, 5)).toBe('changed')
    expect(core.probeVerdict(404, undefined, 5)).toBe('gone')
    expect(core.probeVerdict(500, 5, 5), '探针失败 ≠ 文件变更（不吓人）').toBe('unknown')
    expect(core.probeVerdict(200, undefined, 5), '版本没拿到 ≠ 变更').toBe('unknown')
    expect(core.probeVerdict(200, 5, undefined), '没记到打开时的版本 ⇒ 不比对（首帧没回 version 时不出条）').toBe('unknown')
  })

  it('★ 接线：/file 记版本、tool 事件触发探针、/file-version 比对出条（dsh 文案）、重载钮走 openFile', () => {
    // 打开预览时记版本（比对基准）
    expect(UI_JS).toContain('if (typeof j.version === \'number\') ctx.version = j.version')
    // 触发信号：会话里的 tool 事件（模型改文件是主场景——我们没有 fs 监听流，探针就是那座桥）
    expect(UI_JS).toContain("ev.type === 'tool-call' || ev.type === 'tool/result'")
    expect(UI_JS).toContain('scheduleVersionProbe()')
    expect(UI_JS).toContain("fetch('/file-version?path='")
    // 出条与重载（dsh TextPreview 的文案语义；announce 不 apply）
    expect(UI_JS).toContain('文件已更新，当前显示为旧内容。')
    expect(UI_JS).toContain('文件不在了（可能被删或改名），下面还是你打开时的那份。')
    expect(UI_JS).toContain('重新载入')
    expect(UI_JS).toContain('openFile(ctx.path, ctx)')
    // 换预览对象 ⇒ 在飞探针作废（过期应答不画旧文件的条）
    expect(UI_JS).toContain('ctx.seq += 1 // 在飞的探针作废：换预览对象了')
    expect(UI_JS).toContain('if (seq !== ctx.seq || rel !== ctx.path) return')
  })
})

  it('★ 提供方列表：增/改/删/设为当前 + 密钥只写不读 + 每条独立（决策 44）', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    const cfgHome = join(home, 'cfg')
    await mkdir(project)
    const h = await startServer(project, { configHome: cfgHome })
    try {
      const cfgFile = join(cfgHome, 'config.json')
      const post = async (body: unknown) => {
        const r = await fetch(`${h.base}/provider`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
        })
        return { status: r.status, body: (await r.json()) as Record<string, unknown> }
      }
      const get = async () => (await (await fetch(`${h.base}/provider`, { headers: { cookie: h.cookie } })).json()) as {
        providers: { id: string; name: string; baseUrl: string; apiKeySet: boolean; apiKeyHint: string }[]
        activeProviderId: string
      }
      // ① 新增两条：第一条自动成为当前（否则配完还得再点一下）
      const a = await post({ name: '甲', baseUrl: 'https://a.example/v1', apiKey: 'sk-aaaa1111', model: 'ma' })
      expect(a.status).toBe(200)
      expect(a.body.op).toBe('add')
      const b = await post({ name: '乙', baseUrl: 'https://b.example/v1', apiKey: 'sk-bbbb2222' })
      expect(b.body.op).toBe('add')
      let view = await get()
      expect(view.providers).toHaveLength(2)
      expect(view.activeProviderId, '第一条自动成为当前').toBe(view.providers[0]!.id)
      expect(JSON.stringify(view), '全量密钥绝不进响应').not.toContain('sk-aaaa1111')
      expect(view.providers[0]!.apiKeyHint).toBe('1111')
      // ② 设为当前：一条规则（activeProviderId）
      const act = await post({ op: 'activate', id: view.providers[1]!.id })
      expect(act.body.op).toBe('activate')
      view = await get()
      expect(view.activeProviderId).toBe(view.providers[1]!.id)
      // ③ 改：只改名字 ⇒ 那一行的密钥与地址**原样保留**（"保存一次把密钥抹了"不可能发生）
      const upd = await post({ id: view.providers[0]!.id, name: '甲改名' })
      expect(upd.body.op).toBe('update')
      view = await get()
      const first = view.providers.find((p) => p.name === '甲改名')!
      expect(first.baseUrl).toBe('https://a.example/v1')
      expect(first.apiKeySet).toBe(true)
      const onDisk = JSON.parse(await readFile(cfgFile, 'utf8')) as { providers: { apiKey?: string }[] }
      expect(onDisk.providers[0]!.apiKey, '密钥只在盘上').toBe('sk-aaaa1111')
      // ④ 删当前那条 ⇒ 当前落到剩下的第一条（不留悬空 id）
      const victim = view.activeProviderId
      const del = await post({ op: 'remove', id: victim })
      expect(del.body.op).toBe('remove')
      view = await get()
      expect(view.providers).toHaveLength(1)
      expect(view.activeProviderId).toBe(view.providers[0]!.id)
      // ⑤ 校验：空 baseUrl / 非 http / 窗口非正整数 / 改不存在的 id
      expect((await post({ baseUrl: '' })).status).toBe(400)
      expect((await post({ baseUrl: 'ftp://x' })).status).toBe(400)
      expect((await post({ baseUrl: 'https://c/v1', contextWindowTokens: '0' })).status).toBe(400)
      expect((await post({ id: 'nope', name: 'x' })).status).toBe(404)
      expect((await post({ op: 'remove', id: 'nope' })).status).toBe(404)
      // ⑥ 文件模式：含密钥 ⇒ 0600。**Windows 没有 POSIX 权限位**（stat 恒回 0o666 那一族）
      // ——这条只在支持权限位的平台上成立（2026-09-19 如实记：本机 Windows 上必红）
      if (process.platform !== 'win32') {
        const { stat } = await import('node:fs/promises')
        expect((await stat(cfgFile)).mode & 0o777).toBe(0o600)
      }
      // ⑦ 无 cookie → 401
      expect((await fetch(`${h.base}/provider`)).status).toBe(401)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 热替换（决策 43/44）：切到另一条提供方后**下一轮真打到新端点**——不用重启', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    const cfgHome = join(home, 'cfg')
    await mkdir(project)
    // 两个假 provider：谁被调用、请求打到哪个 host，都记下来（这就是「热替换生效」的判据）
    const hits: string[] = []
    const fake = (name: string) => (async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url)
      hits.push(name + ' ' + parsed.host + parsed.pathname)
      // 桩要**按路径分派**：/models 是目录（`{data:[…]}`），其余是补全（choices）
      const body = parsed.pathname.endsWith('/models')
        ? { data: [{ id: 'ma' }, { id: 'mb' }] }
        : { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llmA = new LlmClient({ baseUrl: 'https://a.example/v1', apiKey: 'ka', model: 'ma' }, fake('A'))
    const server = createDaluoServer({ llm: llmA, cwd: project, guardian: false, configHome: cfgHome })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
    })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const post = (body: unknown) => fetch(`${base}/provider`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    })
    try {
      // 存两条：第一条（a.example）自动成为当前 ⇒ 热替换应当立刻指向它
      await post({ name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'ka' })
      const bRes = (await (await post({ name: 'B', baseUrl: 'https://b.example/v1', apiKey: 'kb' })).json()) as { id: string }
      // 切到 B —— **同一个进程**，不重启
      const act = await post({ op: 'activate', id: bRes.id })
      expect(((await act.json()) as { activeProviderId: string }).activeProviderId).toBe(bRes.id)
      const view = (await (await fetch(`${base}/provider`, { headers: { cookie } })).json()) as { runningBaseUrl: string }
      // ① 「当前进程在用」立刻变成新端点
      expect(view.runningBaseUrl).toBe('https://b.example/v1')
      // ② 真跑一轮：LLM 调用打新端点、不再打旧的
      hits.length = 0
      await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify({ prompt: '你好', logFile: 's-hot.jsonl' }),
      })
      expect(hits.some((h) => h.includes('b.example')), '这一轮的模型调用打到新端点：' + JSON.stringify(hits)).toBe(true)
      expect(hits.some((h) => h.includes('a.example')), '没再打旧端点').toBe(false)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }, 60_000)

  it('★ 测连通：不通时**如实转出 provider 的原话**（不吞、不美化）', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    const cfgHome = join(home, 'cfg')
    await mkdir(project)
    const failing = (async () => new Response('{"error":{"message":"invalid api key"}}', { status: 401 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, failing)
    const server = createDaluoServer({ llm, cwd: project, guardian: false, configHome: cfgHome })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
    })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    try {
      // 不通也要 200（"通不通"是**结果**，不是 HTTP 错误）+ ok:false + provider 的原话在里面
      const r = await fetch(`${base}/provider/test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ baseUrl: 'https://bad.example/v1' }),
      })
      expect(r.status).toBe(200)
      const j = (await r.json()) as { ok: boolean; modelsOk: boolean; completionOk: boolean; errors: string[]; ms: number }
      expect(j.ok).toBe(false)
      expect(j.modelsOk, '清单这一步就没过去').toBe(false)
      const allErrors = j.errors.join(' | ')
      expect(allErrors, 'provider 的原话要转出来（这是"为什么不通"的答案）').toContain('invalid api key')
      expect(allErrors, '401 也别被改写成"未知错误"').toContain('401')
      expect(j.errors.length, '"清单失败"与"没型号可探"各自如实记（不合并、不吞）').toBeGreaterThanOrEqual(2)
      // 非法 baseUrl 直接 400（连试都不试）
      const bad = await fetch(`${base}/provider/test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ baseUrl: 'ftp://x' }),
      })
      expect(bad.status).toBe(400)
      // 无 cookie → 401
      expect((await fetch(`${base}/provider/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }, 60_000)

  it('★ 测连通：清单 + 一次最小补全都成了才算「通」；型号按 点名 > 声明 > 首个启用 定', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    const cfgHome = join(home, 'cfg')
    await mkdir(project)
    // 桩按 URL 分派：/models 走 GET（无体），其余 chat completions 走 POST（记体）
    const seen: { url: string; body: Record<string, unknown> | undefined }[] = []
    const stub = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined })
      if (url.includes('/models')) return new Response(JSON.stringify({ data: [{ id: 'first-up' }, { id: 'second-up' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      // 「只列得出模型」的端点：清单好、补全没额度（这正是本片要区分的那个半成品状态）
      if (url.includes('half.example')) return new Response('{"error":{"message":"insufficient quota"}}', { status: 401 })
      // 刻意回**非 SSE 的 200**：走 client.ts 的既有容错（网关不认 stream ⇒ 按非流式解析）——探测照样算通
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi back' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, stub)
    const server = createDaluoServer({ llm, cwd: project, guardian: false, configHome: cfgHome })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
    })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const test = async (body: unknown) => {
      const r = await fetch(`${base}/provider/test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
      })
      return (await r.json()) as {
        ok: boolean; models: string[]; modelsOk: boolean; completionOk: boolean
        probedModel?: string; latencyMs?: number; visionTested?: boolean
        visionAnswer?: string; visionGroundTruth?: string; errors: string[]; ms: number
      }
    }
    try {
      // ① 不给型号 ⇒ 清单第一个，且真发了一次 max_tokens:8 的最小补全
      const j = await test({ baseUrl: 'https://ok.example/v1' })
      expect(j.ok, '清单 + 补全都成 ⇒ 才算通（只列得出模型不算通）').toBe(true)
      expect(j.modelsOk).toBe(true)
      expect(j.models, '清单如实回').toEqual(['first-up', 'second-up'])
      expect(j.completionOk).toBe(true)
      expect(j.probedModel, '不点名 ⇒ 清单第一个').toBe('first-up')
      expect(j.errors, '全成功 ⇒ 一条错都没有').toEqual([])
      expect(typeof j.latencyMs).toBe('number')
      const post = seen.filter((s) => s.body !== undefined).at(-1)!.body!
      expect(post['model']).toBe('first-up')
      expect(post['max_tokens'], '最小补全只要 8 个 token').toBe(8)
      expect(((post['messages'] as { content: unknown }[])[0]!).content, '探的是"能不能出话"，一句话就够').toBe('hi')

      // ② 点名型号优先（表单里那一行也能直接测，不必先保存）
      const j2 = await test({ baseUrl: 'https://ok.example/v1', model: 'second-up' })
      expect(j2.probedModel, '点名的盖过清单第一个').toBe('second-up')

      // ③ vision:true ⇒ 体里带**内置那张图**、max_tokens 放宽到 100、真值随报告回（服务端不判分）
      const j3 = await test({ baseUrl: 'https://ok.example/v1', model: 'second-up', vision: true })
      const vpost = seen.filter((s) => s.body !== undefined).at(-1)!.body!
      expect(JSON.stringify(vpost), '内置 16×16 纯红图真上了线').toContain('data:image/png;base64,')
      expect(vpost['max_tokens'], '一句描述比 "hi" 长').toBe(100)
      expect(j3.visionTested).toBe(true)
      expect(j3.visionGroundTruth, '真值要摆出来给人眼核对').toContain('16×16')
      expect(j3.visionAnswer).toBe('hi back')

      // ④ **只列得出模型不算通**：清单 200 但补全 401 ⇒ `ok` 必须是 false。
      //    这条钉的正是本片要修的那个错——改前「列得出模型」就报「通」，保存后第一次真跑才发现不通。
      //    （写第一版时这里漏了：成功用例里 modelsOk 与 completionOk **都为真** ⇒ `ok = modelsOk` 这种
      //     回退**杀不掉**——变异 M8 当场存活照出来的，补上这条才有区分力。）
      const j4 = await test({ baseUrl: 'https://half.example/v1' })
      expect(j4.modelsOk, '清单这一步确实成了').toBe(true)
      expect(j4.completionOk, '但这把 key 出不了话').toBe(false)
      expect(j4.ok, '只成一半 ⇒ 不算通').toBe(false)
      expect(j4.errors.join(' | '), '上游原话照转').toContain('insufficient quota')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }, 60_000)

  it('★ 测连通：已保存的条目按 声明的型号 > 首个启用 选；拿的是存着的那把 key（表单里是空串 = 不改动）', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    const cfgHome = join(home, 'cfg')
    await mkdir(project)
    await mkdir(cfgHome, { recursive: true })
    // 两条已保存的提供方：甲**声明了**型号；乙没声明（⇒ 取首个启用，跳过 enabled:false 那条）
    await saveUserConfig(configFilePath(cfgHome), {
      providers: [
        {
          id: 'p-jia', name: '甲', baseUrl: 'https://jia.example/v1', apiKey: 'sk-jia',
          model: '声明型号',
          models: [{ name: '被关掉的甲1', enabled: false }, { name: '启用的甲2' }],
        },
        {
          id: 'p-yi', name: '乙', baseUrl: 'https://yi.example/v1', apiKey: 'sk-yi',
          models: [{ name: '被关掉的乙1', enabled: false }, { name: '启用的乙2' }],
        },
      ],
      activeProviderId: 'p-jia',
    })
    const seen: { url: string; auth: string; body: Record<string, unknown> | undefined }[] = []
    const stub = (async (url: string, init: RequestInit) => {
      seen.push({
        url,
        auth: JSON.stringify(init.headers ?? {}),
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
      })
      if (url.includes('/models')) return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, stub)
    const server = createDaluoServer({ llm, cwd: project, guardian: false, configHome: cfgHome })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
    })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const probeModel = async (body: unknown) => {
      const r = await fetch(`${base}/provider/test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
      })
      return (await r.json()) as { ok: boolean; probedModel?: string }
    }
    try {
      // ① 只给 id ⇒ 用这条提供方**声明的**型号（不是清单第一个，也不是「首个启用」的）
      expect((await probeModel({ id: 'p-jia' })).probedModel, '声明的型号优先').toBe('声明型号')
      // ② 表单里点名的那一行盖过声明（「测这一行」的语义）
      expect((await probeModel({ id: 'p-jia', model: '点名的' })).probedModel, '点名的盖过声明的').toBe('点名的')
      // ③ 没声明 ⇒ 首个**启用**的（`enabled:false` 那条要跳过）
      expect((await probeModel({ id: 'p-yi' })).probedModel, '没声明就取首个启用的').toBe('启用的乙2')
      // ④ 打的是这条提供方自己的地址，且用的是**存着的那把 key**（表单里那把是空串，代表"不改动"）
      const hit = seen.at(-1)!
      expect(hit.url, '打到它自己的 baseUrl').toContain('yi.example')
      expect(hit.auth, '拿存着的那把 key（不是被 elide 掉）').toContain('sk-yi')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }, 60_000)

  it('★ 反馈端点：记/撤/读都走 core（薄壳），不合规 400、缺 session 400、无 cookie 401，不合规 400、缺 session 400、无 cookie 401', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      // 造一个会话（跑一轮 mock LLM）
      const session = 's-fb.jsonl'
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '你好', logFile: session }),
      })
      const post = async (body: unknown) => {
        const r = await fetch(`${h.base}/feedback`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
        })
        return { status: r.status, body: (await r.json()) as Record<string, unknown> }
      }
      // 记一条好评
      const rec = await post({ session, kind: 'message', messageSeq: 2, rating: 'positive' })
      expect(rec.status).toBe(200)
      expect(rec.body.op).toBe('record')
      const entries = rec.body.entries as { id: string; messageSeq: number; rating: string }[]
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({ messageSeq: 2, rating: 'positive' })
      // 读回来一致（真相在日志，页面只是持有它）
      const got = await fetch(`${h.base}/feedback?session=${session}`, { headers: { cookie: h.cookie } })
      const gotBody = (await got.json()) as { entries: unknown[] }
      expect(gotBody.entries).toHaveLength(1)
      // 撤回：只标记不再计入，不删历史
      const ret = await post({ session, op: 'retract', id: entries[0]!.id })
      expect(ret.status).toBe(200)
      expect((ret.body.entries as unknown[])).toHaveLength(0)
      // 不合规：缺 rating（core 的原话原样转出，400 不是 500）
      const bad = await post({ session, kind: 'message', messageSeq: 2 })
      expect(bad.status).toBe(400)
      expect(String(bad.body.error)).toContain('rating')
      // 缺 session / 会话不存在
      expect((await post({ kind: 'message', messageSeq: 1, rating: 'positive' })).status).toBe(400)
      expect((await post({ session: 'nope.jsonl', kind: 'message', messageSeq: 1, rating: 'positive' })).status).toBe(404)
      // 无 cookie → 401
      const anon = await fetch(`${h.base}/feedback?session=${session}`)
      expect(anon.status).toBe(401)
    } finally {
      await h.close()
    }
  }, 60_000)

describe('侧栏：死工作区收拢 + 移除登记（2026-09-17 事故的呈现侧）', () => {
  const html = uiHtml('', '')
  // 页面 JS 的**源码原文**（否定式断言读错文件会变成永真的空判据——这一条必须落在 `ui/js.ts` 上）
  const js = UI_RAW.js

  it('★ 「目录不在了」收成一行：计数如实、可展开收起、展开态只在内存（不写偏好）', () => {
    expect(html).toContain('.wsdead{')
    expect(uiJs(), '收拢行的文案带真实条数').toContain("'另有 ' + 死的.length + ' 个工作区目录不在了'")
    expect(uiJs(), '它是按钮 ⇒ 要能展开（aria-expanded 跟着翻）').toContain("head.setAttribute('aria-expanded', 死根展开 ? 'true' : 'false')")
    expect(uiJs(), '点一下展开/收起（重画列表）').toContain('head.onclick = function () { 死根展开 = !死根展开; loadSessions() }')
    expect(uiJs(), '展开态是**页面作用域的变量**（刷新回收起 —— 它是临时想看，不是偏好）').toMatch(/var 死根展开 = false/)
    expect(js, '不许把它写进 localStorage（那不是偏好）').not.toContain("localStorage.setItem('daluo.wsDead")
    // 收拢只对 exists===false 的组；活着的组照旧照常列（阳性对照：别把活组也吞了）
    expect(uiJs(), '分拣：死的收、活的照列').toContain('var 死的 = groups.filter(function (g) { return g !== active && g.exists === false })')
    expect(uiJs()).toContain('活的.forEach(function (g) {')
    expect(uiJs(), '展开后才逐个画').toContain('if (死根展开) 死的.forEach(function (g) {')
  })

  it('★ 工作区菜单能「移除登记」：只给真登记项、当前那条不给、走真端点', () => {
    expect(uiJs(), '只对真登记项（活动根那条是合成的，id 是 active）').toContain("if (w.workspaceId && w.workspaceId !== 'active' && w.active !== true) {")
    expect(uiJs(), '走真端点').toContain("fetch('/workspaces/unregister', { method: 'POST'")
    expect(uiJs(), '删完重画菜单（否则还列着刚删掉的那条）').toContain('toggleWorkspaceMenu(); toggleWorkspaceMenu()')
    expect(uiJs(), '**侧栏列表也要重画**（只重画菜单的话，刚移除的那一组还挂在侧栏里——活体实测）').toContain("toggleWorkspaceMenu(); toggleWorkspaceMenu(); loadSessions()")
    expect(html, '悬停才出现（不占位）').toContain('.wsmenu .wsmrow:hover button.wsmdel')
    expect(html, '选择器要压得过 .wsmenu button（那条更特指）').toContain('.wsmenu button.wsmdel{')
    expect(uiJs(), '移除的是登记、不是目录（提示里说清）').toContain('目录里的会话文件不动')
  })
})

/** 页面脚本（UI_JS）——判据里要看它的形状时用它，别再另读一份。 */
function uiJs(): string {
  return UI_JS
}

describe('斜杠命令的页面侧（spec/commands.md 决策 1 的 UI 批次）', () => {
  const html = uiHtml('', '')

  it('★ 命令行识别：行首 / + 名字形态才走命令；**路径不被误当命令**（真输入，不是字符串比对）', () => {
    const start = UI_JS.indexOf('/* slash-core:start')
    const end = UI_JS.indexOf('/* slash-core:end */')
    expect(start, '取到纯函数区段').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { commandLineOf: commandLineOf, activeCmdName: activeCmdName }`)() as {
      commandLineOf: (t: string) => { name: string; line: string } | null
      activeCmdName: (l: string) => string | null
    }
    // 正例：命令 + 参数、光杆命令
    expect(core.commandLineOf('/title 新名字')?.name).toBe('title')
    expect(core.commandLineOf('/help')?.name).toBe('help')
    expect(core.commandLineOf('/archive')).toMatchObject({ name: 'archive' })
    // **反例（承重）：绝对路径不是命令**——名字规则是小写字母开头，大写字母天然排除
    expect(core.commandLineOf('/Users/zhangzhi/Documents/x.md')).toBe(null)
    expect(core.commandLineOf('/tmp/a.txt 读一下')).toBe(null)
    // 不在行首都不是命令；中文/空也不是
    expect(core.commandLineOf('你好 /help')).toBe(null)
    expect(core.commandLineOf('/')).toBe(null)
    expect(core.commandLineOf('/UPPER')).toBe(null)
    // 菜单 token：只在「还在写名字」时给候选（出现空白 = 已在写参数 ⇒ 收起）
    expect(core.activeCmdName('/ti')).toBe('ti')
    expect(core.activeCmdName('/')).toBe('')
    expect(core.activeCmdName('/title 新名')).toBe(null)
    expect(core.activeCmdName('看 /ti')).toBe(null)
    expect(core.activeCmdName('/Users'), '菜单 token 也要挡大写（否则 /Users 一路列出候选）').toBe(null)
  })

  it('★ 菜单与发送分流：候选来自 /commands、插入名字、发送时不发给模型', () => {
    expect(html, '浮层与 @ 提及同族（同一个 .refs 壳）').toContain('<div class="refs" id="cmds" hidden></div>')
    expect(html, '候选行两栏（名字走代码字体、说明贴右）').toContain('.refrow .cname{')
    expect(html).toContain('.refrow .cdesc{')
    expect(UI_JS, '候选集来自 GET /commands').toContain("fetch('/commands')")
    expect(UI_JS, '**一次拉取后缓存**（命令集是装配期的，不随打字符抖动）').toContain('if (cmdAll !== null) return 画()')
    expect(UI_JS, '插入的是命令名 + 一个空格（参数留给用户）').toContain("ta.value = '/' + cmdList[i].name + ' '")
    expect(UI_JS, '发送分流：形态命中就走命令').toContain('if (cmd !== null) { hideCmds(); return runCommand(cmd.line) }')
    expect(UI_JS, '命令走 POST /command（带当前会话文件名）').toContain("fetch('/command', { method: 'POST'")
    // **结果从事件渲染**（不是发完就地插一行——那行刷新后就没了，而 run/done 与日志同寿）
    expect(UI_JS, 'run 起一行（按 commandId 配对）').toContain('cmdRows[ev.commandId] = cmdText')
    expect(UI_JS, 'done 把结果接到同一行').toContain("target.textContent += ' → ' + line")
    expect(UI_JS, '配不到那一行时如实标出来（不静默丢内容）').toContain("'命令结果（未配到命令行）：' + line")
    expect(UI_JS, '成功路径不再就地插行').not.toContain('appendSystemLine')
    // **没有当前会话时不许瞎发**：命令是对当前会话做的事
    expect(UI_JS, '没有当前会话就不发').toContain("if (current === null) { note('先开一个会话再用命令（命令是对当前会话做的事）'); return }")
    // 键盘：与提及菜单同族（↑↓/Esc/Tab/Enter），且**谁开着归谁**（命令菜单优先）
    expect(UI_JS, '菜单开着时键归它').toContain('if (cmdShown && cmdList.length > 0) {')
    expect(UI_JS).toContain('if (e.key === \'Tab\' || e.key === \'Enter\') { e.preventDefault(); return acceptCmd(cmdIndex) }')
  })
})

describe('会话视图复位（2026-09-17 用户实测：空态带着上一场的残留）', () => {
  it('★ 复位只有一处，且换会话与「＋ 新会话」都走它（散着就一定会再漏）', () => {
    // 用户实测：点「＋ 新会话」后空态上还挂着上一场的「回到最新 ↓」与统计行（2 轮 · 60 步 · 1.5M tok）
    expect(UI_JS, '复位函数在').toContain('function resetSessionView()')
    const start = UI_JS.indexOf('function resetSessionView()')
    const body = UI_JS.slice(start, UI_JS.indexOf('\n  }', start))
    // **按行判、排除注释**：第一版用裸子串，结果「变异成 // resetStats()」照样绿
    //（注释里的那串字面量骗过了断言）——变异对照当场把这个洞抓出来。
    const 有一行 = (needle: string): boolean =>
      body.split('\n').some((line) => {
        const t = line.trim()
        return !t.startsWith('//') && !t.startsWith('*') && t.includes(needle)
      })
    for (const [what, needle] of [
      ['统计清零', 'resetStats()'],
      ['回合导航条', "$('rail').hidden = true"],
      ['回到最新', "$('tobottom').hidden = true"],
      ['任务面板', 'todoList = []; renderTodoDock()'],
      ['待发队列', 'queueItems = []; renderQueue()'],
      ['流式残影', 'dropLive()'],
      ['命令/事件索引表', 'cmdRows = {}'],
    ] as const) {
      expect(有一行(needle), `复位要含 ${what}`).toBe(true)
    }
    const 换会话 = UI_JS.slice(UI_JS.indexOf('function subscribe(name, jumpSeq)'))
    expect(换会话.slice(0, 1200), '换会话走复位').toContain('resetSessionView()')
    const 新会话 = UI_JS.slice(UI_JS.indexOf('function newSession()'))
    expect(新会话.slice(0, 900), '「＋ 新会话」也走复位').toContain('resetSessionView()')
    expect(新会话.slice(0, 900), '新会话不许自己再手动清 stream').not.toContain("stream().textContent = ''")
  })
})

describe('反馈（好评/差评）只落在按钮上，不画对话行（2026-09-17 用户实测）', () => {
  const html = uiHtml('', '')
  it('★ 两种反馈事件都在 render 里 return（不进 meta 行），状态从事件同步，metaOf 不再有反馈分支', () => {
    // 用户实测：点一次好评，对话里就多一行（「反馈：positive」+ 一行裸的 feedback/retracted）。
    // 反馈是**元数据事件**（spec/message-feedback.md：不进上下文、不启动模型），呈现只在按钮上。
    // **按分支切片判**（第一版按"往后 900 字符"判：两次变异都没红——那一段里两个分支的代码互相掩护）
    const 起 = UI_JS.indexOf("if (ev.type === 'feedback/recorded')")
    const 中 = UI_JS.indexOf("if (ev.type === 'feedback/retracted')")
    const 尾 = UI_JS.indexOf("if (ev.type === 'session/created'", 中)
    expect(起, 'render 里有 recorded 分支').toBeGreaterThan(0)
    expect(中, 'render 里有 retracted 分支').toBeGreaterThan(起)
    expect(尾, '两个分支都在兜底 addSeq 之前').toBeGreaterThan(中)
    const recorded = UI_JS.slice(起, 中)
    const retracted = UI_JS.slice(中, 尾)
    expect(recorded, 'recorded 要**真的**把状态记进去（多端/重放不会停在旧结论）').toContain('feedbackList.push({ id: ev.id, kind: ev.kind, messageSeq: ev.messageSeq, rating: ev.rating })')
    expect(recorded, 'recorded 先按 id 去重').toContain('feedbackList.filter(function (e) { return e.id !== ev.id })')
    expect(recorded, 'recorded 更新后重画动作行').toContain('repaintActions()')
    expect(recorded, 'recorded 到此为止（不落到 addSeq 那行）').toContain('return')
    expect(retracted, 'retracted 按 id 摘除').toContain('feedbackList.filter(function (e) { return e.id !== ev.id })')
    expect(retracted, 'retracted 也重画').toContain('repaintActions()')
    expect(retracted, 'retracted 到此为止').toContain('return')
    // **不许再画行**：metaOf 里的反馈分支已删（留着就会有人以为那是"该画的行"）
    expect(UI_JS, 'metaOf 不再有反馈分支').not.toContain("return '反馈：' + (ev.rating")
    // 落盘这件事本身不变（刷新后还在）——只是不再画成对话行
    expect(html).not.toContain('.meta.feedback')
  })
})

describe('收起侧栏 = 折成 56px rail（2026-09-17 用户实测：收起后侧栏还在）', () => {
  const html = uiHtml('', '')
  it('★ 收起要有列宽与控件尺寸（只藏会话区 = 一条 280px 白板，正是用户报的现象）', () => {
    // 用户原话：「点击收起，但侧边栏还在，他应该折叠」——改前只藏了 .regionArea。
    // 取源：dsh SidebarRoot.module.css 的 .collapsed 一族（rail 56 = 36 控件 + 2×10 内边距）。
    // 2026-09-18：宽度走变量（右栏要按「窗口 − 左栏」算可用宽度）⇒ 收起档改的是 --rail-w
    expect(html, 'rail 列宽 56px（走变量）').toContain('aside.collapsed{--rail-w:56px;width:var(--rail-w);padding:18px 10px 6px}')
    expect(html, 'rail 里的控件 36×36').toContain('aside.collapsed .iconButton{width:36px;height:36px;color:var(--daluo-alias-label-primary)}')
    expect(html, 'logo 行按 rail 重排（36px 高、12px 下距）').toContain('aside.collapsed .logoRow{height:36px;padding:0;margin-bottom:12px;justify-content:flex-start}')
    expect(html, '字标退场（只留标记）').toContain('aside.collapsed .logoRow .brand b{display:none}')
    expect(html, '动作行变方块钮（36×36）').toContain('aside.collapsed .navRow{align-self:flex-start;width:36px;height:36px;padding:0;justify-content:center;gap:0}')
    expect(html, '标签与快捷键提示一起退场').toContain('aside.collapsed .navRow .navlabel,aside.collapsed .navRow .navkey{max-width:0;display:none}')
    expect(html, '设置行也成方块').toContain('aside.collapsed .panelRow{width:36px;height:36px;padding:0;justify-content:center}')
    expect(html, '设置文字退场').toContain('aside.collapsed .panelRow>span{display:none}')
    // 标记：文字得包起来才藏得掉（裸文本没法只藏一半）
    // 2026-09-18 翻面：＋ 进了一枚 20px 的圈（对齐 dsh 的按钮形态），文字仍在同一个 span 里可整体退场
    // 2026-09-19 决策 63 翻面：大按钮 → 顶部动作列。rail 里三行各自成 36×36 方块、标签与快捷键退场
    // （原先那对 .newSession/.nslabel 断言被这一对取代；判据钉的还是同一件事：**收起后只剩图标方块**）。
    expect(html, '动作行变方块钮（36×36）').toContain('aside.collapsed .navRow{align-self:flex-start;width:36px;height:36px;padding:0;justify-content:center;gap:0}')
    expect(html, '标签与快捷键提示一起退场').toContain('aside.collapsed .navRow .navlabel,aside.collapsed .navRow .navkey{max-width:0;display:none}')
    expect(html, '字形撑满方块').toContain('aside.collapsed .navglyph{width:20px;height:20px;color:var(--daluo-alias-label-primary)}')
    expect(html, '字形 + 标签是两截（各自可退场）').toContain('class="navglyph"')
    expect(html).toContain('<span class="navlabel">新建会话</span>')
    // 会话区与任务段仍是「收起就不画」（这两条原来就有，别被 rail 改回去）
    expect(html).toContain('aside.collapsed .regionArea,aside.collapsed .taskArea{display:none}')
    expect(UI_JS, '收起是把 class 打进 aside（不是内联样式）').toContain("document.querySelector('aside').className = off ? 'collapsed' : ''")
  })
})

describe('上下文用量芯片（对齐清单第 3 项，2026-09-17）', () => {
  const html = uiHtml('', '')

  it('★ 百分比是纯函数：分子=最近一次请求、夹 0–100、取不到就给 null（不猜数）', () => {
    const start = UI_JS.indexOf('/* ctx-core:start')
    const end = UI_JS.indexOf('/* ctx-core:end */')
    expect(start, '取到纯函数区段').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { ctxPercent: ctxPercent }`)() as { ctxPercent: (u: unknown, w: unknown) => number | null }
    expect(core.ctxPercent(26800, 128000)).toBe(21)
    expect(core.ctxPercent(128000, 128000)).toBe(100)
    expect(core.ctxPercent(200000, 128000), '超了就封顶 100，不印 156%').toBe(100)
    expect(core.ctxPercent(0, 128000)).toBe(0)
    // **取不到就不猜**：窗口缺/为 0/非法、分子缺 → null（页面据此整枚不画）
    for (const [u, w] of [[null, 128000], [26800, null], [26800, 0], [26800, ''], ['x', 128000], [26800, 'abc'], [-1, 128000]] as const) {
      expect(core.ctxPercent(u, w), `(${String(u)},${String(w)}) 要给 null`).toBe(null)
    }
  })

  it('★ 接线：窗口来自 GET /provider（不新增端点）、分子来自事件里的 usage、换会话清分子重取窗口', () => {
    // 2026-09-19 翻面：模型座位从原生 <select> 换成自绘按钮（决策 64 的样式翻面），相邻关系跟着换
    expect(html, '芯片在 composer 右侧、模型座位之前（dsh 同位置）').toContain('<button class="ctxchip" id="ctxchip" hidden></button><button class="modelseat" id="model"')
    expect(html, '缺省不画（hidden）').toContain('.ctxchip{flex:none')
    expect(UI_JS, '窗口走现成端点').toContain("fetch('/provider').then(function (r) { return r.json() }).then(function (j) {")
    expect(UI_JS, '取活动提供方的窗口，缺了退回第一条').toContain('if (active === null && list.length > 0) active = list[0]')
    expect(UI_JS, '窗口**取自活动提供方声明的那个值**（不是别处凑的）').toContain("var w = active === null ? '' : active.contextWindowTokens")
    expect(UI_JS, '空字符串窗口 = 没声明 ⇒ null').toContain("ctxWindow = w === '' || w === undefined || w === null ? null : Number(w)")
    expect(UI_JS, '分子取**最近一次请求**（不是累计）').toContain('if (typeof ev.usage.promptTokens === \'number\') { ctxUsed = ev.usage.promptTokens; renderCtx() }')
    expect(UI_JS, '换会话清分子').toContain('ctxUsed = null; renderCtx()')
    expect(UI_JS, '换会话重取窗口').toContain('loadContextWindow() // 窗口随提供方走：换会话重取（取不到就不画那枚芯片）')
    expect(UI_JS, '首屏取一次').toContain('loadContextWindow() // 首屏就取一次窗口')
    expect(UI_JS, '实测文案（来源说清是哪个数）').toContain("chip.textContent = '上下文 ' + (实测 ? '' : '~') + pct + '%'")
    expect(UI_JS, '实测 title（既有文案原样保留）').toContain("'最近一次请求的上下文 ' + compactTokens(ctxUsed) + ' / 窗口 ' + compactTokens(ctxWindow)")
    expect(UI_JS, '估算 title 标**估算**（别把估的读成实测）').toContain("'估算的上下文压力 ' + compactTokens(used) + ' / 窗口 ' + compactTokens(ctxWindow)")
  })

  it('★ 快照兜底（G7-20，spec/token-meter.md）：无实测时吃 GET /tokens 的估算，换会话清快照', () => {
    expect(UI_JS, '取快照与窗口**同一处**（分开取会让分子分母来自两个会话）').toContain("fetch('/tokens?session=' + encodeURIComponent(want))")
    expect(UI_JS, '分子优先实测、其次快照').toContain('var used = ctxUsed !== null ? ctxUsed : snap')
    expect(UI_JS, '快照缺/坏 ⇒ 不给分子（不猜）').toContain("var snap = ctxSnap !== null && typeof ctxSnap.totalTokens === 'number' ? ctxSnap.totalTokens : null")
    expect(UI_JS, '迟到的快照属于上一个会话 ⇒ 丢掉').toContain('if (current !== want) return')
    expect(UI_JS, '换会话清快照').toContain('\n    ctxSnap = null\n    ctxUsed = null; renderCtx()')
  })
})

describe('System prompt 开关（对齐清单第 4 项，2026-09-17）', () => {
  const html = uiHtml('', '')

  it('★ 内容从事件来（不是重算）、对话顶部一行、折叠态一行字、不画对话行', () => {
    expect(UI_JS, '状态与渲染函数在').toContain('function renderSysPrompt()')
    expect(UI_JS, '内容取事件的 content（**这一轮真的发出去的那一份**）').toContain("sysPrompt = typeof ev.content === 'string' ? ev.content : null")
    expect(UI_JS, '插在对话**顶部**（dsh 的位置）').toContain('stream.insertBefore(box, stream.firstChild)')
    expect(UI_JS, '折叠态一行 + aria-expanded').toContain("head.setAttribute('aria-expanded', sysOpen ? 'true' : 'false')")
    expect(UI_JS, '展开才画全文').toContain("if (sysOpen) box.appendChild(el('pre', 'spbody', sysPrompt))")
    expect(UI_JS, '元信息如实说来源与长度').toContain("'这一轮真的发出去的那一份 · ' + sysPrompt.length + ' 字符'")
    // **不画对话行**（与反馈同一课）：它是元数据，只在那个开关里呈现
    const at = UI_JS.indexOf("if (ev.type === 'prompt/system')")
    expect(at).toBeGreaterThan(0)
    expect(UI_JS.slice(at, at + 260), '分支里直接 return（不落到 addSeq 那行）').toContain('return')
    // 换会话复位（开关收起、内容清空；内容由事件重放填回）
    expect(UI_JS, '复位里清掉').toContain('sysPrompt = null; sysOpen = false; renderSysPrompt()')
    // 样式：顶部一行 + 展开的等宽全文
    expect(html).toContain('.sysprompt{max-width:var(--daluo-chat-content-width)')
    expect(html).toContain('.spbody{margin:6px 0 0;padding:10px 12px;max-height:420px')
    expect(html, '正文走等宽字体').toContain('font:12px/1.6 var(--daluo-font-family-code)')
  })
})

describe('宿主动作：显示工作区 / 用其他应用打开（对齐清单第 5/6 项，2026-09-17）', () => {
  const html = uiHtml('', '')

  it('★ 两颗钮在会话头；应用清单为空就不摆那颗钮（非 macOS 不假装有清单）', () => {
    expect(html, '会话头有「显示工作区」钮').toContain('id="reveal"')
    expect(html, '以及「用其他应用打开」钮（缺省 hidden）').toContain('id="openwith" title="用其他应用打开这个工作区" aria-expanded="false" aria-haspopup="menu" aria-label="用其他应用打开" hidden')
    expect(html, '候选菜单的容器').toContain('<div class="appmenu" id="appmenu" role="menu" hidden></div>')
    expect(UI_JS, '显示工作区 = POST /open-external target=finder').toContain("$('reveal').onclick = function () { openExternal({ target: 'finder' }) }")
    expect(UI_JS, '用其他应用打开 = target=app + 名字取自清单').toContain("openExternal({ target: 'app', app: name })")
    expect(UI_JS, '清单来自 GET /apps 且**一次拉取后缓存**').toContain("if (appList !== null) return Promise.resolve(appList)")
    expect(UI_JS, '清单为空 ⇒ 那颗钮不摆（不摆假按钮）').toContain("$('openwith').hidden = appList.length === 0")
    expect(UI_JS, '失败如实说（启动器原话由服务端带回）').toContain("note('打开失败：' + (res.j.error || '未知错误'))")
    // **首屏就得问清单**：那颗钮的显隐由清单决定，而它缺省 hidden——只在自己被点时再问，就永远点不到
    //（活体验收当场抓到：openwith 一直是 hidden ⇒ 那颗钮根本出不来）。
    expect(UI_JS, '首屏拉清单（不是等它自己被点）').toContain('loadApps()\n  function loadPrefs()')
    expect(UI_JS, '非空清单 ⇒ 让那颗钮出来').toContain("$('openwith').hidden = appList.length === 0")
    // **声明必须先于首屏调用**：`var` 不提升赋值 ⇒ 声明在后时首屏那刻是 undefined，
    // 而守卫写的是 `!== null` ⇒ 首屏那次直接 return，那颗钮永远出不来（活体抓到的坑）。
    const declAt = UI_JS.indexOf('var appList = null')
    const callAt = UI_JS.indexOf('loadApps()\n  function loadPrefs()')
    expect(declAt, '有声明').toBeGreaterThan(0)
    expect(callAt, '有首屏调用').toBeGreaterThan(0)
    expect(declAt, '声明要在首屏调用**之前**').toBeLessThan(callAt)
    expect(UI_JS, '点外面收起菜单').toContain("box.hidden = true; $('openwith').setAttribute('aria-expanded', 'false')")
    expect(html, '菜单贴着那颗钮弹（headerUtilities 是定位上下文）').toContain('.headerUtilities{position:relative;')
    expect(html, '菜单同皮（白底/描边/圆角）').toContain('.appmenu{position:absolute;z-index:12;')
    // **落点相对定位祖先**（不是视口）：第一版拿 getBoundingClientRect 的视口坐标去设 left/top，
    // 菜单整块被推到屏幕外（活体实测：候选渲染了 98 条却看不见）。真数字判据：
    const start = UI_JS.indexOf('/* menu-pos-core:start')
    const end = UI_JS.indexOf('/* menu-pos-core:end */')
    expect(start, '取到落点纯函数').toBeGreaterThan(0)
    const pos = new Function(`${UI_JS.slice(start, end)}\nreturn { menuOffset: menuOffset }`)() as {
      menuOffset: (b: { right: number; bottom: number }, h: { left: number; top: number }, w: number) => { left: number; top: number }
    }
    // 钮在视口 x=1202（祖先左缘 1120）⇒ left 必须是相对祖先的 1202+14-1120-200 = -104 ⇒ 夹到 0
    expect(pos.menuOffset({ right: 1216, bottom: 39 }, { left: 1120, top: 12 }, 200)).toEqual({ left: 0, top: 33 })
    // 祖先就在视口原点时，两者等价（对照组：说明差别只在"参照物"）
    expect(pos.menuOffset({ right: 1216, bottom: 39 }, { left: 0, top: 0 }, 200)).toEqual({ left: 1016, top: 45 })
  })
})

describe('动作行反馈 + 任务面板 dock（2026-09-18 用户实测）', () => {
  const html = uiHtml('', '')

  it('★ 复制反馈不许吃掉图标；图标钮有按下/键盘焦点反馈；任务面板是"嵌住"的形状', () => {
    // ① 复制那一下：改前 btn.textContent = '已复制' 把 SVG 冲掉，还原时 was 是空串 ⇒ 图标与文字一起消失
    expect(UI_JS, '图标钮里有一格反馈文字位').toContain("var say = el('span', 'actsay')")
    expect(UI_JS, '反馈切的是那一格（不碰 textContent）').toContain("var tag = btn.querySelector('.actsay')")
    // **图标的显隐必须走 CSS**：SVGElement 没有 hidden 的 IDL 属性 ⇒ `svg.hidden = true` 只挂了个
    // 无害的 JS 属性、图标照画（活体实测：反馈态里图标与「已复制」并排显示）。所以断言 CSS 规则 + 反面。
    expect(html, '反馈态由 CSS 收起图标').toContain('.actions .act.saying svg{display:none}')
    // 反面判据要**抓得住任何形态**：第一版只禁 `icon.hidden = true` 这个拼法，
    // 换成 `btn.querySelector('svg').hidden = true` 就漏了（变异当场证明）。
    expect(UI_JS, '不许再用 svg.hidden 那条无效路径').not.toMatch(/(icon|querySelector\('svg'\))\.hidden\s*=/)
    expect(UI_JS, '复位徽标一起摘').toContain("btn.classList.remove('saying')")
    // 反面：不许再出现"把图标钮的文字内容整个换掉"那种写法
    expect(UI_JS, "旧的 btn.textContent = label 写法要绝迹").not.toContain('btn.textContent = label\n      setTimeout')
    // ② 三态反馈：悬停本来就有，按下与键盘焦点是这次补的
    expect(html, '按下有反馈').toContain('.actions .act:active{background:var(--daluo-alias-interactive-bg-active)')
    expect(html, '键盘焦点有环').toContain('.actions .act:focus-visible{outline:2px solid var(--daluo-alias-label-secondary)')
    expect(html, '反馈态从圆钮变药丸（放得下"已复制"）').toContain('.actions .act.saying{width:auto;')
    // ③ 任务面板：逐字对 dsh QueueDock 的 .dock/.panel ——只圆上两角、不带下边、负 3px 塞到卡下
    const cssText = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'))
    const rule = (sel: string): string => {
      const at = cssText.indexOf('\n' + sel + '{')
      expect(at, `找得到规则 ${sel}`).toBeGreaterThan(0)
      return cssText.slice(at + sel.length + 2, cssText.indexOf('}', at))
    }
    const dock = rule('.tododock')
    expect(dock, '只圆上两角').toContain('border-radius:12px 12px 0 0')
    expect(dock, '不带下边描边').toContain('border-bottom:0')
    expect(dock, '塞到输入卡下面 3px（上游 tuck 3px under the input card）').toContain('margin:0 auto -3px')
    expect(dock, '改前的四角全圆要绝迹').not.toContain('border-radius:12px;')
  })
})

describe('会话头「更多」菜单（对齐清单第 7 项，2026-09-18）', () => {
  const html = uiHtml('', '')

  it('★ ⋯ 在会话头；动作与侧栏行菜单**共用同一个构造器**；改名落在标题行内、不弹原生 prompt', () => {
    expect(html, '会话头有 ⋯ 钮').toContain('id="more" title="更多会话操作（重命名 / 分支 / 归档 / 删除）"')
    expect(html, '菜单容器在').toContain('<div class="sessmenu headmenu" id="headmenu" role="menu" hidden></div>')
    expect(UI_JS, '点 ⋯ 开菜单').toContain("$('more').onclick = function (e) { e.stopPropagation(); openHeaderMenu() }")
    // **共用构造器**：两处都调 sessionMenuButtons（各写一遍必漂）
    const calls = (UI_JS.match(/sessionMenuButtons\(/g) ?? []).length
    expect(calls, '定义 1 处 + 调用 2 处').toBe(3)
    expect(UI_JS, '侧栏行菜单走它').toContain('sessionMenuButtons(meta, function () { renameRow(row, meta) })')
    expect(UI_JS, '会话头菜单走它').toContain('sessionMenuButtons(meta, renameTitle).forEach')
    // 四项动作就在那个构造器里（会话头不另立一套）
    const at = UI_JS.indexOf('function sessionMenuButtons(meta, onRename)')
    const body = UI_JS.slice(at, UI_JS.indexOf('\n  }', at))
    for (const label of ["'重命名'", "'分支（复制成新会话）'", "'归档'", "'删除'"]) {
      expect(body, `构造器含 ${label}`).toContain(label)
    }
    // 删除仍是两步（不可逆不许一击生效）——抽出来后这条也在构造器里
    expect(body, '删除要两步').toContain("删除.getAttribute('data-armed') !== '1'")
    // 改名落标题行、Enter 提交 / Esc 取消 / 失焦提交（与侧栏行内改名同款；**不弹原生 prompt**）。
    // **断言要收进 renameTitle 的函数体**：那几个字面量在侧栏的 renameRow 里也有一份，
    // 用全局 toContain 会被另一处骗过（把这里的 Esc 改成"一律提交"，全局断言照样绿——变异当场证明）。
    const rnAt = UI_JS.indexOf('function renameTitle()')
    expect(rnAt, '标题行内改名在').toBeGreaterThan(0)
    // 切片终点用**已知的下一段标记**（别用「第一个 \n  }」——函数体里有嵌套块，
    // 那个朴素切法会切到中间，判据就变成在看半截代码）
    const rnEnd = UI_JS.indexOf('/* menu-pos-core:start', rnAt)
    expect(rnEnd, 'renameTitle 后面紧跟落点区段').toBeGreaterThan(rnAt)
    const renameBody = UI_JS.slice(rnAt, rnEnd)
    expect(renameBody, '换成输入框再换回来').toContain('host.replaceWith(input)')
    expect(renameBody, 'Enter 提交').toContain("if (e.key === 'Enter') { e.preventDefault(); done(true) }")
    expect(renameBody, 'Esc 取消').toContain("if (e.key === 'Escape') { e.preventDefault(); done(false) }")
    expect(renameBody, '失焦即提交').toContain('input.onblur = function () { done(true) }')
    expect(renameBody, '提交走 /sessions/rename').toContain("fetch('/sessions/rename'")
    expect(UI_JS, '不许用原生 prompt（样式不可控、还挡整页）').not.toContain('window.prompt(')
    expect(html, '标题输入长得像标题').toContain('.titlerename{font:inherit;')
    // 点外面收起（与另外两个浮层同款）
    expect(UI_JS, '点外面收起').toContain("hm.hidden = true; $('more').setAttribute('aria-expanded', 'false')")
    // 落点仍走那个纯函数（相对定位祖先）；2026-09-18 决策 62：两个矩形先除回布局空间
    expect(UI_JS).toContain("var off = menuOffset(toLayoutRect($('more').getBoundingClientRect())")
  })
})

describe('权限档芯片（对齐清单第 2 项，2026-09-18）', () => {
  const html = uiHtml('', '')

  it('★ 芯片在 composer 左侧；取值链「会话事件 ?? 启动缺省」；用户双向切、下一次请求生效', () => {
    expect(html, '芯片在 composer 的 tools 组里（dsh Access mode 位）').toContain('<div class="tools"><button class="accesschip" id="accesschip" hidden></button>')
    expect(html, '缺省不画（不知道档位就不假装）').toContain('.accesschip{flex:none;')
    // **按函数体判**：`var eff = …` 这个字面量在 renderAccess / renderAccessMenu 里各有一份，
    // 用全局 toContain 会被另一处骗过（把芯片那处的会话档优先级改掉，全局断言照样绿——变异当场证明）。
    const raAt = UI_JS.indexOf('function renderAccess()')
    const raBody = UI_JS.slice(raAt, UI_JS.indexOf('\n  }', raAt))
    expect(raBody, '会话事件优先，否则落在启动缺省档').toContain('var eff = accessProfile === null ? envProfile : accessProfile')
    expect(UI_JS, '启动缺省档来自 /settings').toContain("envProfile = typeof j.profile === 'string' ? j.profile : null")
    expect(UI_JS, '两个都叫不出就不画').toContain("if (eff === null) { chip.hidden = true; chip.textContent = ''; return }")
    // 事件回放收集（不画对话行——元数据只喂芯片）
    const at = UI_JS.indexOf("if (ev.type === 'policy/profile')")
    expect(at).toBeGreaterThan(0)
    // **按分支边界切**（不是固定 260 字符窗口）：窗口式切片会被「同一个分支里多加几行」挤爆，
    // 报的是「分支里没有 return」这种看似严重的假红（2026-09-18 加计划模式指示时当场踩到）。
    const branchEnd = UI_JS.indexOf('\n      }', at)
    const evBranch = UI_JS.slice(at, branchEnd > at ? branchEnd : at + 400)
    expect(evBranch, '分支里直接 return（不落到 addSeq）').toContain('return')
    // **真的把事件里的档位记下来**（第一版只断言了"那个分支有 return"，把赋值改成 null 也不红——变异证明）
    expect(evBranch, '记下事件里的档位').toContain("accessProfile = typeof ev.profile === 'string' ? ev.profile : null")
    // 三项菜单 + 当前档标记 + 那句口径（双向 / 只能申请往高 / 下一次请求生效）
    expect(UI_JS, '三项').toContain("var order = ['read-only', 'workspace', 'danger-full']")
    expect(UI_JS, '当前档有标记').toContain("b.setAttribute('aria-current', p === eff ? 'true' : 'false')")
    expect(UI_JS, '说清用户可双向、模型只能往高').toContain('用户可双向切；模型自己只能申请往高切（需你批准）')
    expect(UI_JS, '说清生效时机（HTML 里不能留 markdown 星号）').toContain('切完下一次请求生效。')
    // **向上开的落点是纯函数**（fixed ⇒ 视口坐标）：第一版给这个菜单设 bottom，
    // 而它的定位祖先是页面顶部那行 ⇒ 菜单被摆到视口上方（实测 y=-171，整块看不见）。
    const upAt = UI_JS.indexOf('/* menu-pos-core:start')
    const upEnd = UI_JS.indexOf('/* menu-pos-core:end */')
    const pos = new Function(`${UI_JS.slice(upAt, upEnd)}\nreturn { menuOffsetUp: menuOffsetUp }`)() as {
      menuOffsetUp: (b: { left: number; top: number }, h: number, w: number) => { left: number; bottom: number; width: number }
    }
    // 芯片在 (400, 743)、视口高 800 ⇒ 菜单左缘贴芯片左缘、底边在芯片上方 6px
    expect(pos.menuOffsetUp({ left: 400, top: 743 }, 800, 208)).toEqual({ left: 400, bottom: 63, width: 208 })
    expect(UI_JS, '点一项就落事件').toContain("fetch('/session-profile', { method: 'POST'")
    expect(UI_JS, '失败如实说').toContain("note('切档失败：' + (res.j.error || '未知错误'))")
    // 没有当前会话时不假装能切（档位是会话级的）
    expect(UI_JS, '没会话就说清').toContain("note('先选一个会话再切权限档（档位是会话级的）')")
    // 换会话复位（事件重放会填回来）
    expect(UI_JS, '复位里清掉').toContain("accessProfile = null; accessOpen = false; $('accessmenu').hidden = true; renderAccess()")
    // 点外面收起
    expect(UI_JS).toContain("am.hidden = true; accessOpen = false; renderAccess()")
    // 设置页那行文案**翻面**：原来写「网页里不给改」——现在会话内可以切
    expect(html, '设置页不再说"不给改"').not.toContain('网页里不给改')
    // 标签仍是两字「权限档」（设置面板行标签的判据钉的是这个），限定词进说明里
    expect(html, '说明里点出这是启动缺省那一档').toContain('<strong>启动缺省</strong>那一档')
    expect(html, '并指向 composer 的芯片').toContain('会话内可以在 composer 的芯片上切')
  })

  it('★ 页脚版本描述：`daluo v<版本>`（宿主注入；缺省不显示——server 包版本不是用户跑的版本）', () => {
    expect(uiHtml('', ''), '缺省不显示（宁可空着，也不报一个错的数）').toContain('id="appver"')
    expect(uiHtml('', '')).not.toContain('daluo v')
    const html = uiHtml('', '', '9.9.9')
    expect(html).toContain('daluo v9.9.9')
    // 版本是注入值：注入什么显示什么（走转义，不拼 HTML）
    expect(uiHtml('', '', '<b>')).toContain('daluo v&lt;b&gt;')
  })

  it('★ 人格页是卡片网格（逐字对 dsh「Agent 预设」）：圆角卡片 / 虚线新建卡 / 文字链操作', () => {
    const html = uiHtml('', '')
    // 网格容器 + 分组标题（已安装 / 自定义）
    expect(html).toContain('id="persona-list" class="persona-grid"')
    expect(html, '分组标题').toContain('class="persona-section">已安装')
    expect(html, '自定义分组').toContain('class="persona-section">自定义')
    // 「自定义」两张虚线卡片（不再是行式按钮）
    expect(html).toContain('class="persona-newcard" id="persona-new"')
    expect(html).toContain('class="persona-newcard" id="persona-agent"')
    expect(html, '卡片动作容器').toContain('class="persona-actions"')
    // 渲染是建卡片节点（零字符串注入路径）：名字/徽标/路径/文字链
    expect(UI_JS).toContain("el('div', 'persona-card' + (p.current ? ' is-current' : ''))")
    expect(UI_JS).toContain("el('span', 'persona-tag current', '当前默认')")
    expect(UI_JS).toContain("el('div', 'persona-path', p.file)")
    expect(UI_JS).toContain("el('button', 'persona-link', '设为默认')")
    expect(UI_JS).toContain("el('span', 'persona-link is-on', '当前生效')")
    // 页面文案是给用户看的：只留「新会话生效」，不暴露设置键名 / CLI 命令（内部机制归文档）
    expect(html, '不写设置键名').not.toContain('agent.personaFile')
    expect(html, '不写 CLI 命令').not.toContain('daluo persona install')
  })

  it('★ 设置面板逐字对 dsh「设置」模态框：左导航（标题 + 分组 + 图标行）+ 内容区 header 标题', () => {
    const html = uiHtml('', '')
    // 左导航：标题 / 分组小标题 / 四项各带图标（SVG，不是纯文字行）
    expect(html).toContain('class="setnavtitle">设置')
    expect(html).toContain('class="setgrouphead">配置')
    for (const id of ['general', 'models', 'plugins', 'persona']) {
      expect(html).toContain(`id="setnav-${id}"`)
    }
    const icons = html.match(/<svg viewBox="0 0 16 16"/g) ?? []
    expect(icons.length, '导航四项至少四个图标').toBeGreaterThanOrEqual(4)
    // 内容区 header：页标题在左、动作在右（标题不再在页内重复）
    expect(html).toContain('id="set-title"')
    expect(html).toContain('id="settings-open-config"')
    expect(UI_JS, '页标题跟着导航走').toContain("$('set-title').textContent = SET_TITLES[name]")
    expect(UI_JS, '打开配置文件如实说路径（不伪造能力）').toContain("$('settings-open-config').onclick")
  })
})
