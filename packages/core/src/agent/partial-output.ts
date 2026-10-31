/**
 * 子代理被停止时的**部分产出**读取（spec/async-subagent.md 2026-10-31 演进节，P1-6）。
 *
 * 缺陷对象：`subagent_stop` 只回一句「已停止」——子代理被打断前**已经产出的最后一轮回复**
 * 只留在子会话 JSONL 里，主代理看不到、用户以为白跑。上游 kimi-code `93137cad2` 从子事件收集
 * 部分文本（按**码点**保留最近 32K）并标注 `[partial output] … incomplete and unverified`。
 *
 * 为什么本项目不需要事件总线：子会话本来就是持久 JSONL，`EventLog.restore` 直接读最后一条
 * `message/assistant` 即可——不挂订阅、不新增父会话事件类型（它经 `subagent_stop` 的 tool/result 落日志）。
 *
 * 三条纪律：
 * ①**按码点截断**（`Array.from`）：UTF-16 下标会劈开代理对，与 `tool-result-budget` 同一条；
 * ②**fail-safe**：读不到 / 解析失败 ⇒ `undefined`，停止动作本身绝不被产出读取拖垮
 *   （与 `compactSession` 的「摘要不成为新故障点」同款）；
 * ③**只认正文**：`text` 块拼起来；`tool-call` / `reasoning` 不是给主代理复用的产出，不混进来。
 */
import { EventLog } from '../session/event-log.ts'

/** 保留的最近码点数（对齐上游 kimi-code 的 32K 口径）。 */
export const PARTIAL_OUTPUT_LIMIT = 32_000

export interface PartialOutput {
  /** 最近一段 assistant 正文（已按码点截断）。 */
  text: string
  /** 是否因超过上限被截断（调用方据此如实提示「更早内容已省略」）。 */
  truncated: boolean
}

/** 读取结果：`partial` = 有产出；`读失败` = 日志损坏/异常（调用方**必须说出来**）；两者都无 = 没有产出。 */
export interface PartialReadResult {
  partial?: PartialOutput
  /** 读失败的原因（`Corrupt-Truth Loud`：损坏不许静默——回执里点名「部分产出不可用」）。 */
  读失败?: string
}

/**
 * 读子会话日志里的**最后一段** assistant 正文。
 *
 * 空回复（`text` 块为空 / 只有工具调用）**不算产出**——继续往前找，都没有则返回 `undefined`
 * （宁可不给，也不给一段空白冒充产出）。
 */
export async function readPartialOutput(
  logFile: string,
  limit: number = PARTIAL_OUTPUT_LIMIT,
): Promise<PartialReadResult> {
  try {
    const log = await EventLog.restore(logFile)
    const events = log.snapshot()
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]
      if (event?.type !== 'message/assistant') continue
      const text = event.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim()
      if (text === '') continue
      const 码点 = Array.from(text)
      const truncated = 码点.length > limit
      return { partial: { text: truncated ? 码点.slice(-limit).join('') : text, truncated } }
    }
    return {}
  } catch (error) {
    // 读失败（中间行损坏 / 解析失败）⇒ 停止本身照常成功，但**不许静默**：
    // 回执里点名「部分产出不可用」+ 原因（`spec/corruption-policy.md` 的 Corrupt-Truth Loud）
    return { 读失败: error instanceof Error ? error.message : String(error) }
  }
}
