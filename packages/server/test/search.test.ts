import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { WorkspaceLog, globalWorkspaceRegistryFile } from '@daluo/core/internal'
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
  const server = createDaluoServer({ llm, cwd, configHome: cwd, guardian: false })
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

  it('★ 判据 2：正文口径——工具输出**参与**检索（P0-5 改判）；思维链仍不参与', async () => {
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
      // P0-5 改判：工具输出**必须**可检索——它是压缩/裁剪后回查的唯一入口
      expect(toolOnly.body.hits ?? [], '工具输出应可检索（此前只索引 user/assistant）').toHaveLength(1)
      expect(toolOnly.body.hits![0]!.role, '来源标成 tool').toBe('tool')
      expect(toolOnly.body.hits![0]!.seq, 'seq 指向那条 tool/result 事件').toBe(last.seq + 1)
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

  it('★ 模块 22：`all=1` 跨已登记工作区检索（带 workspace/root）；默认仍只搜活动根', async () => {
    const dirA = await tempDir()
    const dirB = await tempDir()
    const h = await startServer(dirA)
    try {
      // 两份工作区各写一条会话（手写日志：本用例只测检索，不跑模型）
      for (const [dir, file, text] of [
        [dirA, 's-a.jsonl', '甲工作区的独门标记词：山药排骨汤'],
        [dirB, 's-b.jsonl', '乙工作区的独门标记词：山药排骨汤'],
      ] as const) {
        await mkdir(join(dir, '.daluo', 'sessions'), { recursive: true })
        await writeFile(join(dir, '.daluo', 'sessions', file), [
          JSON.stringify({ $daluoFormat: 1 }),
          JSON.stringify({ sessionId: file.replace(/\.jsonl$/u, ''), seq: 1, ts: '2026-11-05T00:00:00.000Z', type: 'session/created' }),
          JSON.stringify({ sessionId: file.replace(/\.jsonl$/u, ''), seq: 2, ts: '2026-11-05T00:00:01.000Z', type: 'message/user', content: text }),
        ].join('\n') + '\n')
      }
      // 把 dirB 登记进工作区注册表（configHome 已注入 dirA，不碰用户真实注册表）
      const registry = await WorkspaceLog.restore(globalWorkspaceRegistryFile(dirA))
      await registry.create({ root: dirB })
      const 跨根 = await search(h, '山药排骨汤', '&all=1')
      expect(跨根.status).toBe(200)
      const hits = (跨根.body.hits ?? []) as (Hit & { workspace?: string; root?: string })[]
      expect(hits.map((x) => x.file).sort()).toEqual(['s-a.jsonl', 's-b.jsonl']) // 两条都搜到
      expect(hits.every((x) => typeof x.workspace === 'string' && typeof x.root === 'string')).toBe(true)
      // 默认口径不变：只搜活动根
      const 默认 = await search(h, '山药排骨汤')
      expect((默认.body.hits ?? []).map((x) => x.file)).toEqual(['s-a.jsonl'])
      expect(JSON.stringify(默认.body)).not.toContain(dirA) // 默认响应仍不带绝对路径
    } finally {
      await h.close()
    }
  }, 30_000)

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

// ── 退役：检索的呈现侧（P6）────────────────────────────────────────────────────────────────
// 本节原先拉旧页脚本 `GET /ui.js` 断言「页面真接 `/search`」：`fetch('/search?q='`、`appendHits`、
// `subscribe(hit.file, hit.seq)`、`data-seq`、`pendingSeq`、`flash`、`未参与检索`、`new Function` 可解析，
// 以及 `/` 里有「搜索会话」输入框。P6 把 `packages/server/src/ui.ts` 与 `src/ui/` 整份删了
// （旧页下线，`GET /` 改出 React 外壳），`GET /ui.js` 已 404 —— **目标文件已不存在**。
//
// 行为现在在哪：**P6 退役缺口，无等价判据** —— `packages/web/src` 里没有跨会话全文检索的接线
// （grep 不到 `fetch('/search')`）。侧栏搜索框 `packages/web/src/components/Sidebar.tsx:183-184`
// 只是标题/标签的**本地过滤**，不是 `/search` 的全量检索，不能拿来冒充等价判据。
//
// 服务端 `/search` 契约（判据 1-5：命中 `seq` 指向真相、索引可丢弃、门/认证、limit、filesScanned/skipped
// 如实）由本文件上面的用例原样保留，一条未删。
