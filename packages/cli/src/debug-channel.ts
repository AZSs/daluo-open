/**
 * `--debug` 的调试通道（`TODO.md` 的 `G8-09`，`spec/b1-cli.md` 演进节）。
 *
 * **为什么不新开一套诊断源**：要看的那些事实**已经**在事件流里（这一轮用的模型、真实 usage、
 * 缓存断裂归因）。本模块只把它们**翻成一行给人看**，走 `RunInput.onEvent` 这条既有接缝
 * （`--output-format stream-json` 用的是同一条）——不新增真相、不改日志格式、不碰 core。
 *
 * **两条边界（有意）**：
 * ① **不出正文/思维链**——只出模型名、计数、指纹；调试通道一旦能出内容，它就成了泄漏面。
 * ② **不认识的事件不发声**——否则它会慢慢长成「第二份阅读视图」（本仓明令禁止同一语义两张表）。
 */
import type { SessionEvent } from '@daluo/core'

/**
 * 事件 → 调试行；**没什么可说的就返回 `undefined`**（调用方据此不打印）。
 * 只认四类：assistant（模型 + 计数）、模型切换、缓存断裂、**压缩降级**（`G1-43`）。
 */
export function debugLine(event: SessionEvent): string | undefined {
  switch (event.type) {
    case 'message/assistant': {
      const { usage, model } = event
      if (usage === undefined && model === undefined) return undefined
      const bits = [`#${event.seq}`]
      if (model !== undefined) bits.push(`model ${model}`)
      if (usage !== undefined) {
        const 缓存 = usage.cachedTokens !== undefined ? `(cache ${usage.cachedTokens})` : ''
        bits.push(`prompt ${usage.promptTokens}${缓存}`, `completion ${usage.completionTokens}`)
        if (usage.reasoningTokens !== undefined) bits.push(`reasoning ${usage.reasoningTokens}`)
      }
      return bits.join(' · ')
    }
    case 'session/model-changed':
      return `模型切换 · ${event.model}`
    case 'prompt/cache-break':
      // 指纹或名字（before/after 本就是指纹/名字——正文按 prevSystemSeq 回日志取，这里刻意不带）
      return `缓存断裂 · ${event.findings.map((f) => `${f.field} ${f.before}→${f.after}`).join('；')}`
    case 'compaction/summary':
      // **只报降级那一档**（`G1-43`）：`rule-degraded` = 给了 LLM 摘要但它不可用、回落规则兜底。
      // 正常的规则兜底（压根没用 LLM）**不报** —— 它是常规路径，报它只会刷屏、淹没真信号。
      return event.summarySource === 'rule-degraded' ? '压缩降级 · 规则摘要（LLM 摘要不可用）' : undefined
    default:
      return undefined
  }
}

/** 调试行的行首标记（一眼可 grep；也便于判据断言「没混进 stdout」）。 */
export const DEBUG_PREFIX = '[debug] '
