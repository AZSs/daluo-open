/**
 * **档的工具面闸门**（`spec/agent-profiles.md`）：白名单 → 过滤谓词 + 各道门的开关。
 *
 * 为什么从 `runner.ts` 抽出来：那一个文件已经贴着源码预算上限，而这里全是**纯判定**——不看 IO、
 * 不看上下文，只把「名单」翻译成「哪些工具可见 / 哪几道门还算数」。抽出的触发条件本来就写在账本
 * notes 里（「下次再往 runner 加工具面收窄相关逻辑」），2026-11-13 加档的**技能面白名单**正是那次。
 *
 * 白名单必须在 runner 这一层生效而不是让装配方只收窄 `input.tools`：工厂工具（`subagent` /
 * `workflow` / `goal` / `skill` / `team` …）是 runner 按开关随后注册的，装配方看不见它们——只在上游
 * 收窄，「这个 agent 只能读」的档仍然拿得到派子代理、改文件的手段，而那是安全面。
 */
import { GOAL } from './tools/names.ts'

export interface 工具面 {
  /** `undefined` = 不收窄（逐字同改动前）。 */
  readonly 允许集: ReadonlySet<string> | undefined
  /** 这个名字在这一档的模型面上可不可见（`restrict` 谓词与完成门共用同一份判定）。 */
  readonly 可见: (name: string) => boolean
  /** 目标模式：有活跃目标就必须显式表态，**用户显式开启**（缺省关）。档没给 `goal` ⇒ 不要求表态。 */
  readonly goalMode: boolean
  /** 验证核验：改过非文档文件就要有成功通过的验证命令（缺省开，与目标模式解耦）。 */
  readonly verifyGate: boolean
  /** 完成门总闸（两条子门任一开会挂 `completion-guard` 步）。 */
  readonly completionGate: boolean
}

export function 工具面闸门(input: {
  toolAllowlist?: readonly string[]
  requireGoalCompletion?: boolean
  requireVerifiedCompletion?: boolean
}): 工具面 {
  const 允许集 = input.toolAllowlist === undefined ? undefined : new Set(input.toolAllowlist)
  const 可见 = (name: string): boolean => 允许集 === undefined || 允许集.has(name)
  // 档没给 goal 工具 ⇒ 不要求表态（同 `verify_work` 的「不能要求 harness 提供不了的手段」）
  const goalMode = input.requireGoalCompletion === true && 可见(GOAL)
  const verifyGate = input.requireVerifiedCompletion !== false
  return { 允许集, 可见, goalMode, verifyGate, completionGate: goalMode || verifyGate }
}
