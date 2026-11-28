/**
 * **系统纠正条的识别**（`D-25`，2026-11-28 用户口径 A）。
 *
 * ## 背景
 *
 * 计划模式守卫（`plan-guard.ts`）、完成门（`completion-guard.ts`）、拒绝回环守卫
 * （`denial-guard.ts`）都会**以 `message/user` 事件追加一条纠正**，前缀 `[system 纠正]` ——
 * 因为模型需要一条"用户口吻"的输入才会收尾。
 *
 * ## 问题
 *
 * 界面照 `message/user` 渲染 ⇒ 它显示成**用户气泡**，用户会以为是自己打的字
 * （真实现场：用户看到「[system 纠正] 你在计划模式已连续 8 轮…」后问「为什么会自己输入系统提示词」）。
 *
 * ## 口径（用户选的 A）
 *
 * **保留可见**（用户要知道系统在纠偏、也解释了"它为什么突然收尾"），但**不冒充用户**：
 * 渲染成居中的灰条「系统 · …」。
 */
const 前缀 = '[system 纠正]'

/** 这条用户消息其实是 harness 注入的纠正吗？ */
export function 是系统纠正(文本: string): boolean {
  return 文本.trimStart().startsWith(前缀)
}

/** 去掉前缀后的正文（渲染用；没有前缀就原样返回）。 */
export function 纠正正文(文本: string): string {
  const 去空 = 文本.trimStart()
  // 两侧都收：渲染时不需要首尾空白（用户原话的**内部**空白不动）
  return (去空.startsWith(前缀) ? 去空.slice(前缀.length) : 去空).trim()
}
