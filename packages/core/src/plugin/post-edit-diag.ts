/**
 * write/edit 后置诊断的**决策点接线**（spec/c3-lsp.md 演进 + tool-registry.md 批E）。
 *
 * **为什么住在 plugin/ 而不是 lsp/（2026-11-05 内核边界收敛第 6 刀先抽接口）**：这个模块
 * 的全部职责是「把一个 probe 挂上 `tools/post-execute`」——它消费的是**决策点契约**与
 * **probe 函数契约**，一样 LSP 的东西都没有（probe 从哪来是装配方的事：LSP 装配、未来的
 * linter 装配都能喂）。类型 `DiagnosticsProbeFn` 是 plugin 面（`decisionEntries.afterEditDiag`）
 * 与宿主面（`ToolAssembly.probe`）的共享契约，随**消费它的那侧**走——engine 搬去能力包后
 * core 仍要这个类型（plugin/builtins、agent/assembly、server 都引用），不能跟引擎走。
 */
import type { Context } from '@daluo/cordis'

/** 后置诊断 probe 函数（尽力而为，永不 throw；空串 = 无 error/warning）。 */
export type DiagnosticsProbeFn = (path: string) => Promise<string>

/**
 * 后置诊断装配：把 probe 挂上 tools/post-execute 决策点——write/edit 成功后查该文件诊断
 * 并并入 tool/result.output（around：先拿默认 accept，再追加诊断块）。尽力而为不 fail edit。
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

/** LSP severity 1=error 2=warning；3/4(info/hint) 滤除；缺省按 error（宁可多报不静默漏）。 */
function severityLabel(severity?: number): string | undefined {
  if (severity === undefined || severity === 1) return 'error'
  if (severity === 2) return 'warning'
  return undefined
}

/** 纯函数：把诊断数组格式化为文本块（severity 过滤 + 截断）；无可显示 → ''。 */
export function formatDiagnosticsBlock(
  path: string,
  diags: { message: string; severity?: number; range?: unknown }[],
  opts?: { maxDiagnostics?: number; maxChars?: number },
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
