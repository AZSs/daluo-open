import { existsSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { UI_JS } from '../src/ui.ts'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话全文检索（spec/session-search.md）。两条判据最要紧：
 * ① 命中的 `seq` **真的指向那条事件**（把日志读回来核对）——检索结果必须能落到真相上；
 * ② 索引**可丢弃**（C1）：删掉索引库文件，召回不回退（回落扫描）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-search-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好，我记下了。' } }] }),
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

interface Hit { file: string; seq: number; role: string; snippet: string; ts: string; score: number }
async function search(h: { base: string; cookie: string }, q: string, extra = ''): Promise<{ status: number; body: { hits?: Hit[]; filesScanned?: number; skipped?: string[]; error?: string; code?: string } }> {
  const res = await fetch(`${h.base}/search?q=${encodeURIComponent(q)}${extra}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as { hits?: Hit[]; filesScanned?: number; skipped?: string[] } }
}

async function chat(h: { base: string; cookie: string }, prompt: string, logFile: string): Promise<void> {
  await fetch(`${h.base}/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify({ prompt, logFile, sessionId: logFile.replace(/\.jsonl$/u, '') }),
  })
}

describe('会话全文检索（spec/session-search.md）', () => {
  it('★ 判据 1：命中的 seq **真的指向那条事件**（读回日志核对角色与时间戳）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      await chat(h, '苹果派怎么做？这是独一份的标记词。', 's-a.jsonl')
      await chat(h, '香蕉面包怎么做？', 's-b.jsonl')
      const res = await search(h, '苹果派')
      expect(res.status).toBe(200)
      const hits = res.body.hits ?? []
      const hit = hits.find((x) => x.role === 'user')
      expect(hit, '用户消息里应命中').toBeTruthy()
      expect(hit!.file).toBe('s-a.jsonl')
      expect(hit!.snippet).toContain('苹果派')
      // **落到真相**：把日志读回来，按 seq 找到那条事件，核对类型/时间戳一致
      const raw = await readFile(join(dir, '.daluo', 'sessions', 's-a.jsonl'), 'utf8')
      const ev = raw.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l) as { seq: number; type: string; ts: string; content?: string })
        .find((e) => e.seq === hit!.seq)
      expect(ev?.type).toBe('message/user')
      expect(ev?.ts).toBe(hit!.ts)
      // 响应里不得有绝对路径
      expect(JSON.stringify(res.body)).not.toContain(dir)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 2：正文口径——**工具输出不参与检索**（只搜 user 文本 / assistant 文本块）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      await chat(h, '普通一句话。', 's-c.jsonl')
      // 往同一个日志里追加一条真事件：标记词**只出现在 tool/result 的 output 里**
      const file = join(dir, '.daluo', 'sessions', 's-c.jsonl')
      const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim() !== '')
      const last = JSON.parse(lines[lines.length - 1]!) as { seq: number; sessionId: string }
      await appendFile(file, JSON.stringify({
        sessionId: last.sessionId, seq: last.seq + 1, ts: new Date().toISOString(),
        type: 'tool/result', toolCallId: 'call_x', output: '开关阀专用的标记词ZWQ',
      }) + '\n')
      const toolOnly = await search(h, 'ZWQ')
      expect(toolOnly.body.hits ?? [], '工具输出不该被检索到').toEqual([])
      // **思维链同样不参与检索**（spec/session-event.md 演进：reasoning 分片落日志了，但它不是正文）
      const lines2 = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim() !== '')
      const last2 = JSON.parse(lines2[lines2.length - 1]!) as { seq: number; sessionId: string }
      await appendFile(file, JSON.stringify({
        sessionId: last2.sessionId, seq: last2.seq + 1, ts: new Date().toISOString(),
        type: 'message/assistant',
        content: [{ type: 'text', text: '这是正文。' }, { type: 'reasoning', text: '思维链里的标记词KLX' }],
      }) + '\n')
      expect((await search(h, 'KLX')).body.hits ?? [], '思维链不该被检索到').toEqual([])
      expect(((await search(h, '这是正文')).body.hits?.length ?? 0), '同一事件的正文本块照常搜得到').toBeGreaterThan(0)
      // 阳性对照：同一批日志里用户文本是搜得到的（证明不是「搜索整体失效」）
      expect((await search(h, '普通一句话')).body.hits?.length ?? 0).toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  })

  // Windows 上 SQLite 打开着库文件时不允许 `unlink`（EBUSY），没法用「真删文件」模拟；
  // 「删库即重建」的实现与平台无关，这条在 POSIX 上照测。
  it.skipIf(process.platform === 'win32')('★ 判据 3：可丢弃（C1）——删掉索引库文件，召回不回退', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      await chat(h, '骆驼与单峰驼的区别。', 's-d.jsonl')
      const before = await search(h, '单峰驼')
      expect((before.body.hits ?? []).length).toBeGreaterThan(0)
      // 索引是派生件：删掉它（真删库文件，路径约定 `<cwd>/.daluo/index/session.sqlite`），
      // 同一个查询必须仍然召回同样多的命中——**这就是「可丢弃」的用户可见含义**
      const idxFile = join(dir, '.daluo', 'index', 'session.sqlite')
      expect(existsSync(idxFile), '索引库文件应存在（否则这条判据没在测索引）').toBe(true)
      await unlink(idxFile)
      expect(existsSync(idxFile)).toBe(false)
      const after = await search(h, '单峰驼')
      expect((after.body.hits ?? []).map((x) => [x.file, x.seq, x.role])).toEqual((before.body.hits ?? []).map((x) => [x.file, x.seq, x.role]))
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 4：空查询与越界 limit 都**拒绝**（不是空结果），无 cookie 401', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const empty = await search(h, '   ')
      expect(empty.status).toBe(400)
      expect(empty.body.code).toBe('bad-request')
      expect((await search(h, 'x', '&limit=0')).status).toBe(400)
      expect((await search(h, 'x', '&limit=101')).status).toBe(400)
      expect((await search(h, 'x', '&limit=abc')).status).toBe(400)
      expect((await fetch(`${h.base}/search?q=x`)).status).toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 5：limit 真的限制条数；读数如实（filesScanned/skipped 在响应里）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      await chat(h, '枇杷与杨梅都算夏果。', 's-e.jsonl')
      const one = await search(h, '枇杷', '&limit=1')
      expect((one.body.hits ?? []).length).toBe(1)
      expect(typeof one.body.filesScanned).toBe('number')
      expect(Array.isArray(one.body.skipped)).toBe(true)
    } finally {
      await h.close()
    }
  })
})

describe('检索的呈现侧（发出去的 /ui.js）', () => {
  it('★ 判据 6：页面真接 `/search`，命中可点且**跳到那一条**（data-seq + 滚动 + 高亮）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      expect(js).toContain("fetch('/search?q='")
      expect(js).toContain('function appendHits')
      expect(js).toContain('subscribe(hit.file, hit.seq)') // 命中点开 = 打开该会话并定位
      expect(js).toContain("setAttribute('data-seq'") // 渲染节点带 seq，才可能「跳过去」
      expect(js).toContain('pendingSeq')
      expect(js).toContain('flash') // 跳过去还要能认出来是哪一条
      // 读数如实：跳过的会话要说出来，否则「没搜到」会被当成「确实没有」
      expect(js).toContain('未参与检索')
      // 整份脚本仍要能跑（前一片那条结构门的同款把关）
      expect(() => new Function(js)).not.toThrow()
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      expect(html).toContain('搜索会话') // 输入框语义写清了它搜什么
    } finally {
      await h.close()
    }
  })
})
