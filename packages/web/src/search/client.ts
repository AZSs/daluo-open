/**
 * 检索的取数状态机（**纯逻辑**：请求函数与定时器都可注入 ⇒ 判据用假时钟/假 fetch 跑）。
 *
 * 旧页两个动作（`page.js:1251-1270`）在这里合成一个：
 * - `scheduleSearch` = 250ms **尾随去抖**（每敲一下重开窗，`page.js:1267-1270`）——
 *   输入框一个字母一个字母地敲，每一下都发请求既慢又浪费（且会把旧响应画到新查询上）；
 * - `runSearch` = 一次 `GET /search?q=`，结果全量替换 `searchHits`（`page.js:1251-1265`）。
 *
 * 两处「如实」是硬要求（否则「没搜到」会被读成「确实没有」）：
 * 1. 非 200 / 网络失败 ⇒ **失败态**（旧页 `内容检索不可用：`/`内容检索失败：`，`page.js:1257`/`:1264`），
 *    不许退化成空命中；
 * 2. `skipped`（读不到的会话）保留计数，由呈现层如实写出来（`page.js:1261`）。
 *
 * 另外补旧页没有的一处：**过期应答丢弃**（序号令牌）——连续输入时先发的请求可能后回，
 * 不丢就会把「ab」的命中画在「abc」的查询下面。
 */
import { createTrailingDebounce, type TimerLike } from '../watch/timers.ts'
import { parseSearchResponse } from './parse.ts'
import { SEARCH_DEBOUNCE_MS, failedText, unavailableText } from './texts.ts'
import { SEARCH_IDLE, SEARCH_LOADING, type SearchState } from './view.ts'

export interface SessionSearchOptions {
  /** 取数：200 回 body（形状未知，交给 `parseSearchResponse`）、非 2xx/网络失败抛异常。 */
  request: (query: string) => Promise<unknown>
  /** 每次状态变化回调（组件把它接到 `setState`）。 */
  onState: (state: SearchState) => void
  /** 假时钟（判据用）；缺省 `setTimeout`。 */
  timer?: TimerLike
  /** 合并窗口；缺省 250ms（旧页 `page.js:1269`）。 */
  debounceMs?: number
}

export interface SessionSearchController {
  /** 输入变了：空串 ⇒ 取消并回 idle；否则立刻 loading + 250ms 后发请求。 */
  update(query: string): void
  /** 取消未到点的请求、并作废在飞的应答（不改变状态）。 */
  cancel(): void
  /** 卸载：之后不再回调任何状态。 */
  dispose(): void
}

/** 失败的 `Error` 形状（`ApiError` 有 `status`；网络错误只有 `message`）。 */
function errorParts(error: unknown): { status: number | null; message: string } {
  if (typeof error === 'object' && error !== null) {
    const status = (error as { status?: unknown }).status
    const message = (error as { message?: unknown }).message
    return {
      status: typeof status === 'number' ? status : null,
      message: typeof message === 'string' ? message : '',
    }
  }
  return { status: null, message: String(error) }
}

/**
 * 错误 → 旧页那两句失败文案：
 * - 有 HTTP 状态码 ⇒ `内容检索不可用：<服务端 error 原文，缺了用状态码>`（旧页 `res.j.error || res.status`）；
 * - 没有状态码（网络错/回包解析抛）⇒ `内容检索失败：<原因>`（旧页 catch 的 `+ e`）。
 */
export function failureTextOf(error: unknown): string {
  const { status, message } = errorParts(error)
  if (status !== null) return unavailableText(message !== '' ? message : String(status))
  return failedText(message !== '' ? message : String(error))
}

export function createSessionSearch(options: SessionSearchOptions): SessionSearchController {
  const debounce = createTrailingDebounce({
    delayMs: options.debounceMs ?? SEARCH_DEBOUNCE_MS,
    run: () => {
      if (disposed) return
      void run(currentQuery, token)
    },
    ...(options.timer === undefined ? {} : { timer: options.timer }),
  })
  let currentQuery = ''
  let token = 0
  let disposed = false

  async function run(query: string, issued: number): Promise<void> {
    options.onState(SEARCH_LOADING)
    let raw: unknown
    try {
      raw = await options.request(query)
    } catch (error) {
      if (issued !== token || disposed) return
      options.onState({ phase: 'failure', hits: [], skipped: 0, failure: failureTextOf(error) })
      return
    }
    if (issued !== token || disposed) return
    const parsed = parseSearchResponse(raw)
    if (parsed === null) {
      // 回包认不出 = 失败，不是「没有命中」（见 parse.ts 的注释）。
      options.onState({ phase: 'failure', hits: [], skipped: 0, failure: failedText('回包形状不认识') })
      return
    }
    options.onState({
      phase: 'rows',
      hits: parsed.hits,
      skipped: parsed.skipped.length,
      failure: null,
    })
  }

  return {
    update(rawQuery: string): void {
      if (disposed) return
      const query = rawQuery.trim()
      token += 1
      currentQuery = query
      if (query === '') {
        debounce.cancel()
        options.onState(SEARCH_IDLE)
        return
      }
      options.onState(SEARCH_LOADING)
      debounce.schedule()
    },
    cancel(): void {
      token += 1
      debounce.cancel()
    },
    dispose(): void {
      disposed = true
      token += 1
      debounce.cancel()
    },
  }
}
