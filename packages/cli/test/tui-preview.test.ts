import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 读预览, 滚动预览, 预览布局, 预览行s, 首屏顶部, type 预览数据 } from '../src/tui/preview.ts'

/** TUI 文件预览面（issue #89 的 TUI 部分）：纯逻辑判据（窗口/行号/高亮/二进制/滚动）。 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-pv-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 数据 = (lines: string[], extra: Partial<预览数据> = {}): 预览数据 => ({ path: '/p/a.ts', lines, 顶部: 0, ...extra })

describe('预览布局与窗口（issue #89 TUI）', () => {
  it('★ 右栏占内容宽约 45%；极窄终端退回「不画预览」（左栏保满宽）', () => {
    expect(预览布局(100)).toEqual({ 预览宽: 45, 左宽: 55 })
    const 窄 = 预览布局(40)
    expect(窄.预览宽).toBe(0)
    expect(窄.左宽).toBe(40)
  })

  it('★ 首屏把目标行放到窗口中段；边界不越界', () => {
    expect(首屏顶部(undefined, 100, 20)).toBe(0)
    expect(首屏顶部(1, 100, 20)).toBe(0)
    expect(首屏顶部(50, 100, 20)).toBe(40) // 50-1-9
    expect(首屏顶部(100, 100, 20)).toBe(81) // clamp 到 100-19
    expect(首屏顶部(5, 3, 20)).toBe(0)
  })

  it('★ 滚动 clamp 在 [0, 行数-视]；到底/到顶后对象不变（不无谓重渲染）', () => {
    const d = 数据(Array.from({ length: 30 }, (_, i) => `L${i + 1}`))
    expect(滚动预览(d, 5, 10).顶部).toBe(5)
    expect(滚动预览(d, -5, 10).顶部).toBe(0)
    const 底 = 滚动预览(d, 999, 10)
    expect(底.顶部).toBe(21) // 30 - (10-1)
    expect(滚动预览(底, 1, 10)).toBe(底)
  })

  it('★ 预览行：标题带文件名/行号/键位；正文带行号；目标行单独标出；补足高度', () => {
    const d = 数据(['第一行', '第二行', '第三行'], { 目标行: 2 })
    const 行s = 预览行s(d, 5, 40)
    expect(行s).toHaveLength(5)
    expect(行s[0]?.text).toContain('a.ts:2')
    expect(行s[0]?.text).toContain('Esc')
    expect(行s[0]?.text).toContain('PgUp')
    expect(行s[2]).toMatchObject({ 目标: true })
    expect(行s[2]?.text).toContain('2│ 第二行')
    expect(行s[1]).toMatchObject({ 目标: false })
    // 末尾补空（钉底，避免残影）
    expect(行s[4]?.text).toBe('')
  })
})

describe('读预览（真文件，二进制/非 UTF-8 如实说）', () => {
  it('★ UTF-8 文本按行给出；未指定目标行', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.ts')
    await writeFile(p, '甲\n乙\n', 'utf8')
    const d = await 读预览(p)
    expect(d.lines).toEqual(['甲', '乙'])
    expect(d.提示).toBeUndefined()
  })

  it('★ 二进制（含 NUL）与非 UTF-8 不假装能看；读不到给可读提示', async () => {
    const dir = await tempDir()
    const 二进制 = join(dir, 'b.bin')
    await writeFile(二进制, Buffer.from([0x61, 0x00, 0x62]))
    expect((await 读预览(二进制)).提示).toContain('二进制')

    const 非utf8 = join(dir, 'gbk.txt')
    await writeFile(非utf8, Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))
    expect((await 读预览(非utf8)).提示).toContain('非 UTF-8')

    expect((await 读预览(join(dir, 'nope.txt'))).提示).toContain('读不到')
  })
})
