/**
 * write/edit 后置 diagnostics probe（spec/c3-lsp.md 演进）：agent 成功 write_file/edit 后，
 * dispatch 层经 afterEditDiag 调用本模块——匹配 config 的 LSP server 查该文件诊断，格式化返回文本块，
 * 由 dispatch 并入 tool/result.output（决策真相，随 fold→to-llm 自动透传下轮 request）。
 * 尽力而为：有 error/warning 才返回非空块；无匹配/空/超时/异常一律 ''——绝不 fail edit、绝不加塞。
 */
import type { LspDiagnostics, LspServerConfig } from './client.ts'
import { LspServerManager } from './manager.ts'

export interface DiagnosticsProbe {
  /** 对 path 查诊断（尽力而为，永不 throw）；空串 = 无 error/warning。 */
  probe(path: string): Promise<string>
  close(): void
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
 * 建 probe。configs 为空 → undefined（未配置）。probe 内部 pickStrict（仅 ext 命中，不兜底 spawn）。
 * 生命周期归调用方：会话共享时建一次、结束 close。
 */
export function createDiagnosticsProbe(
  configs: readonly LspServerConfig[],
  opts?: DiagnosticsProbeOptions,
): DiagnosticsProbe | undefined {
  if (!configs || configs.length === 0) return undefined
  const manager = new LspServerManager(configs)
  const timeoutMs = opts?.timeoutMs ?? 2500
  const probe = async (path: string): Promise<string> => {
    try {
      const d = await manager.probeDiagnostics(path, timeoutMs)
      if (!d) return ''
      return formatDiagnosticsBlock(path, d.diagnostics, opts)
    } catch {
      return ''
    }
  }
  const close = (): void => {
    void manager.close()
  }
  return { probe, close }
}
