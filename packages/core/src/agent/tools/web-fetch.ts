/**
 * web_fetch 工具（spec/web-fetch.md）：抓取 URL 文本。SSRF 防护在 net/ssrf.ts + net/fetch.ts。
 * 未配置 provider → 无需（web_fetch 无 key 依赖）；web_search 记档不做（需搜索 provider）。
 * 依赖注入：允许测试注入 fetchPublicText 替身。
 */
import type { Tool } from '../tool.ts'
import { fetchPublicText } from '../../net/fetch.ts'
import { htmlToText } from '../../net/html.ts'
import { WEB_FETCH } from './names.ts'

/** 允许直接返回文本的 Content-Type 前缀。 */
const TEXT_CONTENT_TYPES = ['text/', 'application/json', 'application/xml', 'application/xhtml+xml', 'application/javascript', 'application/x-javascript']

function isTextContentType(ct: string): boolean {
  return TEXT_CONTENT_TYPES.some((p) => ct.startsWith(p))
}

/** 抓取函数（可注入替身测试）。 */
export type FetchFn = (raw: string, opts?: { allowPrivateHosts?: boolean; timeoutMs?: number }) => Promise<{ status: number; contentType: string; text: string }>

export function createWebFetchTool(fetchFn: FetchFn = (raw, opts) => fetchPublicText(raw, opts)): Tool {
  return {
    name: WEB_FETCH,
    readOnly: true,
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
      if (!raw) return { kind: 'error', message: 'web_fetch: 缺 url' }
      try {
        const { status, contentType, text } = await fetchFn(raw)
        if (status < 200 || status >= 300) return { kind: 'error', message: `web_fetch: HTTP ${status}` }
        const ct = (contentType ?? '').split(';')[0]!.trim().toLowerCase()
        if (ct && !isTextContentType(ct)) {
          return { kind: 'error', message: `web_fetch: 不支持的内容类型 ${ct}（仅文本类）` }
        }
        const body = ct.startsWith('text/html') ? htmlToText(text) : text
        if (!body.trim()) return { kind: 'success', output: '(空内容)' }
        return { kind: 'success', output: body }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
