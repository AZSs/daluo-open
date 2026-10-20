import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { TOOL_IMAGE_MAX_BYTES } from '@daluo/core/internal'

import {
  人读体积, 准备用户图片, 准备路径图片, 图片尺寸, 图片描述, 保存用户图片, 用户图片目录, 认图片类型, 认粘贴的图片路径, 超过单张上限,
  贴图能力, type 剪贴板结果,
} from '../src/tui/paste-image.ts'
import { emptyEditor, type EditorState } from '../src/tui/editor.ts'

/**
 * 粘贴图片（刀72；spec/tui.md 第 72 条）的**准入与落盘**。
 *
 * 这一层的判据为什么重要：真实现场里「贴了图但模型没看到」有两种完全不同的原因——
 * ① 剪贴板里根本没有图（该安静），② 读到了但太大/读不动（该**说话**）。判据要能把两者分开，
 * 否则界面上只剩一个「什么都没发生」，用户没法自诊断。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-paste-img-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

function be32(b: Uint8Array, at: number, v: number): void {
  b[at] = (v >>> 24) & 0xff
  b[at + 1] = (v >>> 16) & 0xff
  b[at + 2] = (v >>> 8) & 0xff
  b[at + 3] = v & 0xff
}

/** 一张只有头的 PNG（尺寸判据只需要 IHDR；不需要真能解码）。 */
function 裸头PNG(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.set([0, 0, 0, 13], 8)
  b.set([0x49, 0x48, 0x44, 0x52], 12) // 'IHDR'
  be32(b, 16, width)
  be32(b, 20, height)
  return b
}

function 裸头GIF(width: number, height: number): Uint8Array {
  const b = new Uint8Array(13)
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0) // GIF89a
  b[6] = width & 0xff
  b[7] = (width >> 8) & 0xff
  b[8] = height & 0xff
  b[9] = (height >> 8) & 0xff
  return b
}

/** 最小 JPEG：SOI + SOF0（尺寸在段内 +5/+7）。 */
function 裸头JPEG(width: number, height: number): Uint8Array {
  const b = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 0, 0, 0, 0, 0, 0])
  b[7] = (height >> 8) & 0xff
  b[8] = height & 0xff
  b[9] = (width >> 8) & 0xff
  b[10] = width & 0xff
  return b
}

function 裸头WebP(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30)
  b.set([0x52, 0x49, 0x46, 0x46], 0) // 'RIFF'
  b.set([0x57, 0x45, 0x42, 0x50], 8) // 'WEBP'
  b.set([0x56, 0x50, 0x38, 0x58], 12) // 'VP8X'
  const w = width - 1
  const h = height - 1
  b[24] = w & 0xff
  b[25] = (w >> 8) & 0xff
  b[26] = (w >> 16) & 0xff
  b[27] = h & 0xff
  b[28] = (h >> 8) & 0xff
  b[29] = (h >> 16) & 0xff
  return b
}

describe('类型与尺寸：按**字节头**认，不按扩展名', () => {
  it('四种图各认得出类型，尺寸读的是头里的真数字', () => {
    expect(认图片类型(裸头PNG(1, 1))).toBe('image/png')
    expect(图片尺寸(裸头PNG(1200, 800))).toEqual({ width: 1200, height: 800 })
    expect(认图片类型(裸头JPEG(1, 1))).toBe('image/jpeg')
    expect(图片尺寸(裸头JPEG(640, 480))).toEqual({ width: 640, height: 480 })
    expect(认图片类型(裸头GIF(1, 1))).toBe('image/gif')
    expect(图片尺寸(裸头GIF(320, 200))).toEqual({ width: 320, height: 200 })
    expect(认图片类型(裸头WebP(1, 1))).toBe('image/webp')
    expect(图片尺寸(裸头WebP(1024, 768))).toEqual({ width: 1024, height: 768 })
  })

  it('★ 认不出的字节 ⇒ 明确 undefined（别把 PDF/文本当图发出去）', () => {
    expect(认图片类型(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeUndefined() // %PDF
    expect(认图片类型(new TextEncoder().encode('hello'))).toBeUndefined()
    expect(图片尺寸(new TextEncoder().encode('hello'))).toBeUndefined()
  })

  it('头被截断 ⇒ 尺寸 undefined（**不编**），但类型仍认得出', () => {
    const 半 = 裸头PNG(100, 100).slice(0, 12)
    expect(认图片类型(半)).toBe('image/png')
    expect(图片尺寸(半)).toBeUndefined()
  })
})

describe('回执文案：体积与尺寸用同一份事实', () => {
  it('人读体积按量级换单位', () => {
    expect(人读体积(512)).toBe('512 B')
    expect(人读体积(1024)).toBe('1 KB')
    expect(人读体积(2 * 1024 * 1024)).toBe('2.0 MB')
  })

  it('★ 描述里带尺寸与类型（用户靠它确认「贴的是哪一张」）；读不出尺寸就不写那一段', () => {
    expect(图片描述({ mediaType: 'image/png', bytes: 2048, width: 800, height: 600 })).toBe('800×600 PNG 2 KB')
    expect(图片描述({ mediaType: 'image/jpeg', bytes: 100 })).toBe('JPEG 100 B')
  })
})

describe('通道二：粘贴进来的**图片路径**', () => {
  it('★ 绝对路径 + 真文件 + 图片头 ⇒ 收下（类型按头认，不信扩展名）', async () => {
    const dir = await tempDir()
    const path = join(dir, 'screenshot.png')
    await writeFile(path, 裸头PNG(400, 300))
    const r = await 认粘贴的图片路径(path)
    expect(r?.mediaType).toBe('image/png')
    expect(r?.bytes.byteLength).toBe(33)
  })

  it('文件名的扩展名说谎（`.png` 里装 JPEG）⇒ 按头认成 jpeg', async () => {
    const dir = await tempDir()
    const path = join(dir, '其实是jpg.png')
    await writeFile(path, 裸头JPEG(10, 20))
    expect((await 认粘贴的图片路径(path))?.mediaType).toBe('image/jpeg')
  })

  it('★ 不是图片路径的粘贴一律不认（相对路径 / 多行 / 带空白 / 不存在 / 非图片文件）', async () => {
    const dir = await tempDir()
    const 文本文件 = join(dir, 'a.txt')
    await writeFile(文本文件, 'hi')
    for (const t of ['相对/路径.png', '两张.png 三张.png', '第一行\n第二行.png', join(dir, '不存在.png'), 文本文件, '']) {
      expect(await 认粘贴的图片路径(t), `不该认：${JSON.stringify(t)}`).toBeUndefined()
    }
  })

  it('`file://` 前缀也认（有的终端拖放会带它）', async () => {
    const dir = await tempDir()
    const path = join(dir, 'x.png')
    await writeFile(path, 裸头PNG(1, 1))
    expect(await 认粘贴的图片路径(`file://${path}`)).toBeDefined()
  })
})

describe('落盘与准备：失败语义必须分得开', () => {
  it('保存到 user-images 目录、文件名不重、字节一字不差', async () => {
    const dir = await tempDir()
    const 目录 = 用户图片目录(dir)
    const a = await 保存用户图片(目录, 裸头PNG(1, 1), 'image/png')
    const b = await 保存用户图片(目录, 裸头PNG(1, 1), 'image/png', 2)
    expect(a).not.toBe(b)
    expect((await stat(a)).isFile()).toBe(true)
    expect(new Uint8Array(await readFile(a)).byteLength).toBe(33)
  })

  it('★ 剪贴板里不是图 ⇒ `silent`（**安静**，不是报错）', async () => {
    const cwd = await tempDir()
    expect(await 准备用户图片(cwd, async () => ({ kind: 'empty' }))).toEqual({ kind: 'silent' })
  })

  it('★ 读不到剪贴板（平台不支持/工具缺失）⇒ 一句**能看懂**的话，不是静默也不是崩', async () => {
    const cwd = await tempDir()
    const r = await 准备用户图片(cwd, async () => ({ kind: 'unavailable', 说明: '需要 wl-paste / xclip / xsel 之一' }))
    expect(r.kind).toBe('warn')
    expect(r.kind === 'warn' ? r.说明 : '').toContain('wl-paste')
  })

  it('★ 超过单张上限 ⇒ 拒绝并**给出缩图办法**（不偷偷缩、不静默丢）', async () => {
    const cwd = await tempDir()
    const 大 = new Uint8Array(TOOL_IMAGE_MAX_BYTES + 1)
    大.set(裸头PNG(10, 10), 0)
    const r = await 准备用户图片(cwd, async () => ({ kind: 'image', bytes: 大, mediaType: 'image/png' }))
    expect(r.kind).toBe('warn')
    expect(r.kind === 'warn' ? r.说明 : '').toContain('sips')
  })

  it('★ 准备成功 ⇒ 图带路径/尺寸/描述，且**字节真落盘**到 cwd 下的 user-images', async () => {
    const cwd = await tempDir()
    const r = await 准备用户图片(cwd, async () => ({ kind: 'image', bytes: 裸头PNG(640, 480), mediaType: 'image/png' }))
    expect(r.kind).toBe('ok')
    const 图 = r.kind === 'ok' ? r.图 : undefined
    expect(图?.width).toBe(640)
    expect(图?.height).toBe(480)
    expect(图?.描述).toBe('640×480 PNG 33 B')
    expect(图?.path.includes(join('.daluo', 'tool-results', 'user-images'))).toBe(true)
    expect((await stat(图!.path)).size).toBe(33)
  })

  it('★ 通道二：路径图片会被**复制**到 artifact 目录（不是引用原路径——原文件可能明天就没了）', async () => {
    const cwd = await tempDir()
    const 源 = join(cwd, '源图.png')
    await writeFile(源, 裸头PNG(200, 100))
    const r = await 准备路径图片(cwd, 源)
    expect(r.kind).toBe('ok')
    const 图 = r.kind === 'ok' ? r.图 : undefined
    expect(图?.path).not.toBe(源)
    expect(图?.path.includes('user-images')).toBe(true)
    expect(图?.width).toBe(200)
    // 复制件与原件字节一致
    expect((await stat(图!.path)).size).toBe((await stat(源)).size)
  })

  it('通道二：不是图片路径 ⇒ `silent`（调用方据此照常当文本插入）', async () => {
    const cwd = await tempDir()
    expect(await 准备路径图片(cwd, '随便一句话')).toEqual({ kind: 'silent' })
  })

  it('超过上限的判定用 core 的**同一份**常量（壳里不另抄一个数）', () => {
    expect(超过单张上限(TOOL_IMAGE_MAX_BYTES)).toBe(false)
    expect(超过单张上限(TOOL_IMAGE_MAX_BYTES + 1)).toBe(true)
  })
})

/**
 * 三条通道的**分流判据**（刀72b）：真剪贴板在 pty 里造不出来，所以这里注入一个假的「读剪贴板」，
 * 只管「哪个键/哪种粘贴归它、有没有真去读」。少了这组，「Ctrl+V 也能贴」与「空粘贴兜底」就是
 * 没有判据的接线——坏了也没人知道。
 */
describe('通道一/三：按键归属与空粘贴兜底', () => {
  function 建(结果: () => Promise<剪贴板结果>, 文本?: () => Promise<string | undefined>): {
    面: ReturnType<typeof 贴图能力>
    读了几次: () => number
    读文本几次: () => number
    编辑: () => EditorState
    提示: string[]
  } {
    let 次数 = 0
    let 文本次数 = 0
    let 状态: EditorState = emptyEditor()
    const 提示: string[] = []
    const 面 = 贴图能力({
      cwd: '/tmp/不该写盘',
      setEditor: (up) => { 状态 = up(状态) },
      提示: (t) => 提示.push(t),
      读: async () => { 次数 += 1; return 结果() },
      读文本: async () => { 文本次数 += 1; return 文本 === undefined ? undefined : 文本() },
    })
    return { 面, 读了几次: () => 次数, 读文本几次: () => 文本次数, 编辑: () => 状态, 提示 }
  }

  it('★ `Ctrl+V` 归它（raw mode 下键能到程序）——并且真去读了剪贴板', async () => {
    const t = 建(async () => ({ kind: 'empty' }))
    expect(t.面.按键('v', { ctrl: true })).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(t.读了几次()).toBe(1)
  })

  /**
   * 只认 `Ctrl+V`（用户裁定，2026-10-20 去掉 `Alt+V`）：这条要能打红「又不小心把 meta 放回来」。
   * `Alt+V` / 单独 `v` / `Ctrl+别的键` 都不归它，而且**一次剪贴板都不该读**（读盘是有代价的）。
   */
  it('★ 只有 `Ctrl+V` 归它：`Alt+V`、裸 `v`、`Ctrl+X` 都不归它，也不去读剪贴板', async () => {
    const t = 建(async () => ({ kind: 'empty' }))
    // ink 的 key 对象**带** meta（真实输入就长这样）：这里用变量传，才测得到「多发一个 meta 也不认」
    const altV: { ctrl?: boolean; meta?: boolean } = { meta: true }
    expect(t.面.按键('v', altV), '`Alt+V` 已删').toBe(false)
    expect(t.面.按键('v', {}), '裸 `v` 是打字').toBe(false)
    expect(t.面.按键('x', { ctrl: true })).toBe(false)
    await new Promise((r) => setTimeout(r, 10))
    expect(t.读了几次()).toBe(0)
  })

  it('★ **空粘贴**（终端自己啃掉了位图 ⇒ 一个字符都没有）⇒ 去读剪贴板，不留下任何文本', async () => {
    const t = 建(async () => ({ kind: 'empty' }))
    expect(t.面.接粘贴(''), '空粘贴归它（否则这段就是「什么都没发生」）').toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(t.读了几次()).toBe(1)
    expect(t.编辑().lines, '剪贴板里没图 ⇒ 一个字都不留').toEqual([''])
  })

  it('普通文本粘贴**不**归它，也不去读剪贴板（否则每次粘文字都白读一次剪贴板）', async () => {
    const t = 建(async () => ({ kind: 'empty' }))
    expect(t.面.接粘贴('就是一段话')).toBe(false)
    await new Promise((r) => setTimeout(r, 10))
    expect(t.读了几次()).toBe(0)
  })

  /**
   * 刀72c：`Ctrl+V` 在剪贴板**没有图**时必须退化成一次普通粘贴。
   * 为什么必须钉这条：用户可以把 `Cmd+V` 绑成 `\u0016`（VS Code 自己就在 pwsh 上这么干），
   * 那一绑之后这个键是**唯一**的粘贴入口——只认图就等于「粘文字」当场失效。
   */
  it('★ 剪贴板里没有图、但有文本 ⇒ 当成一次普通粘贴插进输入区（不是「什么都没发生」）', async () => {
    const t = 建(async () => ({ kind: 'empty' }), async () => '粘过来的字')
    expect(t.面.按键('v', { ctrl: true })).toBe(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(t.读了几次()).toBe(1)
    expect(t.读文本几次(), '先去要图，没图才退到文本').toBe(1)
    expect(t.编辑().lines.join('\n')).toBe('粘过来的字')
  })

  it('剪贴板既没图也没文本 ⇒ 安静（不插空串、不报警）', async () => {
    const t = 建(async () => ({ kind: 'empty' }), async () => '')
    t.面.按键('v', { ctrl: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(t.编辑().lines).toEqual([''])
    expect(t.提示).toEqual([])
  })
})
