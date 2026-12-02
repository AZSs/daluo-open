/**
 * `report_findings` 工具（`spec/code-review.md`）：把评审结论交成**结构化发现**，而不是一段散文。
 *
 * 为什么必须结构化：呈现层（TUI 折叠 / Web 卡片）要按严重度与 `文件:行号` 排版；靠正则从文本里抠
 * 文件行号，遇到路径含空格、行号缺失、多行标题就会错位。
 *
 * **校验是全量前置的**：任何一条不合法 ⇒ 整批拒绝。不许「过滤掉坏的、返回好的」——那会把
 * 「3 条发现」悄悄变成 2 条还看着正常（评审工具里的静默丢条是最坏的一类假绿）。
 */
import type { Tool } from '../tool.ts'
import { REPORT_FINDINGS } from './names.ts'

export const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]
export const FINDING_CONFIDENCES = ['high', 'medium'] as const

export interface Finding {
  severity: FindingSeverity
  file: string
  line?: number
  title: string
  detail?: string
  confidence?: (typeof FINDING_CONFIDENCES)[number]
}

/** 一条发现的人读行：`[high] src/a.ts:12 — 标题`（`line` 缺失时不写 `:undefined`）。 */
export function 发现行Of(f: Finding): string {
  const 位置 = f.line === undefined ? f.file : `${f.file}:${String(f.line)}`
  return `[${f.severity}] ${位置} — ${f.title}`
}

const 是对象 = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 校验并归一：返回 `Finding[]` 或一条点名错误（错误信息要能让模型**改对**，不能只说「非法」）。 */
export function 解析发现(输入: unknown): { ok: true; findings: Finding[] } | { ok: false; message: string } {
  if (!Array.isArray(输入)) return { ok: false, message: 'report_findings: findings 必须是数组' }
  if (输入.length === 0) {
    return { ok: false, message: 'report_findings: findings 为空——没有发现就不要调用；直接说「没发现问题」' }
  }
  const 合法档 = FINDING_SEVERITIES.join(' | ')
  const 出: Finding[] = []
  for (let i = 0; i < 输入.length; i++) {
    const 项 = 输入[i]
    const 位 = `findings[${String(i)}]`
    if (!是对象(项)) return { ok: false, message: `report_findings: ${位} 必须是对象` }
    const severity = 项.severity
    if (typeof severity !== 'string' || !(FINDING_SEVERITIES as readonly string[]).includes(severity)) {
      return {
        ok: false,
        message: `report_findings: ${位}.severity 非法（收到 ${JSON.stringify(severity)}；合法：${合法档}）——整批未提交`,
      }
    }
    if (typeof 项.file !== 'string' || 项.file.trim() === '') {
      return { ok: false, message: `report_findings: ${位}.file 缺失或为空——整批未提交` }
    }
    if (typeof 项.title !== 'string' || 项.title.trim() === '') {
      return { ok: false, message: `report_findings: ${位}.title 缺失或为空——整批未提交` }
    }
    /**
     * `file`/`title` 里的换行与控制符一律拒：呈现层按「一行一条」排版，换行能撕出**伪造的发现行**
     * （比如把 `[critical] ...` 藏进 title，读起来像另一条更高危的发现）。这是数据完整性，不是风格。
     */
    if (/[\u0000-\u001f\u007f]/.test(项.file) || /[\u0000-\u001f\u007f]/.test(项.title)) {
      return { ok: false, message: `report_findings: ${位}.file/title 不能含换行或控制字符——整批未提交` }
    }
    if (项.line !== undefined && (typeof 项.line !== 'number' || !Number.isInteger(项.line) || 项.line < 1)) {
      return { ok: false, message: `report_findings: ${位}.line 必须是从 1 起的整数（结构性发现可以不填）` }
    }
    if (项.detail !== undefined && typeof 项.detail !== 'string') {
      return { ok: false, message: `report_findings: ${位}.detail 必须是字符串（不填就别给这个字段）` }
    }
    const confidence = 项.confidence
    if (confidence !== undefined && (typeof confidence !== 'string' || !(FINDING_CONFIDENCES as readonly string[]).includes(confidence))) {
      return { ok: false, message: `report_findings: ${位}.confidence 非法（合法：${FINDING_CONFIDENCES.join(' | ')} 或不填）` }
    }
    出.push({
      severity: severity as FindingSeverity,
      file: 项.file,
      ...(项.line === undefined ? {} : { line: 项.line }),
      title: 项.title,
      ...(typeof 项.detail === 'string' && 项.detail !== '' ? { detail: 项.detail } : {}),
      ...(confidence === undefined ? {} : { confidence: confidence as Finding['confidence'] }),
    })
  }
  return { ok: true, findings: 出 }
}

export function createReportFindingsTool(): Tool {
  return {
    name: REPORT_FINDINGS,
    readOnly: true, // 只把结论结构化，无外部副作用
    description:
      '把评审结论交成结构化发现（severity/file/line/title/detail）。评审完必须用它提交，不要只在回复里写散文。'
      + '没有发现就不要调用；任何一条不合法会整批被拒。',
    parameters: {
      type: 'object',
      properties: {
        findings: {
          type: 'array',
          description: '评审发现（按你判断的严重度排序）。没有发现就不要调用本工具。',
          items: {
            type: 'object',
            properties: {
              severity: { type: 'string', enum: [...FINDING_SEVERITIES], description: '严重度：critical/high/medium/low' },
              file: { type: 'string', description: '文件路径（相对仓库根）' },
              line: { type: 'number', description: '行号（结构性发现可不填）' },
              title: { type: 'string', description: '一句话结论' },
              detail: { type: 'string', description: '证据与影响（为什么这是问题、什么输入/状态会触发）' },
              confidence: { type: 'string', enum: [...FINDING_CONFIDENCES], description: '置信度（低置信不要报）' },
            },
            required: ['severity', 'file', 'title'],
          },
        },
      },
      required: ['findings'],
    },
    async run(input) {
      const 解 = 解析发现(input.findings)
      if (!解.ok) return { kind: 'error', message: 解.message }
      // 每条下面缩进带 detail：TUI 折叠时只显示首行，展开才看到证据（Web 卡片读 data，不解析文本）
      const 行s = 解.findings.flatMap((f) => [
        发现行Of(f),
        ...(f.detail === undefined ? [] : f.detail.split('\n').map((l) => `  ${l}`)),
      ])
      const 最重 = 解.findings.reduce<FindingSeverity>((acc, f) => {
        const 序 = (s: FindingSeverity): number => FINDING_SEVERITIES.indexOf(s)
        return 序(f.severity) < 序(acc) ? f.severity : acc
      }, 'low')
      return {
        kind: 'success',
        output: `${String(解.findings.length)} 条发现（最高严重度：${最重}）\n${行s.join('\n')}`,
        // 呈现层唯一输入（`X-01`）：不解析 output 文本
        data: { findings: 解.findings },
      }
    },
  }
}
