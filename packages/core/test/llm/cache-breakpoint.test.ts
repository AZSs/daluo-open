import { describe, expect, it } from 'vitest'

import { withCacheBreakpoint, worthCacheBreakpoint, CACHE_BREAKPOINT_MIN_TOKENS } from '../../src/llm/cache-breakpoint.ts'
import type { ChatMessage } from '../../src/llm/client.ts'

/**
 * 显式缓存断点（`G1-03`，`spec/llm-transport.md` 演进「显式断点」）。
 *
 * 三条不变量在这里钉住：① **只挂一个**（断点数量论证：多挂只增加写放大的风险，没有额外收益）；
 * ② 挂在**最后一条有正文的消息**上（断点语义是「到此为止整段前缀可缓存」，放在增长点尾部才有用）；
 * ③ **不改输入**（真实路径里那份投影是**冻结**的 —— 就地改历史正是把前缀缓存弄坏的典型手法）。
 */

const 冻结 = (msgs: ChatMessage[]): readonly ChatMessage[] => {
  for (const m of msgs) Object.freeze(m)
  return Object.freeze(msgs)
}

/** 数一数一共挂了几个断点。 */
function 断点数(msgs: readonly ChatMessage[]): number {
  let n = 0
  for (const m of msgs) {
    if (Array.isArray(m.content)) for (const p of m.content) if ('cache_control' in p) n += 1
  }
  return n
}

/** 挂断点的那条消息的下标（没有 ⇒ -1）。 */
function 断点位置(msgs: readonly ChatMessage[]): number {
  return msgs.findIndex((m) => Array.isArray(m.content) && m.content.some((p) => 'cache_control' in p))
}

describe('worthCacheBreakpoint：低于最小可缓存前缀就不挂（挂了也是白挂）', () => {
  it(`● ${CACHE_BREAKPOINT_MIN_TOKENS} 是门：差一个 token 都不挂`, () => {
    expect(worthCacheBreakpoint(CACHE_BREAKPOINT_MIN_TOKENS - 1)).toBe(false)
    expect(worthCacheBreakpoint(CACHE_BREAKPOINT_MIN_TOKENS)).toBe(true)
  })
})

describe('withCacheBreakpoint：只挂一个、挂在最后一条有正文的消息上、不改输入', () => {
  const 三段 = (): ChatMessage[] => [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: '第一问' },
    { role: 'assistant', content: '第一答' },
  ]

  it('★ 恰好挂一个，且**前两条逐字节不变**（前缀纪律：断点不许动历史）', () => {
    const 原 = 冻结(三段())
    const 后 = withCacheBreakpoint(原)
    expect(断点数(后)).toBe(1)
    expect(后.slice(0, 2), '前面一个字节都不许动').toEqual(原.slice(0, 2))
    const 末 = 后[2]!
    expect(Array.isArray(末.content) && 末.content[0] && 'cache_control' in 末.content[0] ? 末.content[0].cache_control : undefined)
      .toEqual({ type: 'ephemeral' })
  })

  it('★ 冻结的输入**原地不动**（真实投影是冻结的；就地改 = 把前缀缓存弄坏的典型手法）', () => {
    const 原 = 冻结(三段())
    const 前 = JSON.stringify(原)
    withCacheBreakpoint(原)
    expect(JSON.stringify(原), '输入逐字节不变').toBe(前)
    expect(断点数(原)).toBe(0)
  })

  it('★ 尾巴是空内容 / 工具调用时**往回找**最近一条有正文的（不硬塞一个空文本块）', () => {
    const 原 = 冻结([
      { role: 'user', content: '帮我看看' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    ])
    const 后 = withCacheBreakpoint(原)
    expect(断点数(后)).toBe(1)
    expect(后[2], '尾巴那条 tool 消息不动').toEqual(原[2])
    expect(Array.isArray(后[0]!.content), '断点落回第一条有正文的消息').toBe(true)
  })


  /**
   * **锚位拓扑不变量**（`G1-40`）：断点是「到此为止整段前缀可缓存」，而我们的投影是**只追加**的 ⇒
   * 随着历史增长，断点位置**只许向前**。它往回跳就意味着「上一轮缓存好的那段前缀这一轮不再被声明」，
   * 缓存从那个点起全部作废 —— 而这种回跳在代码评审里几乎看不出来（只是某次排布改了）。
   */
  it('★ 断点位置随历史增长**只向前**（不往回跳）', () => {
    const 甲 = 冻结(三段())
    const 位置甲 = 断点位置(withCacheBreakpoint(甲))
    expect(位置甲).toBeGreaterThan(-1)
    const 乙 = 冻结([...三段(), { role: 'user', content: '第二问' }, { role: 'assistant', content: '第二答' }])
    const 位置乙 = 断点位置(withCacheBreakpoint(乙))
    expect(位置乙, '追加之后断点只能往前（或原地）').toBeGreaterThanOrEqual(位置甲)
  })

  it('没得可挂（空数组 / 全是空内容）⇒ 原样返回（不造一个空文本块）', () => {
    const 空: readonly ChatMessage[] = []
    expect(withCacheBreakpoint(空)).toBe(空)
    const 无正文 = 冻结([{ role: 'assistant', content: null }])
    expect(withCacheBreakpoint(无正文)).toBe(无正文)
  })
})
