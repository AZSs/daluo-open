/**
 * 检索状态的「画什么」判定（纯函数）：把 `SearchState` + 查询串折成**一个块**，
 * 组件只负责照块画 DOM。这样「失败 / 空 / 跳过 / 有命中」的分支判断可单测，
 * 不必起 DOM（本仓测试环境没有 jsdom）。
 *
 * 分支逐字对齐旧页 `appendHits`（`page.js:1273-1289`）：
 * - 先画说明行（`.fnote`：跳过/失败），再画命中或空态；
 * - 有命中：`.hithead` + 每条 `.hit`；
 * - 没命中且没有说明：`.sesspath` 的 `正文里没有匹配「q」的内容`；
 * - 没命中但有说明（跳过/失败）：`.sesspath` 的 `（未检索到可用的正文命中）`。
 *
 * 加载态是**新加的**（旧页等待期什么都不画）：等待 250ms + 一次请求，不画就没法区分
 * 「还在搜」和「删了查询串忘了清命中」。
 */
import type { OpenHit, SearchHit } from './types.ts'
import {
  NO_USABLE_HITS_TEXT,
  SEARCH_LOADING_TEXT,
  emptyBodyText,
  hitHeadText,
  skippedNote,
} from './texts.ts'

export interface SearchState {
  phase: 'idle' | 'loading' | 'rows' | 'failure'
  hits: readonly SearchHit[]
  /** 读不到、**没参与检索**的会话数（>0 必须显示，不许吞）。 */
  skipped: number
  /** 失败文案（已经是「内容检索失败/不可用：…」整句）；成功为 null。 */
  failure: string | null
}

export const SEARCH_IDLE: SearchState = { phase: 'idle', hits: [], skipped: 0, failure: null }
export const SEARCH_LOADING: SearchState = { phase: 'loading', hits: [], skipped: 0, failure: null }

/** 组件要画的唯一一块。`note` 是顶部说明行（`.fnote`），`emptyText` 是空态行（`.sesspath`）。 */
export type SearchBlock =
  | { kind: 'loading'; text: string }
  | { kind: 'failure'; note: string; emptyText: string }
  | { kind: 'empty'; note: string | null; emptyText: string }
  | { kind: 'rows'; note: string | null; head: string; rows: readonly SearchHit[] }

/** 命中的点击出口（旧页 `subscribe(hit.file, hit.seq)`，`page.js:1286`）。 */
export function openPayloadOf(hit: SearchHit): OpenHit {
  return { file: hit.file, seq: hit.seq }
}

/**
 * 状态 + 查询 → 要画的块；**空查询返回 `null`**（旧页 `appendHits` 开头 `if (q === '') return`，
 * `page.js:1274`——空查询不画命中区，服务端也会 400，`server.ts:1520`）。
 */
export function searchBlockOf(query: string, state: SearchState): SearchBlock | null {
  const q = query.trim()
  if (q === '') return null
  if (state.phase === 'idle') return null
  if (state.phase === 'loading') return { kind: 'loading', text: SEARCH_LOADING_TEXT }
  if (state.phase === 'failure') {
    return {
      kind: 'failure',
      note: state.failure ?? '内容检索失败：原因不明',
      emptyText: NO_USABLE_HITS_TEXT,
    }
  }
  const note = state.skipped > 0 ? skippedNote(state.skipped) : null
  if (state.hits.length === 0) {
    return { kind: 'empty', note, emptyText: note === null ? emptyBodyText(q) : NO_USABLE_HITS_TEXT }
  }
  return { kind: 'rows', note, head: hitHeadText(state.hits.length), rows: state.hits }
}
