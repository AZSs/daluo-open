/**
 * write/edit 后置 diagnostics probe（spec/c3-lsp.md 演进）：agent 成功 write_file/edit 后，
 * dispatch 层经 tools/post-execute 决策点（applyPostExecuteDiag）调用本模块——匹配 config 的 LSP server 查该文件诊断，格式化返回文本块，
 * 由 dispatch 并入 tool/result.output（决策真相，随 fold→to-llm 自动透传下轮 request）。
 * 尽力而为：有 error/warning 才返回非空块；无匹配/空/超时/异常一律 ''——绝不 fail edit、绝不加塞。
 */
import type { LspDiagnostics } from './client.ts'
import type { LspServerManager } from './manager.ts'
import type { Context } from '@daluo/cordis'

/** 后置诊断 probe 函数（尽力而为，永不 throw；空串 = 无 error/warning）。 */
export type DiagnosticsProbeFn = (path: string) => Promise<string>

/**
 * 后置诊断装配（spec/c3-lsp.md 演进 + tool-registry.md 批E）：把 LSP 诊断 probe 挂上 tools/post-execute 决策点——
 * write/edit 成功后查该文件诊断并并入 tool/result.output（around：先拿默认 accept，再追加诊断块）。尽力而为不 fail edit。
 */
export function applyPostExecuteDiag(decision: Context, probe: DiagnosticsProbeFn): void {
  decision.on('tools/post-execute', async (result, next) => {
    const outcome = await next()
    if (outcome.kind !== 'accept') return outcome
    const op = result.meta?.fileAccess?.op
    if (op !== 'write' && op !== 'edit') return outcome
    const path = (result.input as Record<string, unknown> | undefined)?.path
    if (typeof path !== 'string') return outcome
    if (typeof outcome.output !== 'string') return outcome
    try {
      const block = await probe(path)
      if (block) return { kind: 'accept', output: `${outcome.output}\n${block}` }
    } catch {
      // probe 异常 → 丢弃诊断块（编辑结果不受影响）
    }
    return outcome
  })
}

export interface DiagnosticsProbeOptions {
  /** 等 publishDiagnostics 超时 ms（缺省 2500）。 */
  timeoutMs?: number
  /** 块内最多显示条数（缺省 20，超限尾部注记）。 */
  maxDiagnostics?: number
  /** 块最大字符（缺省 1500，超限截断 + 注记）。 */
  maxChars?: number
}

/** LSP severity 1=error 2=warning；3/4(info/hint) 滤除；缺省按 error（宁可多报不静默漏）。 */
function severityLabel(severity?: number): string | undefined {
  if (severity === undefined || severity === 1) return 'error'
  if (severity === 2) return 'warning'
  return undefined
}

/** 纯函数：把 diagnostics 格式化为文本块（severity 过滤 + 截断）；无可显示 → ''。 */
export function formatDiagnosticsBlock(
  path: string,
  diags: LspDiagnostics['diagnostics'],
  opts?: Pick<DiagnosticsProbeOptions, 'maxDiagnostics' | 'maxChars'>,
): string {
  const maxDiagnostics = opts?.maxDiagnostics ?? 20
  const maxChars = opts?.maxChars ?? 1500
  const lines: string[] = []
  let skipped = 0
  for (const d of diags) {
    const label = severityLabel(d.severity)
    if (!label) continue
    if (lines.length >= maxDiagnostics) {
      skipped += 1
      continue
    }
    const start = (d.range as { start?: { line?: number; character?: number } } | undefined)?.start
    const line = start?.line !== undefined ? start.line + 1 : 1
    const col = start?.character !== undefined ? start.character + 1 : 1
    const msg = String(d.message ?? '').trim()
    lines.push(`${path}:${line}:${col} ${label}: ${msg}`)
  }
  if (lines.length === 0) return ''
  const suffix = skipped > 0 ? `\n…（另有 ${skipped} 条省略，收窄查询）` : ''
  const budget = Math.max(maxChars - suffix.length, 0)
  let body = lines.join('\n')
  if (body.length > budget) body = `${body.slice(0, budget)}…[诊断已截断]`
  return `<lsp-diagnostics path="${path}">\n${body}${suffix}\n</lsp-diagnostics>`
}

/**
 * 建后置诊断 probe（吃共享 manager——与 `lsp` 工具同 manager，防同 config 双 spawn）。
 * probe 内部 pickStrict（仅 ext 命中，不兜底 spawn）；尽力而为（异常/超时 → ''）。生命周期归 manager 持有方。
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
