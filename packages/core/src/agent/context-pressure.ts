/**
 * **上下文压力档位提示**（`V-02`，spec/system-prompt.md 演进「上下文压力档位」）。
 *
 * 为什么只做**阈值触发**、不做实时时分/实时百分比：动态 context 块是 **append-only**（块追加进日志、
 * 不回写历史），高频变化的信息每轮追一条就是往历史里灌噪声、还每轮重算缓存前缀。所以只在用量跨过
 * 60/80/90 档时各注入一块，且块文本**只带档位与窗口**——一旦带上「当前精确百分比 / token 数」，
 * 每轮都是新文本，逐字去重（`context-block.ts` 的 `shouldInjectContext`）就失效了。
 *
 * **口径与压缩同一套**：分母是 `contextThresholdTokens(budget)`（窗口 − 输出预留 − buffer），
 * 分子是 `measureContextTokens(...).promptTokens`（历史 + 静态 system + 工具定义）。
 * 窗口未知（装配方没给 `compactBudget`）⇒ 调用方零注入，本模块不拿缺省 128k 去编一个档位。
 *
 * **开关**：`DALUO_CONTEXT_PRESSURE` 缺省开、写 `0` 关（`false`/`off`/`no` 也认，同 `DALUO_AUTO_RECALL`
 * 那一族的纪律）；坏值 fail loud——静默当开会做出「关了却没关」的对照实验。
 */
import type { ContextPart } from './context-block.ts'

/** 旋钮名（`scripts/config-registry.ts` 登记同一份，`check:config` 双向穷尽校验）。 */
export const CONTEXT_PRESSURE_ENV = 'DALUO_CONTEXT_PRESSURE'

/** 压力档位（压缩阈值的百分比，升序）。 */
export const CONTEXT_PRESSURE_BANDS = [60, 80, 90] as const

export type ContextPressureBand = (typeof CONTEXT_PRESSURE_BANDS)[number]

/**
 * 开关开不开（缺省开）。
 *
 * @param env 宿主环境（`process.env` 或注入的等价物）
 */
export function contextPressureEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env[CONTEXT_PRESSURE_ENV] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  throw new Error(`${CONTEXT_PRESSURE_ENV}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 开）`)
}

/**
 * 当前用量落在哪一档（纯函数；`undefined` = 未到 60%）。
 *
 * 只做比较、不做任何取整/展示：百分比本身进模型上下文就会每轮变（去重失效），故档位之外一律不传。
 */
export function contextPressureBand(
  promptTokens: number,
  thresholdTokens: number,
): ContextPressureBand | undefined {
  if (!Number.isFinite(promptTokens) || !Number.isFinite(thresholdTokens) || thresholdTokens <= 0) return undefined
  const ratio = promptTokens / thresholdTokens
  // 从高档往低档找：跨档时只给**当前最高档**（一次跳两级不补发低档——那时的低档提示已经过时）。
  for (const band of [...CONTEXT_PRESSURE_BANDS].reverse()) {
    if (ratio >= band / 100) return band
  }
  return undefined
}

/** 各档的应对建议（静态文案：同档 + 同窗口 ⇒ 逐字相同 ⇒ 去重生效）。 */
const 建议: Record<ContextPressureBand, string> = {
  60: '还有余量，可以继续；建议把关键结论与文件路径随手落到 todo 或文件，别只留在对话历史里。',
  80: '建议先把结论/关键路径落盘，再考虑压缩（/compact）腾空间；否则旧消息会被摘要替换、细节会丢。',
  90: '历史很快会被压缩：立刻把结论、关键路径、待办落到 todo 或文件；需要旧细节就先检索回读。',
}

/**
 * 压力块的动态上下文条目。
 *
 * **只说档位与分母**：档位百分比的分母是**压缩阈值**（`contextThresholdTokens`），不是 raw window——
 * 写 raw window 会被读成「80% × 窗口」，与判据口径错位。另带一句**静态**的「以压缩后实际用量为准」：
 * 压力是在压缩**之前**测的，其后一旦发生压缩，这条提示描述的水位就过时了；但去重要求同档同文案，
 * 所以这句只能是一个固定句，不能写「当前已压缩」这类会变的内容。
 */
export function contextPressurePart(band: ContextPressureBand, thresholdTokens: number): ContextPart {
  return {
    kind: 'context-pressure',
    text: `上下文压力 ${band}% 档（压缩阈值 ${thresholdTokens} token）：${建议[band]}`
      + `本提示基于当时估算；若其后发生压缩，以压缩后的实际用量为准。`,
  }
}
