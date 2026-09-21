/**
 * 工具结果统一预算（spec/result-budget.md）——预算收敛到 dispatch 统一管线。
 * 替代「各工具自封顶」贴片（bash capOutput 等）：预算/落盘/stub 一处实现，A 级单结果 + B 级每批聚合。
 * 事件日志存有界 stub = 工具结果事实（会话真相的决策形态，重放同态）；溢出文件 = 可丢弃派生缓存（不进 fold/snapshot，spec 豁免声明）。
 *
 * 自审修正（2026-09-09）：
 *  - measure 一律按 JSON.stringify 长度（模型在 to-llm 层看到的正是序列化长度，string 引号/换行转义会略大）——
 *    与 to-llm 对齐（I2）；不再 string 按 raw 长度低估边界。
 *  - 对象产物落盘 pretty JSON（多行 → read_file 行切片可续读，防 >256KB 单行 JSON 读不出的 D3）。
 *  - 任何写失败（A/B）都退「内联省略」并把该项标为不可再压（rawLen=null）——绝不把全量原文静默留在
 *    上下文或把已截断文本当 full 再落盘（D1/I3）；产物根 mkdir 失败 → 整批退化 A-only（dir=undefined）。
 *  - rawLen 语义 = 「仍驻留的全量可再压原文长度」；stub / 内联省略 / Infinity → null（已自限，不计批聚合）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 单结果限额（A 级，对齐上游 min(声明, 全局 50_000)）。 */
export const DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000
/** 每批（一轮 dispatch 并行结果）聚合限额（B 级，对齐上游单消息 200k）。 */
export const MAX_BATCH_RESULTS_CHARS = 200_000
/** stub 预览字符（对齐上游 2KB）。 */
export const PREVIEW_CHARS = 2_000

/**
 * 空工具结果的占位文案（**不是美化，是防一类协议层事故**，`spec/tool-loop.md` 决策 2 演进）。
 *
 * 事故形态有两家实例：claudecode `utils/toolResultStorage.ts:266-288` 的 inc-4586——工具结果为空时
 * prompt 尾部出现裸 `</function_results>`，被某些模型匹配成回合边界停序列（`\n\nHuman:`）⇒ **整回合零输出**。
 * 本仓的形态更硬：`ToolOutcome.success.output` 是 `unknown`，而 `output: undefined` 经 `JSON.stringify`
 * 会**整个丢掉该字段** ⇒ `to-llm.ts` 产出的 tool 消息**没有 `content`**（协议不合法，多数 provider 报 400）；
 * `output: ''` 则序列化成 `'""'`（两个引号字面量，模型读作「什么都没有」）。
 *
 * **带工具名**（对齐 claudecode 的 `(${toolName} completed with no output)`）：模型据此知道是**哪个**工具
 * 没给内容，而不是面对一句无名占位。`hasImages` 分支对齐它的「非文本块算非空」——那边 `content` 里
 * 有图就算非空；本仓产物与图**并列**（`ToolOutcome.success.images` 是独立字段），故这里说清「文字没有、
 * 结果在图上」，既不留空也不误报成「什么都没发生」。
 */
export function emptyToolResultText(toolName: string, hasImages = false): string {
  return hasImages ? `（${toolName} 没有文字输出；结果在随附的图片里）` : `（${toolName} 没有返回内容）`
}

/**
 * tool 产物归一化：保证写进 `tool/result` 事件的 `output` **一定非空**。
 *
 * **判定只针对顶层产物**：`undefined` / `null` / 纯空白字符串 → 占位文案。**不**把 `0` / `false` /
 * `[]` / `{}` 当空——那是**信息**（「匹配 0 条」「集合为空」），归各工具自己渲染成本仓既有的
 * `(清单为空)` / `(空 workflow)` / `(空文件——无内容可读)` 那类**人话**。
 * （与 claudecode 的一处**有意分歧**：它的 `isToolResultContentEmpty` 把空数组也判空——那是因为它判的是
 * **content 块数组**；本仓的 `output` 是工具自定的载荷，`[]` 是「答案就是空集」，不该被吃掉。）
 *
 * 落点选在**写入边界**（`budgetTurn`）而不是只护投影：日志是真相，真相里不该有「内容缺失」这种
 * 不可判读的形态——模型当时看到什么，日志就该是什么（原则①）。**旧日志**（本笔之前写的，`output`
 * 已缺字段）由 `to-llm.ts` 的投影守卫兜底：投影是日志的函数，改不了历史，但能保证从任何历史折出来的
 * 请求都合法。
 */
export function normalizeToolResultOutput(output: unknown, toolName: string, hasImages = false): unknown {
  if (output === undefined || output === null) return emptyToolResultText(toolName, hasImages)
  if (typeof output === 'string' && output.trim() === '') return emptyToolResultText(toolName, hasImages)
  return output
}

/** 生效限额：缺省用全局默认；声明 Infinity = 永不落盘；声明更小取 min(声明, 全局)。 */
export function effectiveResultLimit(declared: number | undefined): number {
  if (declared === undefined) return DEFAULT_MAX_RESULT_SIZE_CHARS
  if (declared === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
  return Math.min(declared, DEFAULT_MAX_RESULT_SIZE_CHARS)
}

/** 预算尺寸 = 模型实际可见序列化长度：to-llm 对 output 一律 JSON.stringify（string 也带引号/转义）。 */
export function resultContentLength(output: unknown): number {
  if (output === undefined || output === null) return 0
  const s = JSON.stringify(output)
  return s === undefined ? String(output).length : s.length
}

/** 落盘文本：string 原文（read 友好）；object/其它 → pretty JSON（多行 → read_file 可 offset/limit 行切片续读）。 */
export function resultPersistText(output: unknown): string {
  if (typeof output === 'string') return output
  if (output === undefined || output === null) return String(output)
  return JSON.stringify(output, null, 2)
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

/** 预算承载：output=最终内容；rawLen=仍驻留全量长度（null/缺省 = stub/内联/Infinity 已自限，不计批聚合）。 */
export interface ResultBudgetItem {
  toolCallId: string
  toolName: string
  maxResultSizeChars?: number
  output: unknown
  rawLen?: number | null
}

/** stub 判定（已落盘标记，B 级跳过其再压缩）。 */
function isPersistedStub(output: unknown): boolean {
  return typeof output === 'string' && output.startsWith('<persisted-output>')
}

/** A 级单结果：内容 > 生效限额 → 落盘（有根）或内联省略（无根/失败）。变异 item。导出供 A 级语义单测。 */
export async function applySingleBudget(it: ResultBudgetItem, dir: string | undefined): Promise<void> {
  const limit = effectiveResultLimit(it.maxResultSizeChars)
  if (limit === Number.POSITIVE_INFINITY) {
    // Infinity（read）：dispatch 永不落盘/预算，由工具自身语义护栏限尺寸——rawLen null（不参与批聚合）
    it.rawLen = null
    return
  }
  const len = resultContentLength(it.output)
  if (len <= limit) {
    it.rawLen = len // 仍驻留全量，可作批聚合压缩候选
    return
  }
  const full = resultPersistText(it.output)
  if (dir) {
    try {
      const path = join(dir, `${it.toolCallId}.txt`)
      await writeFile(path, full, 'utf8')
      it.output = buildPersistedStub(full, path)
      it.rawLen = null // 已落盘：小 stub，不计批预算
      return
    } catch {
      // 落盘失败 → 退内联（仍把大头移出上下文；绝不留全量原文）
    }
  }
  it.output = inlineElide(full, limit)
  it.rawLen = null // 已自限，不可再压
}

/** B 级每批聚合：仍驻留全量（rawLen 有值）的结果总长 > 批限额 → 从最大者起逐个落盘到限额内。
 *  落盘失败 → 该项内联省略（有界），继续压下一个——绝不静默放行超预算批次。 */
async function applyBatchAggregate(items: ResultBudgetItem[], dir: string | undefined): Promise<void> {
  if (!dir) return // 无产物根：仅 A 级各自主限（批聚合需落盘才能释放上下文——spec §7 诚实语义）
  for (;;) {
    const total = items.reduce((sum, it) => sum + (it.rawLen ?? 0), 0)
    if (total <= MAX_BATCH_RESULTS_CHARS) return
    // 候选：仍驻留全量（rawLen>0）且未 stub；取最大者，tie 按原始序稳定
    let bestIndex = -1
    let bestLen = 0
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      if (it.rawLen == null || it.rawLen <= 0) continue
      if (isPersistedStub(it.output)) continue
      if (it.rawLen > bestLen) {
        bestLen = it.rawLen
        bestIndex = i
      }
    }
    if (bestIndex < 0) return // 无可压缩候选（如只剩 Infinity/read 大结果），接受超限（read 自身单次 ≤100k）
    const it = items[bestIndex]!
    const limit = effectiveResultLimit(it.maxResultSizeChars)
    const full = resultPersistText(it.output)
    try {
      const path = join(dir, `${it.toolCallId}.txt`)
      await writeFile(path, full, 'utf8')
      it.output = buildPersistedStub(full, path)
      it.rawLen = null
    } catch {
      // 写失败：绝不留全量原文 → 内联省略（有界），标不可再压（防 D1 静默放行）
      it.output = inlineElide(full, limit)
      it.rawLen = null
    }
  }
}

/** dispatch 接入点：A+B 一趟做完，返回预算后 output（与传入顺序对齐）。
 *  产物根 mkdir 失败 → 整批退化 A-only（dir=undefined：A 级仍内联省略，每项自限）。 */
export async function budgetTurn(
  results: {
    toolCallId: string
    toolName: string
    output: unknown
    maxResultSizeChars?: number
    /** 这次产物带回的图像引用（有图 ⇒ 空文字产物也用「结果在图上」的文案，对齐 claudecode 的「非文本块算非空」）。 */
    images?: readonly unknown[]
  }[],
  dir: string | undefined,
): Promise<unknown[]> {
  let root = dir
  if (root !== undefined) {
    try {
      await mkdir(root, { recursive: true })
    } catch {
      root = undefined
    }
  }
  // 归一化在**预算之前**：预算尺寸/落盘文本都该按最终形态算（否则空产物会以 len=0 混过 A 级，
  // 落进日志仍是缺字段的形态——那正是本笔要堵的洞）。
  const items: ResultBudgetItem[] = results.map((r) => ({
    ...r,
    output: normalizeToolResultOutput(r.output, r.toolName, (r.images?.length ?? 0) > 0),
    rawLen: null,
  }))
  for (const it of items) await applySingleBudget(it, root)
  await applyBatchAggregate(items, root)
  return items.map((b) => b.output)
}
