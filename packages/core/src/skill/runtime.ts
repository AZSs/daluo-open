/**
 * 一次 run 内的技能运行时（`spec/builtin-skills.md` §3 / §4）。
 *
 * 两个能力都**由宿主注入**，core 不自己造：
 * - `grants`：技能声明的 `allowed-tools` 落到这里，policy 用同一个对象的 `snapshot()` 取规则；
 *   run 结束由宿主 `clear()`。
 * - `exec`：正文插值的命令执行器。必须是与 `bash` 工具**同一套审批/沙箱**的那条路径——
 *   core 不提供直连 `child_process` 的默认实现（那等于给 SKILL.md 作者一条免检执行通道）。
 */
import type { SkillFacts } from './hooks.ts'
import type { SkillCommandExecutor } from './interpolate.ts'
import type { SkillGrants } from './grant.ts'

export interface SkillRuntime {
  readonly grants?: SkillGrants
  readonly exec?: SkillCommandExecutor
  /** 钩子可见的运行时事实（`spec/skill-hooks.md`）；缺省按「不确定」处理。 */
  readonly facts?: SkillFacts
}
