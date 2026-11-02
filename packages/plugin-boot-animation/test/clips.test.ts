import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  ASSETS_PREFIX,
  VIDEO_EXTENSIONS,
  buildManifest,
  clipSrc,
  isVideoFile,
  listClips,
} from '../src/clips.ts'

/**
 * 素材清单：`GET /plugin-data/boot-animation/boot.json` 的 `clips` 就是 `buildManifest` 的返回值
 * （`spec/plugin-ui.md` 的页面侧 seam；任务契约：src = `/plugin-assets/boot-animation/clips/<encodeURIComponent(name)>`）。
 *
 * 三条判据对应三类真会出事的输入：**编码**（中文/空格文件名进 URL）、**过滤**（目录里还有
 * `originals/`、`notes.txt`、`.faststart-work/`）、**排序**（同一份目录两次读必须同序，
 * 否则「最近播放」与设置行顺序每次刷新都在跳）。
 */

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

async function clipsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-boot-clips-'))
  dirs.push(dir)
  return dir
}

describe('扩展名与 URL 编码', () => {
  it('只认 .mp4/.webm/.m4v/.mov（大小写不敏感），其它一律不算素材', () => {
    expect(VIDEO_EXTENSIONS).toEqual(['.mp4', '.webm', '.m4v', '.mov'])
    for (const ok of ['1.mp4', 'a.webm', 'b.m4v', 'c.mov', 'D.MP4', 'e.WebM']) expect(isVideoFile(ok), ok).toBe(true)
    for (const bad of ['notes.txt', 'clip.mp4.part', 'clip', '.mp4', 'mp4', 'originals']) expect(isVideoFile(bad), bad).toBe(false)
  })

  it('★ src 是宿主提供的同源 /plugin-assets 路径，文件名做 encodeURIComponent（中文 + 空格 + #）', () => {
    expect(clipSrc('1.mp4')).toBe('/plugin-assets/boot-animation/clips/1.mp4')
    const tricky = '鲸鱼 娘#1.mp4'
    expect(clipSrc(tricky)).toBe(`${ASSETS_PREFIX}/clips/${encodeURIComponent(tricky)}`)
    expect(clipSrc(tricky)).toContain('%20')
    expect(clipSrc(tricky)).toContain('%23')
    expect(clipSrc(tricky)).not.toContain('?')
  })
})

describe('列目录：缺失 / 不可读 / 过滤 / 排序', () => {
  it('目录不存在 ⇒ error 如实带路径，names 为空（不是静默空池）', async () => {
    const dir = await clipsDir()
    const missing = join(dir, 'not-there')
    const out = listClips(missing)
    expect(out.names).toEqual([])
    expect(out.error).toContain(missing)
    expect(out.error).toContain('不存在')
  })

  it('路径存在但不是目录（ENOTDIR）⇒ error 如实带原因，不抛', async () => {
    const dir = await clipsDir()
    const file = join(dir, 'plain.txt')
    await writeFile(file, 'x')
    const out = listClips(file)
    expect(out.names).toEqual([])
    expect(out.error).toContain(file)
    expect(out.error).toContain('不可读')
  })

  it('★ 过滤：目录、非视频文件、隐藏工作目录都不进池；排序按文件名（两次读同序）', async () => {
    const dir = await clipsDir()
    await writeFile(join(dir, 'b.mp4'), 'x')
    await writeFile(join(dir, 'a.mp4'), 'x')
    await writeFile(join(dir, 'C.WEBM'), 'x')
    await writeFile(join(dir, 'notes.txt'), 'x')
    await writeFile(join(dir, '.DS_Store'), 'x')
    await mkdir(join(dir, 'originals'))
    await mkdir(join(dir, '.faststart-work'))
    await writeFile(join(dir, 'originals', 'old.mp4'), 'x')

    const out = listClips(dir)
    expect(out.error).toBeUndefined()
    expect(out.names).toEqual(['C.WEBM', 'a.mp4', 'b.mp4'])
    expect(listClips(dir).names).toEqual(out.names)
  })

  it('空目录是合法状态：names 空、无 error（由插件决定告警与是否注入）', async () => {
    const dir = await clipsDir()
    expect(listClips(dir)).toEqual({ names: [] })
  })
})

describe('manifest：排序 + 过滤扩展名 + 排除被关掉的片子', () => {
  it('按文件名排序、只含视频、src 带编码；disabledClips 里的整条消失（不是带 enabled 标记）', async () => {
    const dir = await clipsDir()
    await writeFile(join(dir, '2.mp4'), 'x')
    await writeFile(join(dir, '1.mp4'), 'x')
    await writeFile(join(dir, '备注 3.mp4'), 'x')
    await writeFile(join(dir, 'ignore.txt'), 'x')

    expect(buildManifest(dir, [])).toEqual([
      { name: '1.mp4', src: '/plugin-assets/boot-animation/clips/1.mp4' },
      { name: '2.mp4', src: '/plugin-assets/boot-animation/clips/2.mp4' },
      { name: '备注 3.mp4', src: `/plugin-assets/boot-animation/clips/${encodeURIComponent('备注 3.mp4')}` },
    ])
    expect(buildManifest(dir, ['2.mp4']).map((c) => c.name)).toEqual(['1.mp4', '备注 3.mp4'])
    expect(buildManifest(dir, ['1.mp4', '2.mp4', '备注 3.mp4'])).toEqual([])
    // disabled 里写了不存在的文件名不影响其它条目
    expect(buildManifest(dir, ['nope.mp4']).map((c) => c.name)).toEqual(['1.mp4', '2.mp4', '备注 3.mp4'])
  })

  it('目录不存在时 manifest 是空数组（不抛；由插件在 apply 时已经告警过）', async () => {
    const dir = await clipsDir()
    expect(buildManifest(join(dir, 'nope'), [])).toEqual([])
  })
})
