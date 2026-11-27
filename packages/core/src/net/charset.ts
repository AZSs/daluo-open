/**
 * 响应文本的**字符集解析与解码**（`G2-05`，spec/web-fetch.md 演进节）。
 *
 * **缺口**：此前固定 `Buffer.toString('utf8')` —— 一个 GBK / Shift_JIS 页面（或 `charset=` 说得很清楚、
 * 但正文不是 UTF-8 的响应）到了模型手里就是一片乱码，而工具**什么都不说**（静默 mojibake 比报错更坏：
 * 模型会拿乱码当正文推理）。
 *
 * 三条口径（都写进 spec）：
 * ① **只认声明**：`Content-Type` 的 `charset=` 优先；没有就嗅 HTML 头部的 `<meta charset>` / `http-equiv`；
 *    仍然没有 ⇒ UTF-8（BOM 优先）。
 * ② **不认识就如实说**：声明的标签本机解码器不认（ICU 缺该表）⇒ 按 UTF-8 解 **并在结果里带一条说明**，
 *    绝不假装解对了。
 * ③ **不猜**：没有声明、又不是合法 UTF-8 时，不做「试 GBK／试 Big5」的猜测（猜错同样是乱码，而且
 *    猜对也说不清依据）——按 UTF-8 解 + 如实标注「未声明且不是合法 UTF-8」。
 */

import { extname } from 'node:path'

/** 解码结果：`如实` 非空 ⇒ 调用方必须把这句话带进模型可见的正文（不许吞）。 */
export interface 解码结果 {
  text: string
  编码: string
  如实?: string
}
/** 头部里能嗅多少字节（HTML 的 meta 只可能在很前面；再往后就是正文了）。 */
const 嗅探字节数 = 2048

/** 从 `Content-Type` 取值里抽 `charset=`（去引号、小写；`charset=""` 视为没给）。 */
function 头部字符集(contentType: string): string | undefined {
  const m = /charset\s*=\s*("([^"]*)"|'([^']*)'|([^;\s]+))/i.exec(contentType)
  const v = (m?.[2] ?? m?.[3] ?? m?.[4] ?? '').trim().toLowerCase()
  return v === '' ? undefined : v
}

/** 在头部字节里嗅 `<meta charset=...>` / `<meta http-equiv=... content="...charset=...">`。 */
export function 嗅探HTML字符集(头部: Buffer): string | undefined {
  // 只按 latin1 读（meta 永远在 ASCII 区；用 utf8 读会把非法序列变成替换符，反而错过 ASCII 片段）
  const 文字 = 头部.toString('latin1')
  const 直接 = /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9_:.+-]+)/i.exec(文字)
  if (直接?.[1] !== undefined) return 直接[1].toLowerCase()
  const 等价 = /<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([A-Za-z0-9_:.+-]+)/i.exec(文字)
  return 等价?.[1]?.toLowerCase()
}

/**
 * 解析这次响应用什么字符集：`Content-Type` 的 `charset=` 优先；没有且是 HTML（或类型未知）时嗅 meta。
 * 返回 `undefined` = 没声明（调用方按 UTF-8，BOM 优先）。
 */
export function 解析字符集(contentType: string | undefined, 头部字节: Buffer): string | undefined {
  if (contentType !== undefined) {
    const 声明 = 头部字符集(contentType)
    if (声明 !== undefined) return 声明
  }
  const 类型 = (contentType ?? '').split(';')[0]!.trim().toLowerCase()
  // 只有 HTML 才嗅 meta（JSON/纯文本里出现 `<meta charset>` 纯属巧合，不该改变解码口径）
  if (类型 !== '' && 类型 !== 'text/html' && 类型 !== 'application/xhtml+xml') return undefined
  return 嗅探HTML字符集(头部字节.subarray(0, 嗅探字节数))
}

/** BOM 判定的编码（有 BOM 时它比任何声明都权威）。 */
function BOM编码(字节: Buffer): 'utf-8' | 'utf-16le' | 'utf-16be' | undefined {
  if (字节.length >= 3 && 字节[0] === 0xef && 字节[1] === 0xbb && 字节[2] === 0xbf) return 'utf-8'
  if (字节.length >= 2 && 字节[0] === 0xff && 字节[1] === 0xfe) return 'utf-16le'
  if (字节.length >= 2 && 字节[0] === 0xfe && 字节[1] === 0xff) return 'utf-16be'
  return undefined
}

/** 是不是合法 UTF-8（用 `fatal` 解码探一次；空正文算合法）。 */
function 是合法UTF8(字节: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(字节)
    return true
  } catch {
    return false
  }
}

/** 按解析出的字符集解码正文；解不了 / 没声明又不像 UTF-8 时**如实标注**（`如实` 字段）。 */
export function 解码文本(字节: Buffer, 声明?: string): 解码结果 {
  const bom = BOM编码(字节)
  if (bom !== undefined) return { text: new TextDecoder(bom).decode(字节), 编码: bom }
  if (声明 !== undefined) {
    try {
      return { text: new TextDecoder(声明).decode(字节), 编码: 声明 }
    } catch {
      return {
        text: new TextDecoder('utf-8').decode(字节),
        编码: 'utf-8',
        如实: `响应声明的 charset=${声明} 本机解码器不认识：已按 utf-8 解出（中文等非 ASCII 内容可能是乱码）`,
      }
    }
  }
  if (!是合法UTF8(字节)) {
    return {
      text: new TextDecoder('utf-8').decode(字节),
      编码: 'utf-8',
      如实: '响应没有声明 charset，且正文不是合法 UTF-8：已按 utf-8 解出（中文等非 ASCII 内容可能是乱码）',
    }
  }
  return { text: new TextDecoder('utf-8').decode(字节), 编码: 'utf-8' }
}

/**
 * 从**文件**推断字符集声明：只对 HTML / XML 族按扩展名嗅 `<meta charset>`。
 *
 * 为什么按扩展名：`<meta charset>` 出现在纯文本 / JSON 里纯属巧合，认了它等于让正文里的一个字串
 * 改变解码口径（与 `解析字符集` 对 HTTP 的口径同源：**只认协议里说得清楚的声明**）。
 *
 * 2026-10-21 从 `agent/tools/read-file.ts` 上移到这里：`grep` 的兜底路径也要按同一套口径解码，
 * 两处各写一份就会出现「read 认得、grep 认不得」的分裂。
 */
/**
 * **按原编码写回**（`U-11`，2026-11-27）：`edit` 用 `解码文本` 读出文本后必须用**同一个编码**写回，
 * 否则 GBK / UTF-16 文件会被静默改成 UTF-8 乱码（原先裸 `readFile(...,'utf8')` 就是这个后果）。
 *
 * 边界如实记：Node 的 `TextEncoder` **只支持 utf-8**；非 utf-8 编码要走 `Buffer` 的 legacy 编码
 * （`latin1`/`utf16le` 有原生支持，gbk 等没有）。所以这里对**不支持的编码 fail loud**，
 * 不静默写 utf8 —— 「改不了」比「改坏」好。
 */
export function 编码回原样(text: string, 编码: string, 带BOM = false): Buffer {
  const 规范 = 编码.toLowerCase()
  if (规范 === 'utf-8' || 规范 === 'utf8') {
    const 体 = Buffer.from(text, 'utf8')
    // **UTF-8 的 BOM 也要补回**（`U-11` 二轮）：`TextDecoder` 同样会吃掉它
    return 带BOM ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), 体]) : 体
  }
  if (规范.startsWith('utf-16le') || 规范 === 'utf-16le') {
    const 体 = Buffer.from(text, 'utf16le')
    /**
     * **BOM 要补回**（`U-11`）：`TextDecoder('utf-16le')` 解码时会**吃掉** BOM，所以写回时不补就把
     * 文件的字节签名改了（很多工具靠 BOM 认 UTF-16，丢了就成「偶数位带 0 的二进制」）。
     */
    return 带BOM ? Buffer.concat([Buffer.from([0xff, 0xfe]), 体]) : 体
  }
  if (规范 === 'latin1' || 规范 === 'iso-8859-1') return Buffer.from(text, 'latin1')
  throw new Error(
    `这个文件不是 UTF-8（检测到 ${编码}），而 edit 只能按 UTF-8 / UTF-16LE / Latin-1 写回。`
    + '为避免把它写成乱码，本次**没有写入**。改法：用 bash 里的 `iconv -f <编码> -t utf-8` 转换后再编辑，'
    + '或直接以 UTF-8 重建整份内容。',
  )
}

/** 原始字节里是不是带着与 `编码` 匹配的 BOM（`edit` 用它决定写回时补不补）。 */
export function 有BOM(字节: Buffer, 编码: string): boolean {
  const 规范 = 编码.toLowerCase()
  if (规范 === 'utf-8' || 规范 === 'utf8') return 字节.length >= 3 && 字节[0] === 0xef && 字节[1] === 0xbb && 字节[2] === 0xbf
  if (规范.startsWith('utf-16le')) return 字节.length >= 2 && 字节[0] === 0xff && 字节[1] === 0xfe
  if (规范.startsWith('utf-16be')) return 字节.length >= 2 && 字节[0] === 0xfe && 字节[1] === 0xff
  return false
}

/**
 * **解码结果能不能安全写回**（`U-11` 二轮 P0）：`如实` 非空表示「**没认出来**这个文件是什么编码」
 * （`解码文本` 已回落到 utf-8 并在 `如实` 里写了这件事）。那种文件按 utf-8 写回**就是改坏**——
 * GBK/GB18030 之类的字节在 utf-8 下会被替换成 U+FFFD，中文全丢。
 * 所以判定要同时看 `如实` 与 `编码`：认不出 ⇒ 不可写。
 */
export function 解码可写回(解码: { 编码: string; 如实?: string }): boolean {
  if (解码.如实 !== undefined && 解码.如实 !== '') return false
  return 可写回(解码.编码)
}

/** 这个编码能不能安全写回（`edit`/`multiedit` 用它在读之前就 fail loud，别读完了才说写不了）。 */
export function 可写回(编码: string): boolean {
  const 规范 = 编码.toLowerCase()
  return 规范 === 'utf-8' || 规范 === 'utf8' || 规范.startsWith('utf-16le') || 规范 === 'latin1' || 规范 === 'iso-8859-1'
}

export function 文件字符集声明(path: string, 字节: Buffer): string | undefined {
  const 后缀 = extname(path).toLowerCase()
  if (!['.html', '.htm', '.xhtml', '.svg', '.xml', '.xsl', '.rss', '.atom'].includes(后缀)) return undefined
  return 嗅探HTML字符集(字节.subarray(0, 嗅探字节数))
}
