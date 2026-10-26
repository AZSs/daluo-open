import { describe, expect, it } from 'vitest'

import { 设置项们 } from '@daluo/core/internal'

import { contextItems, costItems, 压缩读数, type UsageFacts } from '../src/tui/usage-panel.ts'

/**
 * 刀25 的判据：`/cost` 与 `/context` 两个**读数**面板摆几行、缺数据时说什么。
 *
 * 这里判的是「诚实」而不只是「有输出」：没配定价**不出现金额行但要说明为什么**、没跑过轮**不出现
 * 压力行而不是写 0**、有轮次没带 usage **要说出来**（否则合计看着像个完整账）、日志残尾**要标**。
 */

function 账(改: Partial<UsageFacts> = {}): UsageFacts {
  return {
    累计: { requests: 1, withUsage: 1, promptTokens: 1000, completionTokens: 200, totalTokens: 1200 },
    残尾: false,
    定价已配: false,
    ...改,
  }
}

const 找行 = (items: { label: string; describe: string }[], label: string): string | undefined =>
  items.find((i) => i.label === label)?.describe

describe('`/cost` 面板（刀25）', () => {
  it('★ 没配定价：**不出现金额行**，且 note 说清是「没配定价表」而不是 0', () => {
    const r = costItems(账())
    expect(找行(r.items, '本会话费用'), '没配定价就没有金额这一行（不写 0）').toBeUndefined()
    expect(r.note).toContain('没配定价表')
    expect(r.note).toContain('只报 token')
  })

  it('★ 配了定价但一轮都没账：金额行还是不出现，理由换成「还没有可计价的账」', () => {
    const r = costItems(账({ 定价已配: true, 累计: { requests: 2, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } }))
    expect(找行(r.items, '本会话费用')).toBeUndefined()
    expect(r.note).toContain('还没有可计价的账')
  })

  it('有费用时金额行走 `daluo usage` 那一份 `formatCost`（含按模型明细与未定价脚注）', () => {
    const r = costItems(账({
      定价已配: true,
      // `CostBreakdown` 里每一行都带**用量**（不只是费用）——`formatCost` 只印费用与模型名，
      // 但字面量得是合法形状，否则测的是类型错误而不是面板行为。
      费用: {
        currency: 'USD',
        total: 1.5,
        byModel: [{ model: 'm-1', requests: 1, promptTokens: 5, cachedTokens: 0, completionTokens: 5, cost: 1.5 }],
        unpriced: [{ model: '贵模型', requests: 2, promptTokens: 0, cachedTokens: 0, completionTokens: 0 }],
      },
    }))
    const 行 = 找行(r.items, '本会话费用')
    expect(行).toContain('1.5')
    expect(行).toContain('m-1')
    expect(行, '未定价的档必须出现（合计少算了什么看得见）').toContain('未定价 2 轮（贵模型）')
  })

  it('累计行：prompt/completion/合计 + 有账才算的缓存命中与思维链', () => {
    const r = costItems(账({
      累计: { requests: 3, withUsage: 3, promptTokens: 10_000, completionTokens: 500, totalTokens: 10_500, cachedTokens: 8000, reasoningTokens: 300 },
    }))
    const 行 = 找行(r.items, '累计 token') ?? ''
    expect(行).toContain('↑10k')
    expect(行).toContain('↓500')
    expect(行, '10.5k 按 formatTokens 的规矩进位到 11k（k≥10 取整）').toContain('= 11k')
    expect(行, 'k<10 保留一位小数（formatTokens 的规矩）').toContain('缓存命中 8.0k (80%)')
    expect(行).toContain('思维链 300')
  })

  it('★ 缓存：一轮都没报就**不出现**命中率（不伪造 0%）；prompt 为 0 也不算（分母是 0）', () => {
    expect(找行(costItems(账()).items, '累计 token')).not.toContain('缓存命中')
    const 零 = costItems(账({ 累计: { requests: 1, withUsage: 1, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 5 } }))
    expect(找行(零.items, '累计 token')).not.toContain('缓存命中')
  })

  it('★ 缺账要说出来：`withUsage < requests` 时把「几轮没带 usage」写进那一行', () => {
    const r = costItems(账({ 累计: { requests: 4, withUsage: 2, promptTokens: 10, completionTokens: 1, totalTokens: 11 } }))
    expect(找行(r.items, '轮次')).toContain('4 轮（其中 2 轮没带 usage')
    const 全有 = costItems(账({ 累计: { requests: 2, withUsage: 2, promptTokens: 10, completionTokens: 1, totalTokens: 11 } }))
    expect(找行(全有.items, '轮次')).toBe('2 轮（都有账）')
  })

  /**
   * 2026-10-23：条款③④ 在**累计行**上的落点。此前一轮都没带 usage 时累计行印 `↑0 ↓0 = 0`——
   * 空集合求和冒充「没花 token」，而下一行的「轮次」正说着「有轮次没账」，一屏之内自相矛盾。
   */
  it('★ 一轮都没带 usage ⇒ 累计行**不印 `↑0 ↓0 = 0`**（这是「不知道」，不是「花了 0」）', () => {
    const r = costItems(账({ 累计: { requests: 3, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } }))
    expect(找行(r.items, '累计 token')).toBe('无 token 账')
    expect(找行(r.items, '轮次'), '哪几轮没账由下一行说').toContain('3 轮（其中 3 轮没带 usage')
    // 阳性对照：真 0（一轮都没跑）照旧印 0——那时「没发生」是事实
    const 空 = costItems(账({ 累计: { requests: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } }))
    expect(找行(空.items, '累计 token')).toBe('↑0 ↓0 = 0')
  })

  it('★ 当前压力：没有就不给那一行（不写 0）；有就给 core 的那一整行读数', () => {
    expect(找行(costItems(账()).items, '当前压力')).toBeUndefined()
    const r = costItems(账({
      压力: { logRevision: 7, baseline: { kind: 'usage', tokens: 5000 }, surfaceDeltaTokens: 120, totalTokens: 6200, surfaceTokens: 5200 },
    }))
    expect(找行(r.items, '当前压力')).toContain('6200')
  })

  it('★ 那一行在屏上**只说一次**「当前压力」（左列标签已写，正文不许再拼一遍）', () => {
    // 实机帧（118×37）里读出来是 `当前压力   当前压力 2429 tok（表层 481）· 来源 估算 · 读了 44 条事件`：
    // 左列是 label、正文又自带前缀，同一句话说两遍，还吃掉本来就紧张的宽度。判据按**屏上那一行**判
    // （label + 正文拼起来），不是只看正文——只看正文的话，把前缀塞回 label 一侧也照样绿。
    const 压力 = { logRevision: 7, baseline: { kind: 'usage' as const, tokens: 5000 }, surfaceDeltaTokens: 120, totalTokens: 6200, surfaceTokens: 5200 }
    const 数出现 = (行: string): number => 行.split('当前压力').length - 1
    const 组合 = [
      ...costItems(账({ 压力 })).items,
      ...contextItems({ 窗口: 128_000, 保留: { messages: 40, tokens: 20_000 }, 压力 }).items,
    ].filter((i) => i.label === '当前压力')
    expect(组合.length, '两个面板都得有这一行（否则这条判据在这一侧是空转）').toBe(2)
    for (const 项 of 组合) expect(数出现(`${项.label}${项.describe}`), `${项.describe}`).toBe(1)
    // 正文本身该有的东西一个不少（去掉前缀不等于把这行掏空）
    for (const 项 of 组合) {
      expect(项.describe).toContain('6200 tok')
      expect(项.describe).toContain('来源 实测锚点')
      expect(项.describe).toContain('读了 7 条事件')
    }
  })

  it('★ 残尾要标：末行是物理残行时 note 里说明「这一份账少那一条」', () => {
    expect(costItems(账({ 残尾: true })).note).toContain('残行')
    expect(costItems(账()).note).not.toContain('残行')
  })

  it('note 一律写清口径（累计与当前压力不是同一个数）', () => {
    expect(costItems(账()).note).toContain('口径')
    expect(costItems(账()).note).toContain('当前压力')
  })
})

describe('`/context` 面板（刀25）', () => {
  it('★ 三个口径摆在一起：窗口 / 当前压力 / 上一轮实测（各自写明是什么）', () => {
    const r = contextItems({
      窗口: 128_000,
      保留: { messages: 40, tokens: 20_000 },
      压力: { logRevision: 7, baseline: { kind: 'estimated', tokens: 100 }, surfaceDeltaTokens: 0, totalTokens: 3000, surfaceTokens: 2900 },
      上一轮: 2500,
    })
    expect(找行(r.items, '窗口')).toContain('128k')
    expect(找行(r.items, '当前压力')).toContain('3000')
    expect(找行(r.items, '上一轮实测'), '实测那一行要写明它是上一次请求返回的 promptTokens').toContain('promptTokens')
    expect(找行(r.items, '压缩保留窗口')).toBe('最近 40 条 / 20k token')
  })

  it('★ 静态开销分项：token 取账上差值、字符是日志精确值（`P1-34` 的「先量」）', () => {
    // 压力 20_000、表层 1_000 ⇒ 开销 19_000 tok。**原数不格式化**：它得能跟压力行相减（判据也就成了硬等式）
    const r = contextItems({
      窗口: 128_000,
      保留: { messages: 40, tokens: 20_000 },
      压力: {
        logRevision: 9,
        baseline: { kind: 'estimated', tokens: 19_000 },
        surfaceDeltaTokens: 0,
        totalTokens: 20_000,
        surfaceTokens: 1_000,
        overhead: { systemChars: 8_200, toolsChars: 41_000 },
      },
    })
    const 行 = 找行(r.items, '静态开销')
    expect(行, '有分项就得有一行').toBeDefined()
    expect(行, 'token 数从账上取（压力 − 表层），不是这里再估一遍').toContain('19000 tok')
    expect(行).toContain('system 8.2k 字符')
    expect(行).toContain('工具定义 41k 字符')
  })

  it('★ 老日志没有 toolsChars ⇒ 明写「工具定义未记录」，note 说压力因此偏低（不印 0）', () => {
    const r = contextItems({
      窗口: 128_000,
      保留: { messages: 40, tokens: 20_000 },
      压力: {
        logRevision: 9,
        baseline: { kind: 'estimated', tokens: 500 },
        surfaceDeltaTokens: 0,
        totalTokens: 2_000,
        surfaceTokens: 1_500,
        overhead: { systemChars: 8_200 },
      },
    })
    const 行 = 找行(r.items, '静态开销')
    expect(行).toContain('工具定义未记录')
    expect(行, '老日志那半边扣不掉，印 0 就是说了假话').not.toContain('工具定义 0')
    expect(r.note).toContain('压力因此偏低')
  })

  it('整份分项都没有（老日志连 prompt/system 都没记）⇒ 整行不给', () => {
    const r = contextItems({
      窗口: 128_000,
      保留: { messages: 40, tokens: 20_000 },
      压力: { logRevision: 2, baseline: { kind: 'estimated', tokens: 0 }, surfaceDeltaTokens: 0, totalTokens: 0, surfaceTokens: 0 },
    })
    expect(找行(r.items, '静态开销')).toBeUndefined()
  })

  it('★ 还没跑过轮：不出现「上一轮实测」，note 说明「跑一轮才有」而不是拿估算顶上去', () => {
    const r = contextItems({ 窗口: 128_000, 保留: { messages: 40, tokens: 20_000 } })
    expect(找行(r.items, '上一轮实测')).toBeUndefined()
    expect(r.note).toContain('跑一轮才有')
    expect(找行(r.items, '当前压力'), '压力也读不到时同样不给这一行').toBeUndefined()
    expect(r.note).toContain('当前压力读不到')
  })

  it('note 说明两个数会不一样（实测是那一刻的、压力是现在锚定过的），并指向 spec', () => {
    const r = contextItems({ 窗口: 128_000, 保留: { messages: 40, tokens: 20_000 }, 上一轮: 100 })
    expect(r.note).toContain('不一样')
    expect(r.note).toContain('spec/token-meter.md')
  })
})

/**
 * `/context` 的压缩读数（`P1-29` 第二批）：阈值与摘要来源。
 *
 * 为什么要有这两行：旋钮进设置面之后，「我把 `reserveOutputTokens` 调小了，阈值挪到哪了」
 * 没有别的地方能回答。而阈值**比窗口本身更接近手感**——窗口是模型属性，阈值才是「什么时候开始压」。
 *
 * **期望值是手算的**（1_000_000 − 8_000 − 0 = 992_000），不从被测函数那边取——
 * 拿同一个算式算期望值，是实现改了判据跟着改的那种假绿。
 */
describe('`/context` 的压缩读数（阈值 / 摘要来源）', () => {
  const 预算 = (over: Partial<Parameters<typeof 压缩读数>[0]> = {}) => ({
    contextWindowTokens: 1_000_000,
    reserveOutputTokens: 8_000,
    bufferTokens: 0,
    keepMessages: 40,
    keepTokens: 20_000,
    enableLlmSummary: false,
    ...over,
  })

  it('★ 阈值 = 窗口 − 输出预留 − buffer（手算对 992k）', () => {
    expect(压缩读数(预算()).阈值).toBe(992_000)
    // 缺省那两笔（20k + 13k）在 128k 窗口下：128k − 33k = 95k
    expect(压缩读数(预算({ contextWindowTokens: 128_000, reserveOutputTokens: 20_000, bufferTokens: 13_000 })).阈值).toBe(95_000)
    // 装不下时 core 已经 fail loud（窗口 ≤ 两笔扣减时根本装配不起来），这里只钉「不为负」
    expect(压缩读数(预算({ contextWindowTokens: 10_000, reserveOutputTokens: 20_000, bufferTokens: 13_000 })).阈值).toBeGreaterThanOrEqual(0)
  })

  it('★ 摘要来源如实是两档（不是「开了/关了」这种自造口径）', () => {
    expect(压缩读数(预算()).摘要).toBe('rule')
    expect(压缩读数(预算({ enableLlmSummary: true })).摘要).toBe('llm')
  })

  it('★ 面板上真出现这两行，且 note 点名的设置键与注册表里 `compaction.*` **逐个对得上**', () => {
    const r = contextItems({
      窗口: 1_000_000,
      保留: { messages: 40, tokens: 20_000 },
      阈值: 992_000,
      摘要: 'rule',
    })
    expect(找行(r.items, '压缩阈值'), '阈值要写清它是什么算出来的').toContain('992k')
    expect(找行(r.items, '压缩阈值')).toContain('到这儿才开始压')
    expect(找行(r.items, '摘要来源')).toContain('规则摘要')
    // 旧版这句写「上面四项（…）可在设置 `compaction.*` 里改」，两个毛病：①**数错了**（实际五个键，
    // 阈值那两笔扣减是两个键不是一项）⇒ 用户按「四项」去设置里找会以为漏了一个；②`compaction.*`
    // 是个通配，抄不进 settings.json。现在键名从 `SETTING_COMPACTION_*` 常量派生，这里拿**注册表**
    // （`设置项们`）当尺子：多列一个不存在的键 ⇒ 红；少列一个真键 ⇒ 红；数量写错 ⇒ 红。
    const 点名 = new Set(r.note.match(/compaction\.[A-Za-z]+/g) ?? [])
    const 注册 = new Set(设置项们.map((x) => x.键).filter((k) => k.startsWith('compaction.')))
    expect([...点名].sort()).toEqual([...注册].sort())
    expect(r.note, '数量也要与注册表同源（不手写）').toContain(`那 ${注册.size} 个键`)
  })

  it('★ 读不到就不显示（不给阈值/摘要 ⇒ 那两行不出现，不是印个 0）', () => {
    const r = contextItems({ 窗口: 128_000, 保留: { messages: 40, tokens: 20_000 } })
    expect(找行(r.items, '压缩阈值')).toBeUndefined()
    expect(找行(r.items, '摘要来源')).toBeUndefined()
  })
})
