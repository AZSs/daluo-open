import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { MAX_ENTRIES, MAX_LINES, MAX_PAGE_BYTES } from '../src/files.ts'
import { createDaluoServer } from '../src/server.ts'

/**
 * 建软链需要特权（Windows 普通用户没有 SeCreateSymbolicLinkPrivilege）。没有就跳过：
 * 判据是「软链不跟随 / 越界拒」，不是「这台机器有没有权限建软链」。
 */
const 有软链权限 = ((): boolean => {
  const d = mkdtempSync(join(tmpdir(), 'daluo-symlink-probe-'))
  try {
    symlinkSync(d, join(d, 'probe'))
    return true
  } catch {
    return false
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})()

/**
 * 工作区文件读面（spec/web-files.md，M2-3）。判据的重心在**越界与有界**两条：
 * 这条端点回吐的是工作区里的**文件内容**，而到达它只需要一个 cookie——
 * 所以「工作区外读不到」「大目录/大页不灌爆」不是加固项，是它的存在条件。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-files-'))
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

interface Fetched {
  status: number
  body: Record<string, unknown>
}
async function get(h: { base: string; cookie: string }, path: string): Promise<Fetched> {
  const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('工作区文件读面（spec/web-files.md）', () => {
  it.skipIf(!有软链权限)('★ 判据 1：列根目录——只回名字与元数据，**响应里不得出现绝对路径**', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'hello\n')
    await writeFile(join(dir, 'b.txt'), 'x')
    await mkdir(join(dir, 'sub'))
    await symlink(join(dir, 'a.txt'), join(dir, 'link-in')) // 工作区**内**的软链：不是一律拒（防误伤）
    const h = await startServer(dir)
    try {
      const res = await get(h, '/files')
      expect(res.status).toBe(200)
      expect(res.body.path).toBe('')
      expect(res.body.truncated).toBe(false)
      const entries = res.body.entries as { name: string; type: string; size?: number }[]
      expect(entries.map((e) => e.name)).toEqual(['a.txt', 'b.txt', 'link-in', 'sub'])
      expect(entries.find((e) => e.name === 'a.txt')).toMatchObject({ type: 'file', size: 6 })
      expect(entries.find((e) => e.name === 'sub')).toMatchObject({ type: 'directory' })
      // 软链报**解析后的类型**（列得出来 ≠ 内容读得到，读那一步自己还会再判）
      expect(entries.find((e) => e.name === 'link-in')).toMatchObject({ type: 'file' })
      // 线上只带相对事实：工作区根的绝对路径不得出现在响应里
      expect(JSON.stringify(res.body)).not.toContain(dir)
      // 子目录用相对路径再请求
      const sub = await get(h, '/files?path=sub')
      expect(sub.status).toBe(200)
      expect(sub.body.entries).toEqual([])
    } finally {
      await h.close()
    }
  })

  it('★ 判据 2+4：读一页 + **分页不重不漏**（逐页拼起来等于原文）', async () => {
    const dir = await tempDir()
    const lines = Array.from({ length: 10 }, (_, i) => `第 ${i + 1} 行`)
    await writeFile(join(dir, 'doc.md'), lines.join('\n') + '\n')
    const h = await startServer(dir)
    try {
      const one = await get(h, '/file?path=doc.md&offset=1&limit=3')
      expect(one.status).toBe(200)
      expect(one.body.text).toBe('第 1 行\n第 2 行\n第 3 行')
      expect(one.body.lines).toBe(3)
      expect(one.body.eof).toBe(false) // 还有后文——UI 据此才敢说「还有」
      expect(one.body.bytes).toBe(Buffer.byteLength(lines.join('\n') + '\n')) // 是**字节**不是字符数
      // 逐页读到底：拼起来 == 全文（3 行一页）
      const parts: string[] = []
      let offset = 1
      for (;;) {
        const page = await get(h, `/file?path=doc.md&offset=${offset}&limit=3`)
        expect(page.status).toBe(200)
        parts.push(page.body.text as string)
        if (page.body.eof === true) break
        offset += page.body.lines as number
      }
      expect(parts.join('\n')).toBe(lines.join('\n'))
      // 越过末行的页：0 行、空文、eof=true（与「一页里有一个空行」用 lines 区分得开）
      const past = await get(h, '/file?path=doc.md&offset=99&limit=3')
      expect(past.body.lines).toBe(0)
      expect(past.body.text).toBe('')
      expect(past.body.eof).toBe(true)
    } finally {
      await h.close()
    }
  })

  it.skipIf(!有软链权限)('★ 判据 3：越界一批全拒，且响应里不得泄露目标内容或绝对路径', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'inside.txt'), 'inside\n')
    await mkdir(join(dir, 'sub'))
    // 工作区里一个指向工作区**外**的软链——这是最像「合法路径」的一种越界
    await symlink('/etc/hosts', join(dir, 'escape'))
    const h = await startServer(dir)
    try {
      const cases: [string, number, string][] = [
        ['/file?path=../../etc/passwd', 400, 'bad-request'],
        ['/file?path=/etc/passwd', 400, 'bad-request'],
        ['/file?path=sub/../../outside', 400, 'bad-request'],
        ['/file?path=escape', 400, 'outside-workspace'],
        ['/files?path=escape', 400, 'outside-workspace'],
        ['/file?path=%00abc', 400, 'bad-request'],
        ['/files?path=%2Fetc', 400, 'bad-request'],
      ]
      for (const [path, status, code] of cases) {
        const res = await get(h, path)
        expect(res.status, `${path} 应 ${status}`).toBe(status)
        expect(res.body.code, `${path} 的 code`).toBe(code)
        const raw = JSON.stringify(res.body)
        expect(raw, `${path} 不得泄露绝对路径`).not.toContain(dir)
        expect(raw, `${path} 不得回吐目标内容`).not.toContain('localhost') // /etc/hosts 的内容特征
      }
    } finally {
      await h.close()
    }
  })

  it('★ 判据 5（拒绝口径）：一页超上限 **413 拒绝而不是截断**；limit 超上限 400', async () => {
    const dir = await tempDir()
    // 一行就 2MiB+：既测「超页拒绝」，也测「一行巨大不会撑爆内存」
    await writeFile(join(dir, 'huge.txt'), 'a'.repeat(MAX_PAGE_BYTES + 1024))
    await writeFile(join(dir, 'ok.txt'), 'short\n')
    const h = await startServer(dir)
    try {
      const huge = await get(h, '/file?path=huge.txt')
      expect(huge.status).toBe(413)
      expect(huge.body.code, 'R3：413 的码统一成 payload-too-large（旧名 too-large 已废）').toBe('payload-too-large')
      expect(huge.body.text, '拒绝时不得夹带半页内容').toBeUndefined()
      // 同一文件用小窗口能读（上限是「一页」的，不是「文件」的）
      const small = await get(h, '/file?path=huge.txt&limit=1')
      expect(small.status).toBe(413) // 单行本身超页 ⇒ 仍拒（一行 2MiB 就该明说，而不是给半行）
      const fine = await get(h, '/file?path=ok.txt')
      expect(fine.status).toBe(200)
      const tooMany = await get(h, `/file?path=ok.txt&limit=${MAX_LINES + 1}`)
      expect(tooMany.status).toBe(400)
      expect(tooMany.body.code).toBe('bad-request')
      for (const bad of ['0', '-1', 'x', '1.5']) {
        expect((await get(h, `/file?path=ok.txt&offset=${bad}`)).status).toBe(400)
        expect((await get(h, `/file?path=ok.txt&limit=${bad}`)).status).toBe(400)
      }
    } finally {
      await h.close()
    }
  })

  it('★ 判据 5（截断口径）：大目录**截断但如实报** truncated', async () => {
    const dir = await tempDir()
    // 分批并发写：这条判据要吃 2005 个条目，串行写文件在整跑里要 14 秒（check 快慢是使用者直接感受）
    const names = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => `f${String(i).padStart(5, '0')}.txt`)
    for (let i = 0; i < names.length; i += 250) {
      await Promise.all(names.slice(i, i + 250).map((n) => writeFile(join(dir, n), '')))
    }
    const h = await startServer(dir)
    try {
      const res = await get(h, '/files')
      expect(res.status).toBe(200)
      expect(res.body.truncated).toBe(true)
      expect((res.body.entries as unknown[]).length).toBe(MAX_ENTRIES)
      // 截断时给的是**排序后的前 N 个**（不是随机 N 个），UI 的「还有更多」才站得住
      const entries = res.body.entries as { name: string }[]
      expect(entries[0]!.name).toBe('f00000.txt')
      expect(entries[MAX_ENTRIES - 1]!.name).toBe(names[MAX_ENTRIES - 1])
    } finally {
      await h.close()
    }
  }, 120_000)

  it('★ 判据 6：非文本两条分别拒（NUL 与非法 UTF-8 不是同一件事）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'nul.txt'), Buffer.from('a\0b\n'))
    await writeFile(join(dir, 'bad.txt'), Buffer.from([0x61, 0xff, 0xfe, 0x0a]))
    const h = await startServer(dir)
    try {
      const nul = await get(h, '/file?path=nul.txt')
      expect(nul.status).toBe(415)
      expect(nul.body.code).toBe('not-text')
      const bad = await get(h, '/file?path=bad.txt')
      expect(bad.status).toBe(415)
      expect(bad.body.code).toBe('not-text')
    } finally {
      await h.close()
    }
  })

  it('★ 判据 7：类型掉包与不存在各有其码（目录不是文件、文件不是目录）', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'a.txt'), 'x\n')
    const h = await startServer(dir)
    try {
      expect(await get(h, '/file?path=sub')).toMatchObject({ status: 400 })
      expect((await get(h, '/file?path=sub')).body.code).toBe('not-regular-file')
      expect(await get(h, '/files?path=a.txt')).toMatchObject({ status: 400 })
      expect((await get(h, '/files?path=a.txt')).body.code).toBe('not-directory')
      expect((await get(h, '/file?path=nope.txt')).status).toBe(404)
      expect((await get(h, '/files?path=nope')).status).toBe(404)
      expect((await get(h, '/file?path=')).status).toBe(400) // 读必须给路径（根不是文件）
    } finally {
      await h.close()
    }
  })

  it('★ 判据 8：两个端点都要 cookie（无 cookie → 401）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      expect((await fetch(`${h.base}/files`)).status).toBe(401)
      expect((await fetch(`${h.base}/file?path=a.txt`)).status).toBe(401)
      // nosniff 在（这条端点回吐工作区文件内容，不能被当文档解释）
      const res = await fetch(`${h.base}/files`, { headers: { cookie: h.cookie } })
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('content-type')).toContain('application/json')
    } finally {
      await h.close()
    }
  })
})

describe('文件版本信号（spec/web-files.md 决策 7，2026-09-17）', () => {
  it('★ /file 的每一页都带 version（mtimeMs）：文件变了它就变——变更条的依据', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'one\n')
    const h = await startServer(dir)
    try {
      const page = await get(h, '/file?path=a.txt')
      expect(page.status).toBe(200)
      expect(typeof page.body.version).toBe('number')
      expect((page.body.version as number)).toBeGreaterThan(0)
      // 改文件 + 把 mtime 拨到明显不同的时刻 ⇒ version 必须变（同名不同内容是变更条的主场景）
      await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
      const later = await get(h, '/file?path=a.txt')
      expect(later.body.version).not.toBe(page.body.version)
    } finally {
      await h.close()
    }
  })

  it('★ /file-version：只探不读（stat-only），404/400 与 /file 同一套码；无 cookie → 401', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'x\n')
    await mkdir(join(dir, 'd'))
    const h = await startServer(dir)
    try {
      const ok = await get(h, '/file-version?path=a.txt')
      expect(ok.status).toBe(200)
      expect(typeof ok.body.version).toBe('number')
      expect(ok.body.text, '探针不带内容').toBeUndefined()
      const page = await get(h, '/file?path=a.txt')
      expect(ok.body.version).toBe(page.body.version)
      const missing = await get(h, '/file-version?path=nope.txt')
      expect(missing.status).toBe(404)
      expect(missing.body.code).toBe('not-found')
      const isDir = await get(h, '/file-version?path=d')
      expect(isDir.status).toBe(400)
      const outside = await get(h, '/file-version?path=../../etc/passwd')
      expect(outside.status).toBe(400)
      const anon = await fetch(`${h.base}/file-version?path=a.txt`)
      expect(anon.status).toBe(401)
    } finally {
      await h.close()
    }
  })
})
