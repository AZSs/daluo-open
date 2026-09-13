/**
 * 工具使用频率统计（能力差距审计 B1 的判据工具；结论见 `spec/compat-sirius.md`「B1 工具面缺项复核」）。
 *
 * **为什么需要它**：B1 的建议原文是「按真实使用频率排序补，**不必对齐全表**」——那就必须有
 * 可复现的频率证据，否则「不补」会变成不可证伪的记档（与「禁止胡扯」冲突）。
 * 数据源是**会话日志本身**（append-only JSONL，唯一真相）：每个工具被调多少次、真实错误
 * 分几类、bash 里有多少「用 shell 硬凑」的信号。
 *
 * 用法（只读，不写任何文件）：
 *   node scripts/tool-usage.ts                            # 统计 <cwd>/.daluo/sessions
 *   node scripts/tool-usage.ts --sessions <dir>           # 指定日志目录
 *   node scripts/tool-usage.ts --sessions <dir> --json    # 机器可读
 *
 * 样本局限要如实读：日志只有「这台机器真跑过的任务」——样本少或任务类型单一（例如全是
 * 只读分析型）时，频率只能证「没用到」，不能证「以后都用不到」。故本脚本同时输出
 * `sessions` 与 `tasks`（用户 prompt 摘要），让样本量与其构成一起被看见。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export interface ToolUsage {
  /** 读到的会话数（按 .jsonl 文件计）。 */
  sessions: number
  /** 用户消息数（近似任务数）。 */
  tasks: number
  /** 工具调用总数。 */
  totalCalls: number
  /** 工具名 → 调用次数（降序）。 */
  calls: Record<string, number>
  /** 工具名 → 结构化错误次数（`output.error` 存在即计）。 */
  errors: Record<string, number>
  /** 错误内容前缀 → 次数（看「哪类摩擦反复出现」）。 */
  errorKinds: Record<string, number>
  /** bash 命令数。 */
  bashTotal: number
  /** bash 命令里的「能力替代/硬凑」信号 → 命中次数。 */
  bashSignals: Record<string, number>
  /** 前若干条用户 prompt（看任务构成）。 */
  taskSamples: string[]
}

/** bash 命令的能力信号（判据：这些活儿若已有专用工具，就不该反复用 shell 硬凑）。 */
const BASH_SIGNALS: Record<string, RegExp> = {
  '裸 HTTP（curl/wget）': /\b(curl|wget|Invoke-WebRequest)\b/,
  '包/仓库检索（npm view|search）': /\b(npm view|npm search|gh search)\b/,
  '后台任务/超时': /(&\s*$|timeout |nohup|\bStart-Job\b)/m,
  '检索流水线（echo 标签 + find/grep/sed/head）': /\b(find|grep|rg|sed|awk|wc|sort|uniq)\b/,
  '进程/端口': /\b(netstat|lsof|tasklist|\bps\b)/,
  '内联解释器（node -e|python -c）': /\b(python -c|node -e|node --input-type)/,
}

/** 汇总一批日志内容（纯函数，便于对着真实日志复算）。 */
export function summarizeToolUsage(contents: readonly string[]): ToolUsage {
  const calls: Record<string, number> = {}
  const errors: Record<string, number> = {}
  const errorKinds: Record<string, number> = {}
  const bashSignals: Record<string, number> = {}
  const bashCommands: string[] = []
  const taskSamples: string[] = []
  let tasks = 0
  let sessions = 0

  for (const content of contents) {
    sessions += 1
    const live = new Map<string, string>() // toolCallId → toolName
    for (const rawLine of content.split('\n')) {
      const line = rawLine.trim()
      if (line === '' || line.startsWith('{"$daluoFormat"')) continue
      let event: {
        type?: string
        content?: unknown
        toolCallId?: string
        output?: unknown
      }
      try {
        event = JSON.parse(line) as typeof event
      } catch {
        continue // 尾部半行（torn tail）容忍：日志恢复层也这么做
      }
      if (event.type === 'message/user') {
        tasks += 1
        if (typeof event.content === 'string' && taskSamples.length < 10) {
          taskSamples.push(event.content.replace(/\s+/g, ' ').slice(0, 100))
        }
        continue
      }
      if (event.type === 'message/assistant') {
        const parts = Array.isArray(event.content) ? event.content : []
        for (const part of parts) {
          const p = part as { type?: string; toolName?: string; toolCallId?: string; input?: unknown }
          if (p.type !== 'tool-call' || typeof p.toolName !== 'string') continue
          calls[p.toolName] = (calls[p.toolName] ?? 0) + 1
          if (p.toolCallId !== undefined) live.set(p.toolCallId, p.toolName)
          if (p.toolName === 'bash') {
            const cmd = (p.input as { command?: unknown } | undefined)?.command
            if (typeof cmd === 'string') bashCommands.push(cmd)
          }
        }
        continue
      }
      if (event.type === 'tool/result') {
        const out = event.output
        if (typeof out !== 'object' || out === null || !('error' in out)) continue
        const name = live.get(event.toolCallId ?? '') ?? '(未知)'
        errors[name] = (errors[name] ?? 0) + 1
        const message = String((out as { error?: unknown }).error)
        const kind = message.replace(/\s+/g, ' ').slice(0, 60)
        errorKinds[kind] = (errorKinds[kind] ?? 0) + 1
      }
    }
  }

  for (const [label, pattern] of Object.entries(BASH_SIGNALS)) {
    bashSignals[label] = bashCommands.filter((c) => pattern.test(c)).length
  }

  const desc = (o: Record<string, number>): Record<string, number> =>
    Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]))

  return {
    sessions,
    tasks,
    totalCalls: Object.values(calls).reduce((a, b) => a + b, 0),
    calls: desc(calls),
    errors: desc(errors),
    errorKinds: desc(errorKinds),
    bashTotal: bashCommands.length,
    bashSignals,
    taskSamples,
  }
}

/** 读日志目录（缺省 `<cwd>/.daluo/sessions`）并汇总。 */
export function collectToolUsage(sessionsDir: string): ToolUsage {
  let files: string[] = []
  try {
    files = readdirSync(sessionsDir).filter((f) => f.endsWith('.jsonl'))
  } catch {
    files = []
  }
  const contents = files.map((f) => readFileSync(join(sessionsDir, f), 'utf8'))
  return summarizeToolUsage(contents)
}

function main(argv: readonly string[]): void {
  const at = argv.indexOf('--sessions')
  const dir = resolve(at >= 0 ? (argv[at + 1] ?? '') : join(process.cwd(), '.daluo', 'sessions'))
  const usage = collectToolUsage(dir)
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ sessionsDir: dir, ...usage }, null, 2))
    return
  }
  const pct = (n: number): string => `${((n / Math.max(1, usage.totalCalls)) * 100).toFixed(0)}%`
  console.log(`日志目录：${dir}`)
  console.log(`样本：${usage.sessions} 会话 / ${usage.tasks} 条用户消息 / ${usage.totalCalls} 次工具调用\n`)
  console.log('=== 工具调用频率（占比按总调用数）===')
  for (const [name, n] of Object.entries(usage.calls)) {
    const err = usage.errors[name] ?? 0
    console.log(`  ${String(n).padStart(5)}  ${pct(n).padStart(4)}  ${name}${err > 0 ? `   [错误 ${err}]` : ''}`)
  }
  if (Object.keys(usage.errorKinds).length > 0) {
    console.log('\n=== 错误分类（同一类反复出现即摩擦）===')
    for (const [kind, n] of Object.entries(usage.errorKinds)) console.log(`  ${n} × ${kind}`)
  }
  console.log(`\n=== bash 里的「能力替代」信号（共 ${usage.bashTotal} 条 bash）===`)
  for (const [label, n] of Object.entries(usage.bashSignals)) {
    console.log(`  ${String(n).padStart(5)}  ${label}`)
  }
  console.log('\n=== 任务构成（前 10 条用户消息）===')
  for (const s of usage.taskSamples) console.log(`  - ${s}`)
  console.log('\n判读提醒：频率只能证「没用到」，不能单独证「以后用不到」；样本构成（任务类型）同样要看。')
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '')) {
  main(process.argv.slice(2))
}
