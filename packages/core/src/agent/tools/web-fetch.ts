/**
 * web_fetch 工具（spec/web-fetch.md）：抓取 URL 文本。SSRF 防护在 net/ssrf.ts + net/fetch.ts。
 * 未配置 provider → 无需（web_fetch 无 key 依赖）；web_search 记档不做（需搜索 provider）。
 * 依赖注入：允许测试注入 fetchPublicText 替身。
 */
import type { Tool } from '../tool.ts'
import { fetchPublicText } from '../../net/fetch.ts'
import { htmlToText } from '../../net/html.ts'
import { stripHiddenChars } from '../../net/sanitize.ts'
import { READ_FILE, WEB_FETCH } from './names.ts'

/** 允许直接返回文本的 Content-Type 前缀。 */
const TEXT_CONTENT_TYPES = ['text/', 'application/json', 'application/xml', 'application/xhtml+xml', 'application/javascript', 'application/x-javascript']

function isTextContentType(ct: string): boolean {
  return TEXT_CONTENT_TYPES.some((p) => ct.startsWith(p))
}

/**
 * 抓取函数（可注入替身测试）。
 * `decodeNote`（`G2-05`）= 解码**不如实**时的说明（响应声明的 charset 本机不认、或未声明又不是合法 UTF-8）：
 * 它必须进模型可见正文 —— 乱码而不出声是最坏的一种「成功」。
 */
export type FetchFn = (raw: string, opts?: { allowPrivateHosts?: boolean; timeoutMs?: number }) => Promise<{ status: number; contentType: string; text: string; decodeNote?: string }>

export function createWebFetchTool(fetchFn: FetchFn = (raw, opts) => fetchPublicText(raw, opts)): Tool {
  return {
    name: WEB_FETCH,
    // **不是只读**：契约（tool.ts）写明「只读 = 无外部世界副作用（不写文件/**网络**/进程）」，
    // 而抓取 URL 正是外部网络副作用。此前标 true 的真实后果：policy `read-only` profile 对
    // readOnly 工具自动放行 → 「只读档」实际允许向任意 URL 发请求（数据可编码进 URL 外泄），
    // 且 MCP 默认只读暴露面会把它透给外部 agent。2026-09-13 修（做 B2 时由暴露面清点暴露）。
    readOnly: false,
    // **直接触达外部世界**：read-only / workspace 档下要用户点头（`spec/policy.md` 演进）。
    // 上面那条注释说的"2026-09-13 修"只覆盖了 plan 模式与 MCP 暴露面——profile 档位这条路
    // 当时没修（非路径工具当时没有任何档位约束），2026-09-16 补 `external` 才真正兜住。
    external: true,
    description:
      '抓取指定 URL 的文本内容（http/https）。用于获取网页/文档/接口返回内容。SSRF 防护：私网/元数据/localhost 地址被拒。HTML 会尽力转纯文本。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要抓取的完整 URL（http/https）' },
      },
      required: ['url'],
    },
    async run(input) {
      const raw = typeof input.url === 'string' ? input.url.trim() : ''
      if (!raw) return { kind: 'error', message: `${WEB_FETCH}: 缺 url` }
      try {
        const { status, contentType, text, decodeNote } = await fetchFn(raw)
        /**
         * **非 2xx 要把响应正文带上**（`U-17`，2026-11-27 对抗审查）：第一版只回 `HTTP 404`，
         * 而**错误正文往往正是最有用的那部分** —— API 的 `{"error":"invalid token"}`、
         * 站点维护页、限流说明都在里面。丢掉正文，模型只能换 URL 瞎试。
         * 上限 800 字符：够看清原因，又不会被一页错误 HTML 灌爆上下文。
         */
        if (status < 200 || status >= 300) {
          const 片段 = (text ?? '').trim()
          const 节选 = 片段 === '' ? '' : `\n响应正文（前 ${String(Math.min(片段.length, 800))} 字符）：\n${片段.slice(0, 800)}`
          return { kind: 'error', message: `${WEB_FETCH}: HTTP ${status}${节选}` }
        }
        const ct = (contentType ?? '').split(';')[0]!.trim().toLowerCase()
        /**
         * **没声明 Content-Type 时按内容嗅探**（`U-17`）：第一版 `if (ct && !isText…)` 里那个
         * `ct &&` 意味着**服务端不给 Content-Type 就直接当文本** —— 实测一段 PNG 字节被原样当
         * 「文本」返回给模型（含 NUL）。判据与 `read_file` 同款：含 NUL 就当二进制。
         */
        if (ct === '' && /\u0000/u.test(text ?? '')) {
          return {
            kind: 'error',
            message: `${WEB_FETCH}: 内容看起来是**二进制**（服务端没给 Content-Type，但正文里含 NUL 字节）。`
              + '要它：用 bash 下载到磁盘（`curl -sL <url> -o /tmp/x.bin`），再看是什么格式、用对应工具处理。',
          }
        }
        if (ct && !isTextContentType(ct)) {
          /**
           * **明确报不支持 + 指路**（`G2-04`）：以前只有一句「仅文本类」，模型拿到它只能换 URL 再试。
           * 现在按**是什么**给出各自的那条出口 —— PDF 先转文本、图片走视觉管道（下载到磁盘再 `read_file`）。
           */
          const 出口 =
            ct === 'application/pdf'
              ? '要里面的文字：用 bash 先下载再转文本（`curl -sL <url> -o /tmp/x.pdf && pdftotext /tmp/x.pdf - | head -200`）。'
              : ct.startsWith('image/')
                ? `要看图：用 bash 把它下载到磁盘（\`curl -sL <url> -o /tmp/x.png\`），再用 ${READ_FILE} 打开 —— 它会把图片登记为图像附件（模型声明视觉输入时随请求发送）。`
                : '先看它的文本形态（例如同名的 .txt/.json 端点），或用 bash 下载后用能处理它的工具转成文本。'
          return { kind: 'error', message: `${WEB_FETCH}: 不支持的内容类型 ${ct}（只取文本）。${出口}` }
        }
        const body = ct.startsWith('text/html') ? htmlToText(text) : text
        /**
         * **不可见字符清洗**（`G6-61`）：抓回来的是**不可信内容**，而 `Cf`/`Co`/`Cn`/变体选择符在终端里
         * 看不见、却能承载完整指令（ASCII smuggling）⇒ 归一（NFKC）+ 剥离，并**如实报数**（静默改字节最坑）。
         */
        const 清洗 = stripHiddenChars(body)
        const 清洗注 = 清洗.removed > 0
          ? `\n（已剥离 ${清洗.removed} 个不可见字符：${清洗.kinds.join('/')} —— 防隐藏指令走私；本结果不是原文逐字节复现）`
          : ''
        // 如实标注（`G2-05`）：解不出来就说清「这段可能是乱码、为什么」，别让模型拿乱码当正文
        const 尾注 = decodeNote !== undefined && decodeNote !== '' ? `\n（${decodeNote}）` : ''
        if (!清洗.text.trim()) return { kind: 'success', output: `(空内容)${尾注}${清洗注}` }
        return { kind: 'success', output: `${清洗.text}${尾注}${清洗注}` }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
