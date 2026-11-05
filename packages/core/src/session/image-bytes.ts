/**
 * 图片字节的事实来源：**从字节头认类型、读像素尺寸**（不信任扩展名、不引原生图像库）。
 *
 * 为什么放在 core：三条通道都要同一份判据——TUI 粘贴（`cli/tui/paste-image.ts`，刀72）、
 * 工具结果图（`tool-images.ts` 的预算）、Web `/chat` 的用户附图（`server/chat-images.ts`，模块 17）。
 * 各写一份迟早漂：某处认 PNG 的魔数、另一处按扩展名猜 ⇒ 同一张图在不同入口「类型」不同，
 * 而请求里 `mediaType` 写错不会报错，只会让上游 400（或更糟：把非图当图发）。
 *
 * 支持四种 OpenAI 兼容端普遍接收的格式（PNG / JPEG / GIF / WebP），其余一律 `undefined`——
 * 调用方据此**拒绝**，而不是把 PDF 之类当图发出去。
 */

/** 能认头、也能读尺寸的图片类型（与上游视觉接口收的那四种对齐）。 */
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

export const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** 是不是一个「可以随请求发出去」的图片媒体类型。 */
export function isImageMediaType(value: string): value is ImageMediaType {
  return (IMAGE_MEDIA_TYPES as readonly string[]).includes(value)
}

/**
 * 从字节头认出图片类型（**不信任扩展名**：粘贴来的文件常叫 `截图.png` 却是 JPEG）。
 * 认不出就 `undefined`——调用方据此拒绝，别把 PDF 当图发出去。
 */
export function sniffImageMediaType(bytes: Uint8Array): ImageMediaType | undefined {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return undefined
}

/**
 * 读图片尺寸（PNG/JPEG/GIF/WebP 四种头，纯 JS 不引库）。
 *
 * 为什么要它：回执要说清「贴的是哪一张」——两张截图在终端里都只是一个 token，
 * 用户唯一能对上号的线索就是尺寸与体积。读不出就 `undefined`（**不编**）。
 */
export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  const 类型 = sniffImageMediaType(bytes)
  const 有 = (n: number): boolean => bytes.length >= n
  if (类型 === 'image/png' && 有(24)) {
    const width = 读BE(bytes, 16, 4)
    const height = 读BE(bytes, 20, 4)
    return width > 0 && height > 0 ? { width, height } : undefined
  }
  if (类型 === 'image/gif' && 有(10)) {
    const width = 读LE(bytes, 6, 2)
    const height = 读LE(bytes, 8, 2)
    return width > 0 && height > 0 ? { width, height } : undefined
  }
  if (类型 === 'image/jpeg') {
    // 扫段找 SOF（C0–CF，排除 C4/DHT、C8/JPG、CC/DAC）
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return undefined
      const marker = bytes[i + 1]!
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      const 段长 = 读BE(bytes, i + 2, 2)
      if (段长 < 2) return undefined
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = 读BE(bytes, i + 5, 2)
        const width = 读BE(bytes, i + 7, 2)
        return width > 0 && height > 0 ? { width, height } : undefined
      }
      i += 2 + 段长
    }
    return undefined
  }
  if (类型 === 'image/webp' && 有(30)) {
    const 块 = String.fromCharCode(...bytes.slice(12, 16))
    if (块 === 'VP8X') {
      const width = 读LE(bytes, 24, 3) + 1
      const height = 读LE(bytes, 27, 3) + 1
      return { width, height }
    }
    if (块 === 'VP8L' && 有(25)) {
      const bits = 读LE(bytes, 21, 4)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    if (块 === 'VP8 ' && 有(30)) {
      const width = 读LE(bytes, 26, 2) & 0x3fff
      const height = 读LE(bytes, 28, 2) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : undefined
    }
  }
  return undefined
}

function 读BE(b: Uint8Array, at: number, n: number): number {
  let v = 0
  for (let i = 0; i < n; i += 1) v = v * 256 + (b[at + i] ?? 0)
  return v
}

function 读LE(b: Uint8Array, at: number, n: number): number {
  let v = 0
  for (let i = n - 1; i >= 0; i -= 1) v = v * 256 + (b[at + i] ?? 0)
  return v
}
