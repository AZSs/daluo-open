import { describe, expect, it } from 'vitest'

import { IMAGE_MEDIA_TYPES, imageDimensions, isImageMediaType, sniffImageMediaType } from '../../src/session/image-bytes.ts'

/**
 * 图片字节的唯一事实来源（`session/image-bytes.ts`）：TUI 粘贴、工具图预算、Web `/chat` 用户附图
 * 三条通道共用这一份判据。判据按**字节头**，不按扩展名——扩展名会撒谎（`.png` 里装 JPEG），
 * 而请求里 `mediaType` 写错不会报错，只会让上游拒掉或把非图当图发。
 */
const be32 = (b: Uint8Array, at: number, value: number): void => {
  b[at] = (value >> 24) & 0xff
  b[at + 1] = (value >> 16) & 0xff
  b[at + 2] = (value >> 8) & 0xff
  b[at + 3] = value & 0xff
}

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

describe('图片字节：认类型（不信任扩展名）', () => {
  it('四种图各认得出类型', () => {
    expect(sniffImageMediaType(裸头PNG(1, 1))).toBe('image/png')
    expect(sniffImageMediaType(裸头JPEG(1, 1))).toBe('image/jpeg')
    expect(sniffImageMediaType(裸头GIF(1, 1))).toBe('image/gif')
    expect(sniffImageMediaType(裸头WebP(1, 1))).toBe('image/webp')
  })

  it('★ 认不出的字节 ⇒ undefined（别把 PDF/文本当图发出去）', () => {
    expect(sniffImageMediaType(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeUndefined() // %PDF
    expect(sniffImageMediaType(new TextEncoder().encode('hello'))).toBeUndefined()
    expect(sniffImageMediaType(new Uint8Array())).toBeUndefined()
  })

  it('白名单判定与 sniff 一致：只有四种算图片', () => {
    for (const 类型 of IMAGE_MEDIA_TYPES) expect(isImageMediaType(类型)).toBe(true)
    expect(isImageMediaType('image/svg+xml')).toBe(false)
    expect(isImageMediaType('text/plain')).toBe(false)
  })
})

describe('图片字节：读尺寸（纯头解析，不引图像库）', () => {
  it('四种图都读出真数字', () => {
    expect(imageDimensions(裸头PNG(1200, 800))).toEqual({ width: 1200, height: 800 })
    expect(imageDimensions(裸头JPEG(640, 480))).toEqual({ width: 640, height: 480 })
    expect(imageDimensions(裸头GIF(320, 200))).toEqual({ width: 320, height: 200 })
    expect(imageDimensions(裸头WebP(1024, 768))).toEqual({ width: 1024, height: 768 })
  })

  it('头被截断 ⇒ 尺寸 undefined（**不编**），但类型仍认得出', () => {
    const 半 = 裸头PNG(1200, 800).slice(0, 12)
    expect(sniffImageMediaType(半)).toBe('image/png')
    expect(imageDimensions(半)).toBeUndefined()
    expect(imageDimensions(new TextEncoder().encode('hello'))).toBeUndefined()
  })
})
