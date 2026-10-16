/**
 * 会话的三个面（spec/tui.md 刀17b `/new` `/resume`）：`/resume` 的候选、历史回放、`/status` 的条目。
 *
 * 为什么一处收：这三件读的是**同一份投影**（`listSessions` 的 `SessionMeta` 与 `replayFile` 的 fold 态），
 * 而它们共同的规矩是「不编造」——面板上每一项都能对上日志里的一件事。IO（列目录、读日志、换身份）
 * 在装配方 `tui.ts`，这里只做**纯映射**：候选长什么样、历史回放成几行、回执怎么写，都能单测，
 * 不必起一个 TUI。
 */
import { join } from 'node:path'

import type { SessionMessage } from '@daluo/core'
import { isTextPart } from '@daluo/core/internal'
import type { SessionMeta } from '../ls.ts'
import { truncate } from '../ls.ts'
import type { DialogItem } from './dialog.ts'
import type { TuiEntry } from './screen.ts'

/** 壳那份会话事实（`TuiSessionInfo` 的结构面——不 import `app.ts`，免得绕出一圈类型环）。 */
export interface SessionFacts {
  sessionId: string
  logFile: string
  cwd: string
  title: string
}

/** 会话时间（UTC，与 `daluo ls` 同一口径）：`10-16 11:39`。 */
export function sessionWhen(ms: number): string {
  return new Date(ms).toISOString().slice(5, 16).replace('T', ' ')
}

/** `/resume` 面板的素材：候选 + 「为什么空」的说明（面板空着等于「按了没反应」）。 */
export interface SessionChoices {
  items: DialogItem[]
  note: string
}

/**
 * `/resume` 的候选（刀17b）。
 *
 * 四条规矩：
 * ① **损坏的会话不列**（`corrupt`）：切过去只会得到一次「读不动」的报错，那是**入口**该说的话，
 *    摆成一个选项就成了陷阱（同 `commands.ts`「不登记僵尸条目」）；
 * ② **当前会话标出来**（`当前`）却**不排除**：它是有意义的锚点——「我是不是已经在这个会话里」
 *    一眼可见；采纳时壳给一句回执，不做静默的 no-op；
 * ③ 显示名用 `SessionMeta.title`（`/rename` 起的名字，或**首条用户消息派生**的标题——`sessionTitleOf`
 *    与 `daluo ls` 同一口径），两者都没有才回落到文件名 `s-<ts>.jsonl`；
 * ④ `value` 是**全路径**：采纳时直接交回装配方，壳与面板之间不必再约定一次拼接规则（`当前` 的判定
 *    也就成了同一个全路径的相等比较——**这是「我在不在这个会话里」的唯一正确判据**）。
 */
export function sessionChoices(metas: readonly SessionMeta[], dir: string, 当前日志: string): SessionChoices {
  const 可用 = metas.filter((m) => m.corrupt !== true)
  const items: DialogItem[] = 可用.map((m) => {
    const 摘要 = m.lastMessage === undefined ? '' : truncate(m.lastMessage.replace(/\s+/g, ' '), 40)
    return {
      label: m.title !== undefined && m.title !== '' ? m.title : m.file,
      describe: [
        ...(join(dir, m.file) === 当前日志 ? ['当前'] : []),
        sessionWhen(m.lastActiveMs),
        ...(摘要 === '' ? [] : [摘要]),
      ].join(' · '),
      value: join(dir, m.file),
    }
  })
  const note = 可用.length > 0
    ? ''
    : metas.length === 0
      ? '（本目录还没有历史会话——先用 `/new` 或直接说话开一个）'
      : '（这里只有损坏的会话（读不动），没有可切过去的）'
  return { items, note }
}

/** 回放上限（条数）：消息区每次渲染都要重算全部行，几千条的会话会让翻页卡住。 */
export const HISTORY_LIMIT = 200

/**
 * 会话日志的历史 → 消息区条目（`/resume` 把它铺回屏上）。
 *
 * **只回放文本**：工具调用/结果、思维链、以及 `context/injected` 的动态上下文块都不回放。
 * 前两者是**一次性读数**（工具卡的状态早随回合结束消失了，拿投影重画会画出一张与当时不一样的卡）；
 * 后者根本不是用户说的话（`source: 'context'`），铺上来是几屏没人说过的字。
 * 「这次会话说过什么」= 用户与助手的正文，这就够了。
 *
 * 超上限**只留最近那段**，并把丢掉的条数如实回报（截断必须出声，否则用户以为会话就是这些）。
 */
export function historyEntries(
  messages: readonly SessionMessage[],
  上限 = HISTORY_LIMIT,
): { entries: TuiEntry[]; 省略: number } {
  const 全部: TuiEntry[] = []
  for (const msg of messages) {
    if (msg.role === 'user') {
      if (msg.source === 'context') continue
      const text = msg.content.trim()
      if (text !== '') 全部.push({ role: 'user', text })
      continue
    }
    const text = msg.content.filter(isTextPart).map((p) => p.text).join('').trim()
    if (text !== '') 全部.push({ role: 'assistant', text })
  }
  const entries = 上限 >= 0 ? 全部.slice(-上限) : 全部
  return { entries, 省略: 全部.length - entries.length }
}

/**
 * 换会话后的回执（壳打进消息区的一条 system）：说清**切到哪了**（名字 + id + 日志路径），
 * 历史被截过、或那份日志末行是断的，都如实说。三样都得有：切完之后「我在哪个日志里」是唯一还能查证的东西。
 *
 * `省略` 与 `tornTail` 是**两回事**：前者是壳为了渲染快截掉的（日志里还在），后者是日志本身缺了尾巴，
 * 两者都省掉就会变成「这次会话就是这些」——那是对真相的假陈述。
 */
export function switchNotice(
  kind: 'new' | 'resume' | 'fork',
  info: { sessionId: string; logFile: string; title: string },
  省略: number,
  tornTail = false,
): string {
  const 名 = info.title === '' ? '' : `「${info.title}」`
  const 行 = [
    kind === 'new'
      ? `已开新会话（${info.sessionId}）`
      : kind === 'fork'
        // 分叉说的是「从哪来」：源会话一个字没动（想接着原来的路走就 `/resume` 回去）
        ? `已从上一个会话分叉出新会话${名}（${info.sessionId}）——源会话未动`
        : `已切到会话${名}（${info.sessionId}）`,
    `日志：${info.logFile}`,
  ]
  if (tornTail) 行.push('这份日志的末行是断的（物理残行，只读重放**不修**它）：最后那条没写完的事件没算进来')
  if (省略 > 0) 行.push(`消息区只回放了最近的部分（更早的 ${省略} 条没上来；全部在日志里，用 daluo log 看）`)
  return 行.join('\n')
}

/**
 * `/status` 面板的条目（刀16；刀17b 起读**壳那份会话镜像**——换会话后这几行跟着变，
 * 这也是「换会话有没有真的生效」在屏上的答案）。
 */
export function statusItems(o: {
  模型: string
  计划档: string
  tokens: { prompt: number; completion: number }
  会话: SessionFacts
}): DialogItem[] {
  return [
    { label: '模型', describe: o.模型, value: '' },
    { label: '计划档', describe: o.计划档, value: '' },
    { label: '本会话 token', describe: `↑${o.tokens.prompt} ↓${o.tokens.completion}`, value: '' },
    { label: '会话', describe: o.会话.sessionId, value: '' },
    // 没名字就不占一行（刀17）：`未命名` 是在替用户宣布一件他没做过的事
    ...(o.会话.title === '' ? [] : [{ label: '标题', describe: o.会话.title, value: '' }]),
    { label: '日志', describe: o.会话.logFile, value: '' },
    { label: '工作区', describe: o.会话.cwd, value: '' },
  ]
}
