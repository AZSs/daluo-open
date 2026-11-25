/**
 * **`--permission-mode`**（2026-11-25，对齐 claudecode 的同名 flag；`spec/b1-cli.md`）。
 *
 * 三家上游都有这条命令：CC 是 `--permission-mode <acceptEdits|bypassPermissions|default|dontAsk|plan>`；
 * 大罗此前只有 env（`DALUO_PROFILE` / `DALUO_DANGER=1`）与 TUI `/danger`，脚本里没有命令行入口。
 *
 * 只收**能真映射到现有机制**的三个（`plan` / `dontAsk` 如实拒）：
 * - `default`：走 `DALUO_PROFILE`（缺省已是 danger-full；要人批就配 workspace/read-only）；
 * - `acceptEdits`：workspace 档 + **文件写自动**（`PolicyConfig.autoApproveEdits`）；
 * - `bypassPermissions`：**危险模式**（不挂 Guardian + 档位固定 danger-full），与 `DALUO_DANGER=1` 同一语义。
 */
import { CliUsageError } from './errors.ts'

export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions'

/** 命令行可取值（`--permission-mode` 的 choices；与 `permissionModeOf` 单一来源）。 */
export const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'bypassPermissions']

/**
 * 解析 `--permission-mode` 的取值。**缺值 / 非法值一律 fail loud（exit 42）**，不静默回落——
 * 退回缺省会让「我明明写了 bypass 怎么还问我」成一个查不出的谜。
 *
 * `plan` / `dontAsk` **有意不支持**：`plan` 用 `--plan`（大罗的计划模式是只读阶段，不是权限档）；
 * `dontAsk` 没有对应实现（无通道时 policy 本来就 fail-safe 拒，但没有「显式选拒」的档）。
 */
export function permissionModeOf(raw: string | undefined): PermissionMode | undefined {
  if (raw === undefined) return undefined
  const v = raw.trim()
  if (v === '') throw new CliUsageError(`--permission-mode 需要取值：${PERMISSION_MODES.join(' | ')}`)
  if ((PERMISSION_MODES as readonly string[]).includes(v)) return v as PermissionMode
  if (v === 'plan') throw new CliUsageError('--permission-mode plan 不支持：计划模式用 `--plan`（它是只读阶段，不是权限档）')
  if (v === 'dontAsk') throw new CliUsageError('--permission-mode dontAsk 暂未实现：无通道时大罗本来就会 fail-safe 拒绝')
  throw new CliUsageError(`未知 --permission-mode：'${v}'（只认 ${PERMISSION_MODES.join(' | ')}）`)
}

