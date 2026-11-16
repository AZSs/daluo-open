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

import { safeSideChannel } from '../session/storage/side-channel.ts'
import { fileHash } from './content-hash.ts'

/** 单结果限额（A 级，对齐上游 min(声明, 全局 50_000)）。 */
export const DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000
/** 单结果限额的**全局上限**旋钮（issue #42）：`Math.min(工具声明, 本值)` 里的本值。 */
export const RESULT_LIMIT_ENV = 'DALUO_TOOL_RESULT_MAX_CHARS'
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
export function effectiveResultLimit(declared: number | undefined, globalLimit: number = DEFAULT_MAX_RESULT_SIZE_CHARS): number {
  if (declared === undefined) return globalLimit
  if (declared === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
  return Math.min(declared, globalLimit)
}

/**
 * 从进程环境读全局上限（`spec/result-budget.md` §1 演进，issue #42）。
 *
 * **为什么要有它**：50_000 是「对齐上游」的缺省值，但对小上下文窗口的模型（或只想让它早点落盘的
 * 长会话）来说太宽——落到账上就是一轮里塞进十几个 50k 结果。此前它写死在 `effectiveResultLimit` 里，
 * 用户没有任何旋钮。
 *
 * **坏值 fail loud**（口径同 `agent/budget.ts` 的 `sessionBudgetFromEnv`）：静默退回 50_000 会让
 * 「我明明设了 8000」变成查不出的悬案——那比报错贵得多。
 *
 * **写小 ≠ 省钱（实测，issue #44）**：调得越低，模型越会**转头去 `read_file` 补读**那份持久化文件
 * （read 走 `Infinity` 例外，不受本预算约束）⇒ 上下文里又出现整份内容，只是多了往返。
 * 外部评测平台在 SWE-bench Lite 上三组实测：50k → 590s、8k → 487s、**2k → 888s（+51% 时长，token 几乎不降）**。
 * 故：**一般不要低于 8000**；真要压常驻体积，该动的是**调用次数**而不是单条上限
 * （同批实测：收紧验证者轮次预算 ⇒ −41% 时长 / −57% token）。详见 `spec/result-budget.md` 演进的 #44 节。
 */
export function resultLimitFromEnv(env: Record<string, string | undefined>): number {
  const raw = env[RESULT_LIMIT_ENV]
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_RESULT_SIZE_CHARS
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${RESULT_LIMIT_ENV} 非法：'${raw}' —— 须为正整数（单条工具结果超过它即落盘，单位字符）`)
  }
  return n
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

/** 行数（**截断自证**用）：空串 0 行；否则按 `\n` 数（末尾无换行不自增一行，报的是实际行数）。 */
function lineCountOf(text: string): number {
  return text === '' ? 0 : text.split('\n').length
}

/** 中段省略标记（对齐 codex `format_truncation_marker`：在**丢掉的位置**如实报出丢了多少）。 */
function middleOmitted(omitted: number): string {
  return `\n…[省略 ${omitted} 字符]…\n`
}

/** 头：切在最近换行**前**（没有可切的行就整头）——不留半行长行。 */
function cutHeadAtNewline(head: string): string {
  const nl = head.lastIndexOf('\n')
  return nl > 0 ? head.slice(0, nl) : head
}

/** 尾：从最近换行**后**起（没有可切的行就整尾）——不从半行中间开始。 */
function cutTailAtNewline(tail: string): string {
  const nl = tail.indexOf('\n')
  return nl >= 0 && nl + 1 < tail.length ? tail.slice(nl + 1) : tail
}

/**
 * **中段截断**（head + 省略标记 + tail）：保留首尾、丢掉中段，并在丢掉的位置报出省略量。
 *
 * **为什么必须留尾**（对齐 codex `utils/string/src/truncate.rs` 的 `truncate_middle_chars` 与
 * `core/src/unified_exec/head_tail_buffer.rs` 的 `HeadTailBuffer`）：工具的**结论与报错几乎总在输出
 * 末尾**——stack trace 的最后一行、`FAIL`/`error:` 汇总行、测试的 `N passed / M failed`、
 * `nothing to commit`。只留头等于**把最有用的部分丢掉**（本仓此前正是只留头）。
 *
 * 预算 **50/50 对分**（同 codex `split_budget`：左取 `limit/2`、右取余数）；两侧都**尽量切在换行边界**
 * （本仓既有取舍，codex 不做这件事——切半个长行在终端里更难读）。
 * **省略量按实际保留长度算**（不是按预算算），故报出的数字与正文自洽。
 */
export function truncateMiddle(text: string, limit: number): string {
  return truncateMiddleParts(text, limit).body
}

/** 字符计数口径 = **Unicode 码点**（不是 UTF-16 单元）：`😀` 是 1 个码点、2 个 UTF-16 单元。 */
function 码点数(text: string): number {
  let n = 0
  for (const _ of text) n += 1
  return n
}

/**
 * `truncateMiddle` 的可复用形态：正文与**实际**省略量（内联省略的自证尾注要用这个数）。
 *
 * **按码点切**（2026-10-31，P2 小加固）：此前用 UTF-16 下标切 head/tail，代理对会被劈成两个
 * 孤立 surrogate——落进日志/终端就是乱码。口径与 `session/title.ts`（按码点累加）同一条。
 * `omitted` 也是码点数（保证「保留 + 省略 = 原文」在尾注里算得平）。
 */
function truncateMiddleParts(text: string, limit: number): { body: string; omitted: number } {
  if (text.length <= limit) return { body: text, omitted: 0 } // 快路径：UTF-16 都不超限 ⇒ 码点更不超
  const 码点 = Array.from(text)
  if (码点.length <= limit) return { body: text, omitted: 0 } // 只是 UTF-16 超限（代理对）⇒ 不假截断
  const headBudget = Math.floor(limit / 2)
  const head = cutHeadAtNewline(码点.slice(0, headBudget).join(''))
  const tail = cutTailAtNewline(码点.slice(码点.length - (limit - headBudget)).join(''))
  const omitted = 码点.length - 码点数(head) - 码点数(tail)
  return { body: `${head}${middleOmitted(omitted)}${tail}`, omitted }
}

/** 预览 = 中段截断（head+tail），不长于 `max`（省略标记另计）。名字沿用，语义见 `truncateMiddle`。 */
export function previewOf(full: string, max = PREVIEW_CHARS): string {
  return truncateMiddle(full, max)
}

/**
 * **结果正文的展示预览**（`spec/tui.md` 刀13）：工具卡要在面板上画正文，而进度外发那一路原本只载
 * `summary`（= **入参**摘要，`toolCallSummary` 还截到 120 字符）——壳拿它拼正文只能拼出一张假卡。
 *
 * 口径：**与落盘/送模型同一份文本同源**（先 `normalizeToolResultOutput` 补空结果文案，
 * 再 `resultPersistText` 转成可读文本），最后 `previewOf` 裁成「头 + 省略标记 + 尾」。
 * 于是「屏上看到的」「日志里的」「模型读到的」是同一份东西，不另造摘要（另造就一定会漂）。
 */
export function 结果展示预览(output: unknown, toolName: string, hasImages = false): string {
  return previewOf(resultPersistText(normalizeToolResultOutput(output, toolName, hasImages)))
}


/** 产物侧车（`G2-34` 第四格 / `G2-36` 的完整性校验：`<id>.txt.meta.json`）。 */
/**
 * 写产物 + **落盘时的指纹**（`G2-34` 的第四格 / `G2-36`）：
 * `<id>.txt` 旁边放一份 `<id>.txt.meta.json`（`{ sha256, bytes, lines }`）。
 *
 * 为什么要有它：`read_file` 读回来的字节**没有任何办法**知道「这是不是当初那份」——
 * 外部改写 / 磁盘截断 / 手滑 `>` 覆盖，读到的都是「另一份看起来正常的内容」。有了这份侧车，
 * 读侧比一次指纹就能**明说**「工件损坏」，而不是把脏字节当依据（上游的 `ArtifactCorruptionError`
 * 就是这条）。**它不是安全机制**（指纹跟着文件一起在本地，不做防篡改承诺），只挡**意外损坏**。
 */
export function 侧车路径(path: string): string {
  return `${path}.meta.json`
}

async function 写产物与指纹(path: string, full: string): Promise<void> {
  await writeFile(path, full, 'utf8')
  await writeFile(侧车路径(path), `${JSON.stringify({ sha256: fileHash(full), bytes: Buffer.byteLength(full, 'utf8'), lines: lineCountOf(full) })}\n`, 'utf8')
}

/** persisted-output stub（确定性：full+path → 同 stub）。模型据此 read_file 续读完整。 */
export function buildPersistedStub(full: string, path: string): string {
  const kb = full.length / 1024
  const size = kb >= 1000 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(1)} KB`
  return (
    `<persisted-output>\n` +
    // 规模与行数**都报**（对齐 codex `formatted_truncate_text` 的
    // `Warning: truncated output (original token count: N) / Total output lines: M`）：
    // 模型据此决定「值不值得去 read_file 补全」，而不是看到一个模糊的「太大了」。
    `Output too large (${size}, ${lineCountOf(full)} lines). Full output saved to: ${path}\n\n` +
    `Preview (head+tail of ${PREVIEW_CHARS} chars; the middle is omitted):\n${previewOf(full)}\n` +
    `...\n</persisted-output>`
  )
}

/**
 * 内联省略（产物根不可用/落盘失败 fallback）：中段截断 + **自证尾注**，无文件引用。
 *
 * 尾注四件（对齐 codex `formatted_truncate_text` 的自证头，改成本仓的尾注形态、并把 token 口径换成
 * **字符**——本仓无 tokenizer）：原文规模 / 行数 / 省略量 / 下一步怎么做。
 * 再加一句**不要从部分输出推断结论**（这条取自 Tianshu `tool-result-truncate.ts` 的既有做法——
 * 部分输出最危险的用法就是被当成全局事实）。
 */
export function inlineElide(text: string, limit: number): string {
  // 没超限就**别贴「输出过大」的尾注**（调用方按预算判定调用，这里兜一个总函数形态：
  // 贴着假尾注会让模型以为有东西被丢了）。口径同 `truncateMiddle`：**码点**（否则尾注里
  // 「原文规模」与「省略量」一个按 UTF-16 一个按码点，算不平）。
  const 原文规模 = 码点数(text)
  if (原文规模 <= limit) return text
  const { body, omitted } = truncateMiddleParts(text, limit)
  return (
    `${body}\n` +
    `…[输出过大：原文共 ${原文规模} 字符 / ${lineCountOf(text)} 行，中段省略 ${omitted} 字符（首尾已保留）。` +
    `完整输出未落盘——请改用更窄命令 / offset+limit 分段获取；不要从这段部分输出推断整体结论。]`
  )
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
export async function applySingleBudget(
  it: ResultBudgetItem,
  dir: string | undefined,
  globalLimit: number = DEFAULT_MAX_RESULT_SIZE_CHARS,
): Promise<void> {
  const limit = effectiveResultLimit(it.maxResultSizeChars, globalLimit)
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
    const ok = await safeSideChannel('tool-result-offload', async () => {
      const path = join(dir, `${it.toolCallId}.txt`)
      await 写产物与指纹(path, full)
      it.output = buildPersistedStub(full, path)
      it.rawLen = null // 已落盘：小 stub，不计批预算
    })
    if (ok) return
    // 落盘失败已降级 + 出声（safeSideChannel）→ 退内联（仍把大头移出上下文；绝不留全量原文）
  }
  it.output = inlineElide(full, limit)
  it.rawLen = null // 已自限，不可再压
}

/** B 级每批聚合：仍驻留全量（rawLen 有值）的结果总长 > 批限额 → 从最大者起逐个落盘到限额内。
 *  落盘失败 → 该项内联省略（有界），继续压下一个——绝不静默放行超预算批次。 */
async function applyBatchAggregate(
  items: ResultBudgetItem[],
  dir: string | undefined,
  globalLimit: number = DEFAULT_MAX_RESULT_SIZE_CHARS,
): Promise<void> {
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
    const limit = effectiveResultLimit(it.maxResultSizeChars, globalLimit)
    const full = resultPersistText(it.output)
    const ok = await safeSideChannel('tool-result-offload', async () => {
      const path = join(dir, `${it.toolCallId}.txt`)
      await 写产物与指纹(path, full)
      it.output = buildPersistedStub(full, path)
      it.rawLen = null
    })
    if (!ok) {
      // 写失败已降级 + 出声（safeSideChannel）：绝不留全量原文 → 内联省略（有界），标不可再压（防 D1 静默放行）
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
  /** 全局上限（缺省 50_000；dispatch 从 `DALUO_TOOL_RESULT_MAX_CHARS` 解析后传进来）。 */
  opts: { maxResultChars?: number } = {},
): Promise<unknown[]> {
  const globalLimit = opts.maxResultChars ?? DEFAULT_MAX_RESULT_SIZE_CHARS
  let root = dir
  if (root !== undefined) {
    const target = root
    const made = await safeSideChannel('tool-results-root', () => mkdir(target, { recursive: true }))
    if (!made) root = undefined
  }
  // 归一化在**预算之前**：预算尺寸/落盘文本都该按最终形态算（否则空产物会以 len=0 混过 A 级，
  // 落进日志仍是缺字段的形态——那正是本笔要堵的洞）。
  const items: ResultBudgetItem[] = results.map((r) => ({
    ...r,
    output: normalizeToolResultOutput(r.output, r.toolName, (r.images?.length ?? 0) > 0),
    rawLen: null,
  }))
  for (const it of items) await applySingleBudget(it, root, globalLimit)
  await applyBatchAggregate(items, root, globalLimit)
  return items.map((b) => b.output)
}
