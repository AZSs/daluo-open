/**
 * `daluo memory`：记忆授权的**兼容入口**（原「唯一写入方」，`spec/a4-memory.md` 演进）。
 *
 * **2026-09-22 起它长在通用授权账本上**（S-01，`spec/authorization.md`）：三个动词与语义一字不改
 * （`ls` / `revoke` / `grant`，缺省对象 = 当前目录这个项目），但**落的键从 `memoryGrants` 换成
 * `authorizations`**（旧键仍被读兼容 ⇒ 老用户的撤销不失效）。总览与写入口与 `daluo auth` **同一份实现**，
 * 本文件只做「`--global|--project` → 记忆对象」的映射——两套写路径必然漂，所以不抄第二份。
 *
 * 退出码：0 成功 / 42 用法错误（与 `daluo auth`/`workspace`/`queue` 同款）。
 */
import { stat } from 'node:fs/promises'
import {
  authorizationView,
  evaluateAuthorization,
  targetFromKey,
  globalMemoryFile,
  projectMemoryFile,
} from '@daluo/core/internal'
// memory 引擎件（2026-11-05 拆出 core，第 5 刀）：账本键、store 恢复、事实判定都在能力包。
import { MemoryLog, memoryGrantTargetFor, isCurrentFact, type MemoryFact } from '@daluo/memory'
import { loadSettingsSync } from '@daluo/core/internal'
import { globalSettingsFile, type AuthorizationTarget } from '@daluo/core/internal'
import { normalizeAuthorizationLedger } from '@daluo/core/internal'
import { runAuthCommand, type AuthCommandResult } from './auth.ts'
import { parseAuthorizationTarget } from './authorization-selector.ts'
import { EXIT } from './exit-codes.ts'

/** 记忆对象的账本键（`memory:project:/w` / `memory:global`）——判据与渲染共用一处。 */
export { memoryGrantTargetFor as memoryLedgerKey } from '@daluo/memory'

/** 渲染记忆授权总览（**纯函数**；只看记忆那两类对象）。**文案与 S-01 之前一字不差**（用户可见面不该因内部换账本而变）。 */
export function renderMemoryGrants(ledger: unknown, opts: { cwd: string; target?: AuthorizationTarget }): string {
  const view = authorizationView(ledger)
  const 当前项目键 = memoryGrantTargetFor({ scope: 'project', project: opts.cwd })
  const 目标键 = opts.target?.kind === 'memory'
    ? [opts.target.scope === 'global' ? 'memory:global' : memoryGrantTargetFor(opts.target)]
    : undefined
  const 全部键 = 目标键 ?? [...new Set([...Object.keys(view.persistent), 当前项目键, 'memory:global'])].sort()
  const 行: string[] = ['记忆授权（撤销后该对象的记忆不可读也不可写；历史记忆不删）：']
  for (const key of 全部键) {
    const target = targetFromKey(key)
    if (target.kind !== 'memory') continue
    const verdict = evaluateAuthorization(view, target)
    const 谁 = target.scope === 'global' ? 'global（全局记忆）' : `project ${target.project}${key === 当前项目键 ? '（当前目录）' : ''}`
    const 条目 = view.persistent[key] ?? view.session?.[key]
    const 尾巴 = 条目?.reason !== undefined ? `，原因：${条目.reason}` : ''
    const 态 = verdict.basis === 'allow' ? '已授权'
      : verdict.basis === 'deny' ? `**已撤销**（${verdict.entry!.at}${尾巴}）`
        : 条目 !== undefined ? `**已清除**（回落缺省 ⇒ ${verdict.allowed ? '已授权' : '已撤销'}；${条目.at}）` : '已授权'
    行.push(`  ${谁}：${态}`)
  }
  return `${行.join('\n')}\n`
}

export interface MemoryGrantCommandResult extends AuthCommandResult {}

/** `memory show` 的一个作用域（纯函数输入，便于直测）。 */
export interface MemoryShowScope {
  scope: 'project' | 'global'
  file: string
  facts: readonly MemoryFact[]
  /**
   * 日志里的事件总数与文件字节数（**可观测**，评审 P1「日志无体积上限/GC」的第一步）。
   *
   * 为什么只做「看得见」而不做 GC/快照：增长是**线性的、可预测的**（自动提取每 run ≤4 条），
   * 真问题要等「restore 明显拖慢启动」才出现；在没量到之前先做派生索引/归档，是拿复杂度换一个
   * 还没发生的故障。所以先把三个数字摆出来（条数 / 事件数 / 体积），让触发条件**可被观察**。
   */
  events?: number
  bytes?: number
}

/** 人话的体积（`memory show` 用；与 TUI 状态栏的 token 口径无关，不必统一）。 */
function 格式化字节(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 渲染记忆内容（**纯函数**，`daluo memory show`）。
 *
 * **为什么要有它**（`G4-26`）：记忆是**跨会话长期存在**的东西，但此前没有任何出口能直接看
 * 「里面现在有什么」——只能靠召回（记忆检索工具）一个个词试。而「模型到底看到了什么」这件事，最该被核对。
 *
 * **这句话要说清（本函数的一半价值在尾巴）**：这里列的是**记忆里现在有什么**（= 记忆检索默认能返回的
 * 那份：只列**当前有效**的叶子）；某一轮模型**实际看到**的是两段 —— 按提问召回的注入块
 * （每轮 ≤5 条、会话累计 ≤20 条）与**常驻索引**（一行一条 key，不受那个配额约束）。要核对具体哪一轮，
 * 去看那条会话日志里的 `context/injected`（`kind=memory` / `kind=memory-index`）。
 * 两件事分开说，免得把「库里有」当成「模型看过」。
 */
export function renderMemoryShow(scopes: readonly MemoryShowScope[], opts: { includeHistory: boolean }): string {
  const 行: string[] = [
    opts.includeHistory
      ? '记忆内容（**含失效/被取代的历史条目**）：'
      : '记忆内容（**当前有效** = 记忆检索默认能返回的那份）：',
  ]
  for (const s of scopes) {
    const 条目 = [...s.facts].sort((a, b) => a.seq - b.seq)
    // 规模三件套（评审 P1）：事实数看「现在有什么」，事件数/体积看「日志长到多大了」——
    // 后者才是「要不要归档/派生索引」的触发条件，此前**没有任何地方**能看到它。
    const 规模 = [
      s.events === undefined ? undefined : `${s.events} 个事件`,
      s.bytes === undefined ? undefined : 格式化字节(s.bytes),
    ].filter((x): x is string => x !== undefined)
    行.push(`  [${s.scope}] ${s.file} —— ${条目.length} 条${规模.length > 0 ? `（日志 ${规模.join(' / ')}）` : ''}`)
    for (const f of 条目) {
      const 态 = isCurrentFact(f)
        ? ''
        : `  ⚠️ 已失效（${f.invalidatedReason ?? 'superseded'}${f.supersededBy !== undefined ? `，被 ${f.supersededBy} 取代` : ''}）`
      const rev = f.revivedFrom === undefined ? '' : `  ↺ 曾失效后复活（写于 seq ${f.revivedFrom.writeSeq}）`
      行.push(`    ${f.key}  [${f.memoryType}]  置信 ${f.confidence}  来源 ${f.source}  seq ${f.seq}${态}${rev}`)
      for (const 段 of f.content.split('\n')) 行.push(`      ${段}`)
    }
    if (条目.length === 0) 行.push('    （这个作用域还没有记忆）')
  }
  行.push(
    '说明：上面是**记忆里现在有什么**；模型某一轮**实际看到**的是两段 —— 按提问召回的注入块'
      + '（每轮 ≤5 条、会话累计 ≤20 条）与**常驻索引**（一行一条 key，不受那个配额约束）'
      + '——核对具体哪一轮看那条会话日志里的 `context/injected`（kind=memory / kind=memory-index）。',
  )
  return `${行.join('\n')}\n`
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
  // `show`（`G4-26`）：直接看记忆里有什么 —— 与授权视图无关，故在转交 `daluo auth` 之前分流。
  if (动作 === 'show') {
    const 余 = input.args.slice(1)
    const 解析 = parseAuthorizationTarget(余, input.cwd, {
      allowEnv: false,
      allowReason: false,
      extraBooleanFlags: ['--all', '--history'],
    })
    if (!解析.ok) return { exitCode: EXIT.input, out: `daluo memory show: ${解析.error}\n` }
    const includeHistory = 余.includes('--history')
    const 全要 = 余.includes('--all')
    const 有显式 = 余.some((a) => a === '--global' || a.startsWith('--project'))
    if (全要 && 有显式) {
      return { exitCode: EXIT.input, out: 'daluo memory show: --all 不能与 --global / --project 同时给\n' }
    }
    const 要全局 = 全要 || (解析.target.kind === 'memory' && 解析.target.scope === 'global')
    const 要项目 = 全要 || !要全局
    const project = 解析.target.kind === 'memory' && 解析.target.scope === 'project' ? 解析.target.project : input.cwd
    // 按所选作用域**分别**只读重开：不碰未选中的作用域，也不把损坏吞成空。
    const 读作用域 = async (file: string): Promise<{ ok: true; log: MemoryLog } | { ok: false; out: string }> => {
      try {
        return { ok: true, log: await MemoryLog.restore(file) }
      } catch (error) {
        return { ok: false, out: `daluo memory show: 读不了 ${file}：${error instanceof Error ? error.message : String(error)}\n` }
      }
    }
    const projectFile = projectMemoryFile(project, { create: false })
    const projectRead = !要项目 ? undefined : await 读作用域(projectFile)
    if (projectRead?.ok === false) return { exitCode: EXIT.corrupt, out: projectRead.out }
    const projectLog = projectRead?.ok === true ? projectRead.log : undefined
    const globalFile = globalMemoryFile(undefined, { create: false })
    const globalRead = !要全局 ? undefined : await 读作用域(globalFile)
    if (globalRead?.ok === false) return { exitCode: EXIT.corrupt, out: globalRead.out }
    const globalLog = globalRead?.ok === true ? globalRead.log : undefined
    // 某个作用域**读不出来**（文件不存在/损坏）时后面会打印空 —— 那是如实表达，不假装有/没有
    const factsOf = (log: { state: { facts: Map<string, MemoryFact> } } | undefined): MemoryFact[] =>
      log === undefined ? [] : [...log.state.facts.values()].filter((f) => includeHistory || isCurrentFact(f))
    // 规模（事件数 + 字节数）：能从日志实例拿到事件数、从磁盘拿到体积；文件不存在就都不给（如实留空）
    const 规模 = async (file: string, log: { snapshot(): readonly unknown[] } | undefined): Promise<Pick<MemoryShowScope, 'events' | 'bytes'>> => {
      const st = await stat(file).catch(() => undefined)
      return {
        ...(log === undefined ? {} : { events: log.snapshot().length }),
        ...(st === undefined ? {} : { bytes: st.size }),
      }
    }
    const scopes: MemoryShowScope[] = [
      ...(要项目
        ? [{
          scope: 'project' as const,
          file: projectFile,
          facts: factsOf(projectLog),
          ...(await 规模(projectFile, projectLog)),
        }]
        : []),
      ...(要全局
        ? [{
          scope: 'global' as const,
          file: globalFile,
          facts: factsOf(globalLog),
          ...(await 规模(globalFile, globalLog)),
        }]
        : []),
    ]
    return { exitCode: 0, out: renderMemoryShow(scopes, { includeHistory }) }
  }
  // `ls` 走记忆视角的渲染（老文案不变：只列记忆两类对象）；其余动词直接转交 `daluo auth` 的同一实现。
  if (动作 === 'ls' || input.args.length === 0) {
    const 解析 = parseAuthorizationTarget(input.args.slice(1), input.cwd, { allowEnv: false, allowReason: false })
    if (!解析.ok) return { exitCode: EXIT.input, out: `daluo memory ls: ${解析.error}\n` }
    const ledger = normalizeAuthorizationLedger(loadSettingsSync(settingsFile).values.authorizations)
    return { exitCode: 0, out: renderMemoryGrants(ledger, { cwd: input.cwd, ...(解析.explicit ? { target: 解析.target } : {}) }) }
  }
  if (动作 !== 'revoke' && 动作 !== 'grant') {
    return { exitCode: EXIT.input, out: `daluo memory: 未知动作 ${动作}（ls | revoke | grant）\n` }
  }
  const 解析 = parseAuthorizationTarget(input.args.slice(1), input.cwd, { allowEnv: false })
  if (!解析.ok) return { exitCode: EXIT.input, out: `daluo memory ${动作}: ${解析.error}\n` }
  if (解析.target.kind !== 'memory') {
    return { exitCode: EXIT.input, out: `daluo memory ${动作}: memory 对象只认 --global 或 --project <路径>\n` }
  }
  const 目标 = 解析.target
  // 交给 `daluo auth` 的同一实现（同一次写、同一份总览口径）——**只换渲染**成记忆视角
  const reason = 理由(input.args.slice(1))
  const r = await runAuthCommand({
    args: [动作],
    cwd: input.cwd,
    settingsFile,
    target: 目标,
    ...(reason !== undefined ? { reason } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  })
  if (r.exitCode !== 0) return r
  const ledger = normalizeAuthorizationLedger(loadSettingsSync(settingsFile).values.authorizations)
  // 幂等那一支的说明（「未重复记账」）从同一实现里带过来——不再自己判一次（两处判定必然漂）
  const 尾巴 = r.out.includes('未重复记账') ? '（状态未变，未重复记账）' : ''
  const 一行 = `已${动作 === 'grant' ? '恢复' : '撤销'} ${目标.scope === 'global' ? 'global' : `project:${目标.project}`} 的记忆授权${尾巴}；**下一次运行生效**。\n`
  return { exitCode: 0, out: `${一行}${renderMemoryGrants(ledger, { cwd: input.cwd })}` }
}

/** 从参数里取理由（只用于已通过 selector 解析器校验的 args）。 */
function 理由(args: readonly string[]): string | undefined {
  const i = args.findIndex((a) => a === '--reason' || a.startsWith('--reason='))
  if (i < 0) return undefined
  const 当前 = args[i]!
  return 当前.startsWith('--reason=') ? 当前.slice('--reason='.length) : args[i + 1]
}
