/**
 * LSP 侧的诊断 probe 构造（spec/c3-lsp.md 演进）：把 LspServerManager 的 probeDiagnostics
 * 包装成 `DiagnosticsProbeFn`（类型与决策点接线在 plugin/post-edit-diag.ts——第 6 刀抽接口后，
 * 接线件不依赖 LSP，probe 契约随 plugin 面住 core；本文件只剩「怎么用 manager 造 probe」）。
 */
import type { LspServerManager } from './manager.ts'
import { formatDiagnosticsBlock } from '@daluo/core/internal'
import type { DiagnosticsProbeFn } from '@daluo/core/internal'

export type { DiagnosticsProbeFn } from '@daluo/core/internal'
export { formatDiagnosticsBlock } from '@daluo/core/internal'
export { applyPostExecuteDiag } from '@daluo/core/internal'

export interface DiagnosticsProbeOptions {
  /** 等 publishDiagnostics 超时 ms（缺省 2500）。 */
  timeoutMs?: number
  /** 块内最多显示条数（缺省 20，超限尾部注记）。 */
  maxDiagnostics?: number
  /** 块最大字符（缺省 1500，超限截断 + 注记）。 */
  maxChars?: number
}

/**
 * 建后置诊断 probe（吃共享 manager——与 `lsp` 工具同 manager，防同 config 双 spawn）。
 * probe 内部 pickStrict（仅 ext 命中，不兜底 spawn）；尽力而为（异常/超时 → 尽量出声）。生命周期归 manager 持有方。
 */
export function createDiagnosticsProbeFromManager(
  manager: LspServerManager,
  opts?: DiagnosticsProbeOptions,
): DiagnosticsProbeFn {
  const timeoutMs = opts?.timeoutMs ?? 2500
  return async (path: string): Promise<string> => {
    try {
      const r = await manager.probeDiagnostics(path, timeoutMs)
      switch (r.kind) {
        case '诊断':
          // 拿到了：非空 → 块；**空数组 = 明确的「无问题」**（清空语义）⇒ 保持安静（现状）
          return formatDiagnosticsBlock(path, r.diags.diagnostics, opts)
        case '未配置':
          return '' // 这个扩展名没配 server = 这条路没开，不是失败 ⇒ 不打扰
        case '未连接':
          // 连接不在（server 没起来 / 已经退了）：同样不是「无问题」
          return '（LSP 诊断不可用：连接不在（server 未启动或已退出）—— 别把它当成「无问题」）'
        case '超时':
          // **如实标注**（`G2-58`）：超时不是「无问题」——别让模型把「没拿到」读成「干净」
          return `（LSP 诊断超时 ${timeoutMs}ms：**这次没拿到**诊断 —— 别把它当成「无问题」）`
        case '失败':
          return `（LSP 诊断不可用：${r.原因} —— 别把它当成「无问题」）`
      }
    } catch (error) {
      // 探针自身出错也要出声（这条以前静默返回空串）
      return `（LSP 诊断探针出错：${error instanceof Error ? error.message : String(error)}）`
    }
  }
}
