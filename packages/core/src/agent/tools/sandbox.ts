/**
 * Sandbox（spec/sandbox.md + C4 演进 + 2026-09-13 探针化）：按平台选 OS 级沙箱后端。
 * policy 是决策层；sandbox 是执行层（OS 强制）。
 *
 * **可用性靠探针，不靠平台猜**（2026-09-13 修，对齐 dsh「用前真跑」）：
 * 旧实现 darwin 一律算 `seatbelt`、linux 只看 `bwrap --version`。两处都不够：
 * - `bwrap --version` 成功**不等于能创建沙箱**——容器/CI 里 userns 常被禁，bwrap 装了也起不来；
 * - 平台是 darwin 也不等于 `sandbox-exec` 真能起 profile（系统策略可能拒绝）。
 * 后果不是「少一层保护」而是**假保护**：policy 的 workspace 自动放行门据此放行，命令实际裸跑。
 * 这正是「把门控当默认」那类失真（详见 `spec/claude-reviews-claude.md` §六）。
 * dsh 的对策是**用前真跑一次空 profile 命令**（`spawnSync(bwrap, [...profile, '--', 'true'])`），
 * 本模块照此实现，并**如实标注 enforcement**（`full` | `partial`，见下）。
 *
 * **无可用后端 = 无约束（不静默）**：`sandboxLaunch` 仍回落平台默认 shell（Windows 无后端时
 * 绝不能 ENOENT），但调用方必须把「这是裸跑」写进**决策文案**（policy 的 ask 问题里）——
 * 缺口可见才可能被决定，日志里一行警告不够。
 */
import { spawnSync } from 'node:child_process'
import { defaultShell } from './shell.ts'

export type SandboxKind = 'seatbelt' | 'bwrap' | 'none'

/**
 * 强制完备度（对齐 dsh 的 `SandboxEnforcement`）：`full` = 白名单式，未授权处根本不可写；
 * `partial` = 黑名单式，只挡列举的破坏面，其余默许。**不得把 partial 当 full 用**。
 */
export type SandboxEnforcement = 'full' | 'partial'

/**
 * 平台 → 后端链（**首个探针通过者胜**）。
 * win32 是**空链**：当前无后端。这是**缺口而非死路**——dsh 有 `sandbox-windows-acl`
 * （Win32 受限令牌 + workspace SID），见 `spec/sandbox.md`「排低」。
 */
export const SANDBOX_CHAINS: Readonly<Record<string, readonly SandboxKind[]>> = {
  darwin: ['seatbelt'],
  linux: ['bwrap'],
  win32: [],
}

/** 各后端的强制完备度（**如实标注**，不假装 full）。 */
const ENFORCEMENT: Readonly<Record<Exclude<SandboxKind, 'none'>, SandboxEnforcement>> = {
  seatbelt: 'partial', // 黑名单：allow default + deny 列举的破坏面 → 未列举处仍可写
  bwrap: 'full', // 白名单挂载：未挂载处不可写，且 --unshare-net
}

export interface SandboxAvailability {
  /** `none` = 无可用后端（调用方据此提示「将裸跑」）。 */
  backend: SandboxKind
  /** 后端可用时为 `full`/`partial`；`backend === 'none'` 时同值 `none`。 */
  enforcement: SandboxEnforcement | 'none'
  /** 人可读的可用性说明（**可行动**：说清为什么不可用、缺什么）。 */
  detail: string
}

/** 后端探针：真跑一次空 profile，成功才算可用。可注入（测试）。 */
export type SandboxProbeFn = (backend: Exclude<SandboxKind, 'none'>) => boolean

/** 当前平台是否 macOS。 */
export function isDarwin(): boolean {
  return typeof process !== 'undefined' && process.platform === 'darwin'
}

/** 当前是否 Linux。 */
export function isLinux(): boolean {
  return typeof process !== 'undefined' && process.platform === 'linux'
}

/**
 * seatbelt 探针：真跑一次内联最小 profile 的 `true`。
 * 不校验 daluo 的生产 profile（那要写临时文件），只校验「sandbox-exec 能接受 profile 并起进程」。
 */
function probeSeatbelt(): boolean {
  try {
    const r = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], { timeout: 2000 })
    return r.status === 0
  } catch {
    return false
  }
}

/**
 * bwrap 探针：真起一次命名空间（**不是** `bwrap --version`）。
 * 容器/CI 里 userns 被禁时这里失败 → 如实报不可用，而不是让 policy 以为有沙箱。
 */
function probeBwrap(): boolean {
  try {
    const r = spawnSync('bwrap', ['--unshare-net', '--ro-bind', '/', '/', '/bin/true'], { timeout: 3000 })
    return r.status === 0
  } catch {
    return false
  }
}

let probeFn: SandboxProbeFn = (backend) => (backend === 'seatbelt' ? probeSeatbelt() : probeBwrap())

/**
 * 平台链覆盖（**仅供测试**）。为什么光注入探针不够：`win32` 是**空链**，而
 * `selectSandboxBackend` 在链为空时根本不问探针 → 在 Windows 上无法用「假后端」驱动
 * 「有沙箱后端」的行为（plan 只读档、只读档注入等都测不到）。故把链也开成可注入。
 */
let chainsOverride: Readonly<Record<string, readonly SandboxKind[]>> | undefined

/** 覆盖平台链（**仅供测试隔离**；传 `undefined` 复位并清缓存）。 */
export function setSandboxChains(chains: Readonly<Record<string, readonly SandboxKind[]>> | undefined): void {
  chainsOverride = chains
  cachedAvailability = undefined
}

/** 注入探针（**仅供测试隔离**）；传 `undefined` 复位并清缓存。 */
export function setSandboxProbe(fn: SandboxProbeFn | undefined): void {
  probeFn = fn ?? ((backend) => (backend === 'seatbelt' ? probeSeatbelt() : probeBwrap()))
  cachedAvailability = undefined
}

/**
 * 探针失败时的**可行动**说明：区分「没装」与「装了但起不来」。
 *
 * 为什么必须区分：CI 首跑的教训——ubuntu runner 上探针失败，detail 原文只说
 * 「未安装，或内核不允许创建沙箱」，**两种原因混在一句里，导致无法据此决定下一步**
 * （装依赖？还是换 runner？）。两者代价完全不同：前者一条 apt 就解决，后者要换环境。
 */
function probeFailureDetail(backend: Exclude<SandboxKind, 'none'>): string {
  if (backend === 'bwrap') {
    const installed = spawnSync('bwrap', ['--version'], { timeout: 2000 }).status === 0
    return installed
      ? 'bwrap 已安装但探针失败：内核不允许创建沙箱（容器/CI 常见——unprivileged userns 被禁，或 AppArmor 限制）'
      : 'bwrap 未安装（要真跑需 `apt-get install -y bubblewrap`）'
  }
  const exists = spawnSync('test', ['-x', '/usr/bin/sandbox-exec'], { timeout: 2000 }).status === 0
  return exists
    ? 'sandbox-exec 存在但探针失败（系统策略拒绝了 profile——少见，需查 secure boot/企业策略）'
    : 'sandbox-exec 不存在（seatbelt 仅 macOS 可用）'
}

/**
 * 纯函数：按平台链 + 探针选后端（可直接单测，无需真环境）。
 * 链里**首个探针通过**者胜；都不通过 → `none` + 可行动说明。
 * `chains` 可注入，只为单测「多档链逐级下探」（生产链见 {@link SANDBOX_CHAINS}）。
 */
export function selectSandboxBackend(
  platform: string,
  probe: SandboxProbeFn,
  chains: Readonly<Record<string, readonly SandboxKind[]>> = SANDBOX_CHAINS,
  failureDetail: (backend: Exclude<SandboxKind, 'none'>) => string = probeFailureDetail,
): SandboxAvailability {
  const chain = chains[platform] ?? []
  if (chain.length === 0) {
    return {
      backend: 'none',
      enforcement: 'none',
      detail: platform === 'win32'
        ? 'Windows 无 OS 沙箱后端（当前平台仅靠 policy 字符串匹配；参照 dsh 的受限令牌方案，见 spec/sandbox.md「排低」）'
        : `${platform} 无 OS 沙箱后端`,
    }
  }
  const tried: string[] = []
  for (const backend of chain) {
    if (backend === 'none') continue
    if (probe(backend)) {
      return {
        backend,
        enforcement: ENFORCEMENT[backend],
        detail: `${backend} 探针通过（enforcement=${ENFORCEMENT[backend]}）`,
      }
    }
    tried.push(`${backend}：${failureDetail(backend)}`)
  }
  return {
    backend: 'none',
    enforcement: 'none',
    detail: tried.join('；'),
  }
}

let cachedAvailability: SandboxAvailability | undefined

/** 当前平台可用性（同步，进程级缓存一次；探针真跑）。 */
export function sandboxAvailability(): SandboxAvailability {
  if (cachedAvailability === undefined) {
    cachedAvailability = selectSandboxBackend(process.platform, probeFn, chainsOverride ?? SANDBOX_CHAINS)
  }
  return cachedAvailability
}

/** 当前平台可用的沙箱种类（`none` = 裸跑）。 */
export function platformSandboxKind(): SandboxKind {
  return sandboxAvailability().backend
}

/** 当前平台是否有**可用**的 OS 沙箱（policy workspace 自动放行门用；探针通过才算）。 */
export function hasActiveSandbox(): boolean {
  return sandboxAvailability().backend !== 'none'
}

/**
 * 沙箱档位选项（spec/sandbox.md 演进节）：`readOnly` = **只读档**（plan 模式用）——
 * 写全拒、读不限。**不做计划目录例外**：计划文件由 `write_file`/`edit` 写（不经 bash、不进沙箱）。
 */
export interface SandboxOptions {
  readOnly?: boolean
  /**
   * **额外只读可及根**（R16，spec/skills-portability.md）：技能目录。bwrap 用 `--ro-bind`
   * （**只读**，不是 `--bind`）挂进来；seatbelt 补 `deny file-write*`——顺序要紧，
   * 见 `buildSandboxProfile` 里那条实测教训（后写覆盖）。
   */
  readOnlyRoots?: readonly string[]
  /**
   * 被包住的命令（缺省 = 各分支原来的那个：seatbelt/bwrap 是 `/bin/bash`、无后端平台是 `defaultShell()`）。
   * 终端会话用它把自己的 shell + rc 参数包进沙箱——**同一个 spawn 缝隙**，不另开一条路
   * （spec/policy.md 演进节「交互式 shell 与 bash 共用门」）。
   */
  inner?: { command: string; args: string[] }
}

/**
 * 生成 seatbelt profile：
 * - 缺省（写档）：`allow default` + deny 破坏面（/Users、/etc、/System、/var）+ **末条 allow workspace 写**
 *   + deny network（黑名单而非白名单——seatbelt 白名单需枚举 bash 依赖，脆）⇒ **enforcement = partial**。
 *   **顺序敏感**：SBPL 后写覆盖，故 allow workspace 必须**在 deny 之后**（实测：反了则 /Users 下的工作区写全被拒）。
 * - `readOnly`（只读档）：`allow default` + 字符设备写豁免 + **`deny file-write*`** + deny network ⇒ 写全拒。
 *   对写而言是**硬拒**（与黑名单档的 partial 语义不同）。
 *   豁免仅限字符设备（写它们 = 丢弃/终端，非文件系统副作用）：无豁免时 `git log`/`git status`
 *   这类**纯读**命令会因写 `/dev/null` 整条失败（真跑实测，2026-09-14）。
 */
/**
 * 工作区路径的安全校验（**必做**）：路径会被直接插值进 SBPL 字符串字面量，未校验时可注入任意规则——
 * 实测（2026-09-14 复查）：`/tmp/ws")` + 换行 + `(allow file-write* (subpath "/etc"))` 能推翻对 /etc 的
 * 禁写（沙箱写黑名单逃逸）。**fail loud**：不静默降级、也不自行尝试转义（安全边界上「转义写错」等于
 * 「看着安全」；这种路径在真实仓库里不存在）。
 */
function assertSafeWorkspace(workspace: string): void {
  if (/["\\\u0000-\u001f]/.test(workspace)) {
    throw new Error(
      `sandbox: 工作区路径含无法安全嵌入 profile 的字符（引号 / 反斜杠 / 控制字符）：${JSON.stringify(workspace)}`,
    )
  }
}

export function buildSandboxProfile(workspace: string, opts: SandboxOptions = {}): string {
  assertSafeWorkspace(workspace)
  if (opts.readOnly === true) {
    const devWrites = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty']
      .map((d) => `(allow file-write* (literal "${d}"))`)
      .join('\n')
    return `(version 1)
(allow default)
${devWrites}
(deny file-write*)
(deny network*)`
  }
  // **顺序关键（2026-09-14 实测修正）**：SBPL 是**后写覆盖**（后出现的同族规则胜出）。原实现把
  // `allow workspace` 放在 deny 之前 → `deny /Users` 覆盖掉它 ⇒ 工作区只要在 /Users 下（几乎所有真实
  // 仓库）bash 写**全部被拒**（`touch` 都失败）。正确形态：先 deny 破坏面，**最后** allow workspace。
  // 旧集成测试用 workspace=/tmp（不在任何 deny 前缀下）故未暴露；单测还把错的顺序当要求钉住了。
  return `(version 1)
(allow default)
(deny file-write* (subpath "/Users"))
(deny file-write* (subpath "/etc"))
(deny file-write* (subpath "/System"))
(deny file-write* (subpath "/var"))
(allow file-write* (subpath "${workspace}"))${(opts.readOnlyRoots ?? []).map((root) => `\n(deny file-write* (subpath "${root}"))`).join('')}
(deny network*)`
}

/** profile 写入临时文件路径（seatbelt 执行用）。 */
export function sandboxProfilePath(workspace: string): string {
  return `/tmp/daluo-sandbox-${Math.random().toString(36).slice(2)}.sb`
}

/**
 * bubblewrap 执行参数（linux，白名单式最小）：禁网 + 只读系统目录 + bind workspace（可写）+ proc/dev + chdir。
 * 纯函数可单测；真跑需 Linux 环境 + bwrap（可用性由探针判，见文件头）。
 */
export function buildBwrapProfileArgs(workspace: string, opts: SandboxOptions = {}): string[] {
  return [
    '--unshare-net',
    '--proc', '/proc',
    '--dev', '/dev',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind', '/bin', '/bin',
    '--ro-bind', '/lib', '/lib',
    '--ro-bind', '/lib64', '/lib64',
    // 只读档（spec/sandbox.md 演进节）：workspace 用 --ro-bind ⇒ 全树只读（bwrap 白名单式天然成立）
    ...(opts.readOnly === true ? ['--ro-bind', workspace, workspace] : ['--bind', workspace, workspace]),
    /**
     * R16：额外只读根（技能目录）**必须挂进来**——bwrap 是白名单式，只绑了工作区 ⇒
     * 技能目录在命名空间里根本不存在，脚本连读都读不到（这是 R16 在 Linux 上的真障碍）。
     * 用 `--ro-bind` 而不是 `--bind`：这些根只给读。
     */
    ...(opts.readOnlyRoots ?? []).flatMap((root) => ['--ro-bind', root, root]),
    '--chdir', workspace,
  ]
}

/**
 * 取 workspace 沙箱的启动命令/参数（异步：seatbelt 需先写 profile）。
 * `kind='none'` → **裸跑**（调用方须把这一点写进决策文案/提示，别静默）。
 */
export async function sandboxLaunch(
  workspace: string,
  opts: SandboxOptions = {},
): Promise<{ kind: SandboxKind; command: string; args: string[]; profilePath?: string }> {
  const kind = platformSandboxKind()
  const innerArgs = opts.inner?.args ?? []
  if (kind === 'seatbelt') {
    const { writeFile } = await import('node:fs/promises')
    const profilePath = sandboxProfilePath(workspace)
    await writeFile(profilePath, buildSandboxProfile(workspace, opts), 'utf8')
    return { kind, command: '/usr/bin/sandbox-exec', args: ['-f', profilePath, opts.inner?.command ?? '/bin/bash', ...innerArgs], profilePath }
  }
  if (kind === 'bwrap') {
    return { kind, command: 'bwrap', args: [...buildBwrapProfileArgs(workspace, opts), opts.inner?.command ?? '/bin/bash', ...innerArgs] }
  }
  // 无 OS 沙箱平台（含 Windows）→ 回落到**平台默认 shell**（与 bash 工具同一解析）。
  // 这里曾硬编码 `/bin/bash`：Windows 上该路径不存在 → spawn ENOENT；而 CLI 默认
  // `enableBashSandbox: true` 会走这条分支，于是产品在 Windows 上**每一条 bash 都失败**
  // （2026-09-13 真跑 daluo 分析两个仓库时暴露：连 `echo hello` 都 ENOENT）。
  return { kind, command: opts.inner?.command ?? defaultShell(), args: innerArgs }
}
