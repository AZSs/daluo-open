import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 附件上传（spec/attachments.md）。判据的重心：
 * ① **逐字节**（不做「读成字符串再写回去」——那会改掉非 UTF-8 的字节）；
 * ② **永不覆盖**（这是「写面不做逐次审批」的交换条件）；
 * ③ 名字门（只取 basename）；
 * ④ 端到端：上传 → `@` 提及 → **模型真能 read_file 读回**（走真 dispatch/policy，不是看返回值）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按序返回响应的 mock LLM（支持 tool_calls）——照 server-assembly.test.ts 的既有写法。 */
function mockLlm(responses: { content?: string | null; toolCalls?: { id: string; name: string; args: unknown }[] }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? {
                tool_calls: r.toolCalls.map((tc) => ({
                  id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                })),
              }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

interface Handle { base: string; cookie: string; root: string; close: () => Promise<void> }
async function startServer(root: string, llm?: LlmClient): Promise<Handle> {
  const server = createDaluoServer({ llm: llm ?? mockLlm([{ content: '好' }]), cwd: root, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, root, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

async function tempRoot(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-upload-')))
  dirs.push(dir)
  process.env.HOME = join(dir, 'home')
  process.env.USERPROFILE = join(dir, 'home')
  await mkdir(process.env.HOME, { recursive: true })
  return dir
}

async function upload(h: Handle, name: string, body: Uint8Array): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/upload?name=${encodeURIComponent(name)}`, {
    method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/octet-stream' }, body,
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const uploadsDir = (root: string): string => join(root, '.daluo', 'uploads')

describe('附件上传（spec/attachments.md）', () => {
  it('★ 判据 1：**逐字节**落盘 + `read_file` 那面读得回（上传落盘 → 能读回）', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const bytes = Buffer.from('第一行\nsecond line\n含非 ASCII：中文 ✓\n', 'utf8')
      const res = await upload(h, '笔记.txt', bytes)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ name: '笔记.txt', path: '.daluo/uploads/笔记.txt', textLike: true })
      expect(res.body.bytes).toBe(bytes.length)
      expect(res.body.note, '文本不该带「模型读不到」的提示').toBeUndefined()
      // 磁盘上逐字节一致
      expect((await readFile(join(uploadsDir(root), '笔记.txt'))).equals(bytes)).toBe(true)
      // 文件读面读得回同样内容（模型 read_file 走的是同一条路径门）
      const page = await fetch(`${h.base}/file?path=${encodeURIComponent('.daluo/uploads/笔记.txt')}`, { headers: { cookie: h.cookie } })
      expect(page.status).toBe(200)
      // `/file` 的行窗口规则：末尾的 `\n` 是**终止符**、不算新起一个空行 ⇒ 正文去掉尾部一个换行。
      // 两条判据各管各的：**字节一致**由上面那条管，这里管的是「模型读得到内容」。
      expect(((await page.json()) as { text: string }).text).toBe(bytes.toString('utf8').replace(/\n$/u, ''))
    } finally {
      await h.close()
    }
  })

  it('★ 判据 2：**永不覆盖**——同名再来一个加后缀，且**先到的字节不变**', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const first = Buffer.from('第一版\n', 'utf8')
      const second = Buffer.from('第二版\n', 'utf8')
      expect((await upload(h, 'same.txt', first)).body.name).toBe('same.txt')
      expect((await upload(h, 'same.txt', second)).body.name).toBe('same-1.txt')
      expect((await upload(h, 'same.txt', second)).body.name).toBe('same-2.txt')
      expect((await readFile(join(uploadsDir(root), 'same.txt'))).equals(first), '先到的必须原封不动').toBe(true)
      expect((await readFile(join(uploadsDir(root), 'same-1.txt'))).equals(second)).toBe(true)
      expect(await readdir(uploadsDir(root))).toEqual(['same-1.txt', 'same-2.txt', 'same.txt'])
    } finally {
      await h.close()
    }
  })

  it('★ 判据 3：名字门——**只取 basename**，越界写法拿不到路径语义', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      // 带分隔符的名字：只留最后一段（不报错，但绝不落到 uploads 之外）
      expect((await upload(h, '../../evil.txt', Buffer.from('x'))).body.name).toBe('evil.txt')
      expect((await upload(h, 'a/b/c.txt', Buffer.from('x'))).body.name).toBe('c.txt')
      expect(existsSync(join(root, 'evil.txt')), '不许落到工作区根').toBe(false)
      expect(existsSync(join(root, '..', 'evil.txt'))).toBe(false)
      // 空 / . / .. 是用户错误
      expect((await upload(h, '', Buffer.from('x'))).status).toBe(400)
      expect((await upload(h, '..', Buffer.from('x'))).status).toBe(400)
      expect((await upload(h, '.', Buffer.from('x'))).status).toBe(400)
      // 控制字符被剥掉（落在 uploads 里的名字不含 NUL）
      const nul = await upload(h, 'a\u0000b.txt', Buffer.from('x'))
      expect(nul.status).toBe(200)
      expect(String(nul.body.name)).not.toContain('\u0000')
      // 全部落在收件箱里
      for (const name of await readdir(uploadsDir(root))) expect(name).not.toContain('/')
    } finally {
      await h.close()
    }
  })

  it('★ 判据 4：超上限 413，且**不留半截文件**；0 字节 400', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const tooBig = Buffer.alloc(1024 * 1024 + 1, 0x61) // 1MB + 1
      const res = await upload(h, 'big.txt', tooBig)
      expect(res.status).toBe(413)
      // **哪一层给 413 不重要**（适配器的传输硬化先拦，seam 里那道是给别的载体兜底的）——
      // 重要的是「超限了」且**不留半截文件**。给用户的那句「大文件请直接放进工作区」由页面说（它知道更好的路）。
      expect(typeof res.body.error).toBe('string')
      expect(existsSync(uploadsDir(root)) && (await readdir(uploadsDir(root))).length > 0, '超限不留文件').toBe(false)
      expect((await upload(h, 'empty.txt', new Uint8Array(0))).status).toBe(400)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 5：非文本**照样逐字节存**，但如实标 `textLike:false` + 说明模型拿不到内容', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe])
      const res = await upload(h, 'shot.png', png)
      expect(res.status).toBe(200)
      expect(res.body.textLike).toBe(false)
      expect(String(res.body.note)).toContain('模型拿不到内容')
      expect((await readFile(join(uploadsDir(root), 'shot.png'))).equals(png), '非文本也要逐字节完好').toBe(true)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 6：无 cookie → 401（与其它端点同一道信任围栏）', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const res = await fetch(`${h.base}/upload?name=x.txt`, { method: 'POST', body: Buffer.from('x') })
      expect(res.status).toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 7（端到端）：上传 → 提及它跑一轮 → **模型真 read_file 读回内容**', async () => {
    const root = await tempRoot()
    const content = '附件里的独有标记：ZXCV-2026\n'
    const llm = mockLlm([
      { toolCalls: [{ id: 'call_read', name: 'read_file', args: { path: '.daluo/uploads/marker.txt' } }] },
      { content: '读到了。' },
    ])
    const h = await startServer(root, llm)
    try {
      const up = await upload(h, 'marker.txt', Buffer.from(content, 'utf8'))
      expect(up.status).toBe(200)
      // 用户把路径当提及发出去（M2-2 的形态：提及就是纯文本）
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: `@${String(up.body.path)} 这里面是什么？`, logFile: 'att.jsonl' }),
      })
      const raw = await readFile(join(root, '.daluo', 'sessions', 'att.jsonl'), 'utf8')
      const events = raw.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l) as { type?: string; content?: unknown; output?: unknown })
      expect(JSON.stringify(events.find((e) => e.type === 'message/user')?.content)).toContain('.daluo/uploads/marker.txt')
      const toolResult = JSON.stringify(events.find((e) => e.type === 'tool/result')?.output ?? '')
      expect(toolResult, 'read_file 真读到了附件内容').toContain('ZXCV-2026')
    } finally {
      await h.close()
    }
  }, 60_000)
})

describe('附件上传的呈现侧（发出去的页面与 /ui.js）', () => {
  it('★ 判据 8：有附件入口（按钮 + 拖放），真接 `/upload`，且三条如实都在', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      expect(html).toContain('id="attach"')
      expect(html).toContain('id="file-input"')
      expect(html).toContain('multiple hidden')
      expect(js).toContain("fetch('/upload?name='")
      expect(js).toContain('function uploadFile')
      expect(js).toContain("insertAtCaret('@'")   // 落盘后插成 @ 提及（零契约变更那条路）
      expect(js).toContain('ondrop')              // 拖进来
      expect(js).toContain('ondragover')
      // 三条如实：超限给另一条路 / 非文本明说模型拿不到内容 / 失败按 code 显示
      expect(js).toContain('大文件请直接放进工作区')
      expect(js).toContain('模型拿不到内容')
      expect(js).toContain('res.j.code')
      expect(() => new Function(js)).not.toThrow()
    } finally {
      await h.close()
    }
  })
})
