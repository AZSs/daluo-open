/**
 * `daluo gc`（`G8-32`，`spec/session-gc.md`）：项目状态目录的**回收**——**缺省只看不动**。
 *
 * **为什么缺省是干跑**：这是本仓第一条会**删东西**的命令。删错了没有撤销键，而「先看看要删什么」
 * 的成本是零。所以：`daluo gc` = 出计划；`daluo gc --apply` = 才动手。
 *
 * **只删三类**（全部引用驱动或声明驱动，见 `spec/session-gc.md`）：没有任何日志提到的溢出件、
 * 够旧的派生索引、够旧的原子写残骸。`sessions/`（真相）、`snapshots/`（回退数据）、`memory.jsonl`
 * （项目记忆）、`worktrees/`（真 git 工作树）**永不入候选**。
 */
import { applySessionGc, planSessionGc, type GcPlan } from '@daluo/core/internal'

import { EXIT } from './exit-codes.ts'

export interface GcIo {
  out: (line: string) => void
  err: (line: string) => void
  cwd: string
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 渲染计划（干跑与 `--apply` 共用同一份文案：看到的就是要删的）。 */
export function renderGcPlan(plan: GcPlan): string[] {
  const lines: string[] = []
  lines.push(`扫了 ${plan.scanned.sessions} 份会话日志 / ${plan.scanned.toolResults} 个溢出件。`)
  if (plan.items.length === 0) {
    lines.push('没有可回收的东西（这是正常结果，不是「闸坏了」）。')
    return lines
  }
  for (const item of plan.items) {
    lines.push(`  [${item.kind}] ${item.path}  ${formatBytes(item.bytes)}  —— ${item.reason}`)
  }
  lines.push(`合计 ${plan.items.length} 项 / ${formatBytes(plan.totalBytes)}。`)
  return lines
}

/**
 * 跑 `daluo gc [--apply]`。退出码：正常 `EXIT.ok`；未知选项 `EXIT.input`；`--apply` 有删不掉的 `EXIT.error`。
 */
export async function runGcCommand(args: readonly string[], io: GcIo): Promise<number> {
  let apply = false
  for (const a of args) {
    if (a === '--apply') {
      apply = true
      continue
    }
    io.err(`未知选项：${a}（用法：daluo gc [--apply]）`)
    return EXIT.input
  }

  const plan = await planSessionGc(io.cwd)
  for (const line of renderGcPlan(plan)) io.out(line)
  if (!apply) {
    if (plan.items.length > 0) io.out('（干跑。确定要删就加 --apply。）')
    return EXIT.ok
  }

  const result = await applySessionGc(plan)
  io.out(`已回收 ${result.removed} 项 / ${formatBytes(result.bytes)}。`)
  // 拒删与删失败**都要出声**（静默少删 = 用户以为清干净了）
  if (result.refused.length > 0) io.err(`⚠ ${result.refused.length} 项形状不符、已拒删：${result.refused.join('、')}`)
  if (result.failed.length > 0) io.err(`⚠ ${result.failed.length} 项删除失败：${result.failed.join('、')}`)
  return result.failed.length > 0 ? EXIT.error : EXIT.ok
}
