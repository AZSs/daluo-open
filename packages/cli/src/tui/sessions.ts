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
import { callDigestLine, isTextPart, type RevertPlan, type RevertToMessageResult } from '@daluo/core/internal'
import type { SessionMeta } from '../ls.ts'
import { truncate } from '../ls.ts'
import type { DialogItem } from './dialog.ts'
import type { TuiEntry } from './screen.ts'
import { formatDuration, 状态段文案, type StatusInput } from './status-bar.ts'

/** 某一刻说了什么（`/rewind` 的锚点标签要它——「seq 12」对用户不是可读的位置）。
 *  结构定义在这一侧（纯数据），读它的事件在 `resume.ts`。 */
export interface MessageAtSeq {
  role: 'user' | 'assistant'
  text: string
}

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
 * `extra` 是各条路自己的事实行（`/rewind` 的文件侧结果与「被撤销的那一步原本要跑什么」）。
 */
export function switchNotice(
  kind: 'new' | 'resume' | 'fork' | 'rewind',
  info: { sessionId: string; logFile: string; title: string },
  省略: number,
  tornTail = false,
  extra: readonly string[] = [],
): string {
  const 名 = info.title === '' ? '' : `「${info.title}」`
  const 行 = [
    kind === 'new'
      ? `已开新会话（${info.sessionId}）`
      : kind === 'fork'
        // 分叉说的是「从哪来」：源会话一个字没动（想接着原来的路走就 `/resume` 回去）
        ? `已从上一个会话分叉出新会话${名}（${info.sessionId}）——源会话未动`
        : kind === 'rewind'
          // 回退也算「切到一份新会话」（源会话一个字没动）——seq 与文件侧的事实由 `extra` 说
          ? `已回退到新会话${名}（${info.sessionId}）——源会话未动`
          : `已切到会话${名}（${info.sessionId}）`,
    `日志：${info.logFile}`,
  ]
  if (tornTail) 行.push('这份日志的末行是断的（物理残行，只读重放**不修**它）：最后那条没写完的事件没算进来')
  if (省略 > 0) 行.push(`消息区只回放了最近的部分（更早的 ${省略} 条没上来；全部在日志里，用 daluo log 看）`)
  行.push(...extra)
  return 行.join('\n')
}

/**
 * `/rewind` 的候选（刀17d）：**能当回退锚点的那些位置**（`planRevertAnchors` 的逐条计划 + 「那一刻说了什么」）。
 *
 * 三条规矩：
 * ① **只列边界**（`status === 'boundary'`）：`mid-turn` 的位置有工具调用还没拿到结果，回过去会得到一个
 *    自相矛盾的前缀（core 也不收），摆成选项就是陷阱；**但要如实说有几条被滤掉了**（`note`）——
 *    「列表比会话短」这件事用户有权知道为什么。
 * ② **标签是「那一刻说了什么」**（`seq 12` 对用户不是可读的位置）：用户那句标「你说」、助手那句标「助手」；
 *    不是消息的位置（会话开始 / 工具结果）只有 seq——如实标，不硬安一句原文。
 * ③ **说明列答「真回退会发生什么」**（文件侧）：这是选锚点时唯一真正要权衡的东西——「文件会回到快照
 *    `ab12cd34`」与「文件不动」对用户是两件完全不同的事。`value` 是 seq 的字符串（采纳时交回装配方）。
 */
export function anchorChoices(
  plans: readonly RevertPlan[],
  at: ReadonlyMap<number, MessageAtSeq>,
): SessionChoices {
  const 可回 = plans.filter((p) => p.status === 'boundary')
  const items: DialogItem[] = 可回.map((p) => {
    const m = at.get(p.toSeq)
    return {
      // 压成一行并去掉首尾空白（面板是一行一项；正文里换行会把面板撑变形，缩进则让标签看着像有前导空格）
      label: m === undefined ? `seq ${p.toSeq}` : `${m.role === 'user' ? '你说' : '助手'}：${truncate(m.text.replace(/\s+/g, ' ').trim(), 40)}`,
      describe: `seq ${p.toSeq} · ${文件侧(p)}`,
      value: String(p.toSeq),
    }
  })
  const 中段 = plans.filter((p) => p.status === 'mid-turn').length
  const note = 可回.length === 0
    ? '（这份会话还没有能当锚点的位置——回退锚点必须落在回合边界上）'
    : 中段 > 0
      ? `（另有 ${中段} 条落在回合中间，不能当锚点——那些位置有工具调用还没拿到结果）`
      : ''
  return { items, note }
}

/** 文件侧策略的人话（只有「会动我的工作区吗」这一个问题——选锚点时唯一要权衡的东西）。 */
function 文件侧(p: RevertPlan): string {
  if (p.strategy === 'restore-to-checkpoint') {
    return `文件回到快照 ${p.checkpoint === undefined ? '' : p.checkpoint.hash.slice(0, 8)}`
  }
  if (p.strategy === 'shadow-unavailable') return '文件不动（影子快照不可用）'
  return '文件不动（这条之后没有工具改过文件）'
}

/**
 * 回退之后的几句事实（`/rewind` 的回执比 `/fork` 多这几件，`app.ts` 原样把它们接在回执后面）：
 *
 * ① **对话回到了哪**（源会话未动——「回退错了」不需要 unrevert，`/resume` 回源就是）；
 * ② **工作区文件**是否跟着回去了。`no-file-change` / `shadow-unavailable` 都**不动文件**，那是如实结果
 *    而不是失败：不说清的话，用户会以为「文件也回退了」或者「回退失败了」——两种都错。
 * ③ 被撤销的那一步**原本要跑什么**（参数取自会话日志，core 的 `G3-16`）：不摆出来，「重跑 / 改参数 /
 *    忽略」就不是可执行的选择。**本仓不自己跑它**（执行只有 dispatch + 权限闸一条路）。
 */
export function rewindExtra(r: RevertToMessageResult): string[] {
  const 行 = [
    `对话已回到 seq ${r.toSeq}（更早的都在这个新会话里，之后的没跟过来）——源会话未动，想接着原来的路走就 \`/resume\` 回源`,
  ]
  行.push(
    r.fileRestore === undefined
      ? `工作区文件未动：${r.fileRestoreSkipped ?? '没有可用的快照'}`
      : `工作区文件已回到那一刻（快照 ${r.fileRestore.checkpoint.slice(0, 8)}，它记的位置是 seq ${r.fileRestore.checkpointSeq}）`,
  )
  if (r.reproposed.length > 0) {
    行.push('被撤销的那一步原本要跑（参数取自会话日志）：')
    for (const c of r.reproposed) 行.push(`  ${callDigestLine(c)}`)
  }
  return 行
}

/**
 * `/status` 面板的条目（刀16；刀17b 起读**壳那份会话镜像**——换会话后这几行跟着变，
 * 这也是「换会话有没有真的生效」在屏上的答案）。
 *
 * 素材就是**状态栏那一份**（刀43）：状态栏装不下时从尾部丢读数（窄终端里分支/耗时/成本会
 * 一个都看不见），这个面板是它们的去处——两处各采一份素材，迟早会漂成两种说法。
 * 缺的段照旧**不出现**（`undefined` ⇒ 不占一行），不是写「未知」。
 */
export function statusItems(o: {
  素材: StatusInput
  会话: SessionFacts
}): DialogItem[] {
  const 素 = o.素材
  return [
    { label: '模型', describe: 素.model, value: '' },
    { label: '计划档', describe: 素.plan, value: '' },
    // 危险模式（刀62）：开着才占一行——它比上面几项都该被看见（审查被绕过 ≠ 权限档寻常）
    ...(素.danger === true
      ? [{ label: '危险模式', describe: '开（本会话）：Guardian 审查被绕过，权限档固定 danger-full；policy 硬墙与工具校验仍在', value: '' }]
      : []),
    // 上下文水位 = **上一轮**的 promptTokens（口径见 `status-bar.ts` 文件头①）
    ...(素.context === undefined ? [] : [{ label: '上下文', describe: 状态段文案.context(素.context), value: '' }]),
    { label: '本会话 token', describe: `↑${素.tokens.prompt} ↓${素.tokens.completion}`, value: '' },
    ...(素.lastMs === undefined ? [] : [{ label: '上轮耗时', describe: formatDuration(素.lastMs), value: '' }]),
    ...(素.branch === undefined ? [] : [{ label: '分支', describe: 状态段文案.branch(素.branch), value: '' }]),
    ...(素.cost === undefined ? [] : [{ label: '成本', describe: 状态段文案.cost(素.cost), value: '' }]),
    /**
     * 后台子代理（刀73b）：状态栏只报个数（恰好一个时报名字），这里**一条一行**——
     * 这才是「状态栏装不下从尾部丢的那几项，面板是它们的去处」那条纪律（刀43）在后台任务上的兑现。
     *
     * 每行把 **id 放在 label 位置**：id 是 `task_list task=subagent:<id>` 与 `subagent_stop` 的入参，
     * 而这一段恰恰是「我想叫停其中一个」时用户会来看的地方——只给名字等于逼他再回去问一遍模型。
     * 名字（角色名/派活那句话）放 describe，没有就不占位（不是写「未命名」）。
     */
    ...(素.background ?? []).map((a) => ({
      label: `后台 ${a.id}`,
      describe: a.label === undefined ? '' : a.label.replace(/\s+/g, ' ').trim(),
      value: '',
    })),
    { label: '会话', describe: o.会话.sessionId, value: '' },
    // 没名字就不占一行（刀17）：`未命名` 是在替用户宣布一件他没做过的事
    ...(o.会话.title === '' ? [] : [{ label: '标题', describe: o.会话.title, value: '' }]),
    { label: '日志', describe: o.会话.logFile, value: '' },
    { label: '工作区', describe: o.会话.cwd, value: '' },
  ]
}
