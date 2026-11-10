/**
 * 消融判定（`scripts/eval/ablate.ts`，`G4-56`）的判据。
 *
 * 这个模块只有一件事：把「两组结果」读成一个结论。所以判据钉的是**读法**，不是它能不能跑：
 *
 * - **四种形态不能塌成两种**：最贵的错法是把 `无`（两组都过 ⇒ 任务不靠记忆）和
 *   `有`（开过关不过 ⇒ 注入起作用）混在一起，然后报「3/3 都过，差异为零」。
 * - **缺账不是测得零**：一条有分辨力的都没有时，结论必须说「没有分辨力」，
 *   而不是印一个 `0%`。这是 `G4-54` 那个 `[0%, 0%]` 教训的同一形状。
 * - **退出码要分开**：用例坏了 / 反向（1）与仪器测不出东西（2）是两件事 ——
 *   前者修用例，后者换任务集。
 */
import { describe, expect, it } from 'vitest'

import { 判分辨力, 汇总消融, 结论 } from '../../../../scripts/eval/ablate.ts'
import { 读过记忆文件 } from '../../../../scripts/eval/harness.ts'

describe('判分辨力：四种形态各归各位', () => {
  it('开过 / 关不过 ⇒ 有（关掉就做不对，注入确实在起作用）', () => {
    expect(判分辨力(true, false).分辨力).toBe('有')
  })

  it('★ 两组都过 ⇒ 无（**不是**「有」，也不是「差异为 0」）', () => {
    // 这条是最容易被写错的：`if (开) return '有'` 这个写法会把它判成「有」，
    // 于是空转的任务全部记进分母，报告看起来「3/3 都有分辨力」。
    expect(判分辨力(true, true).分辨力).toBe('无')
  })

  it('两组都不过 ⇒ 坏（用例自身有问题）', () => {
    expect(判分辨力(false, false).分辨力).toBe('坏')
  })

  it('★ 开不过 / 关过 ⇒ 反向（不能和「坏」混：一个要修用例，一个要查污染）', () => {
    expect(判分辨力(false, true).分辨力).toBe('反向')
  })

  it('四种输入四种输出，两两互不相同（塌了就说明判定丢了维度）', () => {
    const 四种 = [
      判分辨力(true, false).分辨力,
      判分辨力(true, true).分辨力,
      判分辨力(false, false).分辨力,
      判分辨力(false, true).分辨力,
    ]
    expect(new Set(四种).size).toBe(4)
  })
})

describe('判分辨力：关组绕过开关读了记忆', () => {
  it('★ 关组过了但读过记忆 ⇒ 污染（**不能**判成「无」）', () => {
    // 这是 2026-11-10 实测踩到的：`memory.jsonl` 就在工作目录里，关组自己 grep 它再答对，
    // 报告把那条记成「无分辨力（任务不靠记忆）」—— 真相是关组作弊，结论方向完全相反。
    expect(判分辨力(true, true, true).分辨力).toBe('污染')
  })

  it('关组过了、且本来像「反向」的，也被污染盖掉（那个「过」不成立）', () => {
    expect(判分辨力(false, true, true).分辨力).toBe('污染')
  })

  it('关组**失败**时读没读都不影响结论（读过都答不对 ⇒ 注入确实在起作用）', () => {
    expect(判分辨力(true, false, true).分辨力).toBe('有')
  })
})

describe('读过记忆文件：看入参，不看输出', () => {
  const 调用 = (input: unknown) => [{ type: 'message/assistant', content: [{ type: 'tool-call', input }] }]
  const 名 = 'memory.jsonl'

  it('read_file 的 path 指向 memory.jsonl ⇒ 读了', () => {
    expect(读过记忆文件(调用({ path: '/tmp/x/.daluo/memory.jsonl' }), 名)).toBe(true)
  })

  it('grep 的 path 指向 memory.jsonl ⇒ 读了', () => {
    expect(读过记忆文件(调用({ pattern: 'check|bun', path: '.daluo/memory.jsonl' }), 名)).toBe(true)
  })

  it('★ 只在 glob 的**输出**里列出它 ⇒ 没读（那时还只是看见个名字）', () => {
    const 事件s = [
      { type: 'message/assistant', content: [{ type: 'tool-call', input: { pattern: '*' } }] },
      { type: 'tool/result', content: undefined, output: { files: ['.daluo/memory.jsonl'] } },
    ]
    expect(读过记忆文件(事件s, 名)).toBe(false)
  })

  it('没有任何工具调用 ⇒ 没读', () => {
    expect(读过记忆文件([{ type: 'message/assistant', content: [{ type: 'text', text: '好' }] }], 名)).toBe(false)
  })

  it('★ 文件名是入参不是写死的（产品改名时这个检测不该静默失效）', () => {
    // 写死 `memory.jsonl` 的话，记忆文件一改名，这个检测永远返回 false ⇒
    // 「污染」静默变成「无分辨力」，而报告看起来完全正常。
    expect(读过记忆文件(调用({ path: '/tmp/x/.daluo/知识库.jsonl' }), '知识库.jsonl')).toBe(true)
    expect(读过记忆文件(调用({ path: '/tmp/x/.daluo/知识库.jsonl' }), 名)).toBe(false)
  })
})

describe('汇总消融：分母只算有分辨力的那几条', () => {
  it('1 有 + 2 无 ⇒ 有效 1（空转的不进分母），可读', () => {
    const 汇 = 汇总消融(['有', '无', '无'])
    expect(汇.有效).toBe(1)
    expect(汇.总).toBe(3)
    expect(汇.可读).toBe(true)
    expect(汇.退出码).toBe(0)
  })

  it('★ 全是「无」⇒ 不可读、退出码 2（仪器测不出东西，不是「差异为零」）', () => {
    const 汇 = 汇总消融(['无', '无', '无'])
    expect(汇.有效).toBe(0)
    expect(汇.可读).toBe(false)
    expect(汇.退出码).toBe(2)
  })

  it('空数组 ⇒ 不可读（一条都没跑，什么都没证明）', () => {
    const 汇 = 汇总消融([])
    expect(汇.可读).toBe(false)
    expect(汇.退出码).toBe(2)
  })

  it('有坏 ⇒ 退出码 1（先修用例，轮不到谈分辨率）', () => {
    expect(汇总消融(['有', '坏']).退出码).toBe(1)
  })

  it('有反向 ⇒ 退出码 1（关掉反而对，可疑）', () => {
    expect(汇总消融(['有', '反向']).退出码).toBe(1)
  })

  it('全是坏 / 反向时也归 1，不归 2（那是「用例坏了」不是「仪器没分辨率」）', () => {
    expect(汇总消融(['坏', '坏']).退出码).toBe(1)
    expect(汇总消融(['反向', '反向']).退出码).toBe(1)
  })

  it('★ 有污染 ⇒ 退出码 1，且**污染的不算进「有效」**', () => {
    const 汇 = 汇总消融(['有', '污染'])
    expect(汇.污染).toBe(1)
    expect(汇.有效).toBe(1)
    expect(汇.退出码).toBe(1)
  })
})

describe('结论：说不出的事要直说', () => {
  it('★ 零分辨力时说的是「缺账」，不是「测得零」', () => {
    const 话 = 结论(汇总消融(['无', '无']))
    expect(话).toContain('没有任何分辨力')
    expect(话).toContain('缺账')
    // 不许出现任何数字百分比 —— 那会把「任务不靠记忆」说成「注入无效」。
    expect(话).not.toMatch(/\d+%/)
  })

  it('有分辨力时说清「几条能用、几条空转」', () => {
    const 话 = 结论(汇总消融(['有', '有', '无']))
    expect(话).toContain('2/3')
    expect(话).toContain('空转')
  })

  it('一条都没跑时不许说「无差异」', () => {
    const 话 = 结论(汇总消融([]))
    expect(话).toContain('什么都没证明')
    expect(话).not.toContain('无差异')
  })
  it('有坏 / 反向时先说这两件事（否则数会被当成结论读）', () => {
    expect(结论(汇总消融(['有', '坏']))).toContain('先修用例')
    expect(结论(汇总消融(['有', '反向']))).toContain('不能读')
  })

  it('★ 有污染时先说污染（它是「关组作弊」，与「任务空转」是两回事）', () => {
    const 话 = 结论(汇总消融(['有', '污染']))
    expect(话).toContain('绕过开关')
    expect(话).not.toContain('空转')
  })
})
