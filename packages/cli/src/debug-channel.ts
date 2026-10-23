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
import { configureSlowProbe, type SlowOpRecord } from '@daluo/core/internal'

/** `--debug` 下的慢操作阈值缺省（ms）。见 `enableSlowProbe` 里为什么不是上游的 20ms。 */
export const SLOW_OP_DEBUG_DEFAULT_MS = 100

/**
 * `--debug` 顺手打开**慢操作探针**（`G8-31`，`spec/perf-probe.md`）：阈值走 `DALUO_SLOW_OP_MS`
 * （坏值/缺省 ⇒ 100ms），产物**只进 stderr**（与调试行同一档，绝不混进 stdout，也不进会话日志）。
 *
 * 为什么缺省 100ms 而不是上游 dev 档的 20ms：本仓的界面是**行式输出**（不是 TUI 帧循环），
 * 几十毫秒的 stringify 谈不上「卡」；20ms 会把正常操作全报出来，噪声把真信号淹掉。
 */
export function enableSlowProbe(env: NodeJS.ProcessEnv = process.env): void {
  const raw = env.DALUO_SLOW_OP_MS
  const parsed = raw === undefined ? Number.NaN : Number(raw)
  configureSlowProbe({
    thresholdMs: Number.isFinite(parsed) && parsed > 0 ? parsed : SLOW_OP_DEBUG_DEFAULT_MS,
    sink: (r: SlowOpRecord) => process.stderr.write(`${DEBUG_PREFIX}慢操作 · ${r.label} ${r.ms}ms @ ${r.caller}\n`),
  })
}

/**
 * 事件 → 调试行；**没什么可说的就返回 `undefined`**（调用方据此不打印）。
 * 只认四类：assistant（模型 + 计数）、模型切换、缓存断裂、**压缩降级**（`G1-43`）。
 */
export function debugLine(event: SessionEvent): string | undefined {
  switch (event.type) {
    case 'message/assistant': {
      const { usage, model, durationMs, finishReason } = event
      // 四个字段都可能缺（旧日志 / provider 没回）；**一个都没有就不打**（与从前一样不刷空行）
      if (usage === undefined && model === undefined && durationMs === undefined && finishReason === undefined) {
        return undefined
      }
      const bits = [`#${event.seq}`]
      if (model !== undefined) bits.push(`model ${model}`)
      if (usage !== undefined) {
        const 缓存 = usage.cachedTokens !== undefined ? `(cache ${usage.cachedTokens})` : ''
        bits.push(`prompt ${usage.promptTokens}${缓存}`, `completion ${usage.completionTokens}`)
        if (usage.reasoningTokens !== undefined) bits.push(`reasoning ${usage.reasoningTokens}`)
      }
      // 耗时与上游 finish_reason（issue #9）：宿主问「哪一轮慢」时要的就是这两个数
      if (durationMs !== undefined) bits.push(`duration ${durationMs}ms`)
      if (finishReason !== undefined) bits.push(`finish ${finishReason}`)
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
