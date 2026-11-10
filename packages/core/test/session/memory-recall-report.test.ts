/**
 * 记忆召回用量报告（`scripts/memory-recall.ts`，`G4-54`）的判据。
 *
 * 这个脚本存在的理由只有一个：让「召回有用吗」从印象变成可复现的数。所以判据也必须钉在
 * **数字的来源**上，而不是脚本能跑通：
 *
 *  - **假阳性护栏**（最重要）：2026-11-10 第一版用「文本里出现『工作目录之外』」找违规，报出 95 条，
 *    全是假的——记忆正文自己就含这几个字，而 recall 的输出又落进 `tool/result`。判据要能把这条钉死。
 *  - **两组的归属**：「此前已注入」与「未注入」不能搞反，否则整张再犯率表是反向的。
 *  - **取样可复现**：对照组是抽样来的，同输入必须同输出，否则数字每跑一次变一次，进不了结论。
 *  - **敏感性区间**：报告必须自己说清「这个仪器能不能分辨」。
 */
import { describe, expect, it } from 'vitest'

import {
  RULE_SIGNALS,
  是违规,
  解析记忆条,
  summarizeMemoryRecall,
} from '../../../../scripts/memory-recall.ts'

const 真拒绝 = { error: '权限拒绝：路径在允许的工作目录之外：/tmp/x.ts', code: 'policy-denied' }

/** 造一行日志（`$daluoFormat` 头单独加，模拟真实文件）。 */
function 行(seq: number, type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ sessionId: 's1', seq, ts: '2026-11-10T00:00:00.000Z', type, ...payload })
}

function 记忆块(keys: readonly string[]): string {
  return `[context:system]\n当前日期：2026-11-10\n\n[context:memory]\n${keys.map((k) => `- ${k}: 规则正文 ${k}（47 天前记录）`).join('\n')}`
}

describe('解析记忆条', () => {
  it('从注入块里抠出 key 与正文，并剥掉年龄后缀（年龄不是正文的一部分）', () => {
    const facts = 解析记忆条(记忆块(['a', 'b']))
    expect(facts.map((f) => f.key)).toEqual(['a', 'b'])
    expect(facts[0]?.content).toBe('规则正文 a')
  })

  it('没有 memory 段 → 空（别的 context 块不能被当成记忆）', () => {
    expect(解析记忆条('[context:date]\n当前日期：2026-11-10')).toEqual([])
  })
})

describe('★ 假阳性护栏：只认结构化 error', () => {
  const signal = RULE_SIGNALS[0]!

  it('output 是对象且 error 命中 → 违规', () => {
    expect(是违规({ type: 'tool/result', output: 真拒绝 }, signal)).toBe(true)
  })

  it('同一串字出现在**工具正文**（字符串 output）里 → 不算违规', () => {
    // 这条正是 2026-11-10 的假阳性形态：recall 的输出里带着规则正文，正文里就含「工作目录之外」。
    const 正文 = `- tool_path_rejection_handling: 规则：工具因路径在工作目录之外被权限拒绝时…${'权限拒绝：路径在允许的工作目录之外：/tmp/x'}`
    expect(是违规({ type: 'tool/result', output: 正文 }, signal)).toBe(false)
  })

  it('grep 结果（{matches,…} 对象但无 error）→ 不算违规', () => {
    expect(是违规({ type: 'tool/result', output: { matches: ['权限拒绝：路径在允许的工作目录之外'], total: 1 } }, signal)).toBe(false)
  })

  it('其它事件类型 → 不算（违规只可能来自 tool/result）', () => {
    expect(是违规({ type: 'message/assistant', output: 真拒绝 }, signal)).toBe(false)
  })
})

describe('规则类：两组归属与再犯窗口', () => {
  const key = RULE_SIGNALS[0]!.key

  it('★ 注入在违规之前 → 记「已注入」组；注入在之后 → 记「未注入」组（不能搞反）', () => {
    // 两组**故意取不同的数**（2 / 1）：先前两边都放 1 条，把归属判反也只是两个 1 互换，
    // 断言照样绿 —— 对称的输入抓不到方向错误。
    const 先注入 = [
      行(1, 'message/user', { content: '改这个路径' }),
      行(2, 'context/injected', { content: 记忆块([key]) }),
      行(3, 'message/assistant', { content: [{ type: 'text', text: '好' }] }),
      行(4, 'tool/result', { output: 真拒绝 }),
      行(5, 'tool/result', { output: 真拒绝 }),
    ].join('\n')
    const 后注入 = [
      行(1, 'message/user', { content: '改这个路径' }),
      行(2, 'tool/result', { output: 真拒绝 }),
      行(3, 'context/injected', { content: 记忆块([key]) }),
    ].join('\n')
    const r = summarizeMemoryRecall([先注入, 后注入], new Map([[key, '规则正文 ' + key]]))
    const outcome = r.rules[0]!
    expect(outcome.afterInjection.violations).toBe(2)
    expect(outcome.beforeInjection.violations).toBe(1)
  })

  it('窗口内再犯算 repeats，窗口外不算', () => {
    const 近 = [
      行(1, 'message/user', { content: 'x' }),
      行(2, 'context/injected', { content: 记忆块([key]) }),
      行(3, 'tool/result', { output: 真拒绝 }),
      行(4, 'tool/result', { output: 真拒绝 }),
    ].join('\n')
    const 远 = [
      行(1, 'message/user', { content: 'x' }),
      行(2, 'context/injected', { content: 记忆块([key]) }),
      行(3, 'tool/result', { output: 真拒绝 }),
      行(999, 'tool/result', { output: 真拒绝 }),
    ].join('\n')
    expect(summarizeMemoryRecall([近], new Map()).rules[0]!.afterInjection.repeats).toBe(1)
    expect(summarizeMemoryRecall([远], new Map()).rules[0]!.afterInjection.repeats).toBe(0)
  })
})

describe('动作面：注入后模型是否去 recall', () => {
  // 这里只关心「计数位置」，池子给最小的一组即可。
  const 池 = new Map([['测试命令', '这个项目的测试命令是 npm run check']])
  const 调用 = (seq: number, query: string): string =>
    行(seq, 'message/assistant', { content: [{ type: 'tool-call', toolName: 'recall', input: { query } }] })

  it('★ 注入块之后调 recall → 计入 afterInjection；之前调 → 只计总数（不许把「开头泛检索」算成补救）', () => {
    const 之后 = [
      行(1, 'message/user', { content: '这个项目的测试命令是什么' }),
      行(2, 'context/injected', { content: 记忆块(['测试命令']) }),
      调用(3, '这个项目的测试命令'),
    ].join('\n')
    const 之前 = [
      行(1, 'message/user', { content: '这个项目的测试命令是什么' }),
      调用(2, '这个项目的测试命令'),
      行(3, 'context/injected', { content: 记忆块(['测试命令']) }),
    ].join('\n')
    const a = summarizeMemoryRecall([之后], 池).recall
    expect(a.calls).toBe(1)
    expect(a.afterInjection).toBe(1)
    const b = summarizeMemoryRecall([之前], 池).recall
    expect(b.calls).toBe(1)
    expect(b.afterInjection).toBe(0)
  })

  it('★ 对照不许拿本块当自己的对照（库里只有一块时，撞运气率必须是 0）', () => {
    const 日志 = [
      行(1, 'message/user', { content: '这个项目的测试命令是什么' }),
      行(2, 'context/injected', { content: 记忆块(['测试命令']) }),
      调用(3, '这个项目的测试命令'),
    ].join('\n')
    const r = summarizeMemoryRecall([日志], 池).recall
    expect(r.hitInjected).toBe(1)
    expect(r.hitOtherBlockRate).toBe(0)
  })
})

describe('词汇重合与取样', () => {
  const 日志 = [
    行(1, 'message/user', { content: '这个项目的测试命令是什么' }),
    行(2, 'context/injected', { content: 记忆块(['测试命令']) }),
    行(3, 'message/assistant', { content: [{ type: 'text', text: '这个项目的测试命令是 npm run check' }] }),
  ].join('\n')
  // 同主题候选必须**多于**脚本的取样上限 k=5（这里 12 条）：候选比 k 少时每次取样都全选，
  // 抽样点根本不动 —— 那样把稳定取样换成 `Math.random` 判据也不会红（变异没被场景检验到）。
  const 切题 = Array.from({ length: 12 }, (_, i): [string, string] => [
    `测试约定${i}`,
    `这个项目的测试命令是 npm run check${'附加'.repeat(i)}`,
  ])
  const 池 = new Map([
    ['测试命令', '这个项目的测试命令是 npm run check'],
    ...切题,
    ['无关事实甲', '大罗的守护者在内置评审里只读不放行'],
    ['无关事实乙', '发布流程要走 npm publish 的认证面'],
  ])

  it('注入事实被模型原样用上 → 重合率为 1（分母对得上，对照不掺进来）', () => {
    const r = summarizeMemoryRecall([日志], 池)
    expect(r.overlap.injected.n).toBe(1)
    expect(r.overlap.injected.mean).toBe(1)
    // 对照组的均值必须明显低于注入组，否则「三组数」其实是同一堆东西 —— 那敏感性区间也就没意义。
    expect(r.overlap.sameTopic.mean).toBeLessThan(1)
  })

  it('★ 同一批输入跑两次 → 逐字段相同（对照组是稳定取样，不是 Math.random）', () => {
    const a = summarizeMemoryRecall([日志], 池)
    const b = summarizeMemoryRecall([日志], 池)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })

  it('敏感性区间自洽（min ≤ max，且真的跑了若干组）', () => {
    const { controlRange } = summarizeMemoryRecall([日志], 池).overlap
    expect(controlRange).toBeDefined()
    expect(controlRange!.runs).toBeGreaterThan(1)
    expect(controlRange!.min).toBeLessThanOrEqual(controlRange!.max)
  })

  it('★ 一条切题对照都取不到 → 区间是 undefined，不许印成 [0%, 0%] 冒充「测得零抖动」', () => {
    const 无对照 = new Map([
      ['无关事实甲', '大罗的守护者在内置评审里只读不放行'],
      ['无关事实乙', '发布流程要走 npm publish 的认证面'],
    ])
    expect(summarizeMemoryRecall([日志], 无对照).overlap.controlRange).toBeUndefined()
  })
})
