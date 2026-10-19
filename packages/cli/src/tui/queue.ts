/**
 * 回合跑着的时候**排队**（刀60）：`spec/tui.md` 刀60 条。
 *
 * 现场是：一轮跑起来（工具在跑、流在流），用户在输入区打了下一句话、回车——**屏上什么都没发生**。
 * 改前 `app.ts` 的 `submit` 第一句就是 `if (!text || busy) return`：静默丢掉。这比拒绝更糟，
 * 因为用户看不到任何回执，只会再打一遍（然后这一遍也丢掉）。
 *
 * 参考 `claudecode` 的队列（跑着时回车 = 排队、本轮结束依次发出）。本仓只借**语义**：
 * ① **FIFO**，一条一轮（不是一个回合里塞多句——那会改掉「一轮 = 一次用户输入」的日志形状）；
 * ② 队列**只在内存里**，进程退出即散（没有跨会话的草稿队列这回事）；
 * ③ 排队的那条**等它真发出时**才进输入历史（否则 `Ctrl+R` 里会出现一句「从来没发过」的话）。
 *
 * 为什么纯函数 + 单独文件：`app.ts` 贴着 800 行预算，而「排队这件事」的规则（上限、出队、那一行
 * 读数怎么裁）与 React 无关——放纯函数层才能把「满了怎么办」「发完一条之后剩什么」测干净。
 *
 * **两条接线纪律**（都写在 `app.ts` 的 `发出` / `跑完一条` 上，理由记在这里）：
 * ① 「发出一个回合」**不许判 `busy`**：`跑完一条` 是在 `props.run(...).then` 里跑的，那里闭包中的
 *    `busy` 还是上一轮的 `true`——在发出函数里再判一次，队列就永远发不出去。
 * ② 命令（`/xxx`）与 `!` 本机命令**不占 `busy`**，所以它们发完要**立刻**看队列的下一条；
 *    否则排着的第二条命令要等「下一轮」，而那一轮不存在（本轮马上就结束了）。
 */

import { clipToWidth, displayWidth } from './text-width.ts'

/**
 * 队列上限。**为什么要上限**：这不是持久队列，攒几百条只会让用户以为「排上了」——
 * 而实际上他会先按 Ctrl+C 两次退出。20 条足够「跑一轮的时候把接下来几步想清楚」，
 * 再多说明该等这一轮跑完。
 */
export const MAX_QUEUE = 20

/** 队列状态（不可变：入队/出队都返回新对象，React 才看得见变化）。 */
export interface QueueState {
  readonly items: readonly string[]
}

export const emptyQueue: QueueState = { items: [] }

export type EnqueueResult =
  | { kind: 'queued'; queue: QueueState; position: number }
  | { kind: 'full'; queue: QueueState }

/** 入队（尾部）。满了**不丢老的**、也不覆盖新的——原样返回并如实说 `full`。 */
export function enqueue(queue: QueueState, text: string): EnqueueResult {
  const 句 = text.trim()
  if (句 === '') return { kind: 'queued', queue, position: queue.items.length }
  if (queue.items.length >= MAX_QUEUE) return { kind: 'full', queue }
  const items = [...queue.items, 句]
  return { kind: 'queued', queue: { items }, position: items.length }
}

/** 出队（头部）：`next` 是这一条要发的文本；队空时是 `undefined`。 */
export function dequeue(queue: QueueState): { queue: QueueState; next?: string } {
  const next = queue.items[0]
  if (next === undefined) return { queue }
  return { queue: { items: queue.items.slice(1) }, ...(next === '' ? {} : { next }) }
}

/**
 * 屏上那一行读数（`null` = 队空，**一个字符都不画**）。
 *
 * 写「跑完依次发出」而不只是「排队 N 条」：用户按了回车之后唯一想知道的就是「它到底会不会发」。
 * 第二段是**下一条的摘要**——排了两条时，光有数量不足以让人确认自己排对了顺序。
 *
 * 裁切必须按**显示宽**（`text-width.ts`，中文两列）：按 `length` 裁的话，中文摘要会让这一行
 * 实际占 1.5~2 倍列数 ⇒ ink 折行 ⇒ 多占一行而 `app.ts` 的高度算式只算了 1 行 ⇒ 消息区被顶出屏幕
 * （刀29 那类账）。宽度不够时**整行丢掉**而不是画出半截：`⏸ 排队` 三个字被裁成 `⏸ 排` 只是噪声。
 */
export function queueLine(queue: QueueState, 宽: number): string | null {
  const n = queue.items.length
  if (n === 0) return null
  const 首 = (queue.items[0] ?? '').replace(/\s+/gu, ' ').trim()
  const 头 = `⏸ 排队 ${n} 条 · 本轮跑完依次发出 · 下一条：`
  // **按宽收档**（同 `promptHint` 那一套）：窄终端放不下长文案时退到最短的那一档，
  // 而不是整行消失——「有没有排队」这件事在 60 列终端上同样要知道。
  if (displayWidth(头) + 8 <= 宽) {
    const 余 = 宽 - displayWidth(头)
    const 摘要 = displayWidth(首) <= 余 ? 首 : `${clipToWidth(首, Math.max(0, 余 - 1))}…`
    return 头 + 摘要
  }
  const 短 = `⏸ 排队 ${n} 条`
  return displayWidth(短) <= 宽 ? 短 : null
}
