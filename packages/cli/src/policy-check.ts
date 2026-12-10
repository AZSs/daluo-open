/**
 * `daluo policy check '<command>'`：**权限预检**（`G6-16` 的 `execpolicy check` 对应物）。
 *
 * **为什么要有它**：权限判定分散在「档位 + 禁命令 + 规则 DSL + 逃逸门 + 沙箱」五步里，
 * 用户（或模型自己）想知道「这条命令在我这个档位下会怎样」此前只能**真跑一次看结果**——
 * 而真跑是有副作用的。这个命令是**只读预检**：用**与真实会话同一份装配**（同样的档位解析、
 * 同样的禁命令与规则 DSL、同样的技能根只读白名单、同样挂沙箱）跑一遍判定，
 * 把结论（allow / ask / deny）、理由、以及「会不会挂沙箱」如实打出来。
 *
 * **与真实会话的边界（如实写）**：①它只判 **bash** 命令这一条路（其它工具走各自的路径判定，
 * 预检不覆盖）；②会话级升级（escalation）会改档位，预检按**当前 env/设置**的档位算；
 * ③ask 只说明「会问人」，不代表人一定批准。
 */
import {
  createPolicy,
  globalSettingsFile,
  loadSettingsForProject,
  SETTING_PERMISSION_READ_ONLY_PROGRAMS,
  SETTING_PERMISSION_READ_ROOTS,
  SETTING_PERMISSION_RULES,
  skillRootsFromEnv,
  stringListSetting,
  userConfigDir,
  解析权限规则,
  type PolicyProfile,
} from '@daluo/core/internal'
import { dangerModeFromEnv, parseProfileEnv } from './cli-shared.ts'
import { join } from 'node:path'
import { 读项目env } from './project-env.ts'
import { EXIT } from './exit-codes.ts'

const 档位们: readonly PolicyProfile[] = ['read-only', 'workspace', 'danger-full']

/** 预检结果（纯数据，便于直测渲染）。 */
export interface PolicyCheckResult {
  cwd: string
  profile: PolicyProfile
  outcome: 'allow' | 'ask' | 'deny'
  /** deny 的理由 / ask 的问句（allow 时为 undefined）。 */
  detail?: string
  /** allow 时：是否会给这次执行挂 OS 沙箱、以及沙箱形态。 */
  sandbox?: { workspace: string; readOnly: boolean }
  /**
   * 这一档是不是**危险模式**钉出来的（`DALUO_DANGER`，`spec/permission-response.md` 刀57/刀62）。
   * 要报：危险模式同时**绕过 Guardian 审查**，而预检只管 policy 这一层——不说，用户会把
   * 「放行」读成「过了所有门」。
   */
  danger?: boolean
}

/** 渲染预检结论（人话；三态各自说清「接下来会发生什么」）。 */
export function renderPolicyCheck(r: PolicyCheckResult): string {
  const 头 = `权限预检：档位 ${r.profile} · cwd ${r.cwd}\n`
    + (r.danger === true
      ? '说明：**危险模式**（`DALUO_DANGER`）—— 真会话里档位被钉在这、Guardian 审查也一并绕过；'
        + '本预检只判 policy 这一层，别把「放行」读成「过了所有门」。\n'
      : '')
  if (r.outcome === 'deny') {
    return `${头}结论：**拒绝**（命令不会执行，也不会问人）\n理由：${r.detail ?? '(未给)'}\n`
  }
  if (r.outcome === 'ask') {
    return `${头}结论：**需要用户确认**（ask）：${r.detail ?? '(未给)'}\n`
      + '说明：批准与否由人决定（预检只说明「会问」）。\n'
  }
  const 沙箱 = r.sandbox === undefined
    ? '（不挂沙箱：当前平台没有可用后端，或这条命令不需要）'
    : `（会挂 OS 沙箱：workspace=${r.sandbox.workspace}${r.sandbox.readOnly ? '，只读档' : ''}）`
  return `${头}结论：**放行**${沙箱}\n`
}

/**
 * 跑一次预检。`args` = `daluo policy check` 之后的参数。
 * 只读：不写日志、不起会话、不执行命令。
 */
export async function runPolicyCheckCommand(input: {
  args: readonly string[]
  cwd: string
  env: Record<string, string | undefined>
  /** 用户配置目录（缺省按 `userConfigDir(env)`；判据注入隔离目录）。 */
  configHome?: string
}): Promise<{ exitCode: number; out: string }> {
  const [verb, ...余] = input.args
  if (verb !== 'check') {
    return { exitCode: EXIT.input, out: `daluo policy: 未知动作 ${verb ?? '(缺)'}（目前只有 check）\n用法：daluo policy check '<命令>' [--profile read-only|workspace|danger-full]\n` }
  }
  const 参数 = 解析参数(余)
  if (参数.error !== undefined) {
    return { exitCode: EXIT.input, out: `daluo policy check: ${参数.error}\n用法：daluo policy check '<命令>' [--profile ${档位们.join('|')}]\n` }
  }
  const 命令 = 参数.command
  if (命令 === undefined || 命令.trim() === '') {
    return { exitCode: EXIT.input, out: `daluo policy check: 缺要预检的命令\n用法：daluo policy check 'rm -rf /'\n` }
  }
  const 指定 = 参数.profile
  if (指定 !== undefined && !档位们.includes(指定 as PolicyProfile)) {
    return { exitCode: EXIT.input, out: `daluo policy check: --profile 只认 ${档位们.join(' | ')}（收到 ${指定}）\n` }
  }
  // 与真实会话同源：项目 `<cwd>/.env` 先读、进程/调用方 env 覆盖；禁设键由 读项目env 过滤并出声。
  const 项目env提醒: string[] = []
  const 项目env = 读项目env(join(input.cwd, '.env'), (line) => 项目env提醒.push(line))
  const 运行env: Record<string, string | undefined> = { ...项目env.env, ...input.env }
  const 带提醒 = (out: string): string => 项目env提醒.length === 0 ? out : `${项目env提醒.join('\n')}\n${out}`
  /**
   * 档位解析要**与真实会话同源**（`cli-shared` 的 setupSession）：危险模式下真会话把档位钉成
   * `danger-full`。此前这里只看 `DALUO_PROFILE` ⇒ `DALUO_DANGER=1 DALUO_PROFILE=read-only` 时
   * 预检答「需要用户确认」，而真会话根本不问（实测：`npm test` 一条 ask、一条 allow）。
   */
  const danger = dangerModeFromEnv(运行env)
  const profile = (指定 as PolicyProfile | undefined) ?? (danger ? 'danger-full' : parseProfileEnv(运行env))
  // **与真实会话同一份装配**（`cli-shared` 的 setupSession）：档位 + 技能根/设置可读根 +
  // 用户 permission.rules + 追加只读程序 + 挂沙箱。设置只读不创建，预检本身不写任何文件。
  const 技能根 = skillRootsFromEnv(运行env)
  const 设置文件 = globalSettingsFile(input.configHome ?? userConfigDir(input.env), { create: false })
  const 设置 = loadSettingsForProject(设置文件, input.cwd)
  const 可读根 = new Set(技能根.map((r) => r.dir))
  for (const dir of stringListSetting(设置, SETTING_PERMISSION_READ_ROOTS) ?? []) 可读根.add(dir)
  const 权限规则 = 解析权限规则(设置.values[SETTING_PERMISSION_RULES])
  const 额外只读程序 = stringListSetting(设置, SETTING_PERMISSION_READ_ONLY_PROGRAMS) ?? []
  const policy = createPolicy({
    cwd: input.cwd,
    profile,
    enableBashSandbox: true,
    ...(可读根.size > 0 ? { readOnlyRoots: [...可读根] } : {}),
    ...(权限规则.length > 0 ? { rules: 权限规则 } : {}),
    ...(额外只读程序.length > 0 ? { extraReadOnlyPrograms: 额外只读程序 } : {}),
  })
  const outcome = policy({
    toolName: 'bash',
    input: { command: 命令 },
    meta: { shell: true },
  } as unknown as Parameters<typeof policy>[0])
  if (outcome.kind === 'deny') {
    return { exitCode: 0, out: 带提醒(renderPolicyCheck({ cwd: input.cwd, profile, ...(danger ? { danger } : {}), outcome: 'deny', detail: outcome.reason })) }
  }
  if (outcome.kind === 'ask') {
    const 问 = (outcome as { question?: string; reason?: string })
    return { exitCode: 0, out: 带提醒(renderPolicyCheck({ cwd: input.cwd, profile, ...(danger ? { danger } : {}), outcome: 'ask', detail: 问.question ?? 问.reason })) }
  }
  const 允许 = outcome as { input?: { sandbox?: { workspace: string; readOnly?: boolean } } }
  const 沙箱 = 允许.input?.sandbox
  return {
    exitCode: 0,
    out: 带提醒(renderPolicyCheck({
      cwd: input.cwd, profile, ...(danger ? { danger } : {}), outcome: 'allow',
      ...(沙箱 !== undefined ? { sandbox: { workspace: 沙箱.workspace, readOnly: 沙箱.readOnly === true } } : {}),
    })),
  }
}

interface 解析后的参数 {
  readonly command?: string
  readonly profile?: string
  readonly error?: string
}

/**
 * 解析 `check` 之后的参数。**按位置消费 flag 的值**：`--profile` 后缺值（尾部/下个 flag/等号后空）
 * 必须报输入错误，不能被当成「未指定」再回落到 env（GitHub #141）。命令值恰好等于档位名也不能被误吞。
 */
function 解析参数(args: readonly string[]): 解析后的参数 {
  let command: string | undefined
  let profile: string | undefined
  let 只认位置 = false
  for (let i = 0; i < args.length; i++) {
    const 当前 = args[i]!
    if (!只认位置 && 当前 === '--') {
      只认位置 = true
      continue
    }
    if (!只认位置 && 当前 === '--profile') {
      const 值 = args[i + 1]
      if (值 === undefined || 值 === '' || 值.startsWith('--')) return { error: '--profile 缺值（应给 read-only | workspace | danger-full）' }
      profile = 值
      i++
      continue
    }
    if (!只认位置 && 当前.startsWith('--profile=')) {
      const 值 = 当前.slice('--profile='.length)
      if (值 === '') return { error: '--profile 缺值（应给 read-only | workspace | danger-full）' }
      profile = 值
      continue
    }
    if (!只认位置 && 当前.startsWith('--')) return { error: `未知选项：${当前}（本命令只认 --profile）` }
    if (command === undefined) command = 当前
  }
  return { ...(command === undefined ? {} : { command }), ...(profile === undefined ? {} : { profile }) }
}
