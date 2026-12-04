/**
 * `daluo doctor`（`spec/doctor.md`，`G8-07` + `G8-08` 的「落点」半）：一条命令问出
 * 「这台机器 / 这个仓哪里不对」，并列全部日志落点。
 *
 * 与 `daluo log`（`log.ts`）/ `daluo usage` 同档：**本地只读、不需要 LLM 凭证**——故在 `run.ts` 里
 * 放在目录信任 / 凭证引导**之前**（诊断命令最该被用到的场合，恰恰是还没配好凭证的环境）。
 *
 * **本片的核心纪律（`spec/doctor.md` 决策 4）：`doctor` 不得有副作用。**
 * `project-paths.ts` 那几个 `mkdirSync` 的 getter（`daluoDirOf`/`projectMemoryFile`/`globalMemoryFile`/…）
 * 一律传 `{ create: false }`——否则 ① 一条**检查**命令会在用户仓里建出 `.daluo/`；② **存在性判定
 * 自我实现**（`mkdir` 之后 `existsSync` 恒真，「缺失」永远报不出来）。取舍沿用 `shadowGitDirOf` /
 * `worktreesDirOf` 的既有先例（「读侧调用（list）不该因为『看一眼』就把目录建出来」）。
 *
 * 纯逻辑（参数解析 / 检查表 / 渲染 / 退出码）收在 `runDoctorCommand`：测试喂 argv + 假 `io` + 临时目录
 * （同 `log.test.ts` 范式），不碰真 stdout。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import {
  globalMemoryFile, globalSettingsFile, globalWorkspaceRegistryFile,
  loadProjectDocs, loadSettingsForProject, loadSettingsSync,
  projectDocsDisabled, projectDocsOptions,
  projectMemoryFile, projectWorkflowsFile, sandboxAvailability, sessionsDirOf, userConfigDir,
} from '@daluo/core/internal'
import { 是会话日志名 } from '@daluo/core/internal'
import { 是回环地址 } from '@daluo/core/internal'
import type { SandboxAvailability } from '@daluo/core/internal'
// LSP 能力包（2026-11-05 第 6 刀拆出 core）：doctor 直连「配置解析 + 探测 + PATH 查找」三件，
// 与引擎同包——从这里改 import，行为不变。
import { parseLspServersEnv, lspDetectEnabled, 探测lsp服务, 命令在路径 } from '@daluo/lsp'

import { parseCliArgs } from './args.ts'
import { dangerModeFromEnv, parseProfileEnv } from './cli-shared.ts'
import { EXIT } from './exit-codes.ts'
import { resolveLlmEnv } from './user-config.ts'

/** 三态标记（`ok` / `warn` / `fail`）——测试钉住这层**呈现契约**。 */
export const MARKERS: Record<CheckStatus, string> = { ok: '✓', warn: '⚠', fail: '✗' }

/**
 * 本仓支持的 Node 下限 = `package.json` 的 `engines.node`（`>=22.18.0`）。
 * 依据 `spec/tech-stack.md:9`：type stripping **默认开启**的下限，本仓源码（bin 直跑 .ts）依赖它。
 * **与 `package.json` 的一致性由判据钉住**（`test/doctor.test.ts` 读真源比对）——两处硬编码不得漂。
 */
export const MIN_NODE_VERSION = '22.18.0'

export type CheckStatus = 'ok' | 'warn' | 'fail'

export interface DoctorCheck {
  id: string
  status: CheckStatus
  detail: string
}

/**
 * 一条日志落点。`kind` 对齐 `JSONL_LOGS` 的真相日志种类（`session/storage/log-io.ts:181`）——
 * `settings` 不是 JSONL 日志，是**状态文件**（用户的设置），一并列出。
 * **覆盖守卫**在 `test/doctor.test.ts`：注册表里每多一种 kind，本清单就得补一行。
 */
export interface LogLocation {
  kind: 'session' | 'memory' | 'workspace' | 'workflow' | 'settings'
  label: string
  path: string
  exists: boolean
}

export interface DoctorCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 项目路径解析（产品的 `process.cwd()`；测试注入临时目录）。 */
  cwd: string
  /** 用户配置目录（测试注入临时根；缺省按 XDG 规则推）。 */
  configHome?: string
  /** 环境（凭证解析 + XDG 判定）；缺省 `process.env`。 */
  processEnv?: Record<string, string | undefined>
  /** Node 版本串（缺省 `process.version`）——测试可注入以造 `fail`。 */
  nodeVersion?: string
  /**
   * 沙箱可用性。缺省**真跑探针**（`sandboxAvailability()`，进程级缓存）；测试注入以确定性地
   * 钉住「`none` ⇒ `warn`」那一格（真探针随平台/宿主变化，判据不能靠它）。
   */
  sandbox?: SandboxAvailability
}

export interface DoctorContext {
  cwd: string
  configHome: string
  processEnv: Record<string, string | undefined>
  nodeVersion: string
  sandbox?: SandboxAvailability
}

/** 从 `io` 解析出全部上下文（**纯读**：不碰磁盘，也**不触发沙箱探针**——那个在 `collectChecks` 里惰性跑）。 */
export function resolveDoctorContext(io: DoctorCommandIO): DoctorContext {
  const processEnv = io.processEnv ?? process.env
  return {
    cwd: io.cwd,
    configHome: io.configHome ?? userConfigDir(processEnv),
    processEnv,
    nodeVersion: io.nodeVersion ?? process.version,
    ...(io.sandbox === undefined ? {} : { sandbox: io.sandbox }),
  }
}

/** 单次 `statSync` 判形（**不做** `existsSync` + `stat` 两步——那之间有 race）。 */
function statKind(p: string): 'missing' | 'dir' | 'other' {
  try {
    return statSync(p).isDirectory() ? 'dir' : 'other'
  } catch {
    return 'missing'
  }
}

/** 会话数（只数 `.jsonl`；读不到目录按 0）。 */
function 数会话(dir: string): number {
  try {
    return readdirSync(dir).filter((f) => 是会话日志名(f)).length
  } catch {
    return 0
  }
}

/** 三段版本比较（`v` 前缀可省，只比 major.minor.patch）。返回 -1 / 0 / 1。 */
export function compareSemver(a: string, b: string): number {
  const 段 = (v: string): number[] => v.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pa = 段(a)
  const pb = 段(b)
  for (let i = 0; i < 3; i += 1) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** 用户设置文件检查：不存在 ⇒ `ok`（用缺省）；存在 ⇒ 必须是**可解析的 JSON 对象**，否则 `fail`。 */
function 检查设置(ctx: DoctorContext): DoctorCheck {
  const file = globalSettingsFile(ctx.configHome, { create: false })
  if (!existsSync(file)) return { id: 'settings', status: 'ok', detail: `${file}（不存在 · 用缺省）` }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return {
      id: 'settings',
      status: 'fail',
      detail: `${file}（读不出来 / 不是合法 JSON：${error instanceof Error ? error.message : String(error)}）`,
    }
  }
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? { id: 'settings', status: 'ok', detail: file }
    : { id: 'settings', status: 'fail', detail: `${file}（顶层不是 JSON 对象）` }
}

/**
 * 环境检查（固定枚举、**九项**）。**只有 `fail` 影响退出码**——`warn` 是「告知」不是「故障」：
 * doctor 是**报告**不是**门**，一台还没配凭证 / 没沙箱的机器上它不该红。
 */
export async function collectChecks(ctx: DoctorContext): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = []

  // ① node：低于下限 ⇒ fail（本仓 bin 直跑 .ts，靠 type stripping）。
  const 满足下限 = compareSemver(ctx.nodeVersion, MIN_NODE_VERSION) >= 0
  checks.push({
    id: 'node',
    status: 满足下限 ? 'ok' : 'fail',
    detail: `${ctx.nodeVersion}（需要 ≥ ${MIN_NODE_VERSION}）`,
  })

  // ② config-dir：缺 ⇒ ok（还没配过任何东西是**初态**，不是故障——doctor 只读，它本来就不会去建）；
  // 存在但不是目录 ⇒ fail（同名文件顶掉目录会让**所有**用户级状态写入失败，这是最该抓的一类）。
  const configKind = statKind(ctx.configHome)
  checks.push({
    id: 'config-dir',
    status: configKind === 'other' ? 'fail' : 'ok',
    detail:
      configKind === 'missing'
        ? `${ctx.configHome}（尚未创建）`
        : configKind === 'dir'
          ? ctx.configHome
          : `${ctx.configHome}（存在但不是目录 —— 请移开这个同名文件）`,
  })

  // ③ sessions-dir：缺 ⇒ warn（这个工作区还没有会话——要看日志的人需要知道），
  // 存在但不是目录 ⇒ fail。`sessionsDirOf` 本身不 mkdir（天然只读）。
  const sessionsDir = sessionsDirOf(ctx.cwd)
  const sessionsKind = statKind(sessionsDir)
  checks.push({
    id: 'sessions-dir',
    status: sessionsKind === 'dir' ? 'ok' : sessionsKind === 'missing' ? 'warn' : 'fail',
    detail:
      sessionsKind === 'dir'
        ? `${sessionsDir}（${数会话(sessionsDir)} 个会话）`
        : sessionsKind === 'missing'
          ? `${sessionsDir}（不存在 —— 这个工作区还没有会话）`
          : `${sessionsDir}（存在但不是目录）`,
  })

  // ④ settings（`spec/settings.md`）：坏设置会让 `daluo config` 静默按缺省走 —— 用户没有出口知道它坏了。
  checks.push(检查设置(ctx))

  // ⑤ llm-credentials：缺 ⇒ warn（doctor 不需要它，`run`/`chat` 需要）。
  const llm = await resolveLlmEnv({ cwd: ctx.cwd, processEnv: ctx.processEnv, configHome: ctx.configHome })
  // `V-03`：**本机回环端点可以没有 key**（Ollama / 本地 vLLM）——与 `loadLlmConfig` 同一判定。
  const 有key = (llm.DALUO_LLM_API_KEY ?? '').trim() !== ''
  const 基础齐 = llm.DALUO_LLM_BASE_URL !== undefined && llm.DALUO_LLM_MODEL !== undefined
  const 本机端点 = llm.DALUO_LLM_BASE_URL !== undefined && 是回环地址(llm.DALUO_LLM_BASE_URL)
  const 凭证齐 = 基础齐 && (有key || 本机端点)
  checks.push({
    id: 'llm-credentials',
    status: 凭证齐 ? 'ok' : 'warn',
    detail: 凭证齐
      ? `已配置（模型 ${llm.DALUO_LLM_MODEL}${有key ? '' : '，本机端点无 key'}）`
      : '未配置（daluo run/chat 需要；doctor 本身不需要）',
  })

  // ⑥ sandbox：`none` ⇒ warn（裸跑，无 OS 沙箱 —— 告知，不是故障）。
  const av = ctx.sandbox ?? sandboxAvailability()
  checks.push({
    id: 'sandbox',
    status: av.backend === 'none' ? 'warn' : 'ok',
    detail: av.backend === 'none' ? `none —— ${av.detail}` : `${av.backend}（enforcement=${av.enforcement}）`,
  })

  /**
   * ⑦ policy（2026-11-25）：**生效的权限档 + 是否危险模式**。
   *
   * 为什么值得单列：档位此前只出现在 `--help` 一行与模型可见的 `[context:policy]` 块里——用户自己问不出来
   * 「我现在到底是哪一档」。它直接决定「哪些动作会问你」以及「bash 有没有被沙箱包住」，而这两件事
   * 是用户判断「要不要换档 / 加 `--permission-mode`」的唯一依据。
   *
   * **报的是启动档**（env `DALUO_PROFILE` / `DALUO_DANGER`）：会话级档位是**每份日志**的事实，doctor
   * 没有会话上下文（与「日志落点」同一条纪律：不假装知道它不知道的事）。
   */
  const 危险 = dangerModeFromEnv(ctx.processEnv)
  const 启动档 = 危险 ? 'danger-full' : parseProfileEnv(ctx.processEnv)
  const 档来由 = 危险 ? 'DALUO_DANGER=1 危险模式' : ctx.processEnv.DALUO_PROFILE !== undefined ? 'DALUO_PROFILE' : '缺省'
  checks.push({
    id: 'policy',
    status: 'ok',
    detail: `${启动档}（${档来由}）`
      + (危险
        ? '；不挂 Guardian 审查（policy 硬墙仍在）'
        : 启动档 === 'danger-full'
          ? '；规则放行即自动（跨根读会问、跨根写与危险命令直接拒）'
          : 启动档 === 'workspace'
            ? '；副作用命令在无 OS 沙箱时会问你'
            : '；只读命令自动，其余问你'),
  })

  /**
   * ⑧ lsp（`G2-59`，spec/c3-lsp.md 演进）：**这一项回答的是「我这台机器上 LSP 会怎么走」**——
   * 显式配了什么、自动探测到了什么、每个 server 的命令在不在 PATH 上（找不到就是那条「LSP 工具
   * 永远报错」的真凶）。**不 spawn**：doctor 不该为了看一眼而替用户起别人的语言服务器
   * （运行期的死活由会话内的 `健康()` 三态回答）。一条都没有 ⇒ 不 warn：LSP 是可选能力，
   * 这台机器上没装语言服务器不是故障。
   */
  const 显式 = parseLspServersEnv(ctx.processEnv)
  const 探测 = lspDetectEnabled(ctx.processEnv) ? 探测lsp服务({ cwd: ctx.cwd, env: ctx.processEnv }) : []
  const 全部 = [...(显式 ?? []), ...探测]
  const 缺的 = 全部.filter((c) => 命令在路径(c.command, ctx.processEnv) === undefined)
  checks.push({
    id: 'lsp',
    status: 全部.length === 0 ? 'ok' : 缺的.length > 0 ? 'warn' : 'ok',
    detail:
      全部.length === 0
        ? `没有可用的语言服务器（显式配置 0 条、自动探测 0 条${lspDetectEnabled(ctx.processEnv) ? '' : '；DALUO_LSP_DETECT=0 已关掉探测'}）`
        : `${全部.length} 条（显式 ${显式?.length ?? 0} + 探测 ${探测.length}）：`
          + 全部.map((c) => `${c.command}${命令在路径(c.command, ctx.processEnv) === undefined ? '（**不在 PATH 上**）' : ''}`).join('、'),
  })

  /**
   * ⑨ optional-deps（GitHub issue #10，2026-10-23）：`node-pty` 与 `@trycua/cua-driver` 是
   * **optionalDependencies** —— headless 容器可以用 `npm install --prefix <dir> @daluo/cli --omit=optional` 装
   * （**不要 `-g`**：npm 11 的全局模式忽略 `--omit`，见 GitHub issue #11），
   * 完全不碰编译链（linux 上 `node-pty` 没有预编译，装了必然走 node-gyp；那正是宿主容器卡住的地方）。
   *
   * 这一项回答的是「这台机器上它们在不在」，好把两种情况分开：
   * ①**没装**——`--omit=optional` 装的就是这样，正常；TUI 的 PTY 面板退化成管道档、
   *   computer-use 用不了（`DALUO_COMPUTER_USE` 缺省就 off，所以多半无感）；
   * ②**装了但加载不了**——那才要查（平台二进制缺 / 脚本审批门拦了 postinstall）。
   * 缺 ⇒ **warn 不是 fail**：headless 下缺它们本来就是目标状态，doctor 是报告不是门。
   */
  checks.push(检查可选依赖())

  return checks
}

/**
 * 可选依赖的名字**从包清单来**，不在这里另立一份：清单的真源是 `package.json` 的
 * `optionalDependencies`（`scripts/check-module-hygiene.ts` 的 P5 管的是「这批名字必须在
 * optionalDependencies」；这一项问的是「这台机器上装没装」）。两处各写一份迟早漂移。
 *
 * `undefined` = **读不到清单**（分发形态不对）。这时**不许**说「都在」——空集上的
 * 「零缺失」是真命题不是检查通过（本仓的老毛病，见 spec/doctor.md）。
 */
function 可选依赖名(): string[] | undefined {
  try {
    const 文件 = fileURLToPath(new URL('../package.json', import.meta.url))
    const j = JSON.parse(readFileSync(文件, 'utf8')) as { optionalDependencies?: Record<string, string> }
    return Object.keys(j.optionalDependencies ?? {})
  } catch {
    return undefined
  }
}

/**
 * 可选依赖（原生、装不上也能跑）的可用性：**只看能不能 resolve**，不加载、不 spawn
 * （doctor 无副作用；加载 `@trycua` 会拖起原生运行时）。
 *
 * `名` / `探` 只为**判据可注入**（同 `setupSession` 的 `configHome` 约定）：缺省读真清单、
 * 走真探测。不注入就没法造「缺一个」的样本——而「缺一个」正是这条判据要证明自己认得出的形态。
 */
export function 检查可选依赖(
  /** `名: null` = 强制演「读不到清单」那条路（判据要证明它不会假绿地宣称「都在」）。 */
  input: { 名?: readonly string[] | null; 探?: (名: string) => boolean } = {},
): DoctorCheck {
  const 名们 = input.名 === null ? undefined : input.名 ?? 可选依赖名()
  if (名们 === undefined) {
    return { id: 'optional-deps', status: 'warn', detail: '读不到包清单（package.json 不在预期位置）⇒ 无从判断可选依赖装没装' }
  }
  if (名们.length === 0) return { id: 'optional-deps', status: 'ok', detail: '这个包没有可选依赖' }
  const 探 = input.探 ?? 能解析
  const require = createRequire(import.meta.url)
  /**
   * **两条通道**：`require.resolve` 管 CJS 形态；`import.meta.resolve` 管「只给 ESM 条件」的包。
   * 少一条就会误报「未安装」——`@trycua/cua-driver` 的 `exports` 没有 `require` 条件
   * （`cua-driver.ts` 那边也是用 `await import()` 加载的），第一次跑这条判据时它就是这么假红的。
   */
  const 缺 = 名们.filter((名) => !探(名))
  if (缺.length === 0) return { id: 'optional-deps', status: 'ok', detail: `${名们.join(' / ')} 都在` }
  return {
    id: 'optional-deps',
    status: 'warn',
    detail: `未安装：${缺.join('、')}（headless 用 --omit=optional 装就是这样：PTY 退化成管道档、`
      + 'computer-use 不可用；要这两项就重装不带 --omit=optional。注意 `-g` 会忽略这个开关，'
      + '瘦装请用 `--prefix`（README「容器 / CI」那段））',
  }
}

/**
 * **两条通道**：`require.resolve` 管 CJS 形态；`import.meta.resolve` 管「只给 ESM 条件」的包。
 * 少一条就会误报「未安装」——`@trycua/cua-driver` 的 `exports` 没有 `require` 条件
 * （`cua-driver.ts` 那边也是用 `await import()` 加载的），第一次跑这条判据时它就是这么假红的。
 */
function 能解析(名: string): boolean {
  const require = createRequire(import.meta.url)
  try {
    require.resolve(名)
    return true
  } catch {
    /* 只给 ESM 的包走下面那条 */
  }
  try {
    import.meta.resolve(名)
    return true
  } catch {
    return false
  }
}

/**
 * 日志落点清单 = **真相日志注册表**（`JSONL_LOGS`，`session/storage/log-io.ts:181`）「在哪」的投影：
 * `session` / `memory`（项目 + 全局两份）/ `workspace` / `workflow`（项目级流程注册表）四种真相日志
 * + `settings` 状态文件。
 * `{ create: false }` 是**本片的核心纪律**（见文件头注释）——一个落点都不许被我们自己建出来。
 */
export function collectLogLocations(ctx: DoctorContext): LogLocation[] {
  const 表: Omit<LogLocation, 'exists'>[] = [
    { kind: 'session', label: 'session', path: sessionsDirOf(ctx.cwd) },
    { kind: 'memory', label: 'memory/project', path: projectMemoryFile(ctx.cwd, { create: false }) },
    { kind: 'memory', label: 'memory/global', path: globalMemoryFile(ctx.configHome, { create: false }) },
    { kind: 'workspace', label: 'workspace', path: globalWorkspaceRegistryFile(ctx.configHome, { create: false }) },
    { kind: 'workflow', label: 'workflow-defs', path: projectWorkflowsFile(ctx.cwd, { create: false }) },
    { kind: 'settings', label: 'settings', path: globalSettingsFile(ctx.configHome, { create: false }) },
  ]
  return 表.map((l) => ({ ...l, exists: existsSync(l.path) }))
}

export function doctorUsage(): string {
  return (
    '用法: daluo doctor\n' +
    '      环境健康检查 + 日志落点（**只读**：不建目录、不写文件；**无参数**）。\n' +
    '      检查 node / config-dir / sessions-dir / settings / llm-credentials / sandbox / lsp / optional-deps 八项，并列全部日志落点。\n' +
    '      任一 `fail` ⇒ 退出码 1；`warn`（未配凭证 / 无沙箱后端）不影响退出码。\n'
  )
}

/**
 * 跑 `daluo doctor`（**无参数**）。返回退出码：全 `ok`/`warn` ⇒ `EXIT.ok`(0)；
 * 任一 `fail` ⇒ `EXIT.error`(1)；多余参数 / 未知选项 ⇒ `EXIT.input`(42)。
 *
 * `argv` 是**完整** `process.argv.slice(2)`（含 `'doctor'`）——与本仓 `run` 的解析口径一致。
 * **不新增退出码位**：`test/exit-codes.test.ts` 逐值钉着那张表（对外契约）。
 */
export async function runDoctorCommand(argv: string[], io: DoctorCommandIO): Promise<number> {
  const parsed = parseCliArgs(argv)
  // 位置参数与未知选项都 **fail loud**（42）——静默忽略会让用户以为 `daluo doctor --fix` 干了活（它没有 --fix）。
  const 多余 = [...parsed.positional, ...[...parsed.flags].map((f) => `--${f}`)]
  if (多余.length > 0) {
    io.err(`daluo doctor: 不接受参数（收到 ${多余.map((s) => `"${s}"`).join(' ')}）`)
    io.err(doctorUsage())
    return EXIT.input
  }

  const ctx = resolveDoctorContext(io)
  const checks = await collectChecks(ctx)

  io.out('daluo doctor · 环境检查')
  for (const c of checks) io.out(`  ${MARKERS[c.status]} ${c.id.padEnd(16)} ${c.detail}`)
  io.out('日志落点')
  for (const l of collectLogLocations(ctx)) {
    io.out(`  ${l.label.padEnd(20)} ${l.path}（${l.exists ? '存在' : '缺失'}）`)
  }

  // 项目规范（spec/project-docs.md 决策 13）：**只读**——设置与规范都按 `create: false` 读。
  io.out('项目规范（四级）')
  if (projectDocsDisabled(ctx.processEnv)) {
    io.out('  已关闭（DALUO_PROJECT_DOCS=off）')
  } else {
    const 用户文件 = globalSettingsFile(ctx.configHome, { create: false })
    const 选项 = projectDocsOptions({
      用户设置: loadSettingsSync(用户文件),
      合并设置: loadSettingsForProject(用户文件, ctx.cwd),
    })
    const docs = loadProjectDocs({ cwd: ctx.cwd, home: undefined, env: ctx.processEnv, ...选项 })
    if (docs === undefined) {
      io.out('  未读到任何规范')
    } else {
      const r = docs.report
      io.out(`  注入 ${docs.docs.length} 份 / ${r?.totalChars ?? 0} 字符：Managed ${r?.layers.managed ?? 0}`
        + ` · User ${r?.layers.user ?? 0} · Project ${r?.layers.project ?? 0}`
        + ` · Local ${r?.layers.local ?? 0} · 额外 ${r?.layers.extra ?? 0}`)
      const 列 = (名: string, 项: readonly string[]): void => {
        if (项.length > 0) io.out(`  ${名} ${项.length}：${项.join('、')}`)
      }
      列('排除', r?.excluded ?? [])
      列('预算省略', r?.omitted ?? [])
      列('不可读', r?.unreadable ?? [])
      列('截断', (r?.truncated ?? []).map((t) => `${t.path}（${t.chars} 字符）`))
    }
  }

  return checks.some((c) => c.status === 'fail') ? EXIT.error : EXIT.ok
}
