/**
 * 沙箱规格的**单一构造点**（issue #56）。
 *
 * **要解决的问题**：`readOnlyRoots` 参与了 policy 的可及根判定，却没进沙箱输入 —— 而 bwrap 是白名单式
 * （只绑 workspace），技能目录在命名空间里**根本不存在** ⇒ 策略说「可读」、grep/glob 报「没有这个文件」。
 * 沙箱规格此前在 policy 里有 6 处内联字面量，这里收成一处：加字段/改名只改一份。
 */

/** 沙箱输入形状（`tools/bash.ts` 与只读工具消费；字段缺省 = 不改执行层行为）。 */
export interface 沙箱规格输入 {
  workspace: string
  readOnly?: true
  readOnlyRoots?: readonly string[]
}

/**
 * 构造沙箱规格。
 * - `readOnly` 只在显式 `true` 时出现（缺省 = 可写档，与既有逐字等价）；
 * - `readOnlyRoots` **只在有根时**出现（不配置时不许多出字段——既有判据钉「逐字相同」）。
 */
export function 沙箱规格(
  workspace: string,
  readOnlyRoots: readonly string[] | undefined,
  opts: { readOnly?: boolean } = {},
): 沙箱规格输入 {
  return {
    workspace,
    ...(opts.readOnly === true ? { readOnly: true as const } : {}),
    ...((readOnlyRoots?.length ?? 0) > 0 ? { readOnlyRoots } : {}),
  }
}
