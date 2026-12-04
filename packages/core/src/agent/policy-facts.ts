/**
 * **权限档 / 沙箱事实**（2026-11-25，对齐 codex 的 `sandbox_mode/*.md` 与 `approval_policy/*.md`）。
 *
 * 为什么要有：模型此前**完全不知道**自己跑在哪个档位、bash 有没有被沙箱包住——它只能靠「被拒了」倒推。
 * 后果是两种都很贵的行为：① 以为无约束，写出越界命令再撞墙重试；② 以为处处要问，把本来会放行的动作
 * 拆成一堆小步绕路。上游把这件事写进**每轮可见的说明**（codex：`Filesystem sandboxing defines which
 * files can be read or written…`；`Approval policy is currently …`）。
 *
 * **为什么不进静态 system**（本仓的取舍，与 `spec/system-prompt.md` 一致）：档位会**会话内变**
 * （TUI `/danger`、Web 权限档芯片落 `policy/profile` 事件）——写进静态前缀等于每次切档炸一次缓存。
 * 所以走**动态 context 块**（`[context:policy]`，与 date/workspace 同一机制，逐字去重）。
 *
 * 数据来源是**装配层的同一份事实**（`DecisionAssembly` provide 这个 service，`request-step` 每轮读）：
 * 不另算一份，免得「页面显示的档」与「policy 实际用的档」漂成两个真相。
 */
import type { PolicyProfile } from './policy.ts'
import { EDIT, MULTIEDIT, WRITE_FILE } from './tools/names.ts'
import { sandboxAvailability } from './tools/sandbox.ts'

/** cordis service 名（与 `EXTERNAL_HOOKS_SERVICE` 同款：装配层 provide，request-step get）。 */
export const POLICY_FACTS_SERVICE = 'policyFacts'

export interface PolicyFacts {
  /** **当下生效**的档（`getProfile()` 的读数，不是装配期快照）。 */
  profile: PolicyProfile
  /** bash 是否请求了 OS 沙箱（`enableBashSandbox`）。 */
  sandboxRequested: boolean
  /** 本平台可用后端；`none` = 无 OS 隔离。 */
  sandboxBackend: string
  /** 后端档位：`full` / `partial` / `none`。 */
  sandboxEnforcement: string
  /** `--permission-mode bypassPermissions`：确认口直接放行。 */
  autoApproveAsks?: boolean
  /** `--permission-mode acceptEdits`：工作区内文件写不再逐次确认。 */
  autoApproveEdits?: boolean
  /** `--permission-mode dontAsk`：**只拒不问**——需要确认的动作直接拒，不会等人。 */
  autoDenyAsks?: boolean
}

/** 从 policy 配置算一份事实（装配层调一次，闭包里每轮调它的返回值）。 */
export function computePolicyFacts(input: {
  profile?: PolicyProfile
  getProfile?: () => PolicyProfile
  enableBashSandbox?: boolean
  autoApproveAsks?: boolean
  autoApproveEdits?: boolean
  autoDenyAsks?: boolean
}): PolicyFacts {
  const av = sandboxAvailability()
  return {
    profile: input.getProfile?.() ?? input.profile ?? 'danger-full',
    sandboxRequested: input.enableBashSandbox !== false,
    sandboxBackend: av.backend,
    sandboxEnforcement: av.enforcement,
    ...(input.autoApproveAsks === true ? { autoApproveAsks: true } : {}),
    ...(input.autoApproveEdits === true ? { autoApproveEdits: true } : {}),
    ...(input.autoDenyAsks === true ? { autoDenyAsks: true } : {}),
  }
}

/**
 * 这一轮的 `[context:policy]` 正文。**短**（每轮都发）：只写「会不会自动放行 / 会不会问你 / 墙在哪」，
 * 不复述规则表（那份在 policy 与 `/permissions` 面板里）。
 */
export function policyContextText(f: PolicyFacts, hasConfirmChannel: boolean): string {
  const 行: string[] = []
  const 隔离 = f.sandboxBackend === 'none' || !f.sandboxRequested
    ? '**无 OS 隔离**（bash 裸跑，只有 policy 层约束）'
    : `${f.sandboxBackend}（enforcement=${f.sandboxEnforcement}）：bash 在沙箱内跑，沙箱外写被 OS 拒`
  行.push(`权限档：${f.profile}`)
  行.push(`沙箱：${隔离}`)
  if (f.autoDenyAsks === true) {
    // `dontAsk` 必须单独说：沉默地按 workspace 档描述会让模型以为「问一下就能过」，于是反复撞同一堵墙。
    // 放在 approve **之前**：两开关同给时 policy 取保守（deny 生效），文案必须一致，否则模型读到相反的指引。
    行.push('确认：**不会弹、直接拒**（dontAsk）——需要人批的动作立刻失败，不会有人来批；'
      + '被拒就换一个不需要确认的做法，别原样重试。')
  } else if (f.autoApproveAsks === true) {
    行.push('确认：**不会弹确认**（bypassPermissions）——所有走到确认口的动作直接放行；硬墙仍在（跨根写拒、凭据类文件拒、你自己配的禁命令拒）。')
  } else if (f.profile === 'danger-full') {
    行.push('确认：规则放行即自动执行（缺省档就是这档）；跨根读会问一句，跨根写拒；'
      + '危险命令一律不问（`rm -rf` / 关机也在内——完全放开档不做命令内容判定）。')
  } else if (f.profile === 'workspace') {
    行.push('确认：只读安全命令自动；副作用命令只在 OS 沙箱可用时自动，否则会问你。')
  } else {
    行.push('确认：只读安全命令自动，其余副作用动作都会问你。')
  }
  if (f.autoApproveEdits === true) 行.push(`文件写：工作区内的 ${WRITE_FILE}/${EDIT}/${MULTIEDIT} 不再逐次确认；bash 与外部工具照旧。`)
  if (f.autoDenyAsks === true) {
    行.push('确认通道：**不适用**（dontAsk 下不产生人工确认——原本要问的直接拒；被拒不是「没人答」，是这一档的确定行为）。')
  } else if (f.autoApproveAsks === true) {
    行.push('确认通道：不适用（bypassPermissions 下不产生确认，也就没有「等人批」这一步）。')
  } else {
    行.push(hasConfirmChannel
      ? '确认通道：有（会真的弹给人）；被拒时读理由换做法，不要原样重试。'
      : '确认通道：**没有**（headless/CI）——需要人批的动作会按 fail-safe 直接拒，别指望它放行。')
  }
  return 行.join('\n')
}
