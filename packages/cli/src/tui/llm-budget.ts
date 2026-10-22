/**
 * 壳里那份「**会话当前那一家**」的压缩预算镜像（`spec/tui.md` 刀53 + 刀92）。
 *
 * 为什么值得单独一个文件（而不是留在 `app.ts` 里）：
 *
 * ① **它是一条真状态**（跨家换模型要跟着换），而 `app.ts` 贴着 800 行红线——把「预算镜像 + 从它派生的
 *    三个读数」收成一处，比在账本上给它入账更治本；
 * ② **窗口 / 保留 / 阈值 / 摘要来源都从同一份 `SessionCompactBudget` 派生**，散在 `app.ts` 里时
 *    曾经被手挑成 `{messages, tokens}` 的副本——那份副本加字段没人跟着改，漂过三次
 *    （`keepTokens`、`reserveOutputTokens`/`bufferTokens`、以及刀92 自己这次）。派生只有一处才不会漂。
 *
 * **真相不在这里**：会话日志（`session/model-changed`）与装配方那份 `llm` 才是真相；
 * 壳只需要知道「状态栏与 `/context` 该显示哪个」，所以镜像就是够用的最小值。
 */
import { useState } from 'react'

import type { SessionCompactBudget } from '@daluo/core'

import { 压缩读数 } from './usage-panel.ts'

/** 一份预算镜像 + 它派生出来的读数（`app.ts` 的装配面）。 */
export interface LlmBudgetMirror {
  /** 状态栏/`/status` 用的**窗口**（`ctx 17k/1.0M` 的那个分母）。 */
  窗口: number
  /** `/context` 面板要的读数（阈值 / 保留窗口 / 摘要来源）——**每次现算**，它是纯函数。 */
  读数: () => { 阈值: number; 保留: { messages: number; tokens: number }; 摘要: 'rule' | 'llm' }
  /** 换模型之后由 `panels` 推回来（`ModelSwitchResult` 带回**整份**预算）。 */
  换预算: (next: { compact: SessionCompactBudget }) => void
}

/**
 * `useState` 的薄封装：**只有一处状态**（整份预算），其余全是派生的。
 *
 * 刻意不暴露「预算对象」本身——一旦有人拿它去拆字段，就又开始手挑副本了；
 * 要用别的字段就加进 `读数()`（那时会有人问「它从哪来」，而不是在别处悄悄复制一份）。
 */
export function useLlmBudget(初始: SessionCompactBudget): LlmBudgetMirror {
  const [预算, set预算] = useState<{ compact: SessionCompactBudget }>({ compact: 初始 })
  return {
    窗口: 预算.compact.contextWindowTokens,
    读数: () => 压缩读数(预算.compact),
    换预算: set预算,
  }
}
