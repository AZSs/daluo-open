/**
 * **`--permission-mode`**（2026-11-25，对齐 claudecode 的同名 flag；`spec/b1-cli.md`）。
 *
 * 三家上游都有这条命令：CC 是 `--permission-mode <acceptEdits|bypassPermissions|default|dontAsk|plan>`；
 * 大罗此前只有 env（`DALUO_PROFILE` / `DALUO_DANGER=1`）与 TUI `/danger`，脚本里没有命令行入口。
 *
 * **五档齐全**（2026-11-25 补齐，对齐 CC / wave 的同名集合）：
 * - `default`：走 `DALUO_PROFILE`（缺省已是 danger-full；要人批就配 workspace/read-only）；
 * - `acceptEdits`：workspace 档 + **文件写自动**（`PolicyConfig.autoApproveEdits`）；
 * - `bypassPermissions`：**危险模式**（不挂 Guardian + 档位固定 danger-full），与 `DALUO_DANGER=1` 同义；
 * - `plan`：**无条件进计划模式**（`planMode: 'always'`），只读探索→提交计划后**继续实现**
 *   （与 `--plan` 的区别：`--plan` 是「只要计划、交完即收尾」，它设 `planOnly`）；
 * - `dontAsk`：**不弹、直接拒**（`PolicyConfig.autoDenyAsks`）——CI 里配只读工具时最实用：
 *   需要确认的动作立刻失败并给出「换一个不需要确认的做法」的指引，而不是挂在那里等人。
 */
import { CliUsageError } from './errors.ts'
import type { PolicyProfile } from '@daluo/core'

export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk'

/** 命令行可取值（`--permission-mode` 的 choices；与 `permissionModeOf` 单一来源）。 */
export const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk']

/**
 * 解析 `--permission-mode` 的取值。**缺值 / 非法值一律 fail loud（exit 42）**，不静默回落——
 * 退回缺省会让「我明明写了 bypass 怎么还问我」成一个查不出的谜。
 */
export function permissionModeOf(raw: string | undefined): PermissionMode | undefined {
  if (raw === undefined) return undefined
  const v = raw.trim()
  if (v === '') throw new CliUsageError(`--permission-mode 需要取值：${PERMISSION_MODES.join(' | ')}`)
  if ((PERMISSION_MODES as readonly string[]).includes(v)) return v as PermissionMode
  throw new CliUsageError(`未知 --permission-mode：'${v}'（只认 ${PERMISSION_MODES.join(' | ')}）`)
}

/**
 * **模式 → 策略旋钮**（2026-11-25，一处决定；`setupSession` 只消费它）。
 *
 * 为什么抽成纯函数：`--permission-mode` 的语义散在 `cli-shared` 的三四个 `模式 === ...` 三元里时，
 * 只靠**源码子串断言**能验「代码还在」，验不了「语义配对了」——`dontAsk` 第一版就栽在这里：
 * 它保留了 env 缺省档 `danger-full`，而 danger-full 下 policy **根本不产生 ask** ⇒ 这一档形同虚设。
 * 抽出来之后，每条语义都是一次纯函数调用，判据可以直接喂输入看输出。
 *
 * 语义（逐档写清，别靠猜——**以这里的实现为准**，注释与实现分叉过一次，见下）：
 * - `default` = **完全按 env**（`DALUO_PROFILE` + `DALUO_DANGER`），本档不改任何东西；
 * - `acceptEdits` = `workspace` + 文件写自动（`dangerOn` 不因它而变）；
 * - `bypassPermissions` = **危险模式**（不挂 Guardian + 档位钉 `danger-full`）+ 不问；
 * - **`dontAsk` = 只拒不问，且不改档位**（档位照 env，`dangerOn` 照 env）。
 *   这是换过一版的定案：第一版保留 env 档 → 被批「env 缺省 `danger-full` 几乎不产生 ask ⇒ 形同虚设」；
 *   第二版缺省改 `workspace` → 被批「`workspace` + OS 沙箱可用时 bash 自动放行并可写 ⇒ 与『直接拒』相反、
 *   等于静默放宽」。两条批评指向同一件事：**这一档不该同时承担改档职责**——只承诺「不弹」：
 *   本来要问的直接拒，本来不问的照常放行。CI 的正确用法是**组合**
 *   `DALUO_PROFILE=read-only --permission-mode dontAsk`（见 `spec/policy.md` 演进节）。
 * - **`plan` 不改档位**（只读由计划模式的护栏负责），只把 `planMode` 置 always；它的**实现阶段**沿用 env 档。
 */
export interface ModePolicyKnobs {
  profile: PolicyProfile
  /** 危险模式（不挂 Guardian + 档位钉 danger-full）。 */
  dangerOn: boolean
  autoApproveEdits: boolean
  autoApproveAsks: boolean
  autoDenyAsks: boolean
  /** `plan` 档：无条件进计划模式。 */
  planModeAlways: boolean
}

/** `env` 是**已经解析好**的两个 env 事实（`parseProfileEnv` / `dangerModeFromEnv` 的产物）。 */
export function policyKnobsOf(
  mode: PermissionMode | undefined,
  env: { profile: PolicyProfile; danger: boolean },
): ModePolicyKnobs {
  const 无 = { autoApproveEdits: false, autoApproveAsks: false, autoDenyAsks: false, planModeAlways: false } as const
  switch (mode) {
    case 'bypassPermissions':
      return { profile: 'danger-full', dangerOn: true, ...无, autoApproveAsks: true }
    case 'dontAsk':
      /**
       * **`dontAsk` 只改「问」的行为，不改档位**（与 CC 同名档一致）。
       *
       * 这条定案换过一版，两轮独立审查各批了半个方向，记在这里免得又漂：
       * - 第一版：保留 env 档 ⇒ 被批「env 缺省是 danger-full，那一档几乎不产生 ask ⇒ 这一档形同虚设」；
       * - 第二版：缺省改成 `workspace` ⇒ 被批「workspace + OS 沙箱可用时 bash 自动放行并可写工作区
       *   ⇒ 与『直接拒』的承诺相反，等于**静默放宽**」。
       * 两条批评指向同一件事：**`dontAsk` 不该同时承担「改档」的职责**。档位是用户的选择（env / 别的档），
       * 这一档只承诺「不弹」——本来要问的动作直接拒；本来不问（按档放行）的照常放行。
       * CI 里的正确用法因此是**组合**：`DALUO_PROFILE=read-only --permission-mode dontAsk`
       * （= 只读 + 不弹，正是 wave 可复用审查 workflow 的形状）。
       */
      return { profile: env.profile, dangerOn: env.danger, ...无, autoDenyAsks: true }
    case 'acceptEdits':
      return { profile: 'workspace', dangerOn: false, ...无, autoApproveEdits: true }
    case 'plan':
      return { profile: env.profile, dangerOn: env.danger, ...无, planModeAlways: true }
    case 'default':
      // `default` = **完全按 env**（`DALUO_PROFILE` + `DALUO_DANGER`）——这是这个档名的本意，
      // 也是 spec 的表述。第一版写成 workspace，会**放宽**用户显式给的 `DALUO_PROFILE=read-only`。
      return { profile: env.danger ? 'danger-full' : env.profile, dangerOn: env.danger, ...无 }
    case undefined:
      return { profile: env.danger ? 'danger-full' : env.profile, dangerOn: env.danger, ...无 }
  }
}


/**
 * **哪些「问人」的通道要挂**（2026-11-25，Claude Code 独立审查补的一条）。
 *
 * 为什么单独抽出来：`--permission-mode` 的「不弹」不只作用于 policy 的 `问()`。装配层还有**三条侧路**
 * 自己会弹，且都不经 policy：
 * - `doomLoopConfirm`：重复调用检测（拦「白跑」，不是安全）；
 * - `guardianConfirm`：Guardian 判 review 时当场问人；
 * - `escalate` 工具：它内部调 `askUser` 升档。
 *
 * 只把 policy 的 `问()` 关掉、却留着这三条，用户会看到「说好不弹还是弹了」。三条的语义并不相同，
 * 所以不写成「一个布尔」，而是各给一条——将来某档要单独放开哪条（例如 dontAsk 仍想留 Guardian 只读核对），
 * 改这里一处即可。**CUA 的同意通道同理**（`cuaConsent`），由装配层按 `autoDenyAsks` 决定接不接。
 */
export function confirmChannelsOf(
  knobs: Pick<ModePolicyKnobs, 'autoApproveAsks' | 'autoDenyAsks'>,
  hasConfirm: boolean,
): { doomLoop: boolean; guardian: boolean; escalate: boolean; cua: boolean } {
  // `bypassPermissions`（autoApproveAsks）：全部不挂——本来就不问，挂了只会白等一下
  //（而且它同时把档位钉成 danger-full，Guardian 那一整块在装配层根本不会出现）。
  // `dontAsk`（autoDenyAsks）：全部不挂——问不出去，挂了就等于「说好不弹还是弹」。
  // 三条各给一个字段（不是合成一个布尔）：将来某档若要单独放开一条（例如 dontAsk 仍想做只读核对），
  // 改这里一处即可，不用回头拆一个被压扁的开关。
  const 挂 = hasConfirm && !knobs.autoApproveAsks && !knobs.autoDenyAsks
  return { doomLoop: 挂, guardian: 挂, escalate: 挂, cua: 挂 }
}
