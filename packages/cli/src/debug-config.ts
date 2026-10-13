/**
 * `/debug-config` 的渲染（`TODO.md` 的 `G8-09`，`spec/b1-cli.md` 演进节）：打印**本次会话的生效配置**。
 *
 * 为什么要有：配置分散在 env / 用户设置 / 装配三者——「我这次到底用的哪个模型、什么档位、有没有定价、
 * 预算多少」此前**只能靠回忆**（或者去翻 `daluo doctor` 与 `usage` 各自的输出）。上游的 `/debug-config`
 * 就是这一格；本仓的对应物是**一次把生效值摊开**。
 *
 * **纯函数**（可单测）：输入是一份快照，输出是给人看的一段文本。**不读环境、不碰 IO**。
 */

export interface ConfigSnapshot {
  /** 本次实际用的模型（`llm.model`）。 */
  model: string
  /** 权限档（`read-only` / `workspace` / `danger-full`）。 */
  profile: string
  /** 定价表（`spec/pricing.md`）：没配就没有——成本列与 `maxCost` 都不可用。 */
  pricing?: { currency: string; models: number }
  /** 运行预算（`spec/budget.md`）；未设的维度不出现。 */
  budget: { maxTurns?: number; maxTokens?: number; maxCost?: number; maxDurationMs?: number }
  /** 压缩预算（`spec/compaction.md`）。 */
  compact: { contextWindowTokens: number; keepMessages: number }
  /** 计划模式档（`spec/plan-mode.md`）。 */
  planMode: string
  /** 目标模式（`spec/a2-plan-goal.md`）：缺省 off。 */
  goalMode: boolean
  /** 项目规范（`AGENTS.md` / `CLAUDE.md`）本次是否读到。 */
  projectDocs: boolean
}

/** 预算 → 一行（只列**设过**的维度；一个都没设 = `无上限`）。 */
function 预算行(b: ConfigSnapshot['budget']): string {
  const 段: string[] = []
  if (b.maxTurns !== undefined) 段.push(`maxTurns=${b.maxTurns}`)
  if (b.maxTokens !== undefined) 段.push(`maxTokens=${b.maxTokens}`)
  if (b.maxCost !== undefined) 段.push(`maxCost=${b.maxCost}`)
  if (b.maxDurationMs !== undefined) 段.push(`maxDurationMs=${b.maxDurationMs}`)
  return 段.length === 0 ? '无限制' : 段.join(' / ')
}

/** 生效配置 → 给人看的一段文本。键名对齐、每行一条（便于扫）。 */
export function describeConfig(c: ConfigSnapshot): string {
  const 定价 = c.pricing === undefined
    ? '未配（成本列不出现；maxCost 会在装配期报错）'
    : `${c.pricing.currency} · ${c.pricing.models} 个模型有价`
  return [
    '生效配置：',
    `  模型        ${c.model}`,
    `  权限档      ${c.profile}`,
    `  定价        ${定价}`,
    `  运行预算    ${预算行(c.budget)}`,
    `  上下文窗口  ${c.compact.contextWindowTokens}（保留 ${c.compact.keepMessages} 条）`,
    `  计划模式    ${c.planMode}`,
    `  目标模式    ${c.goalMode ? 'on' : 'off'}`,
    `  项目规范    ${c.projectDocs ? '已读' : '未读到'}`,
    '',
  ].join('\n')
}
