import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { FileApiError, MAX_ENTRIES, MAX_LINES, MAX_PAGE_BYTES, MAX_RAW_BYTES, readWorkspaceBytes } from '../src/files.ts'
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

/**
 * 图片/字节读面（`GET /file/raw`，模块 10 P1 图片预览，2026-11-04）。
 *
 * 与 `/file`（文本页）分开的理由是**呈现的是字节而不是文本**：图片预览要的是原始字节，
 * 不能走 UTF-8 解码（会 415）、也不能把 5 MiB 的图截成「一页」。两条硬约束照旧：
 * ① 越界与 `/file` 同一道路径门；② 超上限**拒绝（413）而不是静默截断**——半张图比报错更坏。
 *
 * 模块 10 P2 追加：**PDF 也走这条面**（浏览器内联渲染的文档格式，不是图片；Office 仍不内嵌）。
 */
describe('原始字节读面（GET /file/raw；P1 图片 + P2 PDF）', () => {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0xff])

  it('★ readWorkspaceBytes：字节与 size 如实；maxBytes 超限 ⇒ 413 payload-too-large（不截断）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'img.png'), PNG_SIG)
    await mkdir(join(dir, 'sub'))
    const read = await readWorkspaceBytes(dir, 'img.png')
    expect(Buffer.from(read.bytes).equals(PNG_SIG)).toBe(true)
    expect(read.size).toBe(PNG_SIG.length)
    // 缺省上限是 16 MiB（图片预览的量级；再大就该走「分段/外部工具」）
    expect(MAX_RAW_BYTES).toBe(16 * 1024 * 1024)
    // 边界：恰好等于上限 ⇒ 放行
    expect((await readWorkspaceBytes(dir, 'img.png', { maxBytes: PNG_SIG.length })).size).toBe(PNG_SIG.length)
    // 上限比文件小 1 字节 ⇒ 413（**不是**回一半字节）
    const error = await readWorkspaceBytes(dir, 'img.png', { maxBytes: PNG_SIG.length - 1 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FileApiError)
    expect((error as FileApiError).status).toBe(413)
    expect((error as FileApiError).code).toBe('payload-too-large')
    // 与 /file 同一套边界码：不存在 404、目录 400、坏 maxBytes 400
    await expect(readWorkspaceBytes(dir, 'nope.png')).rejects.toMatchObject({ status: 404, code: 'not-found' })
    await expect(readWorkspaceBytes(dir, 'sub')).rejects.toMatchObject({ status: 400, code: 'not-regular-file' })
    await expect(readWorkspaceBytes(dir, '')).rejects.toMatchObject({ status: 400, code: 'bad-request' })
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      await expect(readWorkspaceBytes(dir, 'img.png', { maxBytes: bad })).rejects.toMatchObject({ status: 400, code: 'bad-request' })
    }
  })

  it('★ /file/raw：图片字节原样、content-type 按扩展名、nosniff/no-store/content-length 都在', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'img.png'), PNG_SIG)
    const h = await startServer(dir)
    try {
      const res = await fetch(`${h.base}/file/raw?path=img.png`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('image/png')
      expect(res.headers.get('x-content-type-options'), 'nosniff：这条端点回吐工作区字节，不能被当文档解释').toBe('nosniff')
      expect(res.headers.get('cache-control'), 'no-store：预览要看到磁盘上的当前那份').toBe('no-store')
      expect(res.headers.get('content-length')).toBe(String(PNG_SIG.length))
      // 直连导航（不是 <img>）时 SVG 里的脚本本来会同源执行；沙箱 CSP 让这条 URL 永远只是「资源」
      const 沙箱 = res.headers.get('content-security-policy')
      expect(沙箱, 'SVG 直连导航要有 sandbox：图片面不该是文档面').toContain('sandbox')
      expect(沙箱).toContain("default-src 'none'")
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG_SIG), '字节必须逐字节相等（不能被文本层改动）').toBe(true)
    } finally {
      await h.close()
    }
  })

  /**
   * 手写最小 PDF：xref 偏移按**真实字节偏移**算（不是随便几个以 `%PDF` 开头的字节）——
   * 这一条要证明的是「真 PDF 字节原样过去、content-type 让 Chrome 走内联查看器」，不是只比 header。
   */
  function 手写PDF(): Buffer {
    const content = 'BT /F1 18 Tf 20 100 Td (PDF preview OK) Tj ET\n'
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R'
        + ' /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}endstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    let body = '%PDF-1.4\n'
    const offsets: number[] = []
    for (const [i, obj] of objs.entries()) {
      offsets.push(Buffer.byteLength(body, 'latin1'))
      body += `${i + 1} 0 obj\n${obj}\nendobj\n`
    }
    const xrefStart = Buffer.byteLength(body, 'latin1')
    body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
    for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`
    body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
    return Buffer.from(body, 'latin1')
  }

  it('★ PDF 也按「可内联渲染的文档」放行：真 PDF 字节 ⇒ application/pdf；`.html` 仍是 octet-stream', async () => {
    const dir = await tempDir()
    const pdf = 手写PDF()
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    await writeFile(join(dir, 'doc.pdf'), pdf)
    await writeFile(join(dir, 'evil.html'), '<script>alert(1)</script>')
    const h = await startServer(dir)
    try {
      const res = await fetch(`${h.base}/file/raw?path=doc.pdf`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type'), 'PDF 不是图片，但同属浏览器可内联渲染的文档格式').toBe('application/pdf')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('content-length')).toBe(String(pdf.length))
      expect(Buffer.from(await res.arrayBuffer()).equals(pdf), 'PDF 字节必须逐字节相等').toBe(true)
      // 白名单仍只认「浏览器可内联渲染」的类型：HTML 不在里面（存储型 XSS 的入口）
      const evil = await fetch(`${h.base}/file/raw?path=evil.html`, { headers: { cookie: h.cookie } })
      expect(evil.headers.get('content-type'), '.html 绝不 text/html').toBe('application/octet-stream')
      await evil.arrayBuffer()
    } finally {
      await h.close()
    }
  })

  it('★ content-type 只认图片扩展名；陌生/文本扩展名一律 application/octet-stream（绝不 text/html）', async () => {
    const dir = await tempDir()
    const cases: [string, string][] = [
      ['a.png', 'image/png'],
      ['a.jpg', 'image/jpeg'],
      ['a.jpeg', 'image/jpeg'],
      ['a.gif', 'image/gif'],
      ['a.webp', 'image/webp'],
      ['a.svg', 'image/svg+xml'],
      ['a.avif', 'image/avif'],
      ['a.bmp', 'image/bmp'],
      ['a.ico', 'image/x-icon'],
      // 其余一律八位字节流——尤其 .html：工作区里的 HTML 不能因为「扩展名认识」就被当文档执行
      ['a.bin', 'application/octet-stream'],
      ['a.html', 'application/octet-stream'],
      ['a.txt', 'application/octet-stream'],
    ]
    for (const [name] of cases) await writeFile(join(dir, name), Buffer.from([1, 2, 3]))
    const h = await startServer(dir)
    try {
      for (const [name, type] of cases) {
        const res = await fetch(`${h.base}/file/raw?path=${encodeURIComponent(name)}`, { headers: { cookie: h.cookie } })
        expect(res.status, name).toBe(200)
        expect(res.headers.get('content-type'), name).toBe(type)
        await res.arrayBuffer()
      }
    } finally {
      await h.close()
    }
  })

  it('★ /file/raw 的边界与 /file 同一套：越界 400、不存在 404、目录 400、无 cookie 401；错误体不泄露绝对路径', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'ok.png'), PNG_SIG)
    await mkdir(join(dir, 'sub'))
    await symlink('/etc/hosts', join(dir, 'escape'))
    const h = await startServer(dir)
    try {
      const cases: [string, number][] = [
        ['/file/raw?path=../../etc/passwd', 400],
        ['/file/raw?path=%2Fetc%2Fpasswd', 400],
        ['/file/raw?path=escape', 400],
        ['/file/raw?path=nope.png', 404],
        ['/file/raw?path=sub', 400],
        ['/file/raw?path=', 400],
      ]
      for (const [path, status] of cases) {
        const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
        expect(res.status, path).toBe(status)
        const body = (await res.json()) as Record<string, unknown>
        expect(typeof body.code, `${path} 带稳定 code`).toBe('string')
        expect(JSON.stringify(body), `${path} 不得泄露工作区绝对路径`).not.toContain(dir)
      }
      expect((await fetch(`${h.base}/file/raw?path=ok.png`)).status, '这条端点也要 cookie').toBe(401)
    } finally {
      await h.close()
    }
  })

describe('symlink 原子替换下的文件面（GitHub #142）', () => {
  it.skipIf(!有软链权限)('★ /file、/file/raw、/file-version 都不得被换链带出工作区', async () => {
    const 根 = await tempDir()
    const 外面 = await tempDir()
    const 安全 = join(根, 'safe.txt')
    const 秘密 = join(外面, 'secret.txt')
    const 枢轴 = join(根, 'pivot.txt')
    const 安全内容 = 'SAFE_CONTENT\n'
    const 秘密内容 = 'RAW_OUTSIDE_SECRET'
    await writeFile(安全, 安全内容)
    await writeFile(秘密, 秘密内容)
    const 安全信息 = await stat(安全)
    const 安全字节 = Buffer.byteLength(安全内容)
    await symlink(安全, 枢轴)
    const h = await startServer(根)
    let 停 = false
    let 目标 = 安全
    let 序号 = 0
    const 翻转 = (async () => {
      while (!停) {
        const 临时 = join(根, `.flip-${String(序号++)}`)
        try {
          await symlink(目标, 临时)
          await rename(临时, 枢轴)
          目标 = 目标 === 安全 ? 秘密 : 安全
        } catch {
          // 翻转线程与清理/其它 rename 撞车：下一轮再来
        }
      }
    })()
    try {
      for (let i = 0; i < 120; i++) {
        const 文本 = await get(h, '/file?path=pivot.txt')
        expect(文本.status, `文本面不许 500：${JSON.stringify(文本.body)}`).not.toBe(500)
        expect(JSON.stringify(文本.body), '文本面泄漏了工作区外内容').not.toContain('OUTSIDE_SECRET')
        if (文本.status === 200) {
          expect(文本.body['bytes'], '/file 的 size 必须来自 fd fstat，不是路径 stat').toBe(安全字节)
          expect(文本.body['version'], '/file 的 version 必须来自 fd fstat').toBe(安全信息.mtimeMs)
        }

        const 原始 = await fetch(`${h.base}/file/raw?path=pivot.txt`, { headers: { cookie: h.cookie } })
        const 原始文 = await 原始.text()
        expect(原始.status, '原始字节面不许 500').not.toBe(500)
        expect(原始文, '原始字节面泄漏了工作区外内容').not.toContain('OUTSIDE_SECRET')
        if (原始.status === 200) expect(原始文, '原始字节面读到的必须是安全文件').toBe(安全内容)

        const 版本 = await get(h, '/file-version?path=pivot.txt')
        expect(版本.status, '版本探针不许 500').not.toBe(500)
        if (版本.status === 200) {
          expect(版本.body['size'], '/file-version 的 size 必须来自 fd fstat，不是路径 stat').toBe(安全字节)
          expect(版本.body['version'], '/file-version 的 version 必须来自 fd fstat').toBe(安全信息.mtimeMs)
        }
      }
    } finally {
      停 = true
      await 翻转
      await h.close()
    }
  }, 60_000)
})
})
