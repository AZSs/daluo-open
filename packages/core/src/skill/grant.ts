/**
 * 技能声明的**授权面**（`spec/builtin-skills.md` §3）：`allowed-tools` → `PermissionRule[]` 的运行时集合。
 *
 * 语义是 CC 的原义：**追加授权，不是限制自己**。一条 `bash(git diff*)` 让「跑 `git diff`」不再问，
 * 它不会让别的工具变成禁用——「加载后不许用某工具」是 `disallowed-tools` 的事（仍只声明不强制）。
 *
 * 生命周期是**本次 run**：这里是进程内运行态，不落日志、不参与 fold。run 结束（或技能卸载）就清掉，
 * 所以它**不是**「这条命令永久免问」——那要写 `permission.rules`（设置里的持久规则）。
 */
import { 规范工具名 } from '../agent/tools/names.ts'
import type { PermissionRule } from '../agent/permission-rules.ts'

/**
 * 解析 `allowed-tools` 的声明：逗号分隔，每项 `tool` 或 `tool(prefix)`。
 *
 * 容错口径与 `解析权限规则` 一致：**坏项丢掉，不丢整张表**（手写坏的声明不该让技能整个不可用）。
 * 末尾的 `*` 是 CC 的写法（`bash(git diff*)`），去掉——本仓的 `prefix` 本身就是前缀匹配，
 * 留着 `*` 反而永远命中不了。
 */
export function 解析允许工具(声明: readonly string[]): PermissionRule[] {
  const 出: PermissionRule[] = []
  for (const raw of 声明) {
    const 项 = raw.trim()
    if (项 === '') continue
    const m = /^([A-Za-z0-9_-]+)(?:\((.*)\))?$/.exec(项)
    if (m === null) continue // 坏形状：丢掉这一项
    // 旧技能可能还写着 `read_file`/`write_file`（改名前的 CC 生态写法）：按规范名收进授权表。
    const tool = 规范工具名(m[1]!)
    const 前缀原文 = m[2]?.trim()
    const prefix = 前缀原文 === undefined || 前缀原文 === '' ? undefined : 前缀原文.replace(/\*+$/, '').trim()
    出.push({ action: 'allow', tool, ...(prefix === undefined || prefix === '' ? {} : { prefix }) })
  }
  // 去重（同一工具同一前缀写两遍没有意义），保留首次出现的顺序——判定按顺序读，结果稳定。
  const 见过 = new Set<string>()
  return 出.filter((r) => {
    const 键 = `${r.tool}\u0000${r.prefix ?? ''}`
    if (见过.has(键)) return false
    见过.add(键)
    return true
  })
}

/**
 * 一次 run 内的技能授权集合。
 *
 * **为什么按技能名索引**：同一个 run 里可能先后加载多个技能，释放时按技能名撤（不能整表清空——
 * 那会把另一个仍在生效的技能宣告的规则一起清掉）。
 */
export class SkillGrants {
  private readonly bySkill = new Map<string, readonly PermissionRule[]>()

  /** 技能加载时声明它的授权面；同名重复声明以**后声明**为准（同一 run 里重新加载同一技能）。 */
  declare(skill: string, 声明: readonly string[]): void {
    const 规则 = 解析允许工具(声明)
    if (规则.length === 0) this.bySkill.delete(skill)
    else this.bySkill.set(skill, 规则)
  }

  /** 撤掉某个技能声明的规则（技能卸载 / 该技能自己的生命周期结束时）。 */
  release(skill: string): void {
    this.bySkill.delete(skill)
  }

  /** run 结束：整表清空。 */
  clear(): void {
    this.bySkill.clear()
  }

  /** 当前生效的规则（给 policy 的 `rules` 取用；调用方负责与持久规则合并）。 */
  snapshot(): readonly PermissionRule[] {
    const 出: PermissionRule[] = []
    for (const 规则 of this.bySkill.values()) 出.push(...规则)
    return 出
  }
}

/**
 * **按会话隔离**的授权集合（`spec/builtin-skills.md` 落地状态：server 面）。
 *
 * 为什么需要它：server 的 policy 是**装配级缓存**（按活动根建一次），而 `/chat` 的 run 是一个请求一个。
 * 直接把 grants 放到 policy 闭包里 = 所有会话共用一份 ⇒ A 会话加载的技能会给 B 会话放行。
 * 所以规则按 `sessionId` 分桶，policy 判定时用**本次 pre-execution 的 sessionId** 去取。
 */
export class 会话技能授权 {
  private readonly bySession = new Map<string, SkillGrants>()

  /** 取某会话的授权集合（没有就建一个）。 */
  for(session: string): SkillGrants {
    let g = this.bySession.get(session)
    if (g === undefined) {
      g = new SkillGrants()
      this.bySession.set(session, g)
    }
    return g
  }

  /** 该会话的规则快照（policy 的 `rules` 取值函数用；没这个会话 = 空）。 */
  snapshot(session: string | undefined): readonly PermissionRule[] {
    if (session === undefined) return []
    return this.bySession.get(session)?.snapshot() ?? []
  }

  /** 丢掉某会话（会话结束 / run 收尾）；不传 = 全清。 */
  clear(session?: string): void {
    if (session === undefined) this.bySession.clear()
    else this.bySession.delete(session)
  }
}
