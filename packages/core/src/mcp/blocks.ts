/**
 * MCP 结果里**非文本内容块**的处置（spec/mcp-client.md 决策 6：「image/其它 → 忽略并注明」）。
 *
 * **为什么单独一个模块**（2026-09-18）：这条承诺从 C2 起就写在 spec 里，但实现里只有
 * `filter(c => c.type === 'text')` —— image/audio/resource **一个字节都不说地被丢掉**，
 * 结果是「只有图的调用」回给模型四个字 `(无输出)`。这在 computer use 这一类
 * 「截图就是主要产出」的 server 上等于**工具完全瞎**（模型看不到图，也不知道有图）。
 *
 * 处置三档（对齐 dsh `dsh-mcp-client` 的口径：**能给的给、给不了的说清**）：
 * 1. **图片**：能落盘就落盘（`artifactDir`），并在文本里给出**路径 + 类型 + 体积**；
 *    模型这一版**看不到图本身**（图像分片还没接，见 spec/mcp-client.md 演进节），所以文案要
 *    如实说清「给不了模型看」——不许写成「见截图」这种像是在说图已经给了的话。
 * 2. **其它内容块**（audio / resource / resource_link / 未知类型）：**点名**类型与条数，别静默。
 * 3. 一个块都没有 ⇒ 保留 `(无输出)`（那才是真的没输出）。
 *
 * 上限（**本仓的选择**，非抄来的数）：单次调用最多落盘 4 张、合计 ≤ 8MB——
 * 一次截图通常 0.3~3MB，而 computer use 一轮会连拍很多张；不设上限会把工作区写爆。
 * 超限的块**照样点名**（含体积），只是不落盘。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 单次调用最多落盘的图片数。 */
export const MCP_IMAGE_MAX_COUNT = 4
/** 单次调用落盘图片的合计字节上限。 */
export const MCP_IMAGE_MAX_BYTES = 8 * 1024 * 1024

/** MCP 内容块（只声明我们读得到的字段；其余类型原样不看，只记 type）。 */
export interface McpContentBlock {
  type?: string
  text?: string
  /** image 块：base64（无 `data:` 前缀）。 */
  data?: string
  mimeType?: string
  /** resource 块。 */
  resource?: { uri?: string; mimeType?: string }
  /** resource_link 块。 */
  uri?: string
}

/** 落盘设置（缺省不落盘：只注明）。 */
export interface McpBlockArtifacts {
  /** 落盘目录（不存在则建）。缺省 = 不落盘。 */
  dir?: string | undefined
  /** 文件名前缀（server/tool/时间戳，调用方拼好）。 */
  base?: string | undefined
  maxCount?: number | undefined
  maxBytes?: number | undefined
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
}

/** 文件名安全的片段（工具名/服务名可能带 `__`、空格、斜杠）。 */
function safePart(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60)
}

/** base64 解码后的字节数（不解码就能算：4 字符 = 3 字节，尾部 padding 扣掉）。 */
export function base64Bytes(b64: string): number {
  const len = b64.length
  if (len === 0) return 0
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((len * 3) / 4) - padding
}

/** 人类的体积写法（KB 一位小数；≥1MB 用 MB）。 */
function humanBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${(n / 1024).toFixed(1)}KB`
}

/**
 * 落盘的图**引用**（spec/mcp-client.md 演进节）：说明行给模型读，引用给请求侧拿去附图。
 * 只记「在哪、多大、什么类型」——字节在磁盘上，不进日志。
 */
export interface SavedBlockImage {
  path: string
  mediaType: string
  bytes: number
}

/**
 * 把非文本块转成**给模型看的说明行**（纯函数，除了落盘那一步），并把落盘的图作为**引用**交出去。
 *
 * 落盘失败（目录建不了/写不进）**不许静默变回「无输出」**：仍返回说明行，并说清没落盘。
 * 说明行只说「图存到哪」——**不断言模型看不看得见**：那取决于这次请求有没有把它附上去
 * （模型声明没声明视觉、上限够不够），是请求侧的事（spec/mcp-client.md 演进节）。
 */
export function describeBlocks(
  blocks: readonly McpContentBlock[],
  artifacts?: McpBlockArtifacts,
): { lines: string[]; images: SavedBlockImage[] } {
  const maxCount = artifacts?.maxCount ?? MCP_IMAGE_MAX_COUNT
  const maxBytes = artifacts?.maxBytes ?? MCP_IMAGE_MAX_BYTES
  const lines: string[] = []
  const images: SavedBlockImage[] = []
  let imageIndex = 0
  let savedCount = 0
  let savedBytes = 0
  const others = new Map<string, number>()

  for (const b of blocks) {
    const type = b.type ?? 'unknown'
    if (type === 'image' && typeof b.data === 'string') {
      imageIndex += 1
      const mime = b.mimeType ?? 'image/unknown'
      const bytes = base64Bytes(b.data)
      const tooMany = savedCount >= maxCount
      const tooBig = savedBytes + bytes > maxBytes
      let savedPath: string | undefined
      if (artifacts?.dir !== undefined && artifacts.dir !== '' && !tooMany && !tooBig) {
        try {
          mkdirSync(artifacts.dir, { recursive: true })
          const ext = EXT_BY_MIME[mime.toLowerCase()] ?? 'bin'
          const name = `${safePart(artifacts.base ?? 'mcp')}-${imageIndex}.${ext}`
          const path = join(artifacts.dir, name)
          writeFileSync(path, Buffer.from(b.data, 'base64'))
          savedPath = path
          savedCount += 1
          savedBytes += bytes
          images.push({ path, mediaType: mime, bytes })
        } catch {
          savedPath = undefined // 落盘失败：下面照实说（不退化成「无输出」）
        }
      }
      const why = tooMany ? `超过每次 ${maxCount} 张的上限` : tooBig ? `超过每次 ${humanBytes(maxBytes)} 的上限` : undefined
      lines.push(
        `[图片块 ${imageIndex}：${mime}，约 ${humanBytes(bytes)}` +
          (savedPath !== undefined
            ? `，已存到 ${savedPath}`
            : why !== undefined
              ? `，未落盘（${why}）`
              : '，未落盘（本入口没有可写目录）') +
          ']',
      )
      continue
    }
    if (type === 'text') continue // text 块在上面已经并进正文了（别把正常的文本算成「未呈现」）
    others.set(type, (others.get(type) ?? 0) + 1)
  }

  for (const [type, count] of others) {
    lines.push(`[未呈现的内容块 ${count} 个：type=${type}（本版本只把文本给模型）]`)
  }
  return { lines, images }
}
