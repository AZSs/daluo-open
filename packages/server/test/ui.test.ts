import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { UI_JS } from '../src/ui.ts'

/**
 * Web UI 第一片（spec/web-ui.md）：页面与脚本真的发得出来、**真的接了那几个端点**、
 * 且**结构上不可能**偷偷联网或注入（零外部引用 / 零 innerHTML / CSP）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ui-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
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
      expect(await res.text()).toContain('/ui.js')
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
      expect(js).toContain("fetch('/sessions')") // 列会话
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

  it('★ 判据 3+4：**零外部引用**、**零 innerHTML**（结构门，不靠 CSP 兜）', async () => {
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      for (const [what, text] of [['html', html], ['js', js]] as const) {
        expect(text, `${what} 不得有外部地址`).not.toMatch(/https?:\/\//)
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
      // 分组头是按钮语义（键盘可达 + aria-expanded），收起态由 CSS 藏列表
      expect(html).toContain('id="wsgroup" role="button" tabindex="0" aria-expanded="true"')
      expect(html).toContain('aside.collapsed #sessions')
      expect(html).toContain('id="new-session"')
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
      // 面板骨架是**真的**（有树容器与预览容器），不是占位
      expect(html).toContain('id="files-panel"')
      expect(html).toContain('id="ftree"')
      expect(html).toContain('id="fview"')
      expect(html).toContain('id="files-close"')
      expect(html).toContain('aria-controls="files-panel"')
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

  it('★ 结构门：发出去的 `/ui.js` **必须先能解析**（它是字符串，编译器不管它）', () => {
    // 为什么单列一条：UI_JS 是 TS 模板字面量里的**字符串**——编译期只检查外层 TS，不检查这段 JS，
    // 而所有「必须包含某段源码」的判据都只看子串，**一个语法错误能让整页脚本静默失效却依然全绿**。
    // 实战（2026-09-16）：面板代码里写了 '\n'，被模板煮成真换行、把字符串截断；判据全绿，
    // 是浏览器里「点了没反应」才暴露的。
    expect(() => new Function(UI_JS)).not.toThrow()
    // 阳性对照：这条断言必须**能红**（不是恒绿的摆设）
    expect(() => new Function(`${UI_JS}\nfunction (`)).toThrow()
  })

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
      // **每格只带指针**：投影里不得出现事件正文（那是第二真相的最后一道闸）
      expect(JSON.stringify(t)).not.toContain('说句话')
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
