/**
 * 权限策略（spec/policy.md + 演进 tool-registry.md）：cwd 白名单 + bash 禁命令/规则 DSL + Profile 三档自动放行 gate。
 * 挂在 tools/pre-execute 决策点，返回 PreExecuteOutcome（allow/deny/ask/complete）——不再用 __policyDenied/__policyAsk 哨兵。
 * Profile 语义（对齐 sirius sandbox-policy）：danger-full 仅凭规则放行；workspace/read-only 需 OS 沙箱激活或
 * 只读安全命令才自动放行，否则降级 ask。判别读工具元数据（shell/pathScoped/readOnly），非按名 if。
 */
import { resolve, isAbsolute, join, sep, dirname, basename, relative } from 'node:path'
import { homedir } from 'node:os'
import type { ToolPreExecution, PreExecuteOutcome } from '../hooks/decision-points.ts'
import { hasActiveSandbox, sandboxAvailability, type SandboxAvailability } from './tools/sandbox.ts'
import { matchBashRules, tokenizeCommand, type BashRule } from './bash-rules.ts'
import { canonicalizePath, inspectBashEscape, isWithinDir } from './bash-escape.ts'
import { 扫描命令, 可自动放行段, type 命令段 } from './bash-command-scan.ts'
import { 凭据类路径, 疑似凭据文本, 判定凭据路径 } from './credential-paths.ts'
import { POWERSHELL, REPL } from './tools/names.ts'
import { 沙箱规格 } from './sandbox-input.ts'
import { 命中危险参数 } from './unsafe-flags.ts'
import { 命中权限规则, 规则描述, 过宽放行原因, 段授权链式, 粗扫deny, type PermissionRule, type 规则事实 } from './permission-rules.ts'
import { 命中危险命令 } from './danger-patterns.ts'
import { permissionOptionsFor, type RiskLevel } from './permission-options.ts'
import { EDIT, EXIT_PLAN_MODE, MULTIEDIT, WRITE_FILE } from './tools/names.ts'
import { 执行基点 } from '../session/working-directory.ts'

export type PolicyProfile = 'read-only' | 'workspace' | 'danger-full'

export interface PolicyConfig {
  /** 工具作用域：read/write 路径须在 cwd 内，bash 默认在此执行。 */
  cwd: string
  /**
   * bash 禁命令（子串匹配，命中即拒）——**用户自己的墙**，缺省为空。
   *
   * 2026-12-04 起内置子串表（`mkfs` / `dd if=` / `shutdown` / `reboot` / fork 炸弹）删除：
   * 用户定稿「对表 DSH」，而 DSH 的完全放开档不做任何命令内容判定（`spec/policy.md` 上游对照节）。
   * 想留这道墙就自己写进来——那时它是**你的**策略，不是产品替你做的决定。
   */
  forbiddenCommands?: string[]
  /** 放行 bash 时注入 OS 级 sandbox（spec/sandbox.md）：workspace 写白名单 + 禁网。 */
  enableBashSandbox?: boolean
  /**
   * Profile 三档（对齐 sirius Profile）：控制「放行」能否自动。
   * danger-full（缺省）= 规则放行即自动；workspace = 需 OS 沙箱激活否则副作用命令降 ask；read-only = 只读安全命令自动、其余副作用 ask。
   */
  profile?: PolicyProfile
  /**
   * **自动接受文件写**（2026-11-25，`--permission-mode acceptEdits`，对齐 claudecode 的同名档）：
   * 写/改**已在工作区内**的文件不再逐次确认；bash / 外部工具 / 跨根读仍按 profile 走。
   *
   * 为什么单独一个字段而不是新增 profile：它是「workspace 档 + 文件写自动」这一个组合，
   * 加第四档会让 profile 三向对账（policy / 交互 shell / plan）多一维；字段只影响 pathToolAutoApprove 一处。
   */
  autoApproveEdits?: boolean
  /**
   * **不再问**（`--permission-mode bypassPermissions`，2026-11-25）：所有走到 `问()` 的确认
   * **直接放行**（等价用户每次点「允许」），**但 `问()` 之前的硬墙一个不少**——禁命令 / 逃逸门 /
   * 跨根写 / 凭据短名单 / plan 只读的拒都在 `问()` 之前 return，照样生效。
   *
   * 为什么不连 deny 也放开：那等于把「删家目录 / 读 ssh 私钥」也交给模型，而用户要的是
   * 「别打断我」，不是「把墙拆了」。口径写进 `spec/policy.md` 的演进节。
   */
  autoApproveAsks?: boolean
  /**
   * **只拒不问**（`--permission-mode dontAsk`，2026-11-25）：所有走到 `问()` 的确认**直接拒**，
   * 理由里带 `dontAsk` 与「换一个不需要确认的做法」的指引。
   *
   * 为什么要有这一档（而不是「没有确认通道」就够）：无通道时行为**碰巧**一样（fail-safe 拒），
   * 但那是**推断出来的**；这一档是**显式声明**——CI 里配只读工具跑审查时，模型应该立刻知道
   * 「这里不会有人批」，而不是先撞一次超时。与 `autoApproveAsks` 互斥，同给时 deny 优先（保守）。
   */
  autoDenyAsks?: boolean
  /** 可变 profile 读取（escalation，spec：会话级升级）——优先于固定 profile；缺省用 profile ?? danger-full。 */
  getProfile?: () => PolicyProfile
  /** bash 规则 DSL（对齐 sirius bash_rules）：token 前缀 first-match，覆盖同程序子串近似。 */
  bashRules?: readonly BashRule[]
  /**
   * ask 规则（spec/c1-permission-ask.md）：命中 → ask（用户确认），非直接放行。
   * deny 硬规则（禁命令/逃逸）优先于 ask。缺省无 ask = 现状 allow/deny 两态。
   * paths：read/write 的 cwd 内路径（文件/目录前缀命中）；commands：bash 命令含子串。
   */
  ask?: {
    paths?: string[]
    commands?: string[]
  }
  /**
   * **额外只读可及根**（R16；spec/skills-portability.md）：这些目录里的文件**读得到**
   * （含 bash 把其中的脚本当程序跑），**写仍然拒**。
   *
   * 为什么需要它：技能随产品的代码仓走（`<repo>/skills`，git 管理），而**工作目录在别处**
   * ——技能目录自动进这个白名单，模型才能跑技能自带的取证脚本。
   *
   * **只加读，不加写**：`read`/`lsp` 这类只读工具的越界判定放行这些根，
   * `write`/`edit`/`multiedit` **不看它**（写仍限 `cwd`）；沙箱侧也是只读绑定。
   * 与 `skillRoots` 是同一份事实——装配时自动并入，产品不必写两遍（分两处写必然漂）。
   */
  readOnlyRoots?: readonly string[]
  /**
   * **用户权限规则表**（`spec/permission-response.md` 演进「刀66」）。
   *
   * 两态语义、deny 优先、判不准就不命中，都在 `agent/permission-rules.ts` 的头注里。
   * 这里只说**它插在哪**：
   * - `deny` 一侧在**函数最前面**（比任何自动放行都严，含 plan 模式的只读放行）；
   * - `allow` 一侧在 `问()` 这个**唯一收口**上 —— 于是它只能把「本来要问的」变成放行，
   *   **撬不动任何 `return { kind: 'deny' }`**（禁命令 / 逃逸 / 跨根写 / 凭据短名单 / plan 只读
   *   的拒都在 `问()` 之前 return 掉了）。这条不是靠各处记得，是结构性保证。
   *
   * 也可以给**取值的函数**：技能声明的 `allowed-tools` 是**本次 run 内动态增加/撤销**的
   * （`skill/grant.ts` 的 `SkillGrants`），装配期快照会把「技能加载后应该放行」变成不生效。
   * 传函数时每次判定现取，与持久规则由调用方合并。
   */
  rules?: readonly PermissionRule[] | ((sessionId?: string) => readonly PermissionRule[])
  /**
   * **能不能把一次批准写成规则**（刀67b）：为真时，可表达的 ask 会多出一个「总是允许（写进设置）」
   * 选项（`allow-persist`），它的 `rule` 由**这里**算好（只有 policy 知道这次的事实：
   * bash 的命令前缀、跨根读的目录前缀）。
   *
   * **为什么是装配声明而不是默认开**：选项一旦摆上屏就是一句承诺——宿主必须真的能落盘
   * （设置文件在哪、写不写得进去）。CLI / TUI 有设置面 ⇒ 开；server 的 `/settings` 白名单
   * 刻意不含 `permission.rules`（安全决定不给网页表单改，见 `spec/settings.md`）⇒ 不开，
   * 于是那条路上**根本不会出现**这个按钮（不给一个点了没用的档）。
   */
  可持久化规则?: boolean
  /**
   * **用户追加的只读安全程序**（`P1-11`，2026-10-21）：`jq` / `fd` / `tree` 这类。
   *
   * 与 `SAFE_READONLY_PROGRAMS` 的关系是**追加**（内置九个删不掉，理由见 `只读白名单` 的头注）。
   * 装配来自 `settings.json` 的 `permission.readOnlyPrograms`；不设 = 与改动前逐字等价。
   */
  extraReadOnlyPrograms?: readonly string[]
}

/**
 * **内置确认规则**（`spec/refactor-plan.md` 回炉4；issue #49 起参数从「逐位」换成**集合**语义，
 * 于是 `rm -r -f /` / `rm -Rf /` / `-rf --no-preserve-root` 都命中）。
 *
 * **只剩一条，而且只有 `ask`**（2026-12-04 用户定稿「对表 DSH，删掉内置硬墙」）：递归删除
 * （`rm -r dir`）删的是整棵目录、不可恢复，低档里问一句；完全放开档连这句也不问（见 bash 判定里的降级）。
 * 原来的三条 `deny`（`rm -rf` / `chmod -R` / `chown -R`）**已删**：`rm -rf /` 在完全放开档现在与
 * DSH 同款——沙箱不管就直接执行。要禁就自己写 `{program:'rm', action:'deny'}` 进 `bashRules`，
 * 或写进 `forbiddenCommands`。
 */
export const DEFAULT_BASH_ASK_RULES: readonly BashRule[] = [
  { program: 'rm', 参数集合: [['-r', '-R', '--recursive']], action: 'ask', reason: '递归删除（rm -r）——目标是整棵目录，不可恢复' },
]

/** 只读安全命令（read-only/workspace profile 下自动放行，不打扰用户）。 */
export const SAFE_READONLY_PROGRAMS = new Set(['cat', 'ls', 'pwd', 'echo', 'head', 'tail', 'wc', 'grep', 'rg'])

/**
 * 用户追加的只读安全程序（`P1-11`，2026-10-21）。
 *
 * **缺陷对象**：白名单原来是源码里的一个 `Set`，加一条（`jq` / `fd` / `tree` / `bat`）要**改源码重编译**。
 * 而这份名单是**用户环境**的事实（装了哪些只读工具），不是产品的——与 `permission.readRoots`
 * 同性质，应该由配置表达。
 *
 * **只加不减**：内置那九个**删不掉**（`extra` 只并入、不覆盖）。删一条内置会让 `danger-full` 之外
 * 的档位悄悄变严，而写配置的人以为自己只是在「加一条」——收紧必须是显式动作（那是 `permission.rules`
 * 的 `deny`），不是一次「追加」的副作用。
 *
 * **这不是沙箱**：加进来的程序仍然只在「整条命令都干净」时才算只读安全（见档位 gate 那段注释），
 * 所以 `jq` 后面跟重定向照样会 ask。它放宽的是**名单**，不是**判定**。
 */
function 只读白名单(config: PolicyConfig): ReadonlySet<string> {
  const extra = config.extraReadOnlyPrograms
  if (extra === undefined || extra.length === 0) return SAFE_READONLY_PROGRAMS
  return new Set([...SAFE_READONLY_PROGRAMS, ...extra])
}

/** 策略监听器：tools/pre-execute 上返回 PreExecuteOutcome。 */
export type ToolPolicy = (exec: ToolPreExecution) => PreExecuteOutcome

/** 从工具 input 提取全部文件路径（单 path 工具 = path；multiedit = edits[].path）。 */
function extractPaths(input: Record<string, unknown>): string[] {
  const paths: string[] = []
  if (typeof input.path === 'string') paths.push(input.path)
  if (Array.isArray(input.edits)) {
    for (const e of input.edits) {
      if (e && typeof e === 'object' && typeof (e as Record<string, unknown>).path === 'string') {
        paths.push((e as Record<string, unknown>).path as string)
      }
    }
  }
  return paths
}

/** 计划文件目录（相对 cwd）——plan 模式下**唯一**可写位置（spec/plan-mode.md 演进节）。 */
export const PLAN_DIR_SEGMENTS = ['.daluo', 'plans'] as const

/**
 * 计划文件窄例外（spec/plan-mode.md 演进节）：plan 模式下只允许写**计划文件**，
 * 其余一律仍拒（fail-closed）。判据：①工具是写类 ②有路径 ③**所有**路径都在 `<cwd>/.daluo/plans/` 内
 * 且扩展名 `.md`。路径判定复用 `isWithinDir`（会解析符号链接与 `..`），**不写第二套**。
 *
 * 为什么开这个例外：上游的计划文件是**收敛机制**（模型用正在做的「调工具」增量写出交付物），
 * 我们原先禁止一切写 → 交付物只能一次性塞进 exit_plan_mode 参数，实测 18 次真跑零提交。
 */
function isPlanFileWrite(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
  if (toolName !== WRITE_FILE && toolName !== EDIT && toolName !== MULTIEDIT) return false
  const paths = extractPaths(input)
  if (paths.length === 0) return false
  const planDir = join(cwd, ...PLAN_DIR_SEGMENTS)
  return paths.every((p) => p.endsWith('.md') && isWithinDir(planDir, p))
}

/** bash 命令自动放行 gate：danger-full 全放；只读安全命令放；read-only 其余 ask；workspace 需 OS 沙箱激活。 */
function bashAutoApprove(
  profile: PolicyProfile,
  config: PolicyConfig,
  program: string | undefined,
  只读集: ReadonlySet<string>,
): boolean {
  if (profile === 'danger-full') return true
  if (program !== undefined && 只读集.has(program)) return true
  if (profile === 'read-only') return false // 有副作用/非只读 → ask
  // workspace：OS 沙箱**探针通过**才 auto（靠平台猜会假保护：装了 bwrap 但 userns 被禁时命令仍裸跑）
  return config.enableBashSandbox === true && hasActiveSandbox()
}

/**
 * 「已请求沙箱、但当前平台无可用后端」的说明（追加进 ask 文案；无此情况返回空串）。
 *
 * **为什么要写进决策文案而不是只写日志**：沙箱请求了却不可用时命令是**裸跑**的——
 * 用户/模型在看到「批准后将以无约束方式执行」时做的决定，与看到「profile=workspace 非自动放行」
 * 时做的决定不是同一个决定。缺口必须可见，才可能被决定（对齐本仓「不静默降级」）。
 */
export function bareRunCaveat(
  config: PolicyConfig,
  /** 注入点（判据用：直接喂 win32 的 `selectSandboxBackend` 结果，不必真的在 Windows 上跑）。 */
  availability: SandboxAvailability = sandboxAvailability(),
): string {
  if (config.enableBashSandbox !== true) return ''
  if (availability.backend !== 'none') return ''
  // `P1-h`：**「无 OS 隔离」这五个字要原样出现**——用户/模型做「批不批」的决定时，读到的必须是
  // 「这条命令没有操作系统层的隔离」，而不是一句含糊的「profile 不自动放行」。
  return `（当前平台无可用 OS 沙箱——**无 OS 隔离**（仅 policy 层约束）：${availability.detail}；批准后将以**无约束**方式执行）`
}

/** 路径类工具放行 gate：danger-full 全自动；workspace/read-only 下只读工具自动、副作用文件写（write/edit/multiedit）降 ask。 */
function pathToolAutoApprove(profile: PolicyProfile, readOnly: boolean, autoApproveEdits = false): boolean {
  if (profile === 'danger-full') return true
  if (autoApproveEdits && readOnly === false) return true
  return readOnly === true
}

/**
 * bash 放行 input（注入执行基点 + 可选 sandbox）——deny/ask/allow 共用（ask 带上，允许后 bash 仍有 cwd/sandbox）。
 * **两处 cwd 不是一回事**（`G3-43`）：`cwd` = 在哪个目录跑（跟会话工作目录）；`sandbox.workspace` = 沙箱的
 * 写白名单 = **边界根**（不跟）。分开写正是「切目录不扩权限面」在注入这一层的落点。
 */
function bashInput(
  input: Record<string, unknown>,
  config: PolicyConfig,
  cwd: string,
  opts?: { readOnly?: boolean },
): Record<string, unknown> {
  /**
   * **模型传的 cwd 被覆盖时要留痕**（`U-10`，2026-11-27 真机探针）：
   * 执行基点归会话（`G3-43`），模型填的 `cwd` 一律被覆盖 —— 但**一声不响地覆盖**会让它以为命令
   * 跑在了 `/tmp/x`，实际落在会话目录（`bash({command:'> file', cwd:'/tmp/x'})` 会静默写到别处）。
   * 这里把「原本想在哪跑」记进一个内部字段，由 bash 工具**如实说一句**。
   */
  const 模型cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : undefined
  return {
    ...input,
    cwd,
    ...(模型cwd !== undefined && 模型cwd !== cwd ? { cwd被覆盖: 模型cwd } : {}),
    ...(config.enableBashSandbox ? { sandbox: 沙箱规格(config.cwd, config.readOnlyRoots, opts) } : {}),
  }
}

/**
 * 只读工具放行时的注入（grep/glob 消费，spec/sandbox.md 演进「四个直 spawn 缺口」）：cwd +
 * **ro 沙箱**（搜索类工具永远只读形状——受限容器上只读形状仍可用）。开关与 bash 同一个
 * （enableBashSandbox：产品的 OS 沙箱总开关）。围栏是执行层事实：实际有没有围栏由 sandboxLaunch
 * 按形状解析（none ⇒ rg 原样跑，不装假）。
 */
function readOnlySandboxInput(config: PolicyConfig, cwd: string): Record<string, unknown> {
  return {
    cwd,
    ...(config.enableBashSandbox ? { sandbox: 沙箱规格(config.cwd, config.readOnlyRoots, { readOnly: true }) } : {}),
  }
}

/**
 * 裸跑升一档（`spec/permission-response.md` 演进 S-03）：`critical` 到顶。
 * 请求了 OS 沙箱但本平台无后端时，「受沙箱保护的确认」批的是**无约束执行**——与有后端时
 * 不是同一件 ⇒ 档升一级。这是 `critical` **目前唯一**的生产者（禁命令/逃逸**确定**的档是直接 deny）。
 */
function 升一档(档: RiskLevel): RiskLevel {
  if (档 === 'low') return 'medium'
  if (档 === 'medium') return 'high'
  return 'critical'
}

/**
 * 逐段 / 逐层 / 递归地匹配规则（`spec/policy.md` 演进节「S-04」）。
 *
 * **为什么不能只跑一次 `matchBashRules`**：那条路只看得见 `tokens[0]`（包装器名，如 `sudo`）
 * 且遇元字符即不命中 —— `sudo rm -rf /`、`ls && rm -rf /`、`bash -c "rm -rf /"` 因此都绕过了
 * `{program:'rm'}`。这里把每段的**每一层** argv（`env FOO=1 sudo rm -rf /` 剥出三层）与
 * 「参数是命令」的**内层段**（`bash -c` / `xargs` / `find -exec` / `eval`）都过一遍。
 *
 * **deny 优先**（与「默认规则恒生效、deny 优先于自定义 DSL」同一条纪律）：扫完全部段与层，
 * 任一命中 `deny` 即返回它 —— 否则 `bashRules: [{program:'bash', action:'allow'}]` 会盖住
 * `bash -c "rm -rf /"` 的内层 deny。没有 deny 时返回**第一条**命中的 ask/allow 规则（= 旧的
 * first-match 语义，简单命令上逐字等价）。
 */
function 匹配规则段(rules: readonly BashRule[], 段s: readonly 命令段[]): { rule: BashRule; 段: 命令段 } | undefined {
  let 首个: { rule: BashRule; 段: 命令段 } | undefined
  /**
   * 返回本子树里命中的第一条 **deny**（没有则 `undefined`），顺带记下第一条非 deny。
   *
   * `仅deny`：这段（及其下）来自**命令替换**（`$(…)`/反引号，2026-10-31）。**allow 不许借道**——
   * 拿它匹配 allow 等于放宽权限（`echo $(cat /etc/hosts)` 会因内层 `cat` 命中 allow 而整条放行）；
   * deny 必须看进去（`echo $(rm -rf /)` 不许绕过 `{program:'rm', deny}`）；**ask 也看进去**
   * （2026-11-19 补：`rm -r` 现在是 ask 规则，命令替换里的 `echo $(rm -r /)` 真会执行删除，
   * 只 deny 就让它静默放行了——ask 只是多问一句，不放宽任何权限）。
   */
  const 走 = (列表: readonly 命令段[], 仅deny = false): { rule: BashRule; 段: 命令段 } | undefined => {
    for (const s of 列表) {
      const 本段仅deny = 仅deny || s.子shell === true
      for (const tokens of s.层) {
        const rule = matchBashRules(rules, { ok: true, tokens })
        if (rule === undefined) continue
        if (rule.action === 'deny') return { rule, 段: s }
        // 子 shell 里的 allow 规则不生效（会放宽权限）；deny/ask 照常（见函数头注释）。
        if (!(本段仅deny && rule.action === 'allow') && 首个 === undefined) 首个 = { rule, 段: s }
      }
      const 内 = 走(s.内层, 本段仅deny)
      if (内 !== undefined) return 内
    }
    return undefined
  }
  return 走(段s) ?? 首个
}

/**
 * **删除目标是否覆盖工作目录**（`rm` 专属的窄规则；2026-12-08 用户定稿）。
 *
 * 背景：内置 ask 只有递归删除 `rm -r`，`rm -f` 不命中；绝对路径参数也不进「逃逸」判定
 * （那只解析 `cd` 目标与程序路径）。于是 `rm -rf /`、`rm -rf /tmp`（cwd 在 /tmp 下）在
 * 完全放开档会被直接执行 —— 「删掉包含工作目录的目录必须显式批准」这层防护，我们原来没有。
 *
 * 判据**刻意只收窄到这一件事**（不重开 U-37 的「完全放开 = 不问」）：
 * - 目标等于 cwd，或是 cwd 的祖先（`/`、`/tmp`、`..`、`.`）；
 * - 目标在 cwd 之外、但**所在目录包含 cwd**（`rm -f /tmp/foo`，cwd=`/tmp/proj`）——
 *   这正是用户截图里 Codex 拦下的形态；
 * - 工作区内的普通删除（`rm -rf build`）**不算**。变量 / 替换 / 通配**不算**（见下）。
 *
 * 静态判不了的目标（变量 / 命令替换 / 通配）**跳过**，不假装看见——真边界仍是 OS 沙箱；
 * 这条只兜「看得懂的写法」。导出纯函数是为了判据能直接喂（不经过文件系统）。
 */
export function 删除目标含工作目录(
  段s: readonly 命令段[],
  cwd: string,
): { readonly 目标: string; readonly 关系: '工作目录本身' | '工作目录的上级' | '工作目录所在目录' } | undefined {
  const cwd真 = canonicalizePath(cwd) ?? resolve(cwd)
  const 是上级 = (候选: string): boolean => {
    if (候选 === cwd真) return false
    const rel = relative(候选, cwd真)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }
  const 解析目标 = (token: string): string | undefined => {
    const 展开 = token === '~' ? homedir() : token.startsWith('~/') ? join(homedir(), token.slice(2)) : token
    return canonicalizePath(isAbsolute(展开) ? 展开 : resolve(cwd, 展开))
  }
  const 看段 = (段: 命令段): { 目标: string; 关系: '工作目录本身' | '工作目录的上级' | '工作目录所在目录' } | undefined => {
    for (const 层 of 段.层) {
      if (层[0] === undefined || basename(层[0]) !== 'rm') continue
      let 参数止 = false
      for (const token of 层.slice(1)) {
        if (!参数止 && token === '--') { 参数止 = true; continue }
        if (!参数止 && token.startsWith('-')) continue
        // 子 shell 括号可能粘在参数两端（`(rm -rf /)` 的末 token 是 `/)`）——剥掉再解析
        const 净 = token.replace(/^[({]+/u, '').replace(/[)};]+$/u, '')
        if (净 === '') continue
        // 动态 / 通配：静态判不了（残余不静默：判不了的写法不进这条窄规则）
        if (/[$`*?[\]{}]/u.test(净)) continue
        const 目标 = 解析目标(净)
        if (目标 === undefined) continue
        if (目标 === cwd真) return { 目标, 关系: '工作目录本身' }
        if (是上级(目标)) return { 目标, 关系: '工作目录的上级' }
        // 工作区内的普通删除（`rm -rf build`）不管；工作区外、但**所在目录包含 cwd**
        // （`rm -f /tmp/foo`，cwd=/tmp/proj）也管 —— 那正是用户截图里 Codex 拦下的形态。
        if (isWithinDir(cwd真, 目标)) continue
        if (是上级(dirname(目标))) return { 目标, 关系: '工作目录所在目录' }
      }
    }
    for (const 内 of 段.内层) {
      const 命中 = 看段(内)
      if (命中 !== undefined) return 命中
    }
    return undefined
  }
  for (const 段 of 段s) {
    const 命中 = 看段(段)
    if (命中 !== undefined) return 命中
  }
  return undefined
}

export function createPolicy(config: PolicyConfig): ToolPolicy {
  // 缺省**空**：内置子串墙已删（2026-12-04），只有用户显式配的才算禁命令。
  const forbidden = config.forbiddenCommands ?? []
  const askPaths = config.ask?.paths ?? []
  const askCommands = config.ask?.commands ?? []
  /** 持久规则可以是函数（技能授权是 run 内动态的，见 `PolicyConfig.rules` 的注释）。 */
  const 取规则 = (sessionId?: string): readonly PermissionRule[] =>
    typeof config.rules === 'function' ? config.rules(sessionId) : config.rules ?? []
  /**
   * `readOnlyRoots` 装配时**规范化一次**（`//`、`/.`、`/a/../b`、尾斜杠）。
   *
   * 不规范化的话，`/Users/..` 这种写法在字符串比较里既不是 `/` 也不是家目录——判定按原样比，
   * 而真读起来就是 `/`（2026-12-04 第二轮对抗实测：宽根上限被这类变形逐个绕过）。
   * 注意这里只做**规范化**，不做「宽根拒收」：`permission.readRoots` 是用户自己写的设置，
   * 宽度由他决定；「环境变量/仓库 `.env` 给的根不许罩住家目录」那道闸在 `skillRootsFromEnv`。
   */
  const 取可及根 = (): readonly string[] => (config.readOnlyRoots ?? []).map((r) => resolve(r))
  /** 只读安全程序（内置 + 用户追加，`P1-11`）：**装配时算一次**，判定路径上只做 `has`。 */
  const 只读集 = 只读白名单(config)
  const getProfile = config.getProfile ?? (() => config.profile ?? 'danger-full')
  return (exec) => {
    const input = (exec.input ?? {}) as Record<string, unknown>
    /**
     * **执行基点**（`G3-43`，spec/session-working-directory.md）：相对路径按谁解析、bash 在哪跑。
     *
     * 为什么不能从 `config` 读：policy **按根装配一份、被并发的多个会话复用**（服务端 `decisionFor` 按根缓存），
     * 而「现在在哪个目录」是**每会话**的 ⇒ 只能随每次 dispatch 的载荷来（`tool-dispatch` 从会话 fold 的镜像注入，
     * 与 `mode` 同款）。`config.cwd` 始终是**边界根**：可及范围、逃逸判定、沙箱 workspace 都用它，
     * **不随切目录变**；越界候选在 `执行基点()` 里 fail-closed 落回边界根。
     */
    const 基点 = 执行基点(exec.工作目录, config.cwd)

    /**
     * 规则表这次要匹配的事实（**只在这一处构造**：放行侧与拒绝侧看同一份，
     * 分开构造必然漂——「deny 命中的那条」与「allow 命中的那条」是两份不同的解读时，用户没法推理）。
     */
    const 事实: 规则事实 = { toolName: exec.toolName, ...(exec.meta !== undefined ? { meta: exec.meta } : {}), input: exec.input, 基点 }
    /**
     * **用户规则表的拒绝一侧**（刀66）：放在最前面 = 比任何自动放行都严。
     *
     * 为什么允许用户「比缺省更严」：收紧是安全方向，且它是**用户自己**写的边界
     * （`{action:'deny', tool:'web_fetch'}` 这种「这个工具我不许你用」没有别的表达处）。
     * 反向（用 allow 放宽）只在 `问()` 上生效——见那里的三条注释。
     */
    /**
     * **REPL 只在全权档**（`R-01`，spec 决策 3b）：它跑的是任意 JS，**不受** policy 与 OS 沙箱约束——
     * 受限档里放它等于给一条绕过档位的通道。装配面已经不给这个工具（模型看不见），这里是**第二道**：
     * 会话中途切档（`/danger off`）到下一轮工具表重算之间，仍有一次调用能进来。
     */
    if (exec.toolName === REPL && getProfile() !== 'danger-full') {
      // **用 `getProfile()` 而不是 `config.profile`**（第一轮审查 P0）：档位可以在会话内被切
      // （`/danger off`、Web 的权限档芯片），读装配期快照会让「切档之后 REPL 仍能跑任意 JS」。
      return { kind: 'deny', reason: `repl 只在全权档可用（当前 profile=${getProfile()}）：它执行任意脚本，不受 policy/沙箱约束` }
    }

    // **按会话取**（server 的 policy 是装配级缓存，技能授权按 sessionId 分桶；CLI 单会话可忽略参数）
    const 规s = 取规则(exec.sessionId)
    /** deny：先按整条判；**整条判不出来时再看按段**（复合命令曾经因此绕过 deny）。 */
    const 段判定 = 段授权链式(规s, 事实)
    /**
     * deny 三条路，**从严到粗**：① 整条前缀命中；② 按段（切得准时）；③ **粗扫**（判不准时按 `splitSegments`
     * 切出来的每一段用子串/前缀再兜一遍）。第三条存在的理由：判不准曾经让 deny 整条失效，而 deny 是硬墙
     * （`bypassPermissions` 下不命中就直接执行了）。
     */
    const 拒 = 命中权限规则(规s, 事实, 'deny')
      ?? (段判定.kind === 'deny' ? 段判定.rule : undefined)
      ?? 粗扫deny(规s, 事实)
    if (拒 !== undefined) {
      return { kind: 'deny', reason: `命中你的权限规则（${规则描述(拒)}）` }
    }

    /**
     * ask 的**唯一收口**（`spec/permission-response.md` 决策 1）：所有 ask 生成点都经这里，
     * 于是「这次该给哪几个按钮」只有一处决定（呈现方只回 `optionId`，不必解释会话语义）。
     *
     * **为什么不在这一层查会话授予**：policy 是**按根装配一份**的（`decisionFor` 按根缓存），
     * 而会话授予是**每会话**的——在这里查就得引入「当前会话」这种可变全局，两个会话并发时**会串权**。
     * 故授予的读门放在 `executeCall`（那里的 ctx 天然是会话级），见 `tool-dispatch.ts` 的 ask 分支。
     * **判「这次确认能不能被记住」的依据是选项本身**（有 `allow-session` 才可查授予）——
     * 这正是「选项由请求方给出」的另一个用途：效果的归属也由请求方声明。
     */
    const 问 = (
      question: string,
      askInput: unknown,
      opts: { 可会话记忆: boolean; 风险档: RiskLevel; 受沙箱保护?: boolean; 持久规则?: PermissionRule },
    ): PreExecuteOutcome => {
      // `bypassPermissions`（2026-11-25）：不再问——直接按「用户点了允许」放行（硬墙在调用 `问()` 之前）。
      // **与 `dontAsk` 同给时不生效**（下面那段 deny 优先）：两个开关同时出现说明配置写错了，取保守的那个。
      if (config.autoApproveAsks === true && config.autoDenyAsks !== true) return { kind: 'allow', input: askInput }
      /**
       * **用户规则表的放行一侧**（刀66）：命中一条 `allow` 规则 ⇒ 直接放行，一次都不问。
       *
       * 两个结构性的「不放大」：
       * ① 位置在 `问()` 里 —— 所有硬墙（禁命令 / 逃逸 / 跨根写 / 凭据短名单 / plan 只读的拒）
       *    都在调 `问()` **之前** return 掉了，规则够不着它们；
       * ② 只对 `可会话记忆` 的 ask 生效 —— 声明「不可记忆」的两处（plan 只读约束、交互式终端）
       *    于是**机械地**不会被一条规则撬开，不必在这里再列一遍它们的名字。
       *
       * 放行用的是 `askInput`（= 批准后本来要执行的那份，bash 的沙箱/cwd 已在里面），
       * 与「用户点了允许一次」逐字等价。
       */
      /**
       * **链式命令按段授权**（`P-02`）：整条判不出来时，若**每**一段都被某条 allow 覆盖（规则可各不相同）
       * 就整条放行；有段没被覆盖 ⇒ 仍要问。判不准（重定向/替换/变量/通配…）⇒ 保持旧行为（要问）。
       */
      const 链式放行: PermissionRule[] | undefined = 段判定.kind === 'allow' ? 段判定.rules : undefined
      const 放行规则 = opts.可会话记忆
        ? (命中权限规则(规s, 事实, 'allow') ?? 链式放行?.[0])
        : undefined
      /**
       * **过宽的 allow 规则降 ask**（`P1-i`，spec/permission-response.md 演进）。
       * 一条 `{allow, bash}`（无 prefix）或 `prefix:'npm'` 放的是**整个能力面**，而写规则的人
       * 往往想的是「我批过的那条命令」。这种规则**不静默放大**：降回 ask，并把「为什么/怎么改窄」
       * 写进问题里（不给出去理由，用户只会以为规则没生效）。
       */
      const 过宽 = 放行规则 === undefined ? undefined : 过宽放行原因(放行规则, 事实)
      /**
       * **链式放行的「任一过宽即所有段都要人批」**：`prefix:'npm'` 这种规则本身放的是任意脚本执行，
       * 只要能覆盖某一段就不该因为「另一段很规矩」而被顺手批准（与单段路径同一条判据）。
       */
      const 链式过宽 = 链式放行?.map((r) => 过宽放行原因(r, 事实)).find((x) => x !== undefined)
      if (放行规则 !== undefined && 过宽 === undefined && 链式过宽 === undefined) {
        return { kind: 'allow', input: askInput }
      }
      /**
       * 链式里**后一段**的规则过宽时**不在这里再问一次**：上面那个 allow 分支不成立，函数会继续走到本文件
       * 后面**正常的 ask 路径**（那里本来就会问，且文案是统一的一份）。这里只负责「不让它被静默放行」。
       */
      /**
       * `dontAsk`（2026-11-25）：**只拒不问**。
       *
       * **位置在「放行规则命中」之后**：预批规则（`permission.rules` / 设置里的 allow）是用户**事先给过**的
       * 授权，不是「问」。CI 里正是「`dontAsk` + 预批只读工具」这一组合（wave 的可复用审查 workflow 同款），
       * 把 deny 放在 allow 之前会让预批全部失效——那等于这一档只能靠 `danger-full` 才跑得动，与它的用途相反。
       * 与 `autoApproveAsks` 同给时取保守（deny 在放行之后、但只在**没有**预批时生效）。
       */
      if (config.autoDenyAsks === true) {
        /**
         * 出口分两档（**因为预批规则不是万能的**）：`permission.rules` 只在 `可会话记忆` 的 ask 上生效
         *（见上面那段「放行规则」），而计划模式的只读约束、交互式终端这类 ask 标的是 `可会话记忆:false`
         * —— 对它们说「写进 permission.rules 预批」是**给了个不生效的出口**，比不给更坏。
         */
        /**
         * 出口必须**真的可用**（2026-11-25 第五轮独立审查抓到：第一版写「改用 `DALUO_PROFILE=workspace` 就有人批」
         * ——假的。`autoDenyAsks` 是 `问()` 里的独立分支，与 profile 无关，只要这一档还在就照样 deny；
         * 写「改用 acceptEdits」也反了语义——它是「不问自动批」，不是「让人来批」）。
         * 唯一有效的两条：**换一个不需要确认的做法**、**换掉这一档（去有人的入口）**；
         * 外加（只在 ask 可被规则预批时）**写进 permission.rules**。
         */
        const 出口 = opts.可会话记忆
          ? '要人批就**别再给 `--permission-mode dontAsk`**（换到会问的入口），或把这条动作写进 permission.rules 预批'
          : '这类确认不能靠 permission.rules 预批（计划模式/终端交互在任何档下都会问；危险命令例外——'
            + '`完全放开` 档下不问，见下面危险模式表的档位分支）——换一个不需要确认的做法，或换到会有人的入口'
        return {
          kind: 'deny',
          reason: `dontAsk 档：${question} —— 本档一律拒绝需要确认的动作（换一个不需要确认的做法；${出口}）`,
        }
      }
      const 允许改写 = exec.meta?.shell === true
      /**
       * 风险档（`spec/permission-response.md` 演进 S-03）——**请求方声明**，随 ask 上 wire。
       * **裸跑升一档**：请求了 OS 沙箱但本平台无后端，且这条确认批的是**会被沙箱约束的执行**
       * （shell/终端类）⇒ 批准后是无约束执行，与有后端时不是同一件 ⇒ 升一级。
       * 档也进投影：`critical` ⇒ 砍 `allow-session`（机械保证 critical 不产生会话授予）。
       */
      const 档 =
        opts.受沙箱保护 === true && config.enableBashSandbox === true && sandboxAvailability().backend === 'none'
          ? 升一档(opts.风险档)
          : opts.风险档
      return {
        kind: 'ask',
        question:
          放行规则 !== undefined && 过宽 !== undefined
            ? `${question}（你的放行规则 ${规则描述(放行规则)} **过宽**：${过宽}——本笔仍要确认；把它写窄（如 prefix 写「npm test」而不是「npm」/不写 prefix）才能免问）`
            : question,
        input: askInput,
        options: permissionOptionsFor({
          可会话记忆: opts.可会话记忆,
          允许改写,
          风险档: 档,
          /**
           * 「写进设置」那一档（刀67b）：**只在宿主声明能落盘、且这次说得出规则范围时**才给。
           * 规则由各个 ask 点算（它们才知道事实是什么），这里只做开关。
           */
          ...(config.可持久化规则 === true && opts.持久规则 !== undefined ? { 持久规则: opts.持久规则 } : {}),
        }),
        riskLevel: 档,
        ...(允许改写 ? { allowModify: true } : {}),
      }
    }

    /**
     * **强制确认**（2026-12-08）：这次 ask **不经 `问()`** —— 因此
     * ①用户 allow 规则撬不开（`问()` 里的规则分支根本到不了）；
     * ②`autoApproveAsks`（bypass 模式）也跳不过（那条分支也在 `问()` 里）。
     *
     * 唯一例外是 `dontAsk`（无人的 CI）：那里问也没人答，按该档语义直接 deny 并说明。
     * 选项只给「允许一次 / 改后批准 / 拒绝」——没有会话记忆，也没有「写进设置」：
     * 这类动作每次都要人看一眼。
     */
    const 强制确认 = (question: string, askInput: unknown): PreExecuteOutcome => {
      if (config.autoDenyAsks === true) {
        return { kind: 'deny', reason: `dontAsk 档：${question} —— 本档一律拒绝需要确认的动作` }
      }
      return {
        kind: 'ask',
        question,
        input: askInput,
        options: permissionOptionsFor({ 可会话记忆: false, 允许改写: true, 风险档: 'critical' }),
        riskLevel: 'critical',
        allowModify: true,
      }
    }

    // plan 模式只读护栏（spec/plan-mode.md）：活跃时只放行只读工具 + 只读安全 bash 命令，
    // 其余有副作用工具 deny / 非只读 bash ask。**护栏非安全边界**（bash 重定向等残余，真边界是沙箱/OS 权限）。
    if (exec.mode === 'plan') {
      // 触达外部世界的工具：plan 期间一律拒（**即使**它自称只读——「不改状态」不等于「不暴露数据」，
      // 抓一个 URL 就能把数据编码进去带出来；plan 的性质是只读探索，外网访问不在其中）。
      // 理由里给出**下一步**：这条拒是模型能读到的，只说「已拒绝」它会重试同一次调用；
      // 说清「先提交计划」它才知道顺序反了（典型场景：想先让外部 agent 出计划，再进计划模式）。
      if (exec.meta?.external === true) {
        return { kind: 'deny', reason: `plan 模式只读：${exec.toolName} 会直接访问外部世界，已拒绝（先 ${EXIT_PLAN_MODE} 提交计划，再调用）` }
      }
      /**
       * **PowerShell 在 plan 期间直接拒**（`T-03`，第一轮审查 P0）：它声明 `shell: true`，会落进下面那段
       * bash 的 plan 处置——而那段在「有 OS 沙箱后端」时是「放行任意命令 + 把沙箱切只读档」。
       * PowerShell **不接沙箱**（seatbelt/bwrap 只覆盖 macOS/Linux）⇒ 那条放行对它等于**不设限**。
       */
      if (exec.toolName === POWERSHELL) {
        return { kind: 'deny', reason: 'plan 模式只读：PowerShell 没有 OS 沙箱可切只读档，计划期间不可用（先提交计划）' }
      }
      if (exec.meta?.readOnly) {
        // 只读工具 plan 期间照常放行；有后端则顺手注入 ro 围栏（grep/glob 消费——spec/sandbox.md 演进）。
        // 与 bash ③ 同款**不经 enableBashSandbox**：plan 的只读保证不因调用方漏开开关而静默消失。
        return {
          kind: 'allow',
          input: hasActiveSandbox() ? { ...input, cwd: 基点, sandbox: 沙箱规格(config.cwd, 取可及根(), { readOnly: true }) } : input,
        }
      }
      /**
       * 交互式 shell 会话（终端工具）：plan 期间**与 bash 支 ③ 同一条处置**——
       * 有 OS 后端 ⇒ 放行但把沙箱切**只读档**（写被 OS 拒、读照跑）；没有 ⇒ 问用户（带裸跑告警）。
       * 它没有命令字符串可做 ①禁命令/②逃逸/④安全程序 那几步（会话是长事务、输入是流），
       * 故这里**只做那一条与 bash 共用的处置**，不另立一套判据。
       */
      if (exec.meta?.interactiveShell === true) {
        if (hasActiveSandbox()) {
          return { kind: 'allow', input: { ...input, cwd: 基点, sandbox: 沙箱规格(config.cwd, 取可及根(), { readOnly: true }), shellTier: 'read-only' } }
        }
        return 问(`plan 模式只读：终端会话不能按命令判只读，需确认${bareRunCaveat(config)}`, bashInput(input, config, 基点), { 可会话记忆: false, 风险档: 'high', 受沙箱保护: true })
      }
      if (exec.meta?.shell) {
        const command = typeof input.command === 'string' ? input.command : ''
        // ① 禁命令兜底（与普通路径同源）：fork 炸弹这类**非写**型危险在只读档里也拦得住
        for (const bad of forbidden) {
          if (command.includes(bad)) return { kind: 'deny', reason: `bash 命令被策略禁止：${bad}` }
        }
        // ② 逃逸门**接回 plan 分支**（此前 plan 分支绕过它）。它自身按段判（splitSegments），
        //    故 `ls A; cd /etc && x` 里的 `cd /etc` 照样被拦。
        const escape = inspectBashEscape(command, config.cwd, 取可及根())
        if (escape.kind === 'escape') {
          return { kind: 'deny', reason: `plan 模式只读：bash ${escape.detail}（cwd=${config.cwd}）` }
        }
        if (escape.kind === 'ambiguous') {
          return 问(`plan 模式只读：bash 命令「${command}」的目录目标无法静态判定，需确认（${escape.detail}）`, bashInput(input, config, 基点), { 可会话记忆: false, 风险档: 'high', 受沙箱保护: true })
        }
        /**
         * 凭据短名单（issue #30）：**先于下面那条「有沙箱就连任意命令都放行」**——OS 沙箱管**写**，
         * 读它不管；`cat <HOME>/.ssh/id_rsa` 在沙箱里照样把私钥交出去。所以这一道必须在沙箱放行之前。
         */
        const 段s = 扫描命令(command)
        const 凭据 = 判定凭据路径(段s, [config.cwd, ...取可及根()], 基点)
        if (凭据?.kind === 'deny') {
          return { kind: 'deny', reason: `plan 模式只读：bash 命令读凭据类文件 ${凭据.绝对}（跨出可及根，且命中敏感短名单——需要凭证请走环境变量）` }
        }
        if (凭据?.kind === 'ask') {
          return 问(`plan 模式只读：bash 命令的凭据目标含静态不可判的变量（${凭据.token}），需确认`, bashInput(input, config, 基点), { 可会话记忆: false, 风险档: 'high', 受沙箱保护: true })
        }
        // ③ 有 OS 沙箱后端 → **放行任意命令**，但把沙箱切**只读档**（写被 OS 拒、读照跑）。
        //    见 spec/sandbox.md 演进节 + spec/plan-mode.md 演进节：把「plan 期间不许写」交给 OS 强制，
        //    而不是命令字符串判定（原白名单实测误伤 4–6 次/run；六家也无一用命令级只读白名单）。
        if (hasActiveSandbox()) {
          // **不**经 bashInput 的 enableBashSandbox 条件：plan 的只读保证不能因调用方漏开该开关而静默消失
          //（库调用方缺省不开；只有两个产品入口显式开了）。plan 放行 ⇒ sandbox.readOnly 必在。
          return {
            kind: 'allow',
            input: { ...input, cwd: 基点, sandbox: 沙箱规格(config.cwd, 取可及根(), { readOnly: true }) },
          }
        }
        // ④ 无后端平台（win32，空链）→ 回退现状严格判据（记档为缺口：无 OS 强制可用）
        if (段s[0]?.program !== undefined && 只读集.has(段s[0].program)) {
          return { kind: 'allow', input: bashInput(input, config, 基点) }
        }
        return 问(`plan 模式只读：bash 命令「${command}」非只读安全命令，需确认`, bashInput(input, config, 基点), { 可会话记忆: false, 风险档: 'medium', 受沙箱保护: true })
      }
      // 唯一例外：计划文件（spec/plan-mode.md 演进节）——只写 plans/ 下的 .md，其余仍拒
      if (isPlanFileWrite(exec.toolName, input, config.cwd)) return { kind: 'allow', input }
      return { kind: 'deny', reason: `plan 模式只读：${exec.toolName} 有副作用，已拒绝（先 ${EXIT_PLAN_MODE} 提交计划）` }
    }

    /**
     * **PowerShell**（`T-03`）：语法与 bash 不同（`;`、对象管道、`$env:`、`&` 调用符），本仓的
     * 链式/前缀判定器**一个都不能复用** ⇒ 这里**不做按段授权**，只按档位：
     * - `read-only` / plan：**拒**（它是任意代码执行面）；
     * - `workspace`：**每次都问**（不自动放行，也不吃 `prefix` 规则——判不准就不预先批准）；
     * - `danger-full`：放行（全权档本来就不设限）。
     */
    if (exec.toolName === POWERSHELL) {
      const 命令 = typeof (exec.input as { command?: unknown }).command === 'string' ? String((exec.input as { command: string }).command) : ''
      /**
       * **用户配置的禁命令对 PowerShell 同样成立**（第二轮审查 P0）：`danger-full` 档此前直接放行，于是
       * 「禁命令子串」与「凭据短名单」这两条**与语法无关**的墙被整体绕过——而它们恰恰不依赖 bash 分词。
       * （危险命令模式表依赖分词，PS 上无法可靠套用，故不在这里复制；那一条如实记为缺口。）
       *
       * 缺省 `forbiddenCommands` 为空（内置子串表已删，2026-12-04），所以这条循环现在只对**用户自己配的**
       * 禁命令生效——那是用户明确要求的墙，PS 上同样不许绕过。
       */
      for (const bad of forbidden) {
        if (命令.includes(bad)) return { kind: 'deny', reason: `命令被策略禁止（${bad}）：你配置的禁命令对 PowerShell 同样生效` }
      }
      if (疑似凭据文本(命令)) {
        return { kind: 'deny', reason: '拒绝读取凭据类路径：PowerShell 命令命中敏感短名单（需要凭证请走环境变量）' }
      }
      const profile = getProfile()
      // plan 模式体现在档位里（`planMode` 由装配方折成只读），所以这里只看档
      if (profile === 'read-only') {
        return { kind: 'deny', reason: `PowerShell 命令不可用（profile=${profile}）：它是任意代码执行面` }
      }
      if (profile === 'danger-full') return { kind: 'allow', input: input }
      return 问(`PowerShell 命令需用户确认（profile=${profile}；PowerShell 无法按段判定，只能整条批准）：${String((exec.input as { command?: unknown }).command ?? '')}`,
        input, { 可会话记忆: true, 风险档: 'medium', 受沙箱保护: false })
    }

    // bash：禁命令子串 → 表内 hard deny → 逃逸 → 凭据 → DSL deny → 危险模式（ask/deny）→ DSL 其余 → ask 规则 → 放行（含 profile gate）
    if (exec.meta?.shell) {
      const command = typeof input.command === 'string' ? input.command : ''
      for (const bad of forbidden) {
        if (command.includes(bad)) {
          return { kind: 'deny', reason: `bash 命令被策略禁止：${bad}` }
        }
      }
      // 路径逃逸：解析 cd/pushd 目标与绝对路径程序，**resolve 后**比对 cwd（旧实现是
      // `includes('cd /')` 子串——既拒了 cwd 内的合法绝对路径，又漏了 `cd ..`/`cd ~`/绝对路径参数；
      // 见 spec/policy.md 与 bash-escape.ts 文件头）。判不了（变量/命令替换/`cd -`）→ ask，不静默放行。
      const escape = inspectBashEscape(command, config.cwd, 取可及根())
      if (escape.kind === 'escape') {
        return { kind: 'deny', reason: `bash 命令试图逃逸工作目录（${escape.detail}；cwd=${config.cwd}）` }
      }
      if (escape.kind === 'ambiguous') {
        return 问(`bash 命令「${command}」的目录目标无法静态判定，需确认（${escape.detail}）${bareRunCaveat(config)}`, bashInput(input, config, 基点), { 可会话记忆: true, 风险档: 'high', 受沙箱保护: true })
      }
      /**
       * 凭据短名单（issue #30）：放在规则 DSL 与档位 gate **之前** = `bash cat <HOME>/.ssh/id_rsa`
       * 无论命中哪条 allow 规则、也无论档位多宽，都不放行。
       *
       * 为什么是 **deny 而不是 ask**：跨根读凭据是绝不该发生的事（agent 要凭证走 env），
       * 而确认条在这种场景里只会被答「是」——问一句等于把它变成一次点击就能过。
       * 这与路径工具③（凭据类短名单跨根读也 deny）是同一条口径，两扇门现在一致。
       */
      const 段s = 扫描命令(command)
      const 凭据 = 判定凭据路径(段s, [config.cwd, ...取可及根()], 基点)
      if (凭据?.kind === 'deny') {
        return { kind: 'deny', reason: `bash 命令读凭据类文件 ${凭据.绝对}（跨出工作区且命中敏感短名单——需要凭证请走环境变量）` }
      }
      // 静态判不了（`$SECRET_DIR/.ssh/id_rsa`）：形状像凭据 ⇒ fail-closed 问一句，不静默放行（issue #50）。
      if (凭据?.kind === 'ask') {
        return 问(`bash 命令的凭据目标含静态不可判的变量（${凭据.token}），需确认`, bashInput(input, config, 基点), { 可会话记忆: true, 风险档: 'high', 受沙箱保护: true })
      }
      // 规则 DSL（token 前缀 first-match；**逐段 / 逐层 / 递归**——S-04：包装、复合、内层三种写法
      // 此前都因「program 取 tokens[0]」或「分词歧义即不命中」而绕过，见 spec/policy.md 演进节）。
      // **用户规则在前、内置确认规则在后**：DSL 是「先命中先处置」，内置那条 `rm -r` 的 ask
      // 若排在前面，用户写的 `{program:'rm', action:'deny'}` 会被它遮住（`policy.test.ts` 当场抓到：
      // 期望 deny 实得 allow）。用户的规则是他的决定，优先级必须高于产品自带的默认确认。
      const rules = [...(config.bashRules ?? []), ...DEFAULT_BASH_ASK_RULES]
      const 命中 = 匹配规则段(rules, 段s)
      if (命中 !== undefined && 命中.rule.action === 'deny') {
        const 理由 = 命中.rule.reason
        return { kind: 'deny', reason: `bash 规则禁止 ${命中.rule.program}${理由 !== undefined ? `：${理由}` : ''}` }
      }
      /**
       * **危险命令模式表**（若存对比吸收 `P0-8`，spec/policy.md 演进）：恒开、带理由。
       *
       * 位置为什么在「用户 deny 规则之后、其余处置之前」：① 用户 deny 是墙，必须先行；
       * ② 危险模式的 ask **不能被一条 allow 规则撬开**（提示 `sudo` 危险的是模式表，
       *   不是某条 `{program:'sudo', action:'allow'}`——否则用户一条误写的 allow 就把安全网撤了）。
       * 本表**只产生 ask**（2026-12-04 起没有 deny 项）：给「允许一次 / 改后批准 / 拒绝」，
       * 不给「本会话总是允许」与「写进设置」（危险动作每次都要人看一眼，对齐若存「dangerous 只能仅本次」）。
       */
      /**
       * **删除覆盖工作目录 ⇒ 强制确认**（2026-12-08 用户定稿；窄规则，不重开 U-37）。
       *
       * 位置：**在用户 deny 规则之后**（deny 永远优先，不能被这条 ask 遮住）、在危险模式与
       * 内置 ask 之前；用 `强制确认`（不平走 `问()`）—— 于是「完全放开档不问」「我写了一条
       * allow 规则」「--bypass」都绕不过这一条。
       */
      const 删工作目录 = 删除目标含工作目录(段s, config.cwd)
      if (删工作目录 !== undefined) {
        return 强制确认(
          `bash 命令将删除${删工作目录.关系}（${删工作目录.目标}）：${command}${bareRunCaveat(config)}`
            + ' —— 这条确认不能被 allow 规则或完全放开档跳过。',
          bashInput(input, config, 基点),
        )
      }

      const 危险 = 命中危险命令(段s, command)
      if (危险 !== undefined) {
        /**
         * **完全放开档（danger-full）= 危险模式**（2026-12-04 用户定稿）。
         *
         * 现场：权限档明明写着「完全放开」，一条只在 heredoc 里出现 `curl … | sh` 的命令仍被追问，
         * 用户问「我都完全放开了，为啥还有弹窗」。这一档本就不放沙箱、不跑 Guardian（`spec/permission-response.md`
         * 2026-11-04 定稿「完全权限就是全部放行」），再留一道**关不掉**的确认 ⇒ 档位语义失真。
         * 所以 `ask` 降级为放行。低档（workspace / read-only）照旧问——那里确认是真边界的一部分。
         *
         * **不在这里直接 allow**：那样会把这之后「用户显式写的 `{program:'sudo', action:'ask'}` 规则」
         * 一并吞掉（`bash-command-scan.test.ts` 当场抓到）。降级 = 落回正常处置，规则该问的仍问。
         */
        if (getProfile() !== 'danger-full') return 问(
          `bash 命令需用户确认（危险命令：${危险.模式.reason}；id=${危险.模式.id}）：${command}${bareRunCaveat(config)}`,
          bashInput(input, config, 基点),
          { 可会话记忆: false, 风险档: 'critical', 受沙箱保护: true },
        )
      }
      if (命中 !== undefined) {
        // 参数级排除（`G2-21`）：规则说「这个程序 allow」也不够 —— 还要**这一串 argv** 只读。
        // 命中危险参数就交回 undefined（= 无可谈的「只读安全命令」），于是落到档位判定（低档 ask）。
        const 参数干净 = 命中.段.层.every((argv) => 命中危险参数(命中.段.program, argv) === undefined)
        /**
         * **内置 ask 也跟档位走**（2026-12-04 用户定稿，与危险模式表同一条口径）：
         * `rm -r dir` 那条内置规则在完全放开档不再弹——否则「完全放开 = 不问」当场破功。
         * **用户自己写的 ask 规则不受影响**：那是用户点名要的确认，降级等于替他撤掉。
         * 认「内置」用**对象同一性**（装配时 `DEFAULT_BASH_ASK_RULES` 的元素直接进表，没有克隆）：
         * 不往 `BashRule` 上加标记字段，DSL 契约不动。
         */
        const 内置ask降级 = 命中.rule.action === 'ask'
          && DEFAULT_BASH_ASK_RULES.includes(命中.rule)
          && getProfile() === 'danger-full'
        // 降级 = 落回正常处置（继续往下走 askCommands / 档位 gate），与危险模式表的降级同款。
        if (!内置ask降级) {
          if (命中.rule.action === 'ask' || !bashAutoApprove(getProfile(), config, 参数干净 ? 命中.段.program : undefined, 只读集)) {
            // ask 带上注入后的 input（允许后 bash 仍有 cwd/sandbox）
            // 理由进确认条（`reason` 就是为「让人看懂为什么」写的；以前只出现在 deny 文案里）
            const 规则理由 = 命中.rule.reason !== undefined ? `：${命中.rule.reason}` : ''
            return 问(`bash 需用户确认（规则 ${命中.rule.program} action=${命中.rule.action}${规则理由}）：${command}${bareRunCaveat(config)}`, bashInput(input, config, 基点), { 可会话记忆: true, 风险档: 'medium', 受沙箱保护: true })
          }
          return { kind: 'allow', input: bashInput(input, config, 基点) }
        }
      }
      // ask 规则（子串）
      for (const c of askCommands) {
        if (command.includes(c)) {
          return 问(`bash 命令需用户确认（命中规则 "${c}"）：${command}${bareRunCaveat(config)}`, bashInput(input, config, 基点), { 可会话记忆: true, 风险档: 'medium', 受沙箱保护: true })
        }
      }
      // 档位 gate（S-04）：**整条命令都干净**（每段无动态词、无提权包装、无内层命令，且真程序在
      // 只读安全白名单里）才算「只读安全命令」。反向做（任一段安全就放）会出事——`cat x > /etc/f`
      // 的段是 `cat`，它在白名单里，而这条命令**在写**。判不了就把 program 交回 undefined，
      // 由档位判定处置（低档 ask、危险档照放），与改动前「歧义 → 不自动放行」同义。
      const 只读安全 = 段s.length > 0 && 段s.every((s) => 可自动放行段(s, 只读集))
      if (!bashAutoApprove(getProfile(), config, 只读安全 ? 段s[0]!.program : undefined, 只读集)) {
        return 问(`bash 命令需用户确认（profile=${getProfile()} 非自动放行）：${command}${bareRunCaveat(config)}`, bashInput(input, config, 基点), {
          可会话记忆: true,
          风险档: 'medium',
          受沙箱保护: true,
          /**
           * **「总是允许（写进设置）」那条规则**（刀67b）：`bash` 命令**整条**的 token 前缀——
           * 于是它批准的就是「这条命令（及其后续参数）以后不再问」。
           *
           * 为什么用整条命令而不是首词（program）：`npm test` 与 `npm install` 的首词都是 `npm`，
           * 按首词写等于**顺手放开了整个包管理器**（能装包、能跑任意脚本）。用户点的那个按钮说的是
           * 「这条」，规则的范围就得是这条。
           * 判不准的写法（多段 / 重定向 / 命令替换 / 未闭合引号）**不会走到这里**：它们在更前面就被
           * 逃逸判定或档位判定分走了，而 `shell前缀命中` 自己也会对 `tokenizeCommand` 判 `ok:false` 的
           * 命令**不命中**——两个方向都兜着，不会因为持久化把「判不准」变成「放行」。
           */
          持久规则: { action: 'allow', tool: 'bash', prefix: command },
        })
      }
      return { kind: 'allow', input: bashInput(input, config, 基点) }
    }

    /**
     * **交互式 shell 会话**（终端工具，spec/policy.md 演进节）：与 bash **同一扇门**。
     *
     * 为什么不能直接走上面那条 `shell` 支：那条要判 `input.command`（禁命令子串/逃逸/DSL），而
     * 交互会话**没有命令字符串可判**（长事务 + 输入是流）。所以这里只做 bash 也做的那两件：
     * ①档位（`bashAutoApprove` 传 program=undefined —— 没有程序名可谈「只读安全命令」）
     * ②沙箱规格（与 `bashInput` 同款：workspace + 可选只读档）。
     * **判据有一条逐组合对账**：同 (profile, plan, 后端可用性) 下三者必须与 bash 一致——
     * 抄一份逻辑就必然漂移，所以这里调的是**同一个函数**。
     * 另外注入 `shellTier`：会话开着时**不许被降档**（dsh：a terminal opened with wider access
     * cannot survive a downgrade）——工具拿它跟开档时那份比，窄了就拒发。
     */
    if (exec.meta?.interactiveShell === true) {
      const profile = getProfile()
      // 档位判定复用 bash 的**同一个函数**（program=undefined：没有程序名可谈「只读安全命令」）。
      // 抄一份逻辑必然漂移，所以这里不复制那份条件。
      if (!bashAutoApprove(profile, config, undefined, 只读集)) {
        return 问(
          `终端会话需用户确认（profile=${profile} 非自动放行）：shell 能写文件，而交互式会话没法逐条命令判${bareRunCaveat(config)}`,
          bashInput(input, config, 基点),
          // **不记会话**：交互式终端「每次调用都是不同代码」——参考原文的理由是「持久规则不是
          // 『记住这次决定』，而是把这道确认永久关掉」（`permission-options.ts:56-59`）。
          { 可会话记忆: false, 风险档: 'high', 受沙箱保护: true },
        )
      }
      // 沙箱规格与 `bashInput` 同款（同一处构造）：workspace 档自动放行时它必在（上面的判定保证）。
      return {
        kind: 'allow',
        input: { ...input, cwd: 基点, ...(config.enableBashSandbox ? { sandbox: 沙箱规格(config.cwd, 取可及根()) } : {}), shellTier: profile },
      }
    }

    // 触达外部世界的工具（`external`，spec/policy.md 演进）：受限档要问用户。
    // **放在 readOnly 自动放行之前**——它自称只读也不代表不暴露数据（见 plan 分支同款理由）。
    // 非路径、非 shell 的工具此前**没有任何档位约束**（走到函数末尾"非路径工具放行"），
    // 于是 read-only 档下 web_fetch 与插件写的网络工具可以自由出网；这条补的就是那一档。
    if (exec.meta?.external === true && getProfile() !== 'danger-full') {
      return 问(`${exec.toolName} 会直接访问外部世界，需用户确认（profile=${getProfile()}）`, exec.input, { 可会话记忆: true, 风险档: 'medium' })
    }

    // 路径类工具（read/write/edit/lsp/multiedit）：路径逃逸 cwd → 拒绝；ask paths 命中 → 问用户；read-only profile gate
    if (exec.meta?.pathScoped) {
      const paths = extractPaths(input)
      /**
       * **可及根**（R16）：只读工具多认 `readOnlyRoots`（技能目录），**写工具只看 `cwd`**。
       * 这条分界就是"只加读、不加写"的落点——同一个路径，`read` 放行、`write` 仍拒。
       */
      const 只读工具 = exec.meta?.readOnly === true
      const 可及根们 = 只读工具 ? [config.cwd, ...取可及根()] : [config.cwd]
      // 逃逸检查（多 path 任一逃逸 → 拒）。**相对路径按执行基点解析**（不是边界根）：
      // 检查的那条路径必须**就是**随后要写/读的那条（`resolve(基点, p)`），否则检查的是一个
      // 别的路径（`<边界>/p`）——而真身判定（`isWithinDir` 的 canonicalize）就白做了。
      for (const path of paths) {
        const 绝对 = path === undefined || path === '' || isAbsolute(path) ? path : resolve(基点, path)
        if (绝对 !== undefined && 绝对 !== '' && !可及根们.some((根) => isWithinDir(根, 绝对))) {
          const 说明 = 只读工具 && 可及根们.length > 1 ? '（只读白名单里也没有它）' : ''
          /**
           * **跨根的「读」改成问一句，不再不问就拒**（刀60，spec/policy.md 演进节）。
           *
           * 真实现场（用户贴的 TUI 帧）：`read` 读一个**上游/兄弟项目**的绝对路径，回一句
           * 「仍被拒（路径在允许工作目录之外）」——用户的原话是「这是为什么」。查下来的答案是：
           * 这里对**读**与**写**用了同一条硬墙。写跨出去确实是硬墙（手滑会毁家目录），但读跨出去
           * 只是「要不要让它看这份文件」，那正是**该问人**的事——尤其在 TUI 已经有确认条的今天
           * （刀58）：问一句的成本是一次按键，而硬拒的成本是模型绕路 + 用户看不懂为什么。
           *
           * 三层分档（读与写从此不再同一档）：
           * ① **写**（含 edit/multiedit）：跨根 ⇒ deny，逐字不变（`!只读工具` 那条）。
           * ② **凭据类短名单**：跨根读也 deny——`~/.ssh/id_rsa` / `~/.aws` / `.env` 这类读到了
           *    就等于泄露，而 agent 需要凭证应该走 env，不该走文件（这条不问，问也只会答是）。
           * ③ 其余跨根读 ⇒ `ask`（可会话记忆、风险档 medium）。无确认通道的入口
           *    （headless/CI）由 `resolvePermissionAsk` fail-safe 拒，**不是放行**。
           */
          if (!只读工具) return { kind: 'deny', reason: `路径在允许的工作目录之外：${绝对}${说明}` }
          if (凭据类路径.test(绝对)) {
            return { kind: 'deny', reason: `拒绝读取凭据类文件：${绝对}（跨出工作目录，且命中敏感短名单——需要凭证请走环境变量）` }
          }
          return 问(
            `${exec.toolName} 要读工作目录之外的文件：${绝对}${说明}`,
            input,
            {
              可会话记忆: true,
              风险档: 'medium',
              /**
               * **「总是允许（写进设置）」那条规则**（刀67b）：**这个文件所在目录**的路径前缀。
               *
               * 为什么不是这个文件的绝对路径：模型读兄弟仓时从来不止一份文件（读 README 之后读
               * 两个源文件），按文件写等于「每份文件批一次」，按钮名字里的「总是」就是假的。
               * 为什么不是更上层：范围越大越危险，而用户点的时候只看到这一条路径——
               * 回执/说明里写的就是规则本身（`permissionOptionsFor` 的 description），
               * 于是「批了什么」与「写了什么」是同一句话。
               * 目录取 `dirname`（该目录及其子目录）：与规则表的 `isWithinDir` 语义一致。
               */
              持久规则: { action: 'allow', tool: exec.toolName, prefix: dirname(绝对) },
            },
          )
        }
      }
      // ask paths 命中（任一命中 → ask）
      for (const path of paths) {
        const abs = isAbsolute(path) ? path : resolve(基点, path)
        for (const ap of askPaths) {
          if (abs === resolve(config.cwd, ap) || abs.startsWith(resolve(config.cwd, ap) + sep)) {
            return 问(`${exec.toolName} ${ap} 需用户确认（路径 ${abs}）`, input, { 可会话记忆: true, 风险档: 'medium' })
          }
        }
      }
      /**
       * 相对路径重写为基点内的绝对（仅单 path 工具；multiedit 多文件要求绝对路径，不重写）。
       *
       * **只重写、不早退**（issue #29）：此前这里是 `return { kind: 'allow', input: 重写后 }`，
       * 发生在下面那道「副作用文件写降 ask」的闸**之前** —— 于是 `read-only` / `workspace` 档下
       * `write {path:"inside.txt"}`（相对）直接落盘，同一操作换成绝对路径才会 ask。
       * 同一策略两条路径两种结果，实际效果是**档位失效**（无 TTY/CI 时本应 fail-safe 拒的写被静默放行）。
       * 现在重写结果只落到 `走线`，闸对两种写法一视同仁。
       */
      const singlePath = typeof input.path === 'string' ? input.path : ''
      let 走线: Record<string, unknown> =
        singlePath !== '' && !isAbsolute(singlePath) ? { ...input, path: resolve(基点, singlePath) } : input
      // 只读路径工具放行时注入 cwd + ro 沙箱（grep/glob 消费）；写工具 input 不动
      if (exec.meta?.readOnly === true) 走线 = { ...走线, ...readOnlySandboxInput(config, 基点) }
      /**
       * **改动说明**（`G2-12`，spec/edit-tool.md 演进节）：模型可以给一句话「这次改什么 / 为什么」——
       * 它唯一的作用就是**进权限确认的文案**（用户手上只有路径与工具名时，看不出自己在批什么）。
       * `multiedit` 是多文件多处：把每条 `edits[].instruction` 收成一句（去重、有界，别把提问撑爆）。
       */
      const 改动说明 = (() => {
        const 原 = (input as { instruction?: unknown }).instruction
        if (typeof 原 === 'string' && 原.trim() !== '') return 原.trim()
        const 条s = (input as { edits?: { instruction?: unknown }[] }).edits
        if (!Array.isArray(条s)) return ''
        const 有 = [...new Set(条s.map((e) => (typeof e?.instruction === 'string' ? e.instruction.trim() : '')).filter((x) => x !== ''))]
        return 有.slice(0, 3).join('；') + (有.length > 3 ? `（另有 ${有.length - 3} 处）` : '')
      })()
      const 说明段 = 改动说明 === '' ? '' : `；说明：${改动说明}`
      // workspace/read-only profile 下有副作用路径工具（write/edit/multiedit）降 ask；只读（read/lsp）自动
      if (exec.meta?.readOnly === false) {
        if (!pathToolAutoApprove(getProfile(), false, config.autoApproveEdits === true)) {
          return 问(`${exec.toolName} 需用户确认（profile=${getProfile()} 文件写无沙箱保护）${说明段}`, 走线, { 可会话记忆: true, 风险档: 'medium' })
        }
      }
      return { kind: 'allow', input: 走线 }
    }

    return { kind: 'allow', input: exec.input } // 非路径工具放行
  }
}
