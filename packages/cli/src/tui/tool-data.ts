/**
 * 工具结果的结构化摘要——**实现在内核**（`@daluo/core` 的 `agent/tool-data-summary.ts`）。
 *
 * 这里只做转出：TUI 的既有导入路径不变，而网页投影（`buildThread`）用的是同一份实现，
 * 避免「TUI 一种摘要、网页另一种摘要」。单点在 core。
 */
export { 数据摘要, 字节文本, type BashData, type ReadFileData, type GrepData } from '@daluo/core/internal'
