/**
 * 会话检索命中区的文案（**逐字对齐旧页**，取自 git 历史 `page.js`——
 * `git show HEAD~1:packages/server/src/ui/page.js`，区段 `:1247-1289`）。
 *
 * 为什么文案要逐字：这些句子是用户判断「搜过没有 / 为什么没结果」的唯一依据。
 * 尤其是 `skipped`（读不到的会话）——吞掉它，「没搜到」就会被读成「确实没有」
 * （旧页注释原话，`page.js:1260`）。
 */
import type { SearchHit } from './types.ts'

/** 旧的 `runSearch` 在 250ms 合并窗之后发请求（`page.js:1267-1270`）。 */
export const SEARCH_DEBOUNCE_MS = 250

/** 加载态文案：旧页没有（等待期什么都不画）；React 侧补一个，免得「卡住了」与「在搜」分不开。 */
export const SEARCH_LOADING_TEXT = '检索中…'

/** 失败/跳过时下方那句空态（旧页 `page.js:1277` 的 else 分支）。 */
export const NO_USABLE_HITS_TEXT = '（未检索到可用的正文命中）'

/** 空查询（组件直接返回 null，不画也不请求；服务端对空 q 回 400，`server.ts:1520`）。 */
export function isSearchQueryEmpty(query: string): boolean {
  return query.trim() === ''
}

/** 服务端 200 但正文没命中（旧页 `page.js:1277`）。 */
export function emptyBodyText(query: string): string {
  return `正文里没有匹配「${query}」的内容`
}

/** 跳过（读不到）的会话数——如实报（旧页 `page.js:1261`）。 */
export function skippedNote(skippedCount: number): string {
  return `${skippedCount} 个会话读不到，未参与检索`
}

/** 非 200：`内容检索不可用：<服务端 error 原文或状态码>`（旧页 `page.js:1257`）。 */
export function unavailableText(detail: string): string {
  return `内容检索不可用：${detail}`
}

/** 请求抛了/回包认不出：`内容检索失败：<原因>`（旧页 `page.js:1264` 的 catch）。 */
export function failedText(detail: string): string {
  return `内容检索失败：${detail}`
}

/** 命中区表头（旧页 `page.js:1280`）。 */
export function hitHeadText(count: number): string {
  return `正文命中 ${count} 条`
}

/** 命中的 title（旧页 `page.js:1283`：`file 第 seq 条`）。 */
export function hitTitle(hit: SearchHit): string {
  return `${hit.file} 第 ${hit.seq} 条`
}

/** 命中的行内元信息（旧页 `page.js:1285`：`file · 第 seq 条 · 用户/助手`）。 */
export function hitMetaText(hit: SearchHit): string {
  return `${hit.file} · 第 ${hit.seq} 条 · ${hit.role === 'user' ? '用户' : '助手'}`
}

/** 标题/文件名本地筛没命中（旧页 `page.js:1551`/`1617`）。 */
export function titleEmptyText(query: string): string {
  return `（标题里没有匹配「${query}」的会话）`
}

/** 会话列表真的是空的（旧页平铺视图 `page.js:1547`）。 */
export const NO_SESSIONS_TEXT = '还没有会话——在下面提问就会创建第一个'
