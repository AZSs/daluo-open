/**
 * `daluo memory`：**记忆授权的写入方**（spec/a4-memory.md 演进「记忆是可授权对象」）。
 *
 * **为什么必须有它**（2026-09-22 自审严重项）：守卫那一侧早就写好了（撤销 ⇒ 三个记忆工具 + 自动提取一律拒），
 * 但**没有任何地方能写下这个撤销**——用户只能手改 `~/.config/daluo/settings.json`，
 * 而手改一个 `0600` 的 JSON 等于「这条轴在产物里是装饰」。本文件把它做成一条命令。
 *
 * 命令面（三个动作，全在**用户级设置**里落一条可审计的决定）：
 * - `daluo memory` / `daluo memory ls`：列出每个对象的当前状态（含撤销时刻与原因）
 * - `daluo memory revoke [--global|--project <path>]`：撤销（缺省 = 当前目录这个项目）
 * - `daluo memory grant  [--global|--project <path>]`：恢复
 *
 * 退出码：0 成功 / 2 用法错误（与 `daluo workspace`/`queue` 同款）。
 */
import { loadSettingsSync, saveSettings, setSetting } from '@daluo/core/internal'
import { globalSettingsFile } from '@daluo/core/internal'
import {
  MEMORY_GRANTS_SETTING_KEY,
  memoryGrantTargetFor,
  normalizeMemoryGrants,
  setMemoryGrant,
  type MemoryGrantLedger,
  type MemoryGrantTarget,
} from '@daluo/core/internal'

/**
 * 记账本（**唯一写入口**）：读设置 → `setMemoryGrant`（纯函数）→ 写回设置。
 * `settingsFile` 可注入（测试用临时 `XDG_CONFIG_HOME`，绝不碰用户真实配置）。
 */
export async function writeMemoryGrant(input: {
  settingsFile: string
  target: MemoryGrantTarget
  granted: boolean
  reason?: string
  now?: Date
}): Promise<{ ledger: MemoryGrantLedger; changed: boolean }> {
  const settings = loadSettingsSync(input.settingsFile)
  const 前 = normalizeMemoryGrants(settings.values[MEMORY_GRANTS_SETTING_KEY])
  const { granted: 后 } = setMemoryGrant(前, input.target, input.granted, {
    at: (input.now ?? new Date()).toISOString(),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
  })
  const changed = 后 !== 前
  if (changed) {
    await saveSettings(input.settingsFile, setSetting(settings, MEMORY_GRANTS_SETTING_KEY, 后))
  }
  return { ledger: 后, changed }
}

/** 渲染授权总览（**纯函数**，供 CLI 与判据共用）。 */
export function renderMemoryGrants(ledger: MemoryGrantLedger, opts: { cwd: string }): string {
  const 行: string[] = ['记忆授权（撤销后该对象的记忆不可读也不可写；历史记忆不删）：']
  const 当前项目 = memoryGrantTargetFor({ scope: 'project', project: opts.cwd })
  const 全部键 = [...new Set([...Object.keys(ledger), 当前项目, 'global'])].sort()
  for (const key of 全部键) {
    const entry = ledger[key]
    const 哪个 = key === 'global' ? 'global（全局记忆）' : `project ${key.slice('project:'.length)}${key === 当前项目 ? '（当前目录）' : ''}`
    const 态 = entry === undefined || entry.granted ? '已授权' : `**已撤销**（${entry.at}${entry.reason !== undefined ? `，原因：${entry.reason}` : ''}）`
    行.push(`  ${哪个}：${态}`)
  }
  return `${行.join('\n')}\n`
}

export interface MemoryGrantCommandResult {
  exitCode: number
  /** 要打印的文本（空 = 不打印）。 */
  out: string
}

/**
 * 命令实现（可直测：注入 `settingsFile`/`cwd`/`now`，不读真实用户配置、不 exit）。
 * `run.ts` 只负责把 argv 喂进来并按 `exitCode` 退出。
 */
export async function runMemoryGrantCommand(input: {
  args: readonly string[]
  cwd: string
  settingsFile?: string
  now?: Date
}): Promise<MemoryGrantCommandResult> {
  const settingsFile = input.settingsFile ?? globalSettingsFile()
  const 动作 = input.args[0] ?? 'ls'
  const 目标 = 解析目标(input.args.slice(1), input.cwd)
  if (目标 === undefined) {
    return { exitCode: 2, out: `daluo memory ${动作}: 目标不合法——用 --global 或 --project <路径>\n` }
  }
  if (动作 === 'ls') {
    if (input.args.length > 1) return { exitCode: 2, out: 'daluo memory ls: 不接受额外参数\n' }
    const ledger = normalizeMemoryGrants(loadSettingsSync(settingsFile).values[MEMORY_GRANTS_SETTING_KEY])
    return { exitCode: 0, out: renderMemoryGrants(ledger, { cwd: input.cwd }) }
  }
  if (动作 !== 'revoke' && 动作 !== 'grant') {
    return { exitCode: 2, out: `daluo memory: 未知动作 ${动作}（ls | revoke | grant）\n` }
  }
  const reason = 取值(input.args.slice(1), '--reason')
  const { ledger, changed } = await writeMemoryGrant({
    settingsFile,
    target: 目标,
    granted: 动作 === 'grant',
    ...(reason !== undefined ? { reason } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  })
  const 谁 = 目标.scope === 'global' ? 'global' : `project:${目标.project}`
  const 尾巴 = changed ? '' : '（状态未变，未重复记账）'
  return {
    exitCode: 0,
    out: `已${动作 === 'grant' ? '恢复' : '撤销'} ${谁} 的记忆授权${尾巴}；**下一次运行生效**。\n${renderMemoryGrants(ledger, { cwd: input.cwd })}`,
  }
}

/** `--global` 或 `--project <路径>`（缺省 = 当前目录这个项目）。 */
function 解析目标(args: readonly string[], cwd: string): MemoryGrantTarget | undefined {
  if (args.includes('--global')) return { scope: 'global' }
  const project = 取值(args, '--project')
  if (project !== undefined) return project.trim() === '' ? undefined : { scope: 'project', project }
  return { scope: 'project', project: cwd }
}

function 取值(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag)
  return i < 0 ? undefined : args[i + 1]
}
