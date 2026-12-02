/**
 * 评审发现卡片（`spec/code-review.md` §3）：`report_findings` 的工具结果按 `data.findings` 渲染。
 *
 * **不解析 `output` 文本**：路径含空格、行号缺失、多行 detail 都会让正则错位；`data` 是工具自报的
 * 结构化事实（`X-01`），缺失时调用方回落到纯文本，而不是从散文里抠。
 */
export interface 发现项 {
  readonly severity: string
  readonly file: string
  readonly line?: number
  readonly title: string
  readonly detail?: string
}

const 严重度s = ['critical', 'high', 'medium', 'low'] as const

/** 从工具结果的 `data` 里取发现；形状不对 ⇒ undefined（调用方回落文本）。 */
export function 发现们Of(data: unknown): readonly 发现项[] | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const findings = (data as { findings?: unknown }).findings
  if (!Array.isArray(findings) || findings.length === 0) return undefined
  const 出: 发现项[] = []
  for (const f of findings) {
    if (typeof f !== 'object' || f === null) return undefined
    const 项 = f as Record<string, unknown>
    // 收窄到工具的四档：形状对但档位是未知词（`blocker`）说明这份 data 不是本工具的 ⇒ 回落文本，
    // 否则卡头会算出「最高 low」这种与事实不符的结论。
    if (
      typeof 项.severity !== 'string' ||
      !(严重度s as readonly string[]).includes(项.severity) ||
      typeof 项.file !== 'string' ||
      typeof 项.title !== 'string'
    ) {
      return undefined
    }
    出.push({
      severity: 项.severity,
      file: 项.file,
      ...(typeof 项.line === 'number' ? { line: 项.line } : {}),
      title: 项.title,
      ...(typeof 项.detail === 'string' && 项.detail !== '' ? { detail: 项.detail } : {}),
    })
  }
  return 出
}

/** 最高严重度（按 critical > high > medium > low；未知档排最后）。 */
export function 最高严重度Of(findings: readonly 发现项[]): string {
  let 最重 = 'low'
  for (const f of findings) {
    const 序 = (s: string): number => {
      const i = (严重度s as readonly string[]).indexOf(s)
      return i < 0 ? 严重度s.length : i
    }
    if (序(f.severity) < 序(最重)) 最重 = f.severity
  }
  return 最重
}

/** 卡片头：`3 条发现 · 最高 high`。 */
export function 卡片头Of(findings: readonly 发现项[]): string {
  return `${String(findings.length)} 条发现 · 最高 ${最高严重度Of(findings)}`
}

/** `文件:行号`（行号缺失只给文件）。 */
export function 位置Of(f: 发现项): string {
  return f.line === undefined ? f.file : `${f.file}:${String(f.line)}`
}

export function FindingsCard({
  findings,
  onOpenFile,
}: {
  readonly findings: readonly 发现项[]
  readonly onOpenFile?: (path: string, line: number) => void
}) {
  return (
    <div className="findings-card">
      <div className="fc-head">{卡片头Of(findings)}</div>
      <ul className="fc-list">
        {findings.map((f, i) => {
          const 位置 = 位置Of(f)
          return (
            <li key={`${位置}-${String(i)}`} className={`fc-item fc-${f.severity}`}>
              <span className={`fc-sev fc-sev-${f.severity}`}>{f.severity}</span>
              <button
                type="button"
                className="fc-loc"
                title={`打开 ${位置}`}
                onClick={() => onOpenFile?.(f.file, f.line ?? 0)}
              >
                {位置}
              </button>
              <span className="fc-title">{f.title}</span>
              {f.detail === undefined ? null : <p className="fc-detail">{f.detail}</p>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
