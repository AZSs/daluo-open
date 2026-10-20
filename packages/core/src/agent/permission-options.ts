/**
 * 权限选项的投影与解析（`spec/permission-response.md` 决策 1）——**纯函数，不碰 IO**。
 *
 * **缺口**：`ask/requested` 事件此前只带 `question` 文本，于是「这次确认该给哪几个按钮」只能由
 * **呈现方猜**（UI 写死「允许/拒绝」）。而**哪几个选项合法是请求方（policy）才知道的事**：
 * 同一个「确认」在 `ask.paths` 命中、profile 降级、`plan` 只读约束下**该给的选项不同**——
 * 在 `plan` 只读约束下给一个「本会话总是允许」，就是**把一道临时约束永久关掉**。
 *
 * 参考实现把这件事做成「请求方声明 + 纯函数投影」（`ZCode/.../bootstrap/src/permission-options.ts:37-102`），
 * 且**效果预置在选项里**（`zcodePermissionOptionSchema` 的 `response` 字段）——呈现方回 `optionId` 即可，
 * 不必知道 `allowSession` 是什么意思。本模块对齐这两条。
 *
 * **第三档「写进设置」**（`allow-persist`，刀67b）：参考的做法是 `allow_project` + `permissionUpdates`
 * 把这一次批准落成一条规则。daluo 的对应物是**用户设置** `permission.rules`（刀66 的读侧）——
 * 本模块只把**那条规则预置进选项**（`rule` 字段），落盘在通道那一侧（它才知道设置文件在哪）。
 * 与参考的差别：`permissionUpdates` 是一组"更新"，本仓只有一条规则（规则表的能力边界，
 * 见 `agent/permission-rules.ts` 的四个匹配维度）。
 */
import { 规则描述, type PermissionRule } from './permission-rules.ts'

/** 选项 id（闭集：未知 id **不是**一个选项）。 */
export type PermissionOptionId = 'allow-once' | 'allow-session' | 'allow-persist' | 'modify' | 'deny'

/**
 * 风险档（`spec/permission-response.md` 演进 S-03）——闭集**逐字对齐**参考的 wire 枚举
 * （`ZCode/packages/shared/src/zcode-protocol/index.ts:930`），由**请求方声明**。
 *
 * `low` 当前**无生产者**（如实记）：只读确认不产生 ask（自动放行了）；留着它是为了与
 * 参考闭集逐字对齐——未来接入工具能力声明（参考 `permission/service.ts:540` 那条路）才有处可落。
 */
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical'

/**
 * 选中一个选项的**效果**（预置在选项里，不由呈现方解释）。
 *
 * 三个放行方向**必须分开**，混成一个 `allow` 就再也分不出「这个按钮的语义是什么」：
 * `allow` 放这一次；`allow-session` 要写会话账本（决策 3）；`modify` 要带一个改写后的输入继续
 * （决策 2，**且必须重过 policy**）。
 *
 * `allow-persist`（刀67b）是第四个方向：**这一次照放，同时把那条规则写进用户设置**
 * （`permission.rules`）——于是"批准一次"变成"以后都不问"。规则**预置在选项里**
 * （`rule` 字段）：写什么由**请求方**（policy，它才知道这次的事实）决定，通道只负责落盘，
 * 不替它推导规则（同「效果预置在选项里」的纪律）。
 */
export type PermissionEffect =
  | { kind: 'allow' }
  | { kind: 'allow-session' }
  | { kind: 'allow-persist'; rule: PermissionRule }
  | { kind: 'modify' }
  | { kind: 'deny' }

export interface PermissionOption {
  optionId: PermissionOptionId
  label: string
  description?: string
  effect: PermissionEffect
}

/**
 * 投影的输入 = **请求方的声明**（policy 按触发原因填）。
 *
 * `可会话记忆` 为假的两处（`plan` 只读约束、交互式终端）都有实证理由：
 * ①`plan` 是**更强的临时约束**——用户这一轮明确要只读，不该被一个按钮掀翻；
 * ②交互式终端「每次调用都是不同代码」——参考的原文理由是「持久规则不是『记住这次决定』，
 * 而是**把这道确认永久关掉**」（`permission-options.ts:56-59`），会话语义在这里同样是假的。
 *
 * `允许改写` 也只由请求方声明：改后批准的价值在「把一条具体命令改成安全的那条」（`bash`），
 * 对 `write`/`edit` 来说「改写输入」= 用户手改文件内容，呈现面做不了、语义也含糊。
 */
export interface PermissionOptionInput {
  /** 这次确认能否被「本会话总是允许」记住。 */
  可会话记忆: boolean
  /** 这次确认是否允许「改后批准」。 */
  允许改写: boolean
  /**
   * 这次确认的风险档（`spec/permission-response.md` 演进 S-03）——**请求方声明**。
   *
   * **`critical` ⇒ 砍掉 `allow-session`**（即使 `可会话记忆: true`）：critical 的确认与
   * `plan` 只读同构——给一个「本会话总是允许」就是把一道**不该被记住**的确认永久关掉。
   * 于是「critical 机械地不可能制造会话授予」是**选项表**保证的，不靠执行侧记得。
   * 缺省（没声明档）⇒ **不裁任何档**：不替请求方发明风险档，与「不发明会话语义」同一条纪律。
   */
  风险档?: RiskLevel
  /**
   * 这次确认**可以被记住**时要写进设置的那条规则（刀67b）——**请求方声明**，与 `可会话记忆`
   * 分开：能"本会话记住"不等于能"永久记住"（例如交互式终端在两者上都为假）。
   *
   * 只在**规则可表达**的地方才给（`bash` 的命令前缀、跨根读的目录前缀）。给不出一个说得清范围的规则时
   * **不给这一档**——一个按钮的语义就是「以后都不问」，范围说不清就不该有它（不是"留个缺省"）。
   */
  持久规则?: PermissionRule
}

/**
 * 选项投影（**唯一一处**决定「给哪几个按钮」）。顺序即呈现顺序。
 * 返回值至少一项（`deny` 恒在）——协议上不许出现「没有按钮」的确认条。
 */
export function permissionOptionsFor(input: PermissionOptionInput): PermissionOption[] {
  const 选项: PermissionOption[] = [
    { optionId: 'allow-once', label: '允许一次', effect: { kind: 'allow' } },
  ]
  if (input.可会话记忆 && input.风险档 !== 'critical') {
    选项.push({
      optionId: 'allow-session',
      label: '本会话总是允许',
      description: '本会话内不再询问这个工具（进程结束即失效，随时可在本会话授予里撤销）',
      effect: { kind: 'allow-session' },
    })
  }
  // 「写进设置」那一档（刀67b）：紧挨着「本会话总是允许」（同一个"以后别问"的方向，只是活得更久）。
  // `critical` 与它无关——档位只裁会话授予（见上），而持久规则**不可能**由 critical 产生，
  // 因为请求方只在普通档给 `持久规则`（policy 侧的事实，不是这里再判一次）。
  if (input.持久规则 !== undefined) {
    选项.push({
      optionId: 'allow-persist',
      label: '总是允许（写进设置）',
      description: `写进设置 permission.rules：${规则描述(input.持久规则)}——用户级、跨项目，删掉那条即可撤销`,
      effect: { kind: 'allow-persist', rule: input.持久规则 },
    })
  }
  if (input.允许改写) {
    选项.push({
      optionId: 'modify',
      label: '改后批准',
      description: '用一个改写后的输入继续；改写后的输入会重新过一遍权限判定',
      effect: { kind: 'modify' },
    })
  }
  选项.push({ optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } })
  return 选项
}

/**
 * 应答的**唯一解析处**：`optionId` → 效果。
 *
 * 未知 id 返回 `undefined`（**不猜**）：调用方必须按「拒」收尾。
 * 把未知 id 当成某一档放行，就是让**拼错一个字符串**变成一次授权。
 */
export function effectOfOption(
  options: readonly PermissionOption[],
  optionId: string,
): PermissionEffect | undefined {
  return options.find((o) => o.optionId === optionId)?.effect
}

/** 解析后的应答（**唯一形态**：执行侧只看这个，不看原始 `AskDecision`）。 */
export type ResolvedPermission =
  | { kind: 'allow' }
  | { kind: 'allow-session' }
  /** 这一次照放，**同时**要把 `rule` 写进设置（落盘由通道那一侧做，见 `PermissionEffect`）。 */
  | { kind: 'allow-persist'; rule: PermissionRule }
  | { kind: 'modify'; input: unknown }
  | { kind: 'deny'; reason?: string }

/**
 * 应答的**唯一解析处**：原始应答 → `ResolvedPermission`。
 *
 * 返回 `undefined` = **无效应答**（未知 `optionId` / 只喊了 `modify` 却没带改写输入）。
 * 调用方必须把「无效应答」与「用户拒绝」**分开处理**：无效应答不落 `ask/answered`、
 * 让这次询问继续等着（答错一次不该消耗掉这次询问，也不该把「客户端答错了」记成一条决定）。
 */
export function resolvePermissionAnswer(
  options: readonly PermissionOption[],
  decision: { allow?: boolean; optionId?: string; modifiedInput?: unknown },
): ResolvedPermission | undefined {
  if (decision.optionId === undefined) {
    // 旧客户端（`askUser` 那条路）：只回布尔。**不猜会话语义**——那条路没有选项可解析，
    // 把「一次允许」当会话授予用就是一个名不副实的按钮（对齐参考的 legacy 投影纪律）。
    return decision.allow === true ? { kind: 'allow' } : { kind: 'deny' }
  }
  const effect = effectOfOption(options, decision.optionId)
  if (effect === undefined) return undefined // 认不出的 id：不猜（拼错一个字符串不许变成一次授权）
  if (effect.kind !== 'modify') return effect
  // 改后批准**必须带**改写后的输入：只喊了 `modify` 却没给输入 ⇒ 不是一次有效应答
  if (decision.modifiedInput === undefined) return undefined
  return { kind: 'modify', input: decision.modifiedInput }
}
