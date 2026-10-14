import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { readFileTool } from '../../../src/agent/tools/read-file.ts'

/**
 * 读文件的编码（`G2-02`，spec/tools.md 演进节）。
 *
 * 缺口：`read_file` 固定 `readFile(path, 'utf8')` —— 一个 GBK / UTF-16 文件（或一个 `<meta charset>`
 * 说得很清楚的 HTML）到模型手里就是**一片乱码，而工具什么都不说**（静默 mojibake 比报错更坏：
 * 模型会拿乱码当正文推理）。口径与 `net/charset.ts`（`G2-05`）一致：**只认声明**（BOM / 文件里的
 * meta）、**不认识就如实说**、**不猜**（不试 GBK / Big5）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-readenc-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

async function 读(file: string): Promise<string> {
  const 果 = await readFileTool.run({ path: file })
  expect(果.kind, JSON.stringify(果)).toBe('success')
  return String((果 as { output?: unknown }).output)
}

describe('read_file 的编码（G2-02）', () => {
  it('★ 零回归：普通 UTF-8 逐字读出，**不加任何编码行**', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'const 中文 = 1;\n', 'utf8')
    expect(await 读(文件)).toBe('const 中文 = 1;\n')
  })

  it('★ UTF-8 BOM：BOM 不混进正文（否则模型会看到 `\\uFEFF` 这个隐形字符）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'bom.txt')
    writeFileSync(文件, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('你好\n', 'utf8')]))
    const 正文 = await 读(文件)
    expect(正文).toBe('你好\n')
    expect(正文.includes('\uFEFF')).toBe(false)
  })

  it('★ UTF-16LE BOM：按 BOM 解码（此前按 utf8 读会得到一堆 NUL 与乱码，还会被二进制护栏误拒）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'utf16.txt')
    writeFileSync(文件, Buffer.from('中文内容\n', 'utf16le').subarray(0).length === 0 ? Buffer.alloc(0) : Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文内容\n', 'utf16le')]))
    expect(await 读(文件)).toBe('中文内容\n')
  })

  it('★ HTML 的 `<meta charset=gbk>` 是**文件自己说的**：按它解，中文正确（此前是静默乱码）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'page.html')
    const 头 = Buffer.from('<html><head><meta charset="gbk"></head><body>', 'latin1')
    // GBK 的「中文」= D6 D0 CE C4
    const 体 = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x3c, 0x2f, 0x62, 0x6f, 0x64, 0x79, 0x3e])
    writeFileSync(文件, Buffer.concat([头, 体]))
    const 正文 = await 读(文件)
    expect(正文).toContain('中文')
    expect(正文, '声明认了就不该再带「可能乱码」那句').not.toContain('[编码]')
  })

  it('★ 声明**本机不认识** ⇒ 按 utf8 解 + **如实说**（不许假装解对了）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'weird.html')
    writeFileSync(文件, '<html><head><meta charset="no-such-charset-xyz"></head><body>x</body></html>', 'utf8')
    const 正文 = await 读(文件)
    expect(正文.startsWith('[编码] ')).toBe(true)
    expect(正文).toContain('本机解码器不认识')
  })

  it('★ 没声明、又不是合法 UTF-8 ⇒ **如实标注**（不猜 GBK/Big5，但绝不让乱码静悄悄地过去）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'gbk.txt')
    writeFileSync(文件, Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a])) // 「中文\n」的 GBK 字节
    const 正文 = await 读(文件)
    expect(正文.startsWith('[编码] ')).toBe(true)
    expect(正文).toContain('不是合法 UTF-8')
    expect(正文, '**如实说**里要指出这是乱码风险').toContain('乱码')
  })

  it('★ 二进制（NUL）仍被拒，且**指路**（不带 BOM 的 UTF-16 是最像文本的那种二进制）', async () => {
    const dir = tempDir()
    const 二进制 = join(dir, 'x.bin')
    writeFileSync(二进制, Buffer.from([0x00, 0x01, 0x02, 0x00]))
    const 果 = await readFileTool.run({ path: 二进制 })
    expect(果.kind).toBe('error')
    const msg = String((果 as { message?: unknown }).message)
    expect(msg).toContain('二进制')
    expect(msg, '不猜编码，但要说清怎么走出来').toContain('UTF-16')
  })

  it('★ **不带 BOM 的 UTF-16**：不猜（当二进制拒），但消息里指出那条出路', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'nobom.txt')
    writeFileSync(文件, Buffer.from('中文\n', 'utf16le')) // 没有 BOM
    const 果 = await readFileTool.run({ path: 文件 })
    expect(果.kind, '本仓不猜编码：没有 BOM 就不替它认 UTF-16').toBe('error')
    expect(String((果 as { message?: unknown }).message)).toContain('不带 BOM 的 UTF-16')
  })
})
