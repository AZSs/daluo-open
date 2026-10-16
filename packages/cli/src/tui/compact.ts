/**
 * `/compact`（spec/tui.md 刀17e）：用户显式要求把会话历史压一次。
 *
 * 四件事说在前头（都是这一刀**故意**的选择，不是缺省走出来的）：
 *
 * ① **压的是「发给模型的历史」，不是「你说过的话」**：`compaction/summary` 是一条事件，原始事件一条不动
 *    （append-only），`daluo log` 里全都在、屏上的对话也不变。回执必须说清——不说的话，用户会以为
 *    `/compact` 删掉了自己的对话（这与 `/clear` 是两件完全不同的事）。
 * ② **不 force**（`spec/compaction.md` 的 reclaim 闸照旧管着）：闸拒了就如实回报「回收不够，历史原样保留」。
 *    这不是「用户说了算」的事——`force` 的正当理由是「替代方案是 API 直接失败」（溢出 / 撞窗口 400），
 *    而这里替代方案只是「先别压」；越过地板去炸一个还热的暖前缀是**负收益**，而用户看不出这一点。
 * ③ **摘要走 LLM**：手动压缩的全部价值就是那份摘要（规则摘要是 200 字截断，压完模型基本等于失忆）。
 *    `enableLlmSummary` 那个旋钮是**自动路径**的事（`setupSession` 的 compact 预算压根不带它）；
 *    用户显式敲下的命令不该被一个没人设过的配置悄悄降级。摘要失败仍回落规则摘要（core 的既有兜底），
 *    但**降级要出声**（`warn` 必须接到消息区，缺省的 `console.warn` 会污染面板）。
 * ④ **一次只压一轮**：`compactOnce` 只调用一次（自动路径那条 while 循环是「压到阈值之下」的口径，
 *    手动这条是「压一次，然后告诉我成没成」）。
 */
import { EventLog } from '@daluo/core'
import {
  compactOnce, ensureSession, extractSummary, keepForBudget, MIN_RECLAIM_RATIO, MIN_RECLAIM_TOKENS,
  resetMemoryAfterCompaction, summaryRequestMessages,
  type ChatMessage, type CompactVerdict,
} from '@daluo/core/internal'

/**
 * 发摘要那条请求（由装配方给——只有它能拿 `llm` 与「本会话当前模型」）。
 *
 * 参数是**装配好的整份消息**（`summaryRequestMessages`：上次那份 system + fold 投影 + 尾部指令），
 * 出参是 LLM 的**原始正文**（剥 `<analysis>` 由这里做）。**不带工具**（`toolChoice` 也就不必设：
 * 请求里没有工具，模型无从调用）——见 core 侧那条注释。
 */
export type Summarizer = (messages: readonly ChatMessage[]) => Promise<string>

export interface CompactInput {
  logFile: string
  /** 壳那份会话身份（空日志要先补 `session/created`，见下）。 */
  sessionId: string
  /** 会话声明的保留窗口——**与自动压缩同一份来源**（`Session.compact`），两条路别各写一份数字。 */
  keep: { keepMessages?: number; keepTokens?: number }
  /** 自动记忆的会话账（压缩清场后重置去重与累计——与三条自动路径**同一份语义**）。 */
  memorySession: { injected: Set<string>; used: number }
  /** 摘要那条请求；缺省 ⇒ 规则摘要兜底（判据用；产品路径一定给）。 */
  summarize?: Summarizer
  /** 降级出声（**必须**接到消息区——这是「摘要没生成出来」唯一可见的地方）。 */
  warn: (message: string) => void
}

/** 压缩结果：`committed` 由壳用来作废那份过期的读数（历史被重写了）。 */
export type CompactResult =
  | { ok: true; committed: boolean; lines: string[] }
  | { ok: false; error: string }

/**
 * 压一次。**能不能压由 reclaim 闸判**，本函数只如实转述它的话。
 *
 * 与 `/rename` `/model` 同一条路子：`EventLog.restore` →（**空日志先补 `session/created`**）→ core 的
 * 写入函数。不补的话，`/new` 之后还没说过话就敲 `/compact` 会得到「compact: 日志无 sessionId」——
 * 一句查不出原因的假故障。
 */
export async function compactNow(input: CompactInput): Promise<CompactResult> {
  // 降级是**看**出来的：`compactSession` 只在回落规则摘要时调 `warn`（正常路径不出声）。
  let 降级 = false
  const warn = (message: string): void => {
    降级 = true
    input.warn(message)
  }
  try {
    const log = await EventLog.restore(input.logFile, { onTruncated: () => undefined })
    await ensureSession(log, input.sessionId)
    const 前 = log.state.messages.length
    const 发摘要 = input.summarize
    const verdict = await compactOnce(log, {
      keepMessages: keepForBudget(input.keep.keepMessages),
      ...(input.keep.keepTokens === undefined ? {} : { keepTokens: input.keep.keepTokens }),
      // 摘要请求**在调用那一刻**从日志装配：`foldToLlmMessages` 读的是当时的 fold 态
      // （冷却那道闸可能在 summarize 之前先落一条裁决事件，但那不动 messages）。
      ...(发摘要 === undefined
        ? {}
        : { summarize: async (): Promise<string> => extractSummary(await 发摘要(summaryRequestMessages(log))) }),
      force: false, // 见文件头 ②：手动入口的替代方案是「先别压」，不是「API 直接失败」
      warn,
    })
    // 与 request-step 收尾那句同语义：压缩清场之后，自动记忆可以重新 surface（去重账清零）。
    // 只在**真提交**时重置——没提交等于历史没变，去重账也该原样。
    if (verdict.committed) resetMemoryAfterCompaction(input.memorySession)
    return { ok: true, committed: verdict.committed, lines: 压回执(verdict, { 前条数: 前, 后条数: log.state.messages.length, 降级 }) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 裁决 → 消息区那几行（纯函数，判据在 `test/tui-compact.test.ts`）。
 *
 * **口径**：`committed === false` 时第一行必须就是「没压」，绝不许写成「已压缩」——这道闸拒掉的是
 * 大多数手动压缩（历史不够长时回收量过不了地板），把它说成成功就是在骗人。
 */
export function 压回执(
  v: CompactVerdict,
  o: { 前条数: number; 后条数: number; 降级: boolean },
): string[] {
  const e = v.estimate
  const 降级行 = o.降级
    ? ['摘要降级：LLM 摘要没拿到（原因见上面那行 ⚠），这次用的是规则摘要（200 字截断）']
    : []
  if (!v.committed) {
    return [
      `没压：${跳过原因(v.reason, e)}`,
      '这次摘要请求**已经付过**（候选要先产出来才能估回收量），但历史一个字节没动'
        + '（日志里那条 compaction/reclaim 记着这次裁决：committed=false + 原因）',
      ...降级行,
    ]
  }
  return [
    `已压缩：回收 ${e.reclaimedTokens} token（原 ${e.beforeTokens} → 新 ${e.afterTokens}，约 ${Math.round(e.reclaimRatio * 100)}%）`
      + ` · 历史 ${o.前条数} 条 → ${o.后条数} 条（含摘要那条）`,
    `摘要：${o.降级 ? '规则摘要（LLM 摘要没拿到，见上）' : 'LLM 生成（请求体 = 上次那份 system + 全部历史 + 尾部指令）'}`,
    // 这条是**必须**说的：压缩改的是请求侧的历史，不是用户的对话（同 `/clear` 是另一件事）
    '屏上的对话与原始事件都没动：压的是「发给模型的历史」（一条 compaction/summary 事件），全部事件仍在日志里',
    ...(v.reason === 'reclaim-cache-cold'
      ? ['（回收占比不到相对地板，是**靠缓存已冷**过的——超过 5 分钟没请求，前缀本来就要重建，这次重写历史不算我们造成的）']
      : []),
  ]
}

/** 「为什么没压」的六种话（`ReclaimSkipReason` 四值都在这里，不落进「原因：xxx」那种机器话）。 */
function 跳过原因(reason: CompactVerdict['reason'], e: CompactVerdict['estimate']): string {
  switch (reason) {
    case 'unchanged':
      return '这次压完跟原来**一模一样**（同一份历史再压只会得到同一个结论）'
    case 'no-reclaim':
      return `压完不会变小（回收 ${e.reclaimedTokens} token ≤ 0，大头是那条摘要自己）`
    case 'below-reclaim-floor':
      return `回收量不够门槛（这次 ${e.reclaimedTokens} token；门是 ≥ ${MIN_RECLAIM_TOKENS} token 且 ≥ 原量的 ${
        Math.round(MIN_RECLAIM_RATIO * 100)}%）——不值得为这点回收炸掉正在热的前缀缓存`
    case 'cooling-down':
      return '刚裁决过一次，历史还没长够（上次拒绝之后至少再涨一档回收地板，才值得再付一次摘要调用）'
    default:
      return `没有提交（裁决：${reason}）`
  }
}
