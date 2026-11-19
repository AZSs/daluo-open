/**
 * `daluo auth stats`（`P1-l`，spec/permission-response.md 演进「裁决统计」）：从**会话事件日志**
 * 纯派生「每个工具被问了多少次 / 拒绝多少次 / 询问率」，按询问率排序给建议。
 *
 * 为什么挂在 `auth` 下：用户想收窄或放宽权限时，第一步就是「哪些工具老要问」——授权账本回答
 * 「现在允许什么」，这里回答「实际被问了多少」。两者同一入口，不必先去翻日志。
 *
 * **只读派生**：扫 `.daluo/sessions/*.jsonl` 的最近 N 份（`--limit`，缺省 50），不写任何状态
 * （原则①）；目录不存在/单份损坏都如实跳过（不假装统计过）。
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  loadEvents,
  permissionStats,
  renderPermissionStats,
  sessionsDirOf,
} from '@daluo/core/internal'
import { EXIT } from './exit-codes.ts'

export interface AuthStatsResult {
  exitCode: number
  out: string
}

export interface AuthStatsInput {
  args: readonly string[]
  cwd: string
}

/** 解析 `--limit` 的正整数（缺省 50，夹在 1..500）。 */
function 解析数量(raw: string | undefined): number | undefined {
  if (raw === undefined) return 50
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 500) return undefined
  return n
}

export async function runAuthStatsCommand(input: AuthStatsInput): Promise<AuthStatsResult> {
  const 旗 = new Set(['--json', '--limit', '--project'])
  const 值位 = new Set<number>()
  for (let i = 0; i < input.args.length; i += 1) {
    if (input.args[i] === '--limit' || input.args[i] === '--project') 值位.add(i + 1)
  }
  const 坏 = input.args.find((a, i) => !值位.has(i) && !旗.has(a))
  if (坏 !== undefined) {
    return { exitCode: EXIT.input, out: `daluo auth stats: 不认得参数 ${坏}（--limit <N> | --project <路径> | --json）\n` }
  }
  const 取 = (名: string): string | undefined => {
    const i = input.args.indexOf(名)
    return i >= 0 ? input.args[i + 1] : undefined
  }
  const limit = 解析数量(取('--limit'))
  if (limit === undefined) return { exitCode: EXIT.input, out: 'daluo auth stats: --limit 须为 1..500 的整数\n' }
  const project = 取('--project') ?? input.cwd
  const dir = sessionsDirOf(project)

  let names: string[]
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl'))
  } catch {
    // 目录不存在 = 还没跑过会话：如实说「没有可统计的」，不是错误
    names = []
  }
  const 按时间 = await Promise.all(names.map(async (n) => {
    const st = await stat(join(dir, n)).catch(() => undefined)
    return { n, mtime: st?.mtimeMs ?? 0 }
  }))
  const 选中 = 按时间.sort((a, b) => b.mtime - a.mtime).slice(0, limit)
  const 事件s = []
  const 跳过: string[] = []
  for (const { n } of 选中) {
    try {
      事件s.push(...(await loadEvents(join(dir, n))))
    } catch {
      // 损坏/超版本头的日志**不假装读到**（`spec/corruption-policy.md` 的 skip-and-say）：
      // 跳过并**在输出里说出来**——「统计了 49 份、跳过 1 份」与「统计了 50 份」不是同一句话。
      跳过.push(n)
    }
  }
  const stats = permissionStats(事件s)
  const 跳过说明 = 跳过.length > 0 ? `\n⚠ ${跳过.length} 份会话日志读取失败，已跳过：${跳过.join('、')}\n` : ''
  if (input.args.includes('--json')) {
    return { exitCode: EXIT.ok, out: `${JSON.stringify({ sessions: 选中.length, skipped: 跳过, stats })}\n` }
  }
  return { exitCode: EXIT.ok, out: renderPermissionStats(stats, { sessions: 选中.length }) + 跳过说明 }
}
