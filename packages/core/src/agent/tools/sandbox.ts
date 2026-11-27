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
import { existsSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { defaultShell } from './shell.ts'

export type SandboxKind = 'seatbelt' | 'bwrap' | 'unshare' | 'none'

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
/**
 * linux 链**两级**（2026-09-20 第二批，四轮诊断 S1–S5）：bwrap（full）先行；其可写形状在受限
 * 容器（Sysbox：`--bind` 一律挂）起不来时，落 **util-linux `unshare -m -n`**（partial，如实标——
 * 见 ENFORCEMENT）。**full 先、partial 后**是链序的语义：同一形状两条都能起时，永远用更严的那档。
 */
export const SANDBOX_CHAINS: Readonly<Record<string, readonly SandboxKind[]>> = {
  darwin: ['seatbelt'],
  linux: ['bwrap', 'unshare'],
  win32: [],
}

/** 各后端的强制完备度（**如实标注**，不假装 full）。 */
const ENFORCEMENT: Readonly<Record<Exclude<SandboxKind, 'none'>, SandboxEnforcement>> = {
  seatbelt: 'partial', // 黑名单：allow default + deny 列举的破坏面 → 未列举处仍可写
  bwrap: 'full', // 白名单挂载：未挂载处不可写；网络默认不隔离（`allowNetwork:false` 才加 --unshare-net）
  /**
   * **如实标 partial，不许标 full**（X1 形态，2026-09-20 第 8 轮）：ro-overlay 根树只读（写 /usr 得
   * 真 EROFS，外部核验过）+ 禁网（`--net` 内核强制）+ 新 proc 是真的；但 `/tmp`（tmpfs 可写）与
   * `/dev`（bind 容器自己的设备面）**不在栅栏内**——与 bwrap 的「未挂载处根本不存在」仍不是一个
   * 量级。链位在 bwrap 之后正是这个原因。
   */
  unshare: 'partial',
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
 * seatbelt 探针的**可注入核心**（判据用）：跑**生产 profile 构造器**的产物并报告退出码。
 */
export function probeSeatbeltCore(run: (argv: readonly string[]) => { status: number | null }): boolean {
  const profilePath = sandboxProfilePath('/tmp')
  try {
    writeFileSync(profilePath, buildSandboxProfile('/tmp'), 'utf8')
  } catch {
    return false
  }
  try {
    return run(['-f', profilePath, '/usr/bin/true']).status === 0
  } finally {
    try {
      unlinkSync(profilePath)
    } catch {
      // 临时 profile 删除失败不影响判定（best-effort，同 bash 工具的处置）
    }
  }
}

/**
 * seatbelt 探针：真跑**生产 profile**（`buildSandboxProfile('/tmp')` 落盘 + `/usr/bin/true`）。
 * 旧实现只跑内联 `(allow default)` 最小 profile——在 sandbox_apply 受限的机器上「探针过、生产
 * profile（带 deny 规则）挂 exit 71」⇒ **假可用**（terminal 真跑时 PTY 直接死、send 空等 30s——
 * 2026-09-20 由 flaky 归因翻出）。与 bwrap 3 参探针同族的「探针≠真参数」分叉，同一纪律修掉：
 * 探针必须跑真实构造器的产物。
 */
function probeSeatbelt(): boolean {
  return probeSeatbeltCore((argv) => {
    try {
      const r = spawnSync('/usr/bin/sandbox-exec', [...argv], { timeout: 2000 })
      return { status: r.status }
    } catch {
      return { status: null }
    }
  })
}

/**
 * bwrap 探针：真起一次命名空间（**不是** `bwrap --version`）。
 * 容器/CI 里 userns 被禁时这里失败 → 如实报不可用，而不是让 policy 以为有沙箱。
 */
/**
 * bwrap **能力**探针（喂 `hasActiveSandbox`/policy 自动放行门）：真跑**可写形状**的构造器产物
 * （workspace=/tmp）。旧实现只探 3 个参数 ⇒ 云端容器上「能力=true 而可写沙箱根本起不来」，
 * policy 的 workspace 自动放行门据此放行 ⇒ **假保护**（这是本片要关掉的洞）。
 * 降级感知：rw+proc 挂但 rw+no-proc 能起 ⇒ 能力算 true（形态由 launch 时的形状探针定）。
 */
export function probeBwrap(): boolean {
  const plan = probeBwrapShape(BWRAP_CAPABILITY_WORKSPACE)
  lastBwrapShapeDetail = plan.detail
  if (plan.ok) return true
  // **只读档回落**（2026-09-20 演进）：可写能力失败时顺手探只读形状并留档——可用性层据此
  // 说「只读/plan 档 bash 仍带围栏」，而不是一句「不可用」把真有的那档也埋了。
  const ro = probeBwrapShape(BWRAP_CAPABILITY_WORKSPACE, { readOnly: true })
  lastBwrapRoNote = ro.ok ? '；但 bwrap 只读形状可用——只读/plan 档 bash 仍带围栏（可写形状不可用）' : undefined
  return false
}

let lastBwrapRoNote: string | undefined

/**
 * 各后端的默认探针，**Record 穷尽**（`Exclude<SandboxKind,'none'>` 做键）：新增后端类型时
 * **编译器强制补条目**——旧三元写法的静默 else 兜底（拿 bwrap 的结论冒充别的后端可用性）
 * 从这里根除，不是靠人记住。
 */
const DEFAULT_PROBES: Readonly<Record<Exclude<SandboxKind, 'none'>, () => boolean>> = {
  seatbelt: probeSeatbelt,
  bwrap: probeBwrap,
  unshare: probeUnshare,
}

let probeFn: SandboxProbeFn = (backend) => DEFAULT_PROBES[backend]()

/**
 * **bwrap 真跑一次**（可注入，测试用；argv 直传）。返回 `{status, stderr}`——stderr 是 bwrap
 * 硬失败时的唯一真相（分类与诊断都靠它）。
 */
export type BwrapRunFn = (argv: readonly string[]) => { status: number | null; stderr: string }

const BWRAP_PROBE_PAYLOAD = '/bin/true'

const defaultBwrapRun: BwrapRunFn = (argv) => {
  try {
    const r = spawnSync('bwrap', [...argv], { timeout: 5000 })
    return { status: r.status, stderr: String(r.stderr ?? '') }
  } catch {
    return { status: null, stderr: '' }
  }
}

let bwrapRun: BwrapRunFn = defaultBwrapRun

/** 注入 bwrap 真跑面（**仅供测试隔离**）；传 `undefined` 复位并清两处缓存。 */
export function setBwrapRun(fn: BwrapRunFn | undefined): void {
  bwrapRun = fn ?? defaultBwrapRun
  shapeCache.clear()
  cachedAvailability = undefined
  lastBwrapShapeDetail = undefined
  lastBwrapRoNote = undefined
}

/**
 * **proc 挂载失败的指纹**（对齐 codex `is_proc_mount_failure`，收窄到两类原文）：
 * - `Can't mount proc on /newroot/proc: <errno>`（新建 procfs 被 seccomp/userns 挡）；
 * - `Can't bind mount oldroot/proc on /newroot/proc: … remount …: Not a directory`
 *   （容器把 /proc/interrupts 等用 devtmpfs 设备节点盖成挂载点，bwrap 递归重挂撞 ENOTDIR——
 *   云端四轮诊断的原文形态，见 `.scratch/serve-public/cloud-bwrap-evidence.md`）。
 * 分类**故意收窄**：命中才允许试 no-proc 降级；不命中 = 不可降级 ⇒ fail-closed，
 * 不许把任何 4xx/挂载错都读成「proc 的锅」然后悄悄降级。
 */
export function isProcMountFailure(stderr: string): boolean {
  return (
    /Can't (?:bind mount oldroot\/proc|mount proc) on \/newroot\/proc/.test(stderr) &&
    /Invalid argument|Operation not permitted|Permission denied|No such file or directory|Not a directory/.test(stderr)
  )
}

/** 形状探针的结论：这个 (workspace, 档) 的 bwrap 沙箱到底起得来吗、以哪种 proc 形态。 */
export interface BwrapShapePlan {
  ok: boolean
  proc: 'fresh' | 'none'
  /** 起得来时的完整 bwrap 参数（`--` 与内层命令由调用方追加）。 */
  args: string[]
  /** 可观测说明（降级原因 / 失败原文首行——不静默）。 */
  detail: string
}

const shapeCache = new Map<string, BwrapShapePlan>()

function firstLine(stderr: string): string {
  const line = stderr.trim().split('\n')[0] ?? ''
  return line.length > 160 ? `${line.slice(0, 160)}…` : line
}

/**
 * **形状探针（本片的核心）**：拿**真实构造器**在这个 (workspace, 档) 上的产物真跑一次
 * `bwrap … /bin/true`。旧探针只有 3 个参数（`--ro-bind / /`），从不覆盖挂载形态 ⇒
 * 「探针过、真跑挂」是结构性的（云端四轮诊断确证：`--proc` 与可写 `--bind` 都挂，而 3 参探针过）。
 *
 * 流程（对齐 codex preflight）：fresh 形态失败且 stderr 命中 proc 指纹 ⇒ **重试一次 no-proc 形态**
 * （单点降级，不做候选链）；两形态都起不来 ⇒ `ok:false` + 失败原文 ⇒ 调用方 fail-closed。
 * 结论按 (workspace, readOnly, readOnlyRoots, allowNetwork) 进程内缓存——同一形状只探一次。
 * `allowNetwork` 必须进 key（2026-11-27）：否则先探过默认档、再切 `DALUO_SANDBOX_NETWORK=0` 会命中
 * 旧的「放行」args，网关卡**静默失效**（反过来同样）。
 */
export function probeBwrapShape(workspace: string, opts: SandboxOptions = {}): BwrapShapePlan {
  const key = JSON.stringify([workspace, opts.readOnly === true, opts.readOnlyRoots ?? [], opts.allowNetwork !== false])
  const hit = shapeCache.get(key)
  if (hit !== undefined) return hit
  const fresh = buildBwrapProfileArgs(workspace, { ...opts, proc: 'fresh' })
  const r1 = bwrapRun([...fresh, BWRAP_PROBE_PAYLOAD])
  if (r1.status === 0) {
    const plan: BwrapShapePlan = { ok: true, proc: 'fresh', args: fresh, detail: 'bwrap 真参数探针通过' }
    shapeCache.set(key, plan)
    return plan
  }
  if (isProcMountFailure(r1.stderr)) {
    const degraded = buildBwrapProfileArgs(workspace, { ...opts, proc: 'none' })
    const r2 = bwrapRun([...degraded, BWRAP_PROBE_PAYLOAD])
    if (r2.status === 0) {
      const plan: BwrapShapePlan = {
        ok: true,
        proc: 'none',
        args: degraded,
        detail: 'bwrap 降级档（容器限制 /proc 挂载 ⇒ 未挂 /proc；写边界与禁网不受影响）',
      }
      shapeCache.set(key, plan)
      return plan
    }
    const plan: BwrapShapePlan = { ok: false, proc: 'fresh', args: fresh, detail: `探针失败（含 no-proc 降级重试）：${firstLine(r2.stderr)}` }
    shapeCache.set(key, plan)
    return plan
  }
  const plan: BwrapShapePlan = { ok: false, proc: 'fresh', args: fresh, detail: `探针失败：${firstLine(r1.stderr)}` }
  shapeCache.set(key, plan)
  return plan
}

let lastBwrapShapeDetail: string | undefined

/** 能力探针的工作区（真实存在的目录——可写 bind 探的就是「rw 形状起得来吗」）。 */
const BWRAP_CAPABILITY_WORKSPACE = '/tmp'

/* ───────────────────────── util-linux `unshare` 后端（第二批，链的第二档） ───────────────────────── */

/**
 * workspace 内联进 `bash -c` 脚本前的**字符集白名单**（fail loud）：路径里带引号/空格/`$`/
 * 反引号都是脚本注入面（SBPL 那条同族教训——安全边界上不自行转义，直接拒绝；真实仓库路径都合规）。
 */
export function assertSafeScriptPath(workspace: string): void {
  if (!/^[A-Za-z0-9/._-]+$/.test(workspace) || workspace === '') {
    throw new Error(`sandbox(unshare): 工作区路径含无法安全内联进脚本的字符：${JSON.stringify(workspace)}`)
  }
}

/** 判据用的导出（前缀形状是「沙箱还在不在」的第一道形状闸，必须可直测）。 */
export const buildUnsharePrefixForTest = (allowNetwork: boolean): string[] => unsharePrefix(allowNetwork)

/**
 * util-linux `unshare` 前缀：新 mount ns（+ 缺省新 net ns = 禁网，内核强制）。
 * `allowNetwork` 时去掉 `--net`。**顺序固定**（`--net` 跟在 `--mount` 后）——既有判据钉着这个形状。
 */
function unsharePrefix(allowNetwork: boolean): string[] {
  return allowNetwork ? ['--mount', '--propagation', 'private'] : ['--mount', '--net', '--propagation', 'private']
}

/**
 * unshare 沙箱的**安装脚本**（X1 形态，2026-09-20 第 8 轮端到端全绿；在 mount ns 里由 bash 执行，
 * 末行 `exec "$@"` 交接内层命令）：
 * ① 暂存 tmpfs 上造 **`-o ro` overlay 新根**（overlay 必须 upperdir+workdir 才肯挂——第 7 轮：
 *   单 lower 无 upper 在该内核挂不上）。**栅栏就在 `-o ro` 这个初始挂载标志上**——不是
 *   MS_REMOUNT，恰好绕开本容器「禁对既有挂载 remount」的内核级限制（bwrap 的 --bind 与
 *   `remount,ro /` 都死在那条上）；合并视图写 /usr 得**真 EROFS**（第 8 轮外部核验过）。
 * ② 可写形状 `--bind` 工作区（写**真落盘**，外部核验过）。
 * ③ 两条**实测必要件**：bind /dev（ro 新根里 /dev/null 只读会断一切重定向）；新 proc
 *   （overlay 的 /proc 只是底层空目录，不挂新 proc 则 /proc/self 不存在——第 8 轮 X2/X3 判的）。
 * ④ `pivot_root` 进新根 + `umount -l /mnt` 卸旧根（含暂存 tmpfs——ro 形态下 upperdir 无人写，
 *   卸掉无害）。
 * COW 变体（不加 ro，X4）也能用，但语义是「写了会消失」而非 EROFS——**不用**。
 */
export function buildUnshareScript(workspace: string, opts: { readOnly?: boolean } = {}): string {
  assertSafeScriptPath(workspace)
  return [
    'set -e',
    'mkdir -p /tmp/.daluo-sb-up',
    'mount -t tmpfs tmpfs /tmp/.daluo-sb-up',
    'mkdir -p /tmp/.daluo-sb-up/u /tmp/.daluo-sb-up/w',
    'mkdir -p /tmp/.daluo-sb-root',
    'mount -o ro -t overlay overlay -o lowerdir=/,upperdir=/tmp/.daluo-sb-up/u,workdir=/tmp/.daluo-sb-up/w /tmp/.daluo-sb-root',
    ...(opts.readOnly === true ? [] : [`mount --bind ${workspace} /tmp/.daluo-sb-root${workspace}`]),
    'mount --bind /dev /tmp/.daluo-sb-root/dev',
    'mount -t tmpfs tmpfs /tmp/.daluo-sb-root/tmp',
    'mount -t proc proc /tmp/.daluo-sb-root/proc',
    'cd /tmp/.daluo-sb-root',
    'pivot_root . mnt',
    'cd / 2>/dev/null || true',
    'umount -l /mnt 2>/dev/null || true',
    `cd ${workspace}`,
    'exec "$@"',
  ].join('\n')
}

/** unshare 沙箱档位的人话说明（bash 结果里写明「用的是哪档」，降级不静默）。 */
const UNSHARE_DETAIL = 'unshare·partial：ro-overlay 根树只读（写 /usr 得 EROFS）+ 禁网 + 新 proc；/tmp（tmpfs）与 /dev（bind）不在栅栏内'

/** 验证探针的**判负退出码**：栅栏没立起来（写 /usr 居然成功）——与「进程起不来」区分开。 */
const UNSHARE_FENCE_FAILED = 4

/** unshare 一次真跑（可注入，测试用）。 */
export type UnshareRunFn = (argv: readonly string[]) => { status: number | null; stderr: string }

const defaultUnshareRun: UnshareRunFn = (argv) => {
  try {
    const r = spawnSync('unshare', [...argv], { timeout: 5000 })
    return { status: r.status, stderr: String(r.stderr ?? '') }
  } catch {
    return { status: null, stderr: '' }
  }
}

let unshareRun: UnshareRunFn = defaultUnshareRun

/** 注入 unshare 真跑面（**仅供测试隔离**）；传 `undefined` 复位并清能力缓存。 */
export function setUnshareRun(fn: UnshareRunFn | undefined): void {
  unshareRun = fn ?? defaultUnshareRun
  cachedAvailability = undefined
  lastUnshareDetail = undefined
}

/**
 * unshare **验证探针**：跑真实安装脚本，但 payload 换成**主动验证栅栏**——bind 后写工作区要成功、
 * `remount,ro /` 后**写 /usr 必须被拒**（没拒 = 栅栏没立，exit UNSHARE_FENCE_FAILED）、新 proc 挂上。
 * 禁网由 `--net` 内核强制（S4 真验），不在脚本里再验（省一次带超时的 connect）。
 * ⇒ **探针通过 = 「这个形状的栅栏真的立起来了」，不是「unshare 能起进程」**——与 bwrap 形状探针同一纪律。
 * 「能力」与「形状」对 unshare 无差别（ro 是 rw 的子集：连 bind 都不用），故不走 per-shape 探针。
 */
let lastUnshareDetail: string | undefined

export function probeUnshare(): boolean {
  const ws = BWRAP_CAPABILITY_WORKSPACE
  const script = [
    'set -e',
    'mkdir -p /tmp/.daluo-sb-up',
    'mount -t tmpfs tmpfs /tmp/.daluo-sb-up',
    'mkdir -p /tmp/.daluo-sb-up/u /tmp/.daluo-sb-up/w',
    'mkdir -p /tmp/.daluo-sb-root',
    'mount -o ro -t overlay overlay -o lowerdir=/,upperdir=/tmp/.daluo-sb-up/u,workdir=/tmp/.daluo-sb-up/w /tmp/.daluo-sb-root',
    `mount --bind ${ws} /tmp/.daluo-sb-root${ws}`,
    'mount --bind /dev /tmp/.daluo-sb-root/dev',
    'mount -t proc proc /tmp/.daluo-sb-root/proc',
    'cd /tmp/.daluo-sb-root',
    'pivot_root . mnt',
    'umount -l /mnt 2>/dev/null || true',
    // 验证栅栏（第 8 轮的判据）：工作区可写、根树写必须 EROFS（没拒 = exit FENCE_FAILED）、新 proc 挂上了
    `touch ${ws}/.daluo-sb-probe && rm -f ${ws}/.daluo-sb-probe`,
    `if touch /usr/.daluo-sb-deny 2>/dev/null; then rm -f /usr/.daluo-sb-deny; exit ${UNSHARE_FENCE_FAILED}; fi`,
    'test -d /proc/self',
    'exec /bin/true',
  ].join('\n')
  // 探针固定禁网（它验「沙箱起不起得来」，与放不放网无关；保持最严形态）
  const r = unshareRun([...unsharePrefix(false), '--', '/bin/bash', '-c', script])
  // **判负原因留档**（可诊断性，云端第 5 轮的教训）：探针拒了只是结论，stderr 首行才是原因——
  // 它要能一路走到 probeFailureDetail / resolveChainForShape / REQUIRE 门的拒门文案，别再靠另发一轮诊断
  lastUnshareDetail = r.status === 0 ? undefined : firstLine(r.stderr)
  return r.status === 0
}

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
  probeFn = fn ?? ((backend) => DEFAULT_PROBES[backend]())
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
  if (backend === 'unshare') {
    const installed = spawnSync('unshare', ['--version'], { timeout: 2000 }).status === 0
    return installed
      ? `unshare 已安装但验证探针失败（${lastUnshareDetail ?? '栅栏没立起来——mount/remount 被挡'}；「能起进程」不算「有栅栏」）`
      : 'unshare 未安装（util-linux 自带；`apt-get install -y util-linux`）'
  }
  if (backend === 'bwrap') {
    const installed = spawnSync('bwrap', ['--version'], { timeout: 2000 }).status === 0
    const base = installed
      ? `bwrap 已安装但真参数探针失败（${lastBwrapShapeDetail ?? '内核/容器不允许所需挂载——bind/proc 常见'}）`
      : 'bwrap 未安装（要真跑需 `apt-get install -y bubblewrap`）'
    return base + (lastBwrapRoNote ?? '')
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
        // `P1-h`：**缺口要在运行时可见**——「无 OS 隔离」这句话必须能出现在用户看到的地方
        //（ask 文案 / bash 结果说明 / doctor），而不是只写在 spec 里。
        ? 'Windows 无 OS 隔离（无 OS 沙箱后端；当前平台仅靠 policy 字符串匹配，参照 dsh 的受限令牌方案，见 spec/sandbox.md「排低」）'
        : `${platform} 无 OS 沙箱后端（无 OS 隔离）`,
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
  /**
   * **bwrap 专用**：`fresh`（缺省）= 新建 procfs；`none` = 不挂 `/proc`。
   * `none` 是**降级档**——只允许探针按 stderr 分类命中「容器限制 proc 挂载」时选用
   * （对齐 codex `mount_proc=false`：有些受限容器拒绝 `--proc`）。降级代价：沙箱内没有 /proc 视图
   * （进程列表类工具不可用）；写边界与禁网**不受影响**。
   */
  proc?: 'fresh' | 'none'
  /**
   * **放行出网**（2026-11-27 用户拍板翻默认）：**缺省 `true`** = 不加 `(deny network*)` / `--unshare-net`；
   * 显式 `false` 才禁网。
   *
   * 为什么翻：禁网让 `npm install` / `pip install` / `cargo fetch` **全部不可用** —— 真实项目里
   * 「先装依赖再验证」是常态，而缓存白名单只解决「已经装好」的仓；连 MySQL 这类内网服务也连不出去。
   * 环境旋钮 `DALUO_SANDBOX_NETWORK`（见 `sandbox-network.ts`）：未设置/`1`/`true` 放行，`0`/`false`/`off` 关闭。
   *
   * **风险如实记**：放行之后，模型写的命令（可能来自不可信仓库的脚本）**能外发数据、能下任意代码**。
   * 文件边界**不因此放松**（写档仍 deny /Users、/etc、/System、/var；只读档仍 `deny file-write*`）。
   */
  allowNetwork?: boolean
}

/**
 * 生成 seatbelt profile：
 * - 缺省（写档）：`allow default` + deny 破坏面（/Users、/etc、/System、/var）+ **末条 allow workspace 写**
 *   + 网络：默认放行；`allowNetwork:false` 才加 `(deny network*)`（黑名单而非白名单——seatbelt 白名单需
 *   枚举 bash 依赖，脆）⇒ **enforcement = partial**。
 *   **顺序敏感**：SBPL 后写覆盖，故 allow workspace 必须**在 deny 之后**（实测：反了则 /Users 下的工作区写全被拒）。
 * - `readOnly`（只读档）：`allow default` + 字符设备写豁免 + **`deny file-write*`**；网络同样默认放行、
 *   `allowNetwork:false` 才 deny ⇒ 写全拒。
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
/**
 * **解析符号链接**（`2026-10-14` 真跑探针的教训）：SBPL 的 `subpath` 比对发生在**解析之后**
 * —— 规则里写 `/var`、`/etc`、`/tmp` 这类**符号链接**时，它比对的是 `/private/*`，于是规则**空转**。
 * 对 deny 来说空转 = **该挡的没挡住**（实测：`(subpath "/var")` 下写 `/var/tmp/x` 成功）；
 * 对 allow 来说空转 = 该放行的没放行（本片改 `$TMPDIR` 豁免时**我自己又踩了一次**，
 * 因为 `tmpdir()` 返回的也是未解析的 `/var/folders/...`）。
 * 解析失败（路径还不存在）⇒ 回落原串（deny 一条尚不存在的路径本就无意义，如实留着）。
 */
function 解析路径(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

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
(deny file-write*)${opts.allowNetwork === false ? '\n(deny network*)' : ''}`
  }
  // **顺序关键（2026-09-14 实测修正）**：SBPL 是**后写覆盖**（后出现的同族规则胜出）。原实现把
  // `allow workspace` 放在 deny 之前 → `deny /Users` 覆盖掉它 ⇒ 工作区只要在 /Users 下（几乎所有真实
  // 仓库）bash 写**全部被拒**（`touch` 都失败）。正确形态：先 deny 破坏面，**最后** allow workspace。
  // 旧集成测试用 workspace=/tmp（不在任何 deny 前缀下）故未暴露；单测还把错的顺序当要求钉住了。
  return `(version 1)
(allow default)
(deny file-write* (subpath "/Users"))
(deny file-write* (subpath "/private/etc"))
(deny file-write* (subpath "/System"))
(deny file-write* (subpath "/private/var"))
(allow file-write* (subpath "${解析路径(tmpdir())}"))
${缓存目录().map((d) => `(allow file-write* (subpath "${d}"))`).join('\n')}${缓存目录().length > 0 ? '\n' : ''}(allow file-write* (subpath "${解析路径(workspace)}"))${(opts.readOnlyRoots ?? []).map((root) => `\n(deny file-write* (subpath "${解析路径(root)}"))`).join('')}${opts.allowNetwork === false ? '\n(deny network*)' : ''}`
}

/**
 * **工具缓存目录白名单**（2026-11-27 真机对照实验挖出来的洞）。
 *
 * 现场：同题对比里，daluo 在「改一处代码 + 验证」这类任务上要 **214s / 300s 超时**，而 claudecode 17s / 9s。
 * 逐工具拆时间后最大的一块是 `bash` **78.5s 后失败**：
 *
 * ```
 * npm error Log files were not written due to an error writing to the directory: /Users/zhangzhi/.npm/_logs
 * ```
 *
 * 根因：`deny file-write* (subpath "/Users")` 把 **`~/.npm`** 也封了 ⇒ 任何 `npm` / `npx` 系验证
 * （真实项目里最主要的那条）**必定失败**，而且要等 npm 自己重试完才报错。pip / go / cargo / yarn 同理。
 *
 * **为什么白名单这几种**：它们都是**纯缓存**（可丢、不含密钥、不在 PATH 上），不是「破坏面」——
 * 而 profile 的立场本来就是「黑名单禁破坏面」。放行缓存不会让 agent 获得代码执行或读到别人数据的能力。
 *
 * **仍然不放的**：`~/.config`（凭证/配置）、`~/.local`（可执行入口）、`~/Library/Application Support`——
 * 那些才是有价值的目标。放行面只有「缓存」这一层。
 */
function 缓存目录(): string[] {
  const home = process.env.HOME
  if (home === undefined || home === '') return []
  const 候选 = [
    `${home}/.npm`, // npm / npx 的缓存与日志（现场踩的就是它）
    `${home}/.cache`, // pip / yarn / pre-commit / 大量 CLI 的 XDG 缓存
    `${home}/Library/Caches`, // macOS 上 go build / cargo / 各种工具的原生缓存位
  ]
  const out: string[] = []
  for (const d of 候选) {
    try {
      if (!existsSync(d)) continue
    } catch {
      continue
    }
    out.push(解析路径(d))
  }
  return out
}

/** profile 写入临时文件路径（seatbelt 执行用）。 */
export function sandboxProfilePath(workspace: string): string {
  return `/tmp/daluo-sandbox-${Math.random().toString(36).slice(2)}.sb`
}

/**
 * bubblewrap 执行参数（linux，白名单式最小）：禁网 + 只读系统目录 + bind workspace（可写）+ proc/dev + chdir。
 * 纯函数可单测；真跑需 Linux 环境 + bwrap（可用性由探针判，见文件头）。
 */
/**
 * 系统只读根按**存在性**过滤（对齐 codex `bwrap.rs` 的 exists() 过滤）：`/lib64`、`/lib`
 * 在不少最小容器/发行版上**不存在**，无条件 `--ro-bind` 会直接挂（这是独立于 proc 的第二处
 * 潜在失败）。缺的根跳过并**如实列出**（不静默）。`exists` 可注入（判据要确定性）。
 */
export const BWRAP_SYSTEM_ROOTS = ['/usr', '/bin', '/lib', '/lib64'] as const

export function planBwrapSystemRoots(exists: (p: string) => boolean = existsSync): { roots: string[]; skipped: string[] } {
  const roots: string[] = []
  const skipped: string[] = []
  for (const root of BWRAP_SYSTEM_ROOTS) (exists(root) ? roots : skipped).push(root)
  return { roots, skipped }
}

export function buildBwrapProfileArgs(workspace: string, opts: SandboxOptions = {}): string[] {
  const { roots } = planBwrapSystemRoots()
  return [
    // 默认放行出网；`allowNetwork:false` 才隔离网络（见 SandboxOptions 的注释）
    ...(opts.allowNetwork === false ? ['--unshare-net'] : []),
    ...(opts.proc === 'none' ? [] : ['--proc', '/proc']),
    '--dev', '/dev',
    ...roots.flatMap((root) => ['--ro-bind', root, root]),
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
 * **单点分派**（2026-09-20 演进：分派层统一）：按**链序**为「这个 (workspace, 档)」解析实际能用的后端。
 * `sandboxLaunch` / `sandboxEffectiveKind` 都是它的薄壳——**两份 if 阶梯从此不可能分叉**。
 * 两条纪律：
 * ① **follow the chain**：只遍历链里的后端，不用平台判断绕过链的裁决。旧实现的
 *    `kind === 'bwrap' || isLinux()` 是平台后门——第二后端一进来它就把机器硬拉回 bwrap；
 *    且链判 none 时它仍私探 bwrap（「把门控当默认」的失真形态）。
 * ② **能力与形状分离**：seatbelt 无形状差异 ⇒ 认能力探针；bwrap 的可写/只读**形状结论不同**
 *    ⇒ 每形状各自真跑（缓存）。由此「可写能力探针失败、只读形状却过」的容器上，只读 bash 仍带
 *    围栏——回落走的是**链序本身**（链里有 bwrap），不是平台后门。
 * 注：availability（能力缓存）按**进程平台**算；chains 按传入 platform 查（判据可注入 linux 形态）。
 */
export function resolveChainForShape(
  platform: string,
  workspace: string,
  opts: SandboxOptions = {},
  chains: Readonly<Record<string, readonly SandboxKind[]>> = chainsOverride ?? SANDBOX_CHAINS,
): { kind: SandboxKind; detail?: string } {
  const availability = sandboxAvailability()
  const failures: string[] = []
  for (const backend of chains[platform] ?? []) {
    if (backend === 'none') continue
    if (backend === 'seatbelt') {
      // seatbelt 的「形状」与「能力」无差别（不区分 ro/rw 档）：探针过了就用，没过链继续
      if (availability.backend === 'seatbelt') return { kind: 'seatbelt' }
      continue
    }
    if (backend === 'bwrap') {
      const plan = probeBwrapShape(workspace, opts)
      if (plan.ok) return { kind: 'bwrap', detail: plan.detail }
      failures.push(`bwrap 形状起不来——${plan.detail}`)
      continue
    }
    if (backend === 'unshare') {
      // unshare 的「能力」与「形状」无差别（验证探针一次全验：bind + remount-ro + 拒写 + proc），
      // 且 ro 是 rw 的子集（连 bind 都不用）——能力过了即两档皆可用。
      if (availability.backend === 'unshare') return { kind: 'unshare', detail: UNSHARE_DETAIL }
      // 失败也要进 detail（可诊断性，云端第 5 轮的教训）：bwrap 挡在前面时，旧实现
      // `shapeFailure ?? …` 把第二档的原因吞掉——拒门文案只看得见第一档的错，
      // 只能另发一轮诊断才拿到第二档的原因。
      failures.push(`unshare 验证探针未过——${lastUnshareDetail ?? probeFailureDetail('unshare')}`)
      continue
    }
  }
  return { kind: 'none', detail: failures.length > 0 ? failures.join('；') : availability.detail }
}

/**
 * 这个 (workspace, 档) **实际能拿到的**沙箱种类（`resolveChainForShape` 的薄壳；无副作用）。
 * 给 `DALUO_REQUIRE_SANDBOX` 那道门在**开终端之前**判断用——bash 用 `sandboxLaunch`
 * 返回里的 kind 即可，不必单独调它。
 */
export async function sandboxEffectiveKind(
  workspace: string,
  opts: SandboxOptions = {},
): Promise<{ kind: SandboxKind; detail?: string }> {
  return resolveChainForShape(process.platform, workspace, opts)
}

/**
 * **fail-closed 门**（spec/sandbox.md 演进节）：`DALUO_REQUIRE_SANDBOX=1` 时，本次执行没有
 * OS 沙箱就**拒绝**并给出可行动的出口（对齐 Tianshu sandbox-diagnose 的「把死路变成下一步」）。
 * 缺省关——否则 Windows 与无后端环境全断；云端由启动包装打开。返回 undefined = 不拦。
 */
export function sandboxRefusal(
  launch: { kind: SandboxKind; detail?: string },
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env.DALUO_REQUIRE_SANDBOX !== '1' || launch.kind !== 'none') return undefined
  const why = launch.detail !== undefined && launch.detail !== '' ? launch.detail : '当前档位未注入沙箱（危险档，或部署未开沙箱开关）'
  return (
    `已拒绝执行：本环境要求 OS 沙箱（DALUO_REQUIRE_SANDBOX=1），但本次没有沙箱——${why}。` +
    '可改用只读命令（只读形状在受限容器仍可能沙箱可用），或修复运行环境后重试。'
  )
}

/**
 * 取 workspace 沙箱的启动命令/参数（异步：seatbelt 需先写 profile）。
 * `kind='none'` → **裸跑**（调用方须把这一点写进决策文案/提示，别静默）。
 *
 * bwrap 分支（2026-09-20 演进）：**launch 前先跑形状探针**（真实构造器产物 + `/bin/true`，缓存）——
 * 起不来就不返回 bwrap 命令（返回 `none` + 失败原文），绝不「探针过了就当能跑」。
 * 由此云端容器上：可写形状失败 ⇒ 裸跑或被 REQUIRE 门拒；**只读形状通过 ⇒ plan/只读 bash 仍带沙箱**
 * （四轮诊断：`--ro-bind` + `--tmpfs` + `--dev` 端到端真验通过）。
 * 分派走 `resolveChainForShape`（单点，链序裁决）——本函数只负责把结论组装成 spawn 形态。
 */
export async function sandboxLaunch(
  workspace: string,
  opts: SandboxOptions = {},
): Promise<{ kind: SandboxKind; command: string; args: string[]; profilePath?: string; detail?: string }> {
  const resolved = resolveChainForShape(process.platform, workspace, opts)
  const kind = resolved.kind
  const innerArgs = opts.inner?.args ?? []
  if (kind === 'seatbelt') {
    const { writeFile } = await import('node:fs/promises')
    const profilePath = sandboxProfilePath(workspace)
    await writeFile(profilePath, buildSandboxProfile(workspace, opts), 'utf8')
    return { kind, command: '/usr/bin/sandbox-exec', args: ['-f', profilePath, opts.inner?.command ?? '/bin/bash', ...innerArgs], profilePath }
  }
  if (kind === 'bwrap') {
    const plan = probeBwrapShape(workspace, opts) // 与 resolveChainForShape 同 key ⇒ 缓存命中
    return { kind: 'bwrap', command: 'bwrap', args: [...plan.args, opts.inner?.command ?? '/bin/bash', ...innerArgs], detail: resolved.detail }
  }
  if (kind === 'unshare') {
    // `bash -c <script> daluo-sb <inner…>`：脚本末行 `exec "$@"` ⇒ 交接位正好接 bash 工具追加的 `-c <cmd>`
    // 与终端的 inner（shell + rc 参数）。workspace 越出安全字符集 ⇒ throw（fail loud，不静默降级）。
    const script = buildUnshareScript(workspace, opts)
    return {
      kind: 'unshare',
      command: 'unshare',
      args: [...unsharePrefix(opts.allowNetwork !== false), '--', '/bin/bash', '-c', script, 'daluo-sb', opts.inner?.command ?? '/bin/bash', ...innerArgs],
      detail: resolved.detail,
    }
  }
  // 形状/能力都起不来（含 Windows 无后端）→ 回落**平台默认 shell**（与 bash 工具同一解析）。
  // 这里曾硬编码 `/bin/bash`：Windows 上该路径不存在 → spawn ENOENT；而 CLI 默认
  // `enableBashSandbox: true` 会走这条分支，于是产品在 Windows 上**每一条 bash 都失败**
  // （2026-09-13 真跑 daluo 分析两个仓库时暴露：连 `echo hello` 都 ENOENT）。
  return { kind, command: opts.inner?.command ?? defaultShell(), args: innerArgs, detail: resolved.detail }
}

/**
 * 这段输出**看着像被沙箱挡下**吗（`G2-48`，spec/sandbox.md 演进节）。
 *
 * 为什么要它：沙箱拒绝在模型眼里就是一句裸的 `Operation not permitted` —— **没有任何归因**，
 * 于是它会反复重试同一条命令（或以为「这台机器坏了」）。识别出来了才能说清「是谁挡的、怎么走出去」。
 *
 * 识别面刻意取**保守**（只认几类明确形状）：`EPERM` 家族的错误词、seatbelt 的 deny 文案、bwrap 的
 * permission denied。普通业务报错（文件不存在、编译错误）一律不算 —— 归因错了比不归因更坑。
 */
export function 看着像沙箱拒绝(输出: string): boolean {
  if (输出 === '') return false
  return (
    /Operation not permitted|EPERM/i.test(输出) ||
    /sandbox-exec|sandbox_apply|deny file-write|Sandbox:/i.test(输出) ||
    /bwrap:|Permission denied.*(?:workspace|sandbox)/i.test(输出)
  )
}
