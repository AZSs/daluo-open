/**
 * `daluo auth`：授权账本的**聚合总览 + 唯一写入口**（S-01，`spec/authorization.md`）。
 *
 * **为什么必须有它**：`spec/compat-security.md` §2.3 D2 的实证缺口是「授权散在档位与规则里，
 * **既数不出来也撤不掉**」。守卫侧（记忆工具/自动提取/档位）早就按授权判定，但**用户没有任何地方
 * 能一次看清、并逐项撤销**——那样这条轴在产物里就是装饰（与 `daluo memory` 当初的处境同一类）。
 *
 * 命令面（三个动作 + 一次总览，全在**用户级设置**里落可审计的决定）：
 * - `daluo auth` / `daluo auth ls`：**聚合总览**（已知对象 ∪ 账本里出现过的键）
 * - `daluo auth grant|revoke|clear <对象> [--reason <文本>]`：授权 / 撤销 / **清除**（= 回落缺省，pi 的第三态）
 * - `daluo auth stats [--limit N] [--json]`：**权限裁决统计**（`P1-l`，从会话事件纯派生询问率并排序）
 * - 对象选择：`--global`（全局记忆）/ `--project <路径>`（项目记忆，缺省 = 当前目录）/ `--env <名字>`
 *
 * 退出码：0 成功 / 42 用法错误（与 `daluo memory`/`workspace`/`queue` 同款）。
 */
import { loadSettingsSync, setSetting, updateSettings } from '@daluo/core/internal'
import { globalSettingsFile } from '@daluo/core/internal'
import {
  AUTHORIZATION_SETTING_KEY,
  SENSITIVE_ENV_PATTERNS,
  authorize,
  authorizationKey,
  authorizationView,
  describeAuthorizationTarget,
  listAuthorization,
  normalizeAuthorizationLedger,
  persistedLedger,
  type AuthorizationDecision,
  type AuthorizationLedger,
  type AuthorizationTarget,
  type AuthorizationView,
} from '@daluo/core/internal'

import { EXIT } from './exit-codes.ts'
import { parseAuthorizationTarget } from './authorization-selector.ts'

/** 记账本（**唯一写入口**）：读设置 → `authorize`（纯函数）→ **过 `persistedLedger`** → 写回设置。 */
export async function writeAuthorization(input: {
  settingsFile: string
  target: AuthorizationTarget
  decision: AuthorizationDecision
  reason?: string
  now?: Date
  /** 缺省持久（CLI 一律持久：会话作用域只有运行期才有意义）。 */
  scope?: 'persistent' | 'session'
}): Promise<{ ledger: AuthorizationLedger; changed: boolean }> {
  let 结果: ReturnType<typeof authorize> | undefined
  await updateSettings(input.settingsFile, (settings) => {
    const 前 = normalizeAuthorizationLedger(settings.values[AUTHORIZATION_SETTING_KEY])
    const r = authorize(前, input.target, input.decision, {
      at: (input.now ?? new Date()).toISOString(),
      scope: input.scope ?? 'persistent',
      // **来源**（谁写的）：CLI 与运行期批准是两个不同的来源，审计上必须分得开。
      source: { kind: 'cli', detail: 'daluo auth' },
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    })
    结果 = r
    if (!r.changed) return settings
    // **`session` 条目绝不落盘**（机械保证在 `persistedLedger`，不靠调用方自觉）
    return setSetting(settings, AUTHORIZATION_SETTING_KEY, persistedLedger(r.ledger))
  })
  if (结果 === undefined) throw new Error('daluo auth: 设置事务没有返回结果')
  return 结果
}

/**
 * **已知对象**（总览要能数出来，包括**没表过态**的）：当前项目与全局的记忆 + 父环境里命中敏感模式的变量。
 *
 * 为什么把 env 变量也算进来：`env` 类别的缺省是**拒**（敏感变量默认不进子进程）——只列账本的话，
 * 用户看不到「有哪些变量正被挡着、可以逐项放行」，也就无从决定。
 */
export function knownAuthorizationTargets(cwd: string, env: NodeJS.ProcessEnv = process.env): AuthorizationTarget[] {
  const 目标: AuthorizationTarget[] = [
    { kind: 'memory', scope: 'project', project: cwd },
    { kind: 'memory', scope: 'global' },
  ]
  for (const name of Object.keys(env).sort()) {
    // 只关心「本来会被脱敏」的那些（其余变量照旧传给子进程，不是授权对象）
    if (SENSITIVE_ENV_PATTERNS.some((p) => p.test(name))) 目标.push({ kind: 'env', name })
  }
  return 目标
}

/** 渲染聚合总览（**纯函数**，供 CLI 与判据共用）。 */
export function renderAuthorizationOverview(view: AuthorizationView, opts: { cwd: string; env?: NodeJS.ProcessEnv; targets?: readonly AuthorizationTarget[] }): string {
  const rows = (() => {
    const 全 = listAuthorization(view, opts.targets ?? knownAuthorizationTargets(opts.cwd, opts.env ?? {}))
    if (opts.targets === undefined) return 全
    const 键 = new Set(opts.targets.map(authorizationKey))
    return 全.filter((row) => 键.has(row.key))
  })()
  const 行: string[] = [`授权总览（${AUTHORIZATION_SETTING_KEY}；撤销 = 该对象不可用，清除 = 回落缺省）：`]
  for (const row of rows) {
    const 范围 = row.scope === 'session' ? '［仅本会话］' : ''
    const 尾巴 = row.reason !== undefined ? `，原因：${row.reason}` : ''
    let 态: string
    if (row.basis === 'allow') 态 = `已授权${范围}（${row.at}，来源 ${row.source?.kind ?? 'unknown'}）`
    else if (row.basis === 'deny') 态 = `**已撤销**${范围}（${row.at}${尾巴}）`
    else {
      // `default` 这一支要分清「从没表过态」与「显式清除过」（后者是审计事实，虽然评估等价）
      const 条目 = view.persistent[row.key] ?? view.session?.[row.key]
      态 = 条目 !== undefined
        ? `**已清除**（回落缺省 ⇒ ${row.allowed ? '可用' : '不可用'}；${条目.at}，来源 ${条目.source.kind}）`
        : `${row.allowed ? '缺省可用' : '缺省不授权'}`
    }
    行.push(`  ${row.description}：${态}`)
  }
  return `${行.join('\n')}\n`
}

export interface AuthCommandResult {
  exitCode: number
  /** 要打印的文本（空 = 不打印）。 */
  out: string
}

/**
 * 命令实现（可直测：注入 `settingsFile`/`cwd`/`now`/`env`，不读真实用户配置、不 exit）。
 * `run.ts` 只负责把 argv 喂进来并按 `exitCode` 退出。
 */
export async function runAuthCommand(input: {
  args: readonly string[]
  cwd: string
  settingsFile?: string
  now?: Date
  env?: NodeJS.ProcessEnv
  /** 已由调用方解析的对象（memory 兼容入口用；避免重组成 argv 再解析）。 */
  target?: AuthorizationTarget
  /** 已解析的理由（同上；支持 `--reason=` 的值以 `--` 开头）。 */
  reason?: string
}): Promise<AuthCommandResult> {
  const settingsFile = input.settingsFile ?? globalSettingsFile()
  const 动作 = input.args[0] ?? 'ls'
  // `daluo auth stats`（`P1-l`）：权限裁决统计——从会话事件纯派生，不需要凭证/设置写权限
  if (动作 === 'stats') {
    const { runAuthStatsCommand } = await import('./auth-stats.ts')
    return runAuthStatsCommand({ args: input.args.slice(1), cwd: input.cwd })
  }
  if (动作 === 'ls') {
    const 解析 = parseAuthorizationTarget(input.args.slice(1), input.cwd, { allowEnv: true, allowReason: false })
    if (!解析.ok) return { exitCode: EXIT.input, out: `daluo auth ls: ${解析.error}\n` }
    const ledger = normalizeAuthorizationLedger(loadSettingsSync(settingsFile).values[AUTHORIZATION_SETTING_KEY])
    return {
      exitCode: 0,
      out: renderAuthorizationOverview(authorizationView(ledger), {
        cwd: input.cwd,
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(解析.explicit ? { targets: [解析.target] } : {}),
      }),
    }
  }
  if (动作 !== 'grant' && 动作 !== 'revoke' && 动作 !== 'clear') {
    return { exitCode: EXIT.input, out: `daluo auth: 未知动作 ${动作}（ls | stats | grant | revoke | clear）\n` }
  }
  const 解析 = input.target !== undefined
    ? { ok: true as const, target: input.target }
    : parseAuthorizationTarget(input.args.slice(1), input.cwd, { allowEnv: true })
  if (!解析.ok) return { exitCode: EXIT.input, out: `daluo auth ${动作}: ${解析.error}\n` }
  const 目标 = 解析.target
  const reason = input.reason ?? 取值(input.args.slice(1), '--reason')
  const decision: AuthorizationDecision = 动作 === 'grant' ? 'allow' : 动作 === 'revoke' ? 'deny' : null
  const { ledger, changed } = await writeAuthorization({
    settingsFile,
    target: 目标,
    decision,
    ...(reason !== undefined ? { reason } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  })
  const 尾巴 = changed ? '' : '（状态未变，未重复记账）'
  return {
    exitCode: 0,
    out: `已${动作 === 'grant' ? '授权' : 动作 === 'revoke' ? '撤销' : '清除'} ${describeAuthorizationTarget(目标)}${尾巴}；**下一次运行生效**。\n`
      + renderAuthorizationOverview(authorizationView(ledger), { cwd: input.cwd, ...(input.env !== undefined ? { env: input.env } : {}) }),
  }
}

/** `--global` / `--project <路径>`（缺省 = 当前目录这个项目）/ `--env <名字>`；冲突由共享解析器拒绝。 */
export function 解析对象(args: readonly string[], cwd: string): AuthorizationTarget | undefined {
  const r = parseAuthorizationTarget(args, cwd, { allowEnv: true })
  return r.ok ? r.target : undefined
}

function 取值(args: readonly string[], flag: string): string | undefined {
  const i = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`))
  if (i < 0) return undefined
  const 当前 = args[i]!
  return 当前.startsWith(`${flag}=`) ? 当前.slice(flag.length + 1) : args[i + 1]
}

export { authorizationKey }
