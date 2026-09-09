/**
 * 工具结果统一预算（spec/result-budget.md，回炉0）——预算收敛到 dispatch 统一管线。
 * 替代「各工具自封顶」贴片（bash capOutput 等）：预算/落盘/stub 一处实现，A 级单结果 + B 级每批聚合。
 * 事件日志存有界 stub = agent 决策真相；溢出文件 = 可丢弃派生缓存（不进 fold/snapshot，spec 豁免声明）。
 * 纯函数部分可单测（buildStub/inlineElide/measure）；budgetTurn 做 A+B 与落盘（注入产物根）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 单结果限额（A 级，对齐上游 min(声明, 全局 50_000)）。 */
export const DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000
/** 每批（一轮 dispatch 并行结果）聚合限额（B 级，对齐上游单消息 200k）。 */
export const MAX_BATCH_RESULTS_CHARS = 200_000
/** stub 预览字符（对齐上游 2KB）。 */
export const PREVIEW_CHARS = 2_000

/** 生效限额：缺省用全局默认；声明 Infinity = 永不落盘；声明更小取 min(声明, 全局)。 */
export function effectiveResultLimit(declared: number | undefined): number {
  if (declared === undefined) return DEFAULT_MAX_RESULT_SIZE_CHARS
  if (declared === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
  return Math.min(declared, DEFAULT_MAX_RESULT_SIZE_CHARS)
}

/** 预算尺寸：模型在 to-llm 层看到的正是序列化长度（tool role 内容 = JSON.stringify(output)）。 */
export function resultContentLength(output: unknown): number {
  if (typeof output === 'string') return output.length
  if (output === undefined || output === null) return 0
  const s = JSON.stringify(output)
  return s === undefined ? 0 : s.length
}

/** 落盘文本：string 原文（read 友好）；object/其它 → JSON。 */
export function resultPersistText(output: unknown): string {
  if (typeof output === 'string') return output
  if (output === undefined || output === null) return String(output)
  return JSON.stringify(output)
}

/** 预览尽量按新行边界切（对齐上游 generatePreview）。 */
export function previewOf(full: string, max = PREVIEW_CHARS): string {
  const head = full.slice(0, max)
  if (full.length <= max) return full
  const nl = head.lastIndexOf('\n')
  // 头 max 字符内有换行 → 切到最近换行前；否则整头（宁可稍超预览也不切半个长行）
  return nl > 0 ? head.slice(0, nl) : head
}

/** persisted-output stub（确定性：full+path → 同 stub）。模型据此 read_file 续读完整。 */
export function buildPersistedStub(full: string, path: string): string {
  const kb = full.length / 1024
  const size = kb >= 1000 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(1)} KB`
  return (
    `<persisted-output>\n` +
    `Output too large (${size}). Full output saved to: ${path}\n\n` +
    `Preview (first ${PREVIEW_CHARS} chars):\n${previewOf(full)}\n` +
    `...\n</persisted-output>`
  )
}

/** 内联省略（产物根不可用/落盘失败 fallback）：有界截断 + 尾注，无文件引用。 */
export function inlineElide(text: string, limit: number): string {
  return `${text.slice(0, limit)}\n…[输出过大：共 ${text.length} 字符，仅保留前 ${limit}。完整输出未落盘——请改用更窄命令 / offset+limit 分段获取。]`
}

/** 单结果 A 级：内容 > 生效限额 → 落盘（有根）或内联省略（无根/失败）。返回预算后 output。 */
export async function applySingleBudget(
  item: { toolCallId: string; toolName: string; output: unknown; maxResultSizeChars?: number },
  dir: string | undefined,
): Promise<{ output: unknown; rawLen: number | null }> {
  const limit = effectiveResultLimit(item.maxResultSizeChars)
  if (limit === Number.POSITIVE_INFINITY) {
    // Infinity（read）：dispatch 永不落盘/预算，由工具自身语义护栏限尺寸——rawLen 记 null 表示不参与批聚合压缩
    return { output: item.output, rawLen: null }
  }
  const len = resultContentLength(item.output)
  if (len <= limit) return { output: item.output, rawLen: len }
  const full = resultPersistText(item.output)
  if (dir) {
    try {
      await mkdir(dir, { recursive: true })
      const path = join(dir, `${item.toolCallId}.txt`)
      await writeFile(path, full, 'utf8')
      return { output: buildPersistedStub(full, path), rawLen: null } // 已落盘：小 stub，不占批预算
    } catch {
      // 落盘失败 → 退内联（仍把大头移出上下文）
    }
  }
  return { output: inlineElide(full, limit), rawLen: limit + 300 } // 内联后自身已 < 限额，但记残余供批聚合参考
}

/** stub 判定（预算后落盘的标记，B 级跳过其再压缩）。 */
function isPersistedStub(output: unknown): boolean {
  return typeof output === 'string' && output.startsWith('<persisted-output>')
}

/** 每批 B 级聚合：预算后仍 raw（未落盘、非 Infinity）的结果总长 > 批限额 → 从最大者起逐个落盘到限额内。 */
async function applyBatchAggregate(
  items: { toolCallId: string; toolName: string; output: unknown; maxResultSizeChars?: number; rawLen: number | null }[],
  dir: string | undefined,
): Promise<void> {
  if (!dir) return // 无产物根：A 级已内联省略，各自有界；不做批压缩
  for (;;) {
    const total = items.reduce((sum, it) => sum + (it.rawLen ?? 0), 0)
    if (total <= MAX_BATCH_RESULTS_CHARS) return
    // 候选：rawLen 有值（= raw 可压缩）且未被 A 落盘；取最大者，tie 按原始序稳定
    let bestIndex = -1
    let bestLen = 0
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      if (it.rawLen === null || it.rawLen <= 0) continue
      if (isPersistedStub(it.output)) continue
      if (it.rawLen > bestLen) {
        bestLen = it.rawLen
        bestIndex = i
      }
    }
    if (bestIndex < 0) return // 无可压缩候选（如只剩 Infinity/read 大结果），接受超限（read 自身单次 ≤100k）
    const it = items[bestIndex]!
    const full = resultPersistText(it.output)
    try {
      const path = join(dir, `${it.toolCallId}.txt`)
      await writeFile(path, full, 'utf8')
      it.output = buildPersistedStub(full, path)
      it.rawLen = null
    } catch {
      it.rawLen = 0 // 落盘失败：标 0 防死循环（无法再压）
    }
  }
}

/** dispatch 接入点：A+B 一趟做完，返回预算后 output（与传入顺序对齐）。 */
export async function budgetTurn(
  results: { toolCallId: string; toolName: string; output: unknown; maxResultSizeChars?: number }[],
  dir: string | undefined,
): Promise<unknown[]> {
  const budgeted: { toolCallId: string; toolName: string; output: unknown; maxResultSizeChars?: number; rawLen: number | null }[] = []
  for (const r of results) {
    const b = await applySingleBudget(r, dir)
    budgeted.push({ ...r, output: b.output, rawLen: b.rawLen })
  }
  await applyBatchAggregate(budgeted, dir)
  return budgeted.map((b) => b.output)
}
