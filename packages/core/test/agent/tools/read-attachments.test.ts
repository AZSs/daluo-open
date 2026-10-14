import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { readFileTool } from '../../../src/agent/tools/read-file.ts'
import { createWebFetchTool } from '../../../src/agent/tools/web-fetch.ts'
import { TOOL_IMAGE_MAX_BYTES } from '../../../src/agent/tool-images.ts'

/**
 * 读面的非文本：图片走视觉管道、PDF **明确报不支持 + 指路**（`G2-23` / `G2-04`，spec/tools.md 演进节）。
 *
 * 缺口：图片与 PDF 以前都撞同一句「文件是二进制」—— 模型拿到它只能放弃或瞎试。现在按**是什么**分流：
 * - **图片**：`read_file` 把图登记成**图像附件**（`tool/result.images` —— MCP 截图工具走的就是这条路），
 *   真发不发由 `planToolImages` 按「模型声明不声明视觉」定，正文里如实说清这一点；
 * - **PDF**：**不解析**（解出来是排版碎片，喂给模型比不给更坏），但给出可执行的转文本出口；
 * - **web_fetch 的非文本响应**：同样按类型给各自那条出口（这条以前只有一句「仅文本类」）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-readatt-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 一点点 PNG 头（内容不重要：这条判据钉的是「分流」而不是解码）。 */
const PNG头 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('read_file 的图片（G2-23）', () => {
  it('★ 图片 ⇒ 结果里带**图像附件**（path 就是文件本身，不复制），正文如实说清「发不发看模型声明」', async () => {
    const dir = tempDir()
    const 图 = join(dir, 'shot.png')
    writeFileSync(图, PNG头)
    const 果 = await readFileTool.run({ path: 图 })
    expect(果.kind).toBe('success')
    const 附件 = (果 as { images?: { path: string; mediaType: string; bytes: number }[] }).images
    expect(附件).toEqual([{ path: 图, mediaType: 'image/png', bytes: PNG头.length }])
    const 正文 = String((果 as { output?: unknown }).output)
    expect(正文).toContain('图像附件')
    expect(正文, '要如实说：模型没声明视觉时图不会发出去').toContain('DALUO_LLM_VISION')
    expect(正文, '不假装能做 OCR').toContain('OCR')
  })

  it('★ 四种图都认（png/jpg/gif/webp），别的不认（`.bmp` 退回二进制那条路）', async () => {
    const dir = tempDir()
    for (const [名, mime] of [['a.jpg', 'image/jpeg'], ['a.jpeg', 'image/jpeg'], ['a.gif', 'image/gif'], ['a.webp', 'image/webp']] as const) {
      const p = join(dir, 名)
      writeFileSync(p, PNG头)
      const 果 = await readFileTool.run({ path: p })
      expect((果 as { images?: { mediaType: string }[] }).images?.[0]?.mediaType, 名).toBe(mime)
    }
    const bmp = join(dir, 'a.bmp')
    writeFileSync(bmp, Buffer.concat([PNG头, Buffer.from([0x00])]))
    expect((await readFileTool.run({ path: bmp })).kind, '不认的格式不当图片：走二进制那条路（含出口）').toBe('error')
  })

  it('★ 图片过大 ⇒ **不缩图**，报错并给出「先缩一份」的具体命令', async () => {
    const dir = tempDir()
    const 大 = join(dir, 'big.png')
    writeFileSync(大, Buffer.alloc(TOOL_IMAGE_MAX_BYTES + 1, 1))
    const 果 = await readFileTool.run({ path: 大 })
    expect(果.kind).toBe('error')
    const msg = String((果 as { message?: unknown }).message)
    expect(msg).toContain('图片过大')
    expect(msg, '要给一条能跑的命令，别只说「太大」').toMatch(/sips|convert/)
  })
})

describe('PDF：不解析，但指路（G2-04）', () => {
  it('★ `.pdf` ⇒ 点名「不解析 PDF」+ 可执行的转文本出口', async () => {
    const dir = tempDir()
    const pdf = join(dir, 'doc.pdf')
    writeFileSync(pdf, Buffer.from('%PDF-1.4\n%\x00\x00\x00\x00\n', 'latin1'))
    const 果 = await readFileTool.run({ path: pdf })
    expect(果.kind).toBe('error')
    const msg = String((果 as { message?: unknown }).message)
    expect(msg).toContain('不解析 PDF')
    expect(msg).toContain('pdftotext')
  })
})

describe('web_fetch 的非文本响应：按类型给出各自那条出口（G2-04）', () => {
  /** 假抓取器（工具是工厂：注入 `fetchFn` 就能把「响应说它是什么类型」这条钉住，不真出网）。 */
  const 假抓 = (ct: string) => (async () => ({ status: 200, contentType: ct, text: '', decodeNote: undefined }))
  const 工具 = (ct: string) => createWebFetchTool(假抓(ct) as never)

  it('★ PDF ⇒ 指到「先下载再 pdftotext」', async () => {
    const 果 = await 工具('application/pdf').run({ url: 'https://x/doc.pdf' })
    const msg = String((果 as { message?: unknown }).message)
    expect(msg).toContain('application/pdf')
    expect(msg).toContain('pdftotext')
  })

  it('★ 图片 ⇒ 指到「下载到磁盘再 read_file」（那条路会把它当图像附件）', async () => {
    const 果 = await 工具('image/png').run({ url: 'https://x/a.png' })
    const msg = String((果 as { message?: unknown }).message)
    expect(msg).toContain('read_file')
    expect(msg).toContain('图像附件')
  })

  it('★ 别的不认识的二进制类型 ⇒ 给通用出口（不是一句「仅文本类」）', async () => {
    const 果 = await 工具('application/zip').run({ url: 'https://x/a.zip' })
    const msg = String((果 as { message?: unknown }).message)
    expect(msg).toContain('application/zip')
    expect(msg).toMatch(/下载|文本形态/)
  })
})
