/**
 * 自动召回拿什么当 query（spec/a4-memory.md「自动召回」；评审 P1「query 只取最后一条 user 消息」）。
 *
 * 为什么需要它：此前 query = **最后一条 user 消息**。多轮任务里当前句常常只有「继续」「修一下」
 * 「接着来」——按这种句子做词法召回，命中的全是碰巧含这几个字的条目，真正相关的约定（前几轮说过的
 * 测试命令、目录约定）一条都召不回来。反过来，一句完整提问（≥ `短句上限` 字符）本身就是最好的 query，
 * 再拼上文只会**引入多余词元稀释分数**（`recallRanked` 按词元重叠加分，词越多候选越散）。
 *
 * 所以判据是「这一句够不够当 query」，而不是「一律拼上文」：
 * - 够（`≥ 短句上限` 字符）→ 原样用它，行为与从前**逐字一致**（零回归）；
 * - 不够（短句/口头指令）→ 往前补最近 `回溯条数` 条 user 消息。
 *
 * **为什么用字符长度而不是词元数**：词元数由 `splitQueryTerms` 的 CJK bigram 规则决定，而 bigram
 * 会让「修一下」这种三字指令也产出 3 个词元 —— 拿它当「有没有实义」的判据会漏掉真正的短句。
 * 长度是**直白且可解释**的：人一眼能看出「这句太短，得看上文」。
 *
 * **为什么还要封顶 `查询上限`**：回溯出的多句会一路变长，而词法匹配的候选量随 query 线性涨；
 * 超长时**保留尾部**（最近说的话才是当下意图），而不是从头截（那会留下一堆早已完成的旧任务）。
 */
import type { ChatMessage } from '../llm/client.ts'

/**
 * 短句判据：末条 user 消息短于这个字符数就往前回溯。
 *
 * `12` 的来处：真实的短指令几乎都在 6 字以内（「继续」「修一下」「按你说的办」），而一句能当 query 的
 * 完整提问极少短于 12 字（「这张图里的按钮为什么点不动呢」= 14）。取中间偏短的一侧——多回溯一两次的
 * 代价只是 query 多几个词元，漏回溯的代价是**整轮召回为 0**。
 */
export const 短句上限 = 12
/** 回溯时最多带几条（含末条）。 */
export const 回溯条数 = 3
/** 回溯后 query 的字符封顶（超出保留尾部）。 */
export const 查询上限 = 1200

/**
 * 从已折叠的 LLM 消息里取自动召回 query（纯函数）。
 *
 * 只认 `content` 是字符串的 user 消息：带图消息的 `content` 是分片数组，拼进 query 等于把
 * base64/data-url 丢给词法匹配（既无意义又会把关键词淹掉）。空句过滤掉，免得「空行 + 上一句」
 * 被当成两条。
 */
export function autoRecallQuery(messages: readonly ChatMessage[]): string {
  const 用户句: string[] = []
  for (const m of messages) {
    if (m.role !== 'user' || typeof m.content !== 'string') continue
    const t = m.content.trim()
    if (t !== '') 用户句.push(t)
  }
  const 末 = 用户句.at(-1)
  if (末 === undefined) return ''
  const q = 末.length >= 短句上限 ? 末 : 用户句.slice(-回溯条数).join('\n')
  return q.length > 查询上限 ? q.slice(q.length - 查询上限) : q
}
