/**
 * daluo usage（spec/session-event.md 演进节）：会话 token 用量表——**消费 `message/assistant.usage`**。
 *
 * 为什么要有这个命令：usage 落盘后若没有读侧，就是**死字段**（本仓已有 `Tool.timeoutMs` 的前车之鉴）。
 * 它同时是「批阅/成本」的最小可用面：`sumUsage` 是纯函数原语，命令只是薄壳。
 *
 * 与 `ls` 同约定：纯逻辑收参数（不碰 cwd/exit），单会话损坏标 corrupt 不中断整表。
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { replayFile } from '@daluo/core/internal'
import { 是会话日志名 } from '@daluo/core/internal'
import { cacheDiagnosticsForEvents, costForEvents, estimateTokens, formatAmount, formatCacheBreaks, formatCacheDiagnostics, formatTokenMeasurement, loadSettingsSync, measureSessionTokens, pricingTableFrom, SETTING_PRICING_CURRENCY, SETTING_PRICING_MODELS, stringSetting, styleDriftForEvents, sumSideCalls, sumUsage, type CacheDiagnostics, type CostBreakdown, type IgnoredEventInfo, type PricingTable, type SideCallTotals, type TokenMeasurement, type UsageTotals } from '@daluo/core/internal'

export interface UsageReport extends UsageTotals {
  /** logFile basename。 */
  file: string
  sessionId?: string
  /** 会话日志损坏（replay throw）——仍列出但标注（不炸整表）。 */
  corrupt?: boolean
  /** 缓存诊断（G8-04）：稳态命中率、缺账、短前缀与异常排查清单。 */
  cacheDiagnostics: CacheDiagnostics
  /**
   * **风格漂移**（G4-40）：零 LLM 算出来的「回复形态」漂移（代码占比/列表/句长…）。
   * 前半段回复当基线、后半段当现状；样本不足或没漂到阈值 ⇒ `undefined` / 无 note。
   */
  styleDrift?: { drift: number; note?: string; baselineReplies: number; currentReplies: number }
  /**
   * **当前压力快照**（`spec/token-meter.md`，`G7-20` 合并片）：单一快照（实测锚定 / 自行估算 + 有符号增量）。
   * 与 `sumUsage`（**累计**）是两个口径——这里答的是「窗口现在占了多少」，不是「一共烧了多少」。
   * 会话损坏 ⇒ 不给（那份账本身不可信）。
   */
  tokens?: TokenMeasurement
}

/** 单文件用量（损坏 → corrupt 标注，全 0）。 */
export async function usageForLog(logFile: string, file = logFile.split('/').pop() ?? logFile, pricing?: PricingTable): Promise<UsageReport> {
  try {
    const { events, state, truncated, ignored } = await replayFile(logFile)
    // 只读：报末行残行但**不修文件**——此前用 EventLog.restore ⇒ 列个目录就改会话（spec/session-replay.md 决策 3）。
    return { file, sessionId: state.sessionId, ...sumUsage(events), sideCalls: sumSideCalls(events), cacheDiagnostics: cacheDiagnosticsForEvents(events), styleDrift: styleDriftForEvents(events), tokens: measureSessionTokens(events, estimateTokens), ...(pricing !== undefined ? { cost: costForEvents(events, pricing) } : {}), ...(truncated !== undefined ? { truncated: true } : {}), ...(ignored.length > 0 ? { ignored } : {}) }
  } catch {
    return {
      file,
      corrupt: true,
      requests: 0,
      withUsage: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheDiagnostics: cacheDiagnosticsForEvents([]),
      styleDrift: undefined,
    }
  }
}

/** 目录下全部会话的用量（按 totalTokens desc；缺 usage 的排后面）。 */
export async function usageForDir(sessionsDir: string, pricing?: PricingTable): Promise<UsageReport[]> {
  let files: string[]
  try {
    files = (await readdir(sessionsDir)).filter((f) => 是会话日志名(f))
  } catch {
    return [] // 目录不存在 → 无会话
  }
  const reports = await Promise.all(files.map((name) => usageForLog(join(sessionsDir, name), name, pricing)))
  return reports.sort((a, b) => b.totalTokens - a.totalTokens)
}

/** 渲染用量表（纯函数：CLI 测试不依赖被 runner 接管的 stdout）。 */
export function renderUsage(reports: readonly UsageReport[]): string {
  if (reports.length === 0) {
    return '无历史会话（.daluo/sessions 空）。\n'
  }
  const out: string[] = []
  let sum: UsageTotals = { requests: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  // 成本合计（`spec/pricing.md`）：只在**有报告带成本**时累计——没配定价就整块不出现。
  let 费用合计 = 0
  let 费用币种: string | undefined
  let anyCache = false
  // 旁路调用合计（`P1-39` 步一）：与对话账分开累计，单独一行——「一共烧了多少」有两个口径。
  let 旁路: SideCallTotals = { calls: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  for (const r of reports) {
    const 缺账 = r.withUsage < r.requests ? `  (${r.requests - r.withUsage} 轮无 usage 记录)` : ''
    const note = r.corrupt ? '  [corrupt]' : `${缺账}${r.truncated ? '  [torn-tail]' : ''}${r.ignored !== undefined ? formatIgnored(r.ignored) : ''}`
    // 缓存命中率（有账才显示）：prompt cache 是否生效的唯一观测面——agent 长会话里它直接决定成本
    const cache = r.cachedTokens !== undefined && r.promptTokens > 0
      ? `  cache ${r.cachedTokens} (${Math.round((r.cachedTokens / r.promptTokens) * 100)}%)`
      : ''
    const reasoning = r.reasoningTokens !== undefined ? `  reasoning ${r.reasoningTokens}` : ''
    out.push(
      `${r.file}  ${r.withUsage}/${r.requests} 轮有账  prompt ${r.promptTokens}${cache}  completion ${r.completionTokens}${reasoning}  合计 ${r.totalTokens}${note}\n`,
    )
    out.push(`  ${formatCacheDiagnostics(r.cacheDiagnostics)}\n`)
    // **当前压力**（spec/token-meter.md）：与上面的累计账是两个口径——这里回答「窗口现在占了多少」
    if (r.tokens !== undefined) out.push(`  ${formatTokenMeasurement(r.tokens)}\n`)
    // 成本（spec/pricing.md，G8-30 第 2+3 段）：**只在配了定价时出现**（没配就整块不出现，不显示 0）。
    if (r.cost !== undefined) {
      out.push(`  ${formatCost(r.cost)}\n`)
      费用合计 += r.cost.total
      费用币种 = r.cost.currency
    }
    // 断裂归因（G1-04）：只在**真断过**时多一行——「这次为什么没命中」的答案在这里
    const 断裂 = formatCacheBreaks(r.cacheDiagnostics.breaks, r.cacheDiagnostics.breaksTotal)
    if (断裂 !== undefined) out.push(`  ${断裂}\n`)
    // 自造的下降单列（G1-56）：它**不是故障**，但不说不等于不存在——否则「回收一次断一次」
    // 会被读成命中率在退化（`breaksTotal` 已经把它排除在外，这里补一句它去哪了）。
    if (r.cacheDiagnostics.expectedDrops > 0) {
      out.push(`  其中 ${r.cacheDiagnostics.expectedDrops} 条是**我们自己造的下降**（紧随其后的压缩 / 回收，不算故障）\n`)
    }
    // **风格漂移**（G4-40）：零 LLM 算出来的形态漂移（代码占比/列表/句长…），超阈值才多一行。
    // 放在**读侧**而不是主循环：给模型塞「你的文风漂了」的噪声收益不明，而这个数给人看才可行动。
    if (r.styleDrift?.note !== undefined) out.push(`  ${r.styleDrift.note}\n`)
    // **旁路调用的账**（`P1-39` 步一）：记忆提取是 turn 边界的一次独立请求，此前它的 token 账
    // 根本不存在于任何日志里 ⇒ 这张表系统性少算它。**与对话账分字段**（对话轮是命中率的分母，
    // 混进来会让口径失真）；只在真有过旁路调用时出现（没量到就不显示）。
    if (r.sideCalls !== undefined && r.sideCalls.calls > 0) {
      out.push(`  ${formatSideCalls(r.sideCalls)}\n`)
      旁路 = {
        calls: 旁路.calls + r.sideCalls.calls,
        withUsage: 旁路.withUsage + r.sideCalls.withUsage,
        promptTokens: 旁路.promptTokens + r.sideCalls.promptTokens,
        completionTokens: 旁路.completionTokens + r.sideCalls.completionTokens,
        totalTokens: 旁路.totalTokens + r.sideCalls.totalTokens,
      }
    }
    sum = {
      requests: sum.requests + r.requests,
      withUsage: sum.withUsage + r.withUsage,
      promptTokens: sum.promptTokens + r.promptTokens,
      completionTokens: sum.completionTokens + r.completionTokens,
      totalTokens: sum.totalTokens + r.totalTokens,
      ...(sum.cachedTokens !== undefined || r.cachedTokens !== undefined
        ? { cachedTokens: (sum.cachedTokens ?? 0) + (r.cachedTokens ?? 0) }
        : {}),
      ...(sum.reasoningTokens !== undefined || r.reasoningTokens !== undefined
        ? { reasoningTokens: (sum.reasoningTokens ?? 0) + (r.reasoningTokens ?? 0) }
        : {}),
    }
    if (r.cachedTokens !== undefined) anyCache = true
  }
  const cacheSum = anyCache && sum.promptTokens > 0
    ? `  cache ${sum.cachedTokens ?? 0} (${Math.round(((sum.cachedTokens ?? 0) / sum.promptTokens) * 100)}%)`
    : ''
  out.push(
    `\n合计：${sum.withUsage}/${sum.requests} 轮有账  prompt ${sum.promptTokens}${cacheSum}  completion ${sum.completionTokens}  合计 ${sum.totalTokens} tokens${费用币种 === undefined ? '' : `  费用合计 ${formatAmount(费用合计)} ${费用币种}`}\n`,
  )
  // 旁路合计（`P1-39` 步一）：单独一行、**不并进上面那个「合计」** —— 对话轮数/命中率的分母不能混。
  if (旁路.calls > 0) out.push(`旁路：${formatSideCalls(旁路)}\n`)
  return out.join('')
}

/** 打印用量表（薄壳；纯逻辑在 renderUsage）。 */
export async function printUsage(promise: Promise<UsageReport[]>): Promise<void> {
  process.stdout.write(renderUsage(await promise))
}

/**
 * 从用户设置装载定价表（`spec/pricing.md`，`G8-30` 第 2 段）：`pricing.models` + `pricing.currency`。
 * **没配 ⇒ undefined**（调用方据此整块不显示成本）；形状坏 ⇒ **抛**（调用方降级成「不显示成本」+ 出声，
 * 宁可不显示，也不显示算错的成本）。
 */
export function pricingFromSettings(settingsFile: string): PricingTable | undefined {
  const settings = loadSettingsSync(settingsFile)
  return pricingTableFrom(
    settings.values[SETTING_PRICING_MODELS],
    stringSetting(settings, SETTING_PRICING_CURRENCY) ?? 'USD',
  )
}

/**
 * `UsageReport` 的补充分片（TS 接口声明合并，`G3-38`）——**为什么追加在文件末尾**见 `ls.ts` 尾部的同名说明
 * （本文件被 `usage.ts:1/37/39/61` 按行号引用 ⇒ 中部插行会让引用静默指错）。
 *
 * `truncated`：末行物理残行被忽略（`replayFile` 的 `truncated`）——用量照算但必须让使用者知道（标 `[torn-tail]`）。
 *
 * `ignored`（`G1-04` 自审 L5）：跳过的「本版本不认识、但自己声明了 `ignorable: true`」的事件。跳过是**正确**
 * 行为（不 fail loud），但「这份日志里有本版本算不进去的账」直接决定用量/成本的**可信度**——不报出来，
 * 使用者会把「算漏了」当成「没发生过」（标 `[ignored N: 类型]`）。与 `truncated` 同族，故并在这个分片里。
 */
export interface UsageReport {
  truncated?: boolean
  ignored?: readonly IgnoredEventInfo[]
}

/**
 * 成本行（纯函数，可单测）：`费用 1.64 USD（m-1 1.64） · 未定价 1 轮（贵模型）`。
 *
 * **无定价的档必须出现**（`未定价`）——否则合计少算了什么，使用者看不出来（缺账不当 0 的可视面）。
 */
export function formatCost(c: CostBreakdown): string {
  const 明细 = c.byModel.map((l) => `${l.model ?? '未知模型'} ${formatAmount(l.cost)}`).join(' · ')
  const 未定价 = c.unpriced.length === 0
    ? ''
    : ` · 未定价 ${c.unpriced.reduce((s, u) => s + u.requests, 0)} 轮（${c.unpriced.map((u) => u.model ?? '未知模型').join(' / ')}）`
  return `费用 ${formatAmount(c.total)} ${c.currency}${明细 === '' ? '' : `（${明细}）`}${未定价}`
}

/**
 * `UsageReport` 的成本分片（TS 接口声明合并）——**为什么追加在文件末尾**见上方同名说明
 * （本文件被 `usage.ts:1/37/39/61` 按行号引用 ⇒ 中部插行会让引用静默指错）。
 */
export interface UsageReport {
  /** 成本拆分（`spec/pricing.md`）：**只在调用方给了定价表时才有**。 */
  cost?: CostBreakdown
}

/**
 * 旁路调用的账（`P1-39` 步一）——**声明合并追加在文件末尾**，不在中部插字段：
 * 本文件被十几处 spec / 注释按行号引用（`usage.ts:1/37/39/61`），中部插行会让它们静默指错。
 */
export interface UsageReport {
  /**
   * 旁路 LLM 调用的 token 账（当前来源：`memory/extract`）。与 `UsageTotals` **分字段**——
   * 对话轮是命中率与「平均每轮」的分母，混进来会让口径失真。缺省 = 这次会话没有旁路调用。
   */
  sideCalls?: SideCallTotals
}

/** 旁路账的一行摘要（`calls` 含没拿到 usage 的那些，如实分开报）。 */
function formatSideCalls(s: SideCallTotals): string {
  const 缺账 = s.withUsage < s.calls ? `（其中 ${s.calls - s.withUsage} 次没拿到 usage）` : ''
  return `旁路调用 ${s.calls} 次${缺账}  prompt ${s.promptTokens}  completion ${s.completionTokens}  合计 ${s.totalTokens} tokens`
}

/** `[ignored 2: telemetry/heartbeat]` —— 类型去重列出（同名多条只报一次），条数给真实的。 */
export function formatIgnored(ignored: readonly IgnoredEventInfo[]): string {
  const 类型 = [...new Set(ignored.map((i) => i.type))]
  return `  [ignored ${ignored.length}: ${类型.join(' / ')}]`
}
