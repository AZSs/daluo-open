/**
 * **自动标题**（`G3-41`，`spec/session-lifecycle.md` 决策 4 演进）。
 *
 * **上游证据（kimi-code）**：`sessionTitleService` 把标题分成 `custom | generated | replaceable` 三态 ——
 * `custom`（用户起的）与 `generated`（已生成的）**都直接返回、永不覆盖**；只有 `replaceable`
 * （首条提示时的占位）才允许被生成式标题替换；生成失败**只 debug 不上抛**；并发合流**只调一次模型**。
 *
 * **本仓落地三态**（`titleKindOf`）：
 * - `custom`：`session/renamed{source:'user'}`（含旧日志：缺省即 user）；
 * - `generated`：`session/renamed{source:'auto'}`；
 * - `replaceable`：**还没落过任何标题事件** —— 列表上那个名字是从首条用户消息派生的**占位**。
 *
 * **两处都拦「覆盖用户名字」**：① 这里（写入侧）看到 `custom` 就不生成；② `fold.ts` 的 `session/renamed`
 * 分支（投影侧）拒绝 `auto` 覆盖 `user` —— 于是**重放**旧日志也成立，而不是靠调用方自觉。
 *
 * **成本与失败**：这是一次**额外的** LLM 调用，所以**缺省关**（`DALUO_SESSION_AUTO_TITLE=1` 才做）；
 * 失败 / 空产出 / 洗不出可用标题 ⇒ **只 debug，不抛、不落事件**（自动标题绝不能成为会话的新故障点）。
 */
import type { LlmClient } from '../llm/client.ts'
import type { EventLog } from './event-log.ts'
import { renameSession } from './lifecycle.ts'
import { fallbackSessionTitle } from './title.ts'

export type RevertTitleKind = 'custom' | 'generated' | 'replaceable'

/** 标题的 kind（三态闭集）。**只看投影态**：`titleSource` 由 fold 维护（缺省 = user）。 */
export function titleKindOf(state: { readonly title?: string; readonly titleSource?: 'user' | 'auto' }): RevertTitleKind {
  if (state.title === undefined || state.title === '') return 'replaceable'
  return state.titleSource === 'auto' ? 'generated' : 'custom'
}

/** 自动标题的提示词（窄而硬：只要一行标题，别解释、别加引号）。 */
export const AUTO_TITLE_INSTRUCTION =
  '给下面这段对话起一个标题：**只输出标题本身**，不要引号、不要解释、不要句号，控制在 20 字以内。'

export interface AutoTitleResult {
  /** 成功写下的标题（没写就是 undefined）。 */
  title?: string
  /** 为什么没写（如实记，调用方只用于 debug）。 */
  skipped?: 'disabled' | 'not-replaceable' | 'no-material' | 'failed'
}

export interface AutoTitleOptions {
  log: EventLog
  llm: LlmClient
  /** 宿主从 `DALUO_SESSION_AUTO_TITLE` 读出来的开关；**缺省关**（多一次 LLM 调用）。 */
  enabled?: boolean
  /** debug 出口（失败只到这里，绝不抛）。 */
  debug?: (line: string) => void
}

/** 从**原始事件**取素材（不从 `state.messages`：压缩会重写它，老会话在那里已经没有首条用户消息）。 */
function 素材(events: readonly { type: string; content?: unknown }[]): string | undefined {
  const 用户 = events.find((e) => e.type === 'message/user' && typeof e.content === 'string')
  if (用户 === undefined) return undefined
  const 问 = (用户 as { content: string }).content
  const 答 = events.find((e) => e.type === 'message/assistant')
  const 答文 =
    答 === undefined || !Array.isArray((答 as { content?: unknown }).content)
      ? ''
      : ((答 as { content: { type: string; text?: string }[] }).content)
          .filter((p) => p.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join(' ')
  const 拼 = 答文 === '' ? 问 : `${问}\n\n（助手开头：${答文.slice(0, 400)}）`
  return 拼.trim() === '' ? undefined : 拼
}

/**
 * 会话跑完之后**可能**补一个标题。只在「还没落过标题事件」时动手 —— 用户起的名字与已生成的标题
 * **一个都不覆盖**（上游那条 `titleKind === 'custom' | 'generated' ⇒ 直接返回`）。
 *
 * 并发：两个进程同时跑同一个会话由 `writer-lock` 挡住（本仓既有纪律）；同一进程里这条只在 run 收尾调一次。
 */
export async function maybeAutoTitle(opts: AutoTitleOptions): Promise<AutoTitleResult> {
  if (opts.enabled !== true) return { skipped: 'disabled' }
  if (titleKindOf(opts.log.state) !== 'replaceable') return { skipped: 'not-replaceable' }
  const 输入 = 素材(opts.log.snapshot() as unknown as { type: string; content?: unknown }[])
  if (输入 === undefined) return { skipped: 'no-material' }
  let 产出: string | undefined
  try {
    const res = await opts.llm.complete(
      [
        { role: 'system', content: AUTO_TITLE_INSTRUCTION },
        { role: 'user', content: 输入 },
      ],
      { model: opts.llm.model },
    )
    产出 = typeof res.content === 'string' ? res.content : undefined
  } catch (error) {
    // **失败只 debug、不上抛**（上游同款）：自动标题绝不能成为会话的新故障点
    opts.debug?.(`自动标题失败：${error instanceof Error ? error.message : String(error)}`)
    return { skipped: 'failed' }
  }
  const 标题 = fallbackSessionTitle(产出)
  if (标题 === undefined) {
    opts.debug?.('自动标题产出洗不出可用文本（空 / 纯控制字符）')
    return { skipped: 'failed' }
  }
  await renameSession(opts.log, 标题, { source: 'auto' })
  return { title: 标题 }
}
