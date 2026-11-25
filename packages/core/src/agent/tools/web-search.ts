/**
 * `web_search`（`T-01`，`spec/web-fetch.md` 演进节「模式 2 落地」）。
 *
 * 为什么是「可配置端点」而不是内置某家 provider：`spec/web-fetch.md` 决策 1 早就裁定**不引第三方搜索
 * provider**（无 key 时那个工具只能自证是壳，且会凭空多一条外部依赖与凭证面）。这里不新增任何依赖或默认
 * 服务：端点由使用者自己给（`DALUO_WEB_SEARCH_URL`），**没配就不注册这个工具**——模型看不到看不见的东西。
 *
 * 三条刻意的取舍：
 * 1. **只回标题 / URL / 片段**，绝不替模型抓正文：正文一律走 `web_fetch`（那里有 SSRF 闸与解码告知）。
 *    搜索索引里的片段是**二手**的，可能过期或被改写，所以回执里明说「不是证据」。
 * 2. **404 记一次，本进程不再探测**（wave #3080 的同款教训）：服务端没这个能力时，每一轮都白打一次网络，
 *    日志里看不出为什么慢；记住之后直接回「这个进程不再试」。
 * 3. **端点由使用者配置 ⇒ 按受信任配置处理**（不复用 `web_fetch` 的私网拦截）：内网搜索服务是正当用法，
 *    而**结果里的 URL 我们不抓**，所以私网拦截该发生在 `web_fetch`，不该在这里重复一遍再把它拦死。
 */
import { stripHiddenChars } from '../../net/sanitize.ts'
import type { Tool } from '../tool.ts'
import { WEB_FETCH, WEB_SEARCH } from './names.ts'

/** 回执里最多给几条（再多也不省事：模型还得逐条 `web_fetch` 去核）。 */
export const MAX_SEARCH_RESULTS = 8
/** 单条片段截断（防止一个服务把整页塞进 snippet）。 */
const SNIPPET_MAX = 300
/** 单条标题截断（搜索服务的 title 可以是整段 HTML 文本）。 */
const TITLE_MAX = 160
/** 单条 URL 上限（正常 URL 远小于它；超了基本是把正文塞进 url 字段）。 */
const URL_MAX = 2048
/** 回执体上限：`web_fetch` 那条路有 2MB 上限，这里同样不该无界读。 */
const BODY_MAX = 2 * 1024 * 1024
const TIMEOUT_MS = 10_000

export interface SearchHit {
  title: string
  url: string
  snippet?: string
}

/**
 * 解析搜索服务的回执。**容忍两种形状**（自己的最小契约 + wave/CC 风格的 `content` 数组）：
 * 前者是本文档写的 `{results:[{title,url,snippet}]}`，后者是 `{results:[{content:[{title,url,snippet}]}]}`。
 * 解析不出来的条目**丢掉**（并在结果里如实说丢了几条），不猜、不补。
 */
export interface ParseOutcome {
  /** **回执形状本身认识吗**：不认识就是「没搜成」（不是「没搜到」）。 */
  recognized: boolean
  hits: SearchHit[]
  dropped: number
}

/**
 * 解析搜索服务的回执。**区分「认识但没有结果」与「根本不认识」**——两者在模型眼里后果相反：
 * 前者该改 query 重试，后者该去看端点契约。所以形状不认识时给 `recognized:false`，
 * 调用方把它翻成 error（`{error:"rate limited"}` / `{items:[...]}` / `{results:"…"}` 都是这一类）。
 */
export function parseSearchHits(payload: unknown): ParseOutcome {
  const 根 = payload as { results?: unknown } | null
  if (根 === null || typeof 根 !== 'object' || !Array.isArray(根.results)) {
    return { recognized: false, hits: [], dropped: 0 }
  }
  const hits: SearchHit[] = []
  let dropped = 0
  for (const 项 of 根.results as unknown[]) {
    const 展开 = 展开一条(项)
    // **展开为 0 条也要计数**：`null` / 字符串 / 没有 url 也没有 content 的对象都是「不合约定的条目」
    if (展开.length === 0) { dropped += 1; continue }
    for (const h of 展开) {
      if (h.url === '') { dropped += 1; continue }
      if (hits.length >= MAX_SEARCH_RESULTS) { dropped += 1; continue }
      hits.push(h)
    }
  }
  return { recognized: true, hits, dropped }
}

function 展开一条(项: unknown): SearchHit[] {
  const o = 项 as Record<string, unknown> | null
  if (o === null || typeof o !== 'object') return []
  // 形状 A：直接是命中
  if (typeof o.url === 'string') return [规范一条(o)]
  // 形状 B：`content` 数组包一层
  if (Array.isArray(o.content)) return o.content.flatMap((c) => 展开一条(c))
  return []
}

function 规范一条(o: Record<string, unknown>): SearchHit {
  /**
   * 不可信网络文本一律清洗（与 `web-fetch.ts` 同一口径）：去隐藏字符、**去 C0 控制字符**
   * （`\u001b[31m` 这种 ANSI 序列进了上下文，模型可能照着渲染出它以为的「格式」，终端里还会染色）、
   * 折成一行的空白。`stripHiddenChars` 只管 Cf/Co/Cn 与走私区，**不管 C0**，所以这里再补一刀。
   */
  const 清洗 = (v: string): string =>
    stripHiddenChars(v).text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  const title = 清洗(typeof o.title === 'string' ? o.title : '').slice(0, TITLE_MAX)
  /**
   * URL 同样要清洗（2026-11-25 第二轮独立审查抓到：标题/片段都折行了，唯独 URL 只 `trim()`）：
   * 带内部换行 / U+2028 / 零宽字符的 URL 能**伪造出结果行**、把指令塞进回执——而搜索条目正是
   * 最不可信的那类输入。清洗后仍含空白或控制字符的，直接当不合约定的条目丢掉。
   */
  const url清洗 = typeof o.url === 'string' ? stripHiddenChars(o.url) : { text: '', removed: 0 }
  const raw = url清洗.text.trim()
  /**
   * **隐藏字符出现在 URL 里 ⇒ 整条丢掉，不静默改写**：改过的 URL 已经不是索引给的那条了，
   * 而「静默改字节」正是本仓最忌讳的失败形态（清洗是为了防注入，不是为了让可疑输入变得可用）。
   */
  const 形状可疑 = url清洗.removed > 0
    || /[\s\u0000-\u001f\u007f\u2028\u2029]/.test(raw)
    || raw.length > URL_MAX
  // 只认 http(s)：`javascript:` / `file:` 之类进了回执，模型照着抓就是一次越权尝试（`web_fetch` 会拒，但别先给它）
  const url = !形状可疑 && /^https?:\/\//i.test(raw) ? raw : ''
  const snippet = 清洗(typeof o.snippet === 'string' ? o.snippet : '').slice(0, SNIPPET_MAX)
  // 标题空的时候**不拿 URL 顶上**：那会让回执出现连续两行一样的 URL（阅读噪音），渲染时按「只有 URL」输出
  return { title, url, ...(snippet === '' ? {} : { snippet }) }
}

/** 回执正文：**标题 / URL / 片段**三件，外加一句「这不是证据、要引用就 fetch 原文」。 */
export function formatSearchHits(query: string, hits: readonly SearchHit[], dropped: number): string {
  if (hits.length === 0) {
    return `没有搜到结果（query=${JSON.stringify(query)}${dropped > 0 ? `，另有 ${dropped} 条形状不合契约被丢弃` : ''}）。`
      + `换个说法再搜，或直接用 ${WEB_FETCH} 抓你已知的 URL。`
  }
  const 行 = hits.map((h, i) => {
    const 头 = h.title === '' ? `${i + 1}. ${h.url}` : `${i + 1}. ${h.title}\n   ${h.url}`
    return `${头}${h.snippet === undefined ? '' : `\n   ${h.snippet}`}`
  })
  const 尾 = `（共 ${hits.length} 条${dropped > 0 ? `，另丢弃 ${dropped} 条形状不合契约或超上限的` : ''}。`
    + `**这些片段来自搜索索引，不是证据**——要引用事实就挑 URL 用 ${WEB_FETCH} 取原文再下结论。）`
  return `${行.join('\n')}\n${尾}`
}

/** 有界读回执：按**字节**累加，超上限立刻 `cancel()` 并如实说明（不把整个 body 读进内存）。 */
async function 读有界(回: Response, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  if (回.body === null) return { ok: true, text: '' }
  const reader = 回.body.getReader()
  const 块s: Uint8Array[] = []
  let 字节 = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      字节 += value.byteLength
      if (字节 > maxBytes) {
        await reader.cancel()
        return { ok: false, reason: `回执过大（已读 ${字节} 字节 > ${maxBytes}）` }
      }
      块s.push(value)
    }
  } catch (error) {
    return { ok: false, reason: `读回执失败（${error instanceof Error ? error.message : String(error)}）` }
  }
  return { ok: true, text: new TextDecoder().decode(Buffer.concat(块s.map((c) => Buffer.from(c)))) }
}

/**
 * 本进程内已确认「服务端没这个能力」的端点（404 之后不再白打网络）。
 *
 * **非会话真相，进程内可丢弃**（`CLAUDE.md` 原则 1 的二等公民）：它只是「别重复白打一次网络」的记忆，
 * 进程死即灭、不进事件日志、不参与 fold/compaction；重启后重新探测一次是**有意**的（换 build/换服务端）。
 */
const 不可用端点 = new Set<string>()

/** 测试用：清掉探测缓存（生产不调用）。 */
export function 重置搜索探测缓存(): void {
  不可用端点.clear()
}

export interface WebSearchOptions {
  /** 搜索端点（POST，JSON `{query}`）。缺省取自 `DALUO_WEB_SEARCH_URL`（装配层读，见 `assembly.ts`）。 */
  url: string
  /** 可选的 Bearer（`DALUO_WEB_SEARCH_KEY`）。 */
  key?: string
  /** 注入替身（测试）；缺省真 fetch。 */
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export function createWebSearchTool(opts: WebSearchOptions): Tool {
  const 端点 = opts.url
  // **`http://` + key = Bearer 明文上网**（2026-11-25 审查指出）：要么别给 key，要么用 https。
  if (opts.key !== undefined && opts.key !== '' && !/^https:\/\//i.test(端点)) {
    throw new Error(`web_search: DALUO_WEB_SEARCH_KEY 只允许配在 https 端点上（当前 ${JSON.stringify(端点)}）——`
      + '明文 http 会把 Bearer 发上网')
  }
  // **惰性取 fetch**：构造时抓全局会让「替换 globalThis.fetch」的宿主/测试拿不到自己的实现
  const 取 = (url: string, init: RequestInit): Promise<Response> => (opts.fetchImpl ?? fetch)(url, init)
  /**
   * 探测缓存的键 = **端点 + 凭据指纹**：同一个 URL 换 key 是另一个能力面（例如换到没有搜索权限的账号），
   * 拿 A 的 404 去封 B 等于把一次配置失误放大成永久禁用。
   */
  const 缓存键 = `${端点}\u0000${opts.key ?? ''}`
  return {
    name: WEB_SEARCH,
    // 与 `web_fetch` 同一档：网络出站是**外部世界副作用**，不是只读
    readOnly: false,
    external: true,
    description:
      '联网搜索：给一句查询，返回若干条「标题 / URL / 片段」。'
      + `片段来自搜索索引、**不是证据**——要引用事实就挑 URL 用 ${WEB_FETCH} 抓原文再下结论。`,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要搜索的查询（一两句自然语言，别塞 URL）' },
      },
      required: ['query'],
    },
    async run(input, signal) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      if (query === '') return { kind: 'error', message: `${WEB_SEARCH}: 缺 query` }
      if (不可用端点.has(缓存键)) {
        return {
          kind: 'error',
          message: `${WEB_SEARCH}: 这个进程里已确认搜索端点没有该能力（上次返回 404）——不再重试；`
            + `改用 ${WEB_FETCH} 抓已知 URL，或让使用者检查 DALUO_WEB_SEARCH_URL。`,
        }
      }
      let 回: Response
      try {
        回 = await 取(端点, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(opts.key === undefined ? {} : { Authorization: `Bearer ${opts.key}` }) },
          body: JSON.stringify({ query }),
          // **取消与超时都要接**：只给超时的话，用户按停后还要等满 10s（审查指出）。
          // `AbortSignal.any` = 「任一先到即中止」：外层的取消信号 与 自己的超时。
          signal: signal === undefined
            ? AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
            : AbortSignal.any([signal, AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)]),
        })
      } catch (error) {
        const 原因 = error instanceof Error ? error.message : String(error)
        return { kind: 'error', message: `${WEB_SEARCH}: 请求搜索端点失败（${原因}）——这不是「没搜到」，是没搜成` }
      }
      if (回.status === 404) {
        不可用端点.add(缓存键)
        return {
          kind: 'error',
          message: `${WEB_SEARCH}: 搜索端点返回 404（服务端没这个能力）——本进程不再探测；`
            + `改用 ${WEB_FETCH}，或让使用者配置正确的 DALUO_WEB_SEARCH_URL。`,
        }
      }
      if (!回.ok) {
        // 失败文本只给状态码（服务端的散文不可信、也不该进上下文）
        return { kind: 'error', message: `${WEB_SEARCH}: 搜索失败，status=${回.status}` }
      }
      /**
       * **按字节流式读、边读边数**（第二轮审查抓到：先 `text()` 再按字符数判等于没防）：
       * 整个 body 先进内存 ⇒ 一个返回巨型错误页的端点能打爆进程；而「字符数 ≤ 2MB」也不等于「字节数 ≤ 2MB」
       * （多字节内容 2M 字符 ≈ 6MB 字节）。所以照 `net/fetch.ts` 的口径：**字节**上限 + 超了 `cancel()`。
       */
      const 读 = await 读有界(回, BODY_MAX)
      if (!读.ok) {
        return { kind: 'error', message: `${WEB_SEARCH}: ${读.reason}——拒绝解析，按没搜成处理` }
      }
      const 文本 = 读.text
      let payload: unknown
      try {
        payload = JSON.parse(文本)
      } catch {
        return { kind: 'error', message: `${WEB_SEARCH}: 搜索端点返回的不是 JSON——按没搜成处理（不是「没搜到」）` }
      }
      const { recognized, hits, dropped } = parseSearchHits(payload)
      /**
       * **形状认识但一条都取不出来**（`{results:[null,42,"x"]}`）也是「没搜成」：顶层有 `results` 只说明
       * 名字对上了，条目形状全错说明契约不一致。回 success 加「没搜到」会让模型去改 query 重试。
       */
      if (recognized && hits.length === 0 && dropped > 0) {
        return {
          kind: 'error',
          message: `${WEB_SEARCH}: 回执里 ${dropped} 条**都不合约定的条目形状**（要 \`{title,url,snippet}\` 或 \`{content:[…]}\`）`
            + '——按没搜成处理；检查端点实现是否符合 spec/web-fetch.md 演进节的契约。',
        }
      }
      if (!recognized) {
        // 形状不认识 = **没搜成**：回 success 加「没搜到」会让模型去改 query 重试，而真正该修的是端点契约
        return {
          kind: 'error',
          message: `${WEB_SEARCH}: 回执形状不认识（顶层没有 \`results\` 数组）——按没搜成处理；`
            + '检查 DALUO_WEB_SEARCH_URL 指向的服务是否是这个契约（见 spec/web-fetch.md 演进节）',
        }
      }
      return { kind: 'success', output: formatSearchHits(query, hits, dropped) }
    },
  }
}
