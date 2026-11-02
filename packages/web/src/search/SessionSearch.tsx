/**
 * 会话正文检索的命中区组件（自包含：**不读 store**，数据只从 `GET /search` 来；
 * 点击命中只回调 `{file, seq}`，怎么跳由接线方决定——Lead 接线）。
 *
 * 用法（Lead 在 Sidebar 的 `#filter` 变化时把 query 交进来，命中区挂在会话列表之后）：
 * ```tsx
 * <SessionSearch query={filter} root={activeRoot ?? ''} onOpenHit={({file, seq}) => {
 *   store.openSession(activeRoot, file)   // 服务端 /search 只搜活动根，hits 的 file 就是该根下的 basename
 *   setFocusSeq(seq)                      // App 已有 focusSeq（Stream 里那一回合不折）
 * }} />
 * ```
 *
 * 为什么不自己读 store：这一块只依赖「查询串 + 活动根」两个入参，读 store 会让它在 SSR/测试里
 * 无法构造；标题/文件名的**本地筛**仍在 Sidebar（见 `filter.ts`），这里只管正文命中区。
 *
 * 控制器的生命周期：**每次 effect 重建**（cleanup `dispose`）。这样在 `<StrictMode>` 的开发期
 * 双调用（mount → cleanup → mount）下也安全——第二轮的控制器是新的，不会拿到已 dispose 的那个。
 */
import { useEffect, useState, type ReactElement } from 'react'

import { getJson } from '../lib/api.ts'
import { SearchHits } from './SearchHits.tsx'
import { createSessionSearch } from './client.ts'
import { isSearchQueryEmpty } from './texts.ts'
import type { OpenHit } from './types.ts'
import { SEARCH_IDLE, SEARCH_LOADING, searchBlockOf, type SearchState } from './view.ts'

export interface SessionSearchProps {
  /** 输入框原文（Sidebar 的 `#filter`）；空/纯空白 ⇒ 组件返回 null，不发请求。 */
  query: string
  /** 活动工作区根。换根要重跑（服务端 `/search` 只搜活动根）；不参与请求参数。 */
  root: string
  /** 点中一条命中：旧页 `subscribe(hit.file, hit.seq)`（`page.js:1286`）。 */
  onOpenHit: (hit: OpenHit) => void
}

export function SessionSearch({ query, root, onOpenHit }: SessionSearchProps): ReactElement | null {
  const [state, setState] = useState<SearchState>(isSearchQueryEmpty(query) ? SEARCH_IDLE : SEARCH_LOADING)

  useEffect(() => {
    const controller = createSessionSearch({
      request: (q) => getJson<unknown>(`/search?q=${encodeURIComponent(q)}`),
      onState: setState,
    })
    if (isSearchQueryEmpty(query)) setState(SEARCH_IDLE)
    else controller.update(query)
    return () => {
      controller.dispose()
    }
  }, [query, root])

  const block = searchBlockOf(query, state)
  if (block === null) return null
  return <SearchHits block={block} onOpenHit={onOpenHit} />
}
