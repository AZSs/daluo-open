/**
 * 请求体与附件收件箱的**原语**（拆 `server.ts`，第 18 刀）。
 *
 * **搬运动机**：`readCappedBytes` 有两个消费方（node:http 适配器；`/upload`），`/upload` 又要用
 * 「文件名安全化 + 文本判定」这两条上传专用规则。放在同一个文件里，是因为它们共享**同一条上限口径**：
 * 附件收件箱**不另开更大的口子**——上传上限就是请求体上限（在传输硬化上开洞换便利，不值）。
 *
 * **两条纪律**（都是真 bug 的产物，别在后续改动里回退）：
 * 1. **读字节，不进 UTF-8**：适配器原先把 body `toString('utf8')` 再交给 seam，非 UTF-8 的字节
 *    在路上就被改掉（非法序列变 U+FFFD），附件「逐字节原样存」当场被它破掉。
 * 2. **超限立刻定案**（丢弃已收的、回真正的 413）：旧实现 `req.destroy()` 让客户端只看到连接被拆，
 *    既非 413 也非 500；等 body drain 完再回会让「声明 50MB 只发 2KB」的请求 2s 内拿不到响应。
 */
import type { IncomingMessage } from 'node:http'
import { basename } from 'node:path'

export const UPLOADS_SUBDIR = 'uploads'
/** 重名后缀最多试这么多个（再冲突就明拒，不做无界循环）。 */
export const MAX_UPLOAD_SUFFIX = 100

/** 上传文件名：**只取 basename** + 剥控制字符 + 长度上限；空/`.`/`..` → 用户错误。 */
export function safeUploadName(raw: string): string {
  const flat = raw.replace(/\\/gu, '/')
  const name = basename(flat).replace(/[\u0000-\u001f\u007f]/gu, '').trim()
  if (name === '' || name === '.' || name === '..') {
    throw new Error(`文件名不可用：${JSON.stringify(raw)}`)
  }
  return name.length > 120 ? name.slice(0, 120) : name
}

/** 按读面同一条规则判「是不是文本」：含 NUL 或非法 UTF-8 ⇒ 非文本（**不**据此拒绝，只是如实标）。 */
export function looksLikeText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/** 会话检索：一页的缺省与上限（判据：超上限**拒绝**而不是静默截断——与文件读面同一条口径）。 */

/**
 * 读 body 的**字节**：二进制安全。
 *
 * **为什么需要它（真 bug 的教训）**：适配器原先把请求体 `toString('utf8')` 再交给 seam，
 * 于是**非 UTF-8 的字节在路上就被改掉**（非法序列变成 U+FFFD）——附件上传的「逐字节原样存」这条判据
 * 当场把它抓了出来（判据 5）。文本走法不变（`readCappedBody` 是它的薄包装）。
 *
 * 上限语义：**按字节**计量（`Buffer.byteLength`，不是 JS 字符数——40 万汉字只有 40 万字符但有 ~1.2MB）。
 * 超限**不掐连接**：立刻定案（丢弃已收的），让调用方收到真正的 **413**——
 * 旧实现 `req.destroy()` 会让客户端只看到连接被拆（既非 413 也非 500，错误语义不诚实）。
 */
export function readCappedBytes(req: IncomingMessage, limit: number): Promise<{ bytes: Buffer; tooLarge: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const finish = (result: { bytes: Buffer; tooLarge: boolean }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > limit) {
        chunks.length = 0 // 丢弃已收的（不再持有大 body；内存上界 ≈ limit + 单 chunk）
        // **立刻定案**：不等 body drain 完（二次自审实测：等 drain 会让「声明 50MB 只发 2KB」的
        // 请求 2s 内拿不到任何响应，占住连接直到 Node 的 requestTimeout）。
        finish({ bytes: Buffer.alloc(0), tooLarge: true })
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish({ bytes: Buffer.concat(chunks), tooLarge: false }))
    req.on('error', reject)
  })
}

/** 文本读法（`/chat` `/answer` 这些 JSON 体用）：字节 → UTF-8 字符串。 */
export async function readCappedBody(req: IncomingMessage, limit: number): Promise<{ text: string; tooLarge: boolean }> {
  const { bytes, tooLarge } = await readCappedBytes(req, limit)
  return { text: tooLarge ? '' : bytes.toString('utf8'), tooLarge }
}
