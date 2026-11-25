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
import { cacheDiagnosticsForEvents, costForEvents, estimateTokens, formatAmount, formatCacheBreaks, formatCacheDiagnostics, formatTokenMeasurement, loadSettingsSync, measureSessionTokens, pricingTableFrom, SETTING_PRICING_CURRENCY, SETTING_PRICING_MODELS, stringSetting, STYLE_DRIFT_THRESHOLD, styleDriftForEvents, sumExtractResults, sumSideCalls, sumUsage, type CacheDiagnostics, type CostBreakdown, type ExtractResultTotals, type IgnoredEventInfo, type PricingTable, type SideCallTotals, type TokenMeasurement, type UsageTotals } from '@daluo/core/internal'

export interface UsageReport extends UsageTotals {
  /** logFile basename。 */
  file: string
  sessionId?: string
  /** 会话日志损坏（replay throw）——仍列出但标注（不炸整表）。 */
  corrupt?: boolean
  /** 损坏归因（2026-11-25）：`checksum` = 内容被改过 / `format` = 文件比代码新 / `parse` = JSON-schema 坏 / `other`。 */
  corruptReason?: 'checksum' | 'format' | 'parse' | 'other'
  /** 缓存诊断（G8-04）：稳态命中率、缺账、短前缀与异常排查清单。 */
  cacheDiagnostics: CacheDiagnostics
  /**
   * **风格漂移**（G4-40）：零 LLM 算出来的「回复形态」漂移（代码占比/列表/句长…）。
   * **固定首 N 条回复当基线、最后 N 条当现状**（N = `BASELINE_REPLIES`，2026-09-22 自审从「前后各半」改的：
   * 那样基线会随会话变长而移动）；样本 < 2N 或没漂到阈值 ⇒ `undefined` / 无 note。
   * 真日志里 85 份只有 1 份够 10 条**文本**回复（其余多是纯工具调用轮）——沉默是有意的。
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
    return { file, sessionId: state.sessionId, ...sumUsage(events), sideCalls: sumSideCalls(events), extractResults: sumExtractResults(events), cacheDiagnostics: cacheDiagnosticsForEvents(events), styleDrift: styleDriftForEvents(events), tokens: measureSessionTokens(events, estimateTokens), ...(pricing !== undefined ? { cost: costForEvents(events, pricing) } : {}), ...(truncated !== undefined ? { truncated: true } : {}), ...(ignored.length > 0 ? { ignored } : {}) }
  } catch (error) {
    /**
     * **归因**（2026-11-25）：此前一律只标 `corrupt`，于是「校验和不匹配」（内容被改过）与「JSON 坏了」
     * 在读数上长得一样——查不出该修什么。实测本机 144 份里 15 份是前者（一次批量拷贝留下的）。
     */
    const msg = error instanceof Error ? error.message : String(error)
    const reason = /校验和不匹配/.test(msg) ? 'checksum' : /format version|需升级以读取/.test(msg) ? 'format' : /seq|schema|json/i.test(msg) ? 'parse' : 'other'
    return {
      file,
      corrupt: true,
      corruptReason: reason,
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
  // 未定价轮次合计（2026-10-23）：「合计」是大家唯一会引用的数，**必须说出它漏算了多少轮**，
  // 否则读成「总花费就这么多」。老日志没有 `model` 字段 ⇒ 整份会话都可能是未定价。
  let 未定价轮 = 0
  let anyCache = false
  // 损坏日志份数（2026-10-23）：它们的账**一个数都没读到** ⇒ 合计行要能说「无可算账目」，
  // 而不是拿两个空会话掩盖成 `0/0 轮有账`。
  let 损坏数 = 0
  // 旁路调用合计（`P1-39` 步一）：与对话账分开累计，单独一行——「一共烧了多少」有两个口径。
  let 旁路: SideCallTotals = { calls: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  // 旁路调用**结果**合计（2026-10-23）：账的口径之外再看「结果好不好」——只出合计，见 `formatExtractResults`。
  let 提取: ExtractResultTotals = { admitted: 0, allRejected: 0, empty: 0, unusable: 0, errored: 0, unlabeled: 0 }
  for (const r of reports) {
    // **「不知道」不许印成 0**（2026-10-23；与 `formatCost` 的「无法折算」是同一条纪律的另两个落点）：
    //  ① 日志损坏 ⇒ 一个数都没读到（`replayFile` 抛了），可这一行原来印 `0/0 轮有账 … 合计 0` +
    //     「cache 诊断：provider 未回缓存指标」——那不是 provider 的问题，是把「读不出」说成了「花了 0 / provider 没给」；
    //  ② 有轮次、但**一轮都没 usage**（85 份真日志里 5 份，最长 35 轮）⇒ 那几个 0 是**空集合求和**，
    //     不是「这个会话没花 token」。真 0（0/0 轮）照旧印 0：那时「没发生」是事实。
    if (r.corrupt) {
      const 因 = r.corruptReason === 'checksum' ? '校验和不匹配' : r.corruptReason === 'format' ? '格式版本比代码新' : r.corruptReason === 'parse' ? 'JSON/schema 校验失败' : '解析失败'
      out.push(`${r.file}  [corrupt：${因}] 用量未知（不代表花了 0）${r.corruptReason === 'checksum' ? `——用 \`daluo log ${r.file} --salvage\` 只读抢救` : ''}\n`)
      损坏数 += 1
      continue
    }
    const 部分缺账 = r.withUsage > 0 && r.withUsage < r.requests
    const 全无账 = r.withUsage === 0 && r.requests > 0
    const 缺账 = 部分缺账 ? `  (${r.requests - r.withUsage} 轮无 usage 记录)` : ''
    const note = `${缺账}${r.truncated ? '  [torn-tail]' : ''}${r.ignored !== undefined ? formatIgnored(r.ignored) : ''}`
    // 缓存命中率（有账才显示）：prompt cache 是否生效的唯一观测面——agent 长会话里它直接决定成本
    const cache = r.cachedTokens !== undefined && r.promptTokens > 0
      ? `  cache ${r.cachedTokens} (${Math.round((r.cachedTokens / r.promptTokens) * 100)}%)`
      : ''
    const reasoning = r.reasoningTokens !== undefined ? `  reasoning ${r.reasoningTokens}` : ''
    const 数字段 = 全无账
      ? '无 token 账'
      : `prompt ${r.promptTokens}${cache}  completion ${r.completionTokens}${reasoning}  合计 ${r.totalTokens}`
    out.push(`${r.file}  ${r.withUsage}/${r.requests} 轮有账  ${数字段}${note}\n`)
    out.push(`  ${formatCacheDiagnostics(r.cacheDiagnostics)}\n`)
    // **当前压力**（spec/token-meter.md）：与上面的累计账是两个口径——这里回答「窗口现在占了多少」
    if (r.tokens !== undefined) out.push(`  ${formatTokenMeasurement(r.tokens)}\n`)
    // 成本（spec/pricing.md，G8-30 第 2+3 段）：**只在配了定价时出现**（没配就整块不出现，不显示 0）。
    if (r.cost !== undefined) {
      out.push(`  ${formatCost(r.cost)}\n`)
      费用合计 += r.cost.total
      费用币种 = r.cost.currency
      未定价轮 += r.cost.unpriced.reduce((s, u) => s + u.requests, 0)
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
    if (r.extractResults !== undefined) {
      const e = r.extractResults
      提取 = {
        admitted: 提取.admitted + e.admitted,
        allRejected: 提取.allRejected + e.allRejected,
        empty: 提取.empty + e.empty,
        unusable: 提取.unusable + e.unusable,
        errored: 提取.errored + e.errored,
        unlabeled: 提取.unlabeled + e.unlabeled,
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
  // 费用合计（2026-10-23）：**一行价都折不出来时不给 `0`**（0 是「花了 0」，这里是「不知道」），
  // 有价但有轮没定时**必须说出漏了多少轮** —— 这行是读者唯一会引用的数。
  const 费用段 = 费用币种 === undefined
    ? ''
    : 费用合计 > 0 || 未定价轮 === 0
      ? `  费用合计 ${formatAmount(费用合计)} ${费用币种}${未定价轮 > 0 ? `（另有 ${未定价轮} 轮未定价未计入）` : ''}`
      : `  费用合计 无法折算（${未定价轮} 轮全部未定价）`
  // 无账轮次（2026-10-23）：token 合计是**有账那些轮**的和——`1121/1163` 里的 42 轮量不在里面。
  // 与费用段同一条纪律：这行是读者唯一会引用的数，**漏算了多少轮必须自己说出来**
  // （TUI 用量面板早就这么说了：「那几轮的量不在上面的账里」，两处口径要一致）。
  // 三档：①有部分账 ⇒ 报合计 + 漏了几轮；②轮次全无账 ⇒ **不算** token 合计（那几个 0 是空集合求和）；
  // ③只剩损坏日志 ⇒ 连轮数都没有，别印 `0/0`（那是「什么都不完整」冒充「什么都没发生」）。
  const 无账轮 = sum.requests - sum.withUsage
  const 账目段 = 损坏数 > 0 && sum.requests === 0
    ? `无可算账目（${损坏数} 份日志损坏）`
    : sum.withUsage === 0 && sum.requests > 0
      ? `0/${sum.requests} 轮有账  全部无账（${sum.requests} 轮都没 usage）——token 合计算不出来`
      : `${sum.withUsage}/${sum.requests} 轮有账${无账轮 > 0 ? `（另有 ${无账轮} 轮无账未计入）` : ''}  prompt ${sum.promptTokens}${cacheSum}  completion ${sum.completionTokens}  合计 ${sum.totalTokens} tokens`
  out.push(`\n合计：${账目段}${费用段}\n`)
  // 旁路合计（`P1-39` 步一）：单独一行、**不并进上面那个「合计」** —— 对话轮数/命中率的分母不能混。
  if (旁路.calls > 0) out.push(`旁路：${formatSideCalls(旁路)}\n`)
  // 提取**结果**合计（2026-10-23）：与上面那行「账」并列、不合并——「花了多少」与「结果好不好」
  // 是两个问题，一屏里各自一行；一次提取都没有 ⇒ 整行不出现（不是「0 次有产出」）。
  const 提取总数 = 提取.admitted + 提取.allRejected + 提取.empty + 提取.unusable + 提取.errored + 提取.unlabeled
  if (提取总数 > 0) out.push(`${formatExtractResults(提取)}\n`)
  // **风格漂移的出场交代**（2026-10-23 取证）：单会话要 ≥ `2 × BASELINE_REPLIES`（10 条**文本**回复）
  // 才判，而真日志 85 份里只有 1 份够（多数轮是纯工具调用，`content` 里没有 text 分片）⇒
  // 逐行印「没漂」全是噪音，**一句不说**又会让读者以为没这个功能（「缺省 = 沉默」的老问题）。
  // 折中：末尾一行交代覆盖与结果。实测够样本的那份 drift = 0.038（远低于 0.25）——这行至今没报过漂移，
  // 是事实不是缺陷；跨会话合并口径也试过（全目录 214 条按时间排，drift 0.021）同样是哑的。
  out.push(格式漂移汇总(reports))
  return out.join('')
}

/**
 * 风格漂移的汇总行（纯函数）：**交代覆盖**，不只报结果。
 *
 * 为什么要单独一行：这个读数只在「文本回复 ≥ 10 条」的会话上算得出来，而真日志里 85 份只有 1 份够。
 * 逐行报「没漂」是噪音；什么都不说，读者会以为这功能不存在（「缺省 = 沉默」）。
 * 所以：够样本的就说清几份、最高多少、几份超阈值；一份都不够就把**门槛与原因**说出来（不是没算，是算不出来）。
 */
function 格式漂移汇总(reports: readonly UsageReport[]): string {
  if (reports.length === 0) return ''
  const 漂移 = reports.flatMap((r) => (r.styleDrift === undefined ? [] : [r.styleDrift.drift]))
  if (漂移.length === 0) {
    return `形态漂移：0/${reports.length} 份够样本（每个会话要 ≥10 条文本回复才判——多数轮是纯工具调用，没有 text 分片）\n`
  }
  const 超 = 漂移.filter((d) => d > STYLE_DRIFT_THRESHOLD).length
  return `形态漂移：${漂移.length}/${reports.length} 份够样本（≥10 条文本回复）；其中 ${超} 份超阈值 ${STYLE_DRIFT_THRESHOLD}（最高 ${Math.max(...漂移).toFixed(3)}）\n`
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
 *
 * 一行都折不出来时**说「无法折算」而不是 `费用 0`**（2026-10-23）：老日志没有 `model` 字段，
 * 配了定价也全是未定价轮 ⇒ 旧输出把「不知道」印成 `费用 0 USD`，与「这一场真的一分没花」同形。
 */
export function formatCost(c: CostBreakdown): string {
  const 未定轮 = c.unpriced.reduce((s, u) => s + u.requests, 0)
  const 名单 = c.unpriced.map((u) => u.model ?? '模型未记录').join(' / ')
  if (c.byModel.length === 0) return `费用 无法折算（${未定轮} 轮全部未定价：${名单}）`
  const 明细 = c.byModel.map((l) => `${l.model ?? '模型未记录'} ${formatAmount(l.cost)}`).join(' · ')
  const 未定价 = c.unpriced.length === 0 ? '' : ` · 未定价 ${未定轮} 轮（${名单}）`
  return `费用 ${formatAmount(c.total)} ${c.currency}（${明细}）${未定价}`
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
  /**
   * 旁路调用**结果**的分档（`ExtractResultTotals`）。**只用于末尾合计，逐行不印**——
   * 账是「这个会话花了多少」（逐会话有意义），结果分布是总体统计。
   */
  extractResults?: ExtractResultTotals
}

/**
 * 旁路账的一行摘要（`calls` 含没拿到 usage 的那些，如实分开报）。
 *
 * **两种「没账」不许说成一句**（2026-10-23）：`spec/session-event.md` 归因那一节的纪律是
 * 「混成一个数，用户会去查 provider，而该查的是别的」。真日志（85 份，74 次提取）里 68 次没有用量账，
 * 其中 65 次是**早于用量字段的老日志**、3 次是**调用直接抛错**——原来一律写「没拿到 usage」，
 * 等于把「那条日志写这行字的时候还没有这个字段」说成了「provider 这次没返回用量」。
 * 现在：这行只说**账**的事实（`N 次没有用量账`），抛错那档挪到 `formatExtractResults` 的**结果**口径里
 * ——同一个「3」不在一屏出现两次，且各自挂在对的口径下。
 */
function formatSideCalls(s: SideCallTotals): string {
  const 无账 = s.calls - s.withUsage
  const 缺账 = 无账 === 0 ? '' : `（其中 ${无账} 次没有用量账）`
  // 一次账都没有 ⇒ **不印那三个 0**（同 `renderUsage` 行级的纪律）：真日志里 `旁路调用 33 次 … 合计 0 tokens`
  // 就是这么出来的——33 次提取全在老日志里，这个 0 是空集合求和。
  const 数字段 = s.withUsage === 0
    ? '无 token 账'
    : `prompt ${s.promptTokens}  completion ${s.completionTokens}  合计 ${s.totalTokens} tokens`
  return `旁路调用 ${s.calls} 次${缺账}  ${数字段}`
}

/**
 * 提取**结果**的一行摘要（`spec/a4-memory.md` 演进「三种空结果」）。
 *
 * 逐行不印，只出合计：账是「这个会话花了多少」（逐会话有意义），结果分布是**总体统计**
 * （「模型 23% 的时候觉得没什么好记」），85 行逐会话会把它淹掉。
 *
 * **「输出不可用」要带免责**：老日志里这一档混着「模型判无内容」——那时写侧由「候选为空」一把推出
 * `failedClosed`（`emptyResult` 字段 2026-10-23 起才写）。不交代，读者会把 17 当成 17 次解析失败，
 * 而真端点探针 14 次 0 次失败。这是「缺账不当 0」的同族：**一个数说不清自己在数什么，就等于没说**。
 */
function formatExtractResults(t: ExtractResultTotals): string {
  const 总数 = t.admitted + t.allRejected + t.empty + t.unusable + t.errored + t.unlabeled
  const 档 = [
    `有产出 ${t.admitted}`,
    `判完都拒了 ${t.allRejected}`,
    `模型判无内容 ${t.empty}`,
    `输出不可用 ${t.unusable}`,
    `抛错 ${t.errored}`,
    ...(t.unlabeled > 0 ? [`未标注 ${t.unlabeled}`] : []),
  ]
  const 免责 = t.unusable > 0
    ? `（「输出不可用」里含老日志：\`emptyResult\` 字段 2026-10-23 起才写，早先「模型判无内容」也记在这一档）`
    : ''
  return `提取结果：${总数} 次——${档.join(' · ')}${免责}`
}

/** `[ignored 2: telemetry/heartbeat]` —— 类型去重列出（同名多条只报一次），条数给真实的。 */
export function formatIgnored(ignored: readonly IgnoredEventInfo[]): string {
  const 类型 = [...new Set(ignored.map((i) => i.type))]
  return `  [ignored ${ignored.length}: ${类型.join(' / ')}]`
}
