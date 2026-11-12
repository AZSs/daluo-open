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
 * - **2026-11-10 又分出两种**（都源于「词面不撞」用例的设计）：`漏召回`（开组压根没注入那条
 *   必需的记忆 ⇒ 召回器的问题，不是用例的问题）与 `开关失效`（关组也注入了 ⇒ 对照组不成立，
 *   会被读成 `无`、方向完全反）。判据钉住它们**不与 `坏` / `无` 混淆**，以及**不靠猜**：
 *   注入面缺一边账就退回旧三布尔判定，绝不把「没查到」当成「没注入」。
 */
import { describe, expect, it } from 'vitest'

import { 判分辨力, 汇总消融, 结论, 拼注入面, 没跑起来, 取消融维度 } from '../../../../scripts/eval/ablate.ts'
import { 自动召回旋钮 } from '@daluo/core/internal'
import { 读过记忆文件, 注入的记忆keys, 索引列出的keys } from '../../../../scripts/eval/harness.ts'
import { renderMemoryIndex } from '@daluo/memory'
import type { MemoryFact } from '@daluo/memory'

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

  /**
   * 2026-11-11 实测漏掉的一面：真任务形态下关组**不必读文件**，
   * 直接 `recall(query=…)` 就把记忆取回来了（`14` 的关组原话：「我是从跨会话记忆里取到的」）。
   * 那时注入面写着「关组 无」⇒ 被读成 `无`（空转），而真相是关组自己拿到了记忆。
   */
  it('★ 调 `recall` 工具 ⇒ 也算读了记忆（不看它问什么）', () => {
    const 事件s = [{ type: 'message/assistant', content: [{ type: 'tool-call', toolName: 'recall', input: { query: '回复约定 reply convention' } }] }]
    expect(读过记忆文件(事件s, 名)).toBe(true)
  })

  it('工具名取自产品常量：换成别的工具不算（`recall` 是唯一记忆检索入口）', () => {
    const 事件s = [{ type: 'message/assistant', content: [{ type: 'tool-call', toolName: 'session_search', input: { query: '回复约定' } }] }]
    expect(读过记忆文件(事件s, 名)).toBe(false)
  })
})

describe('注入的记忆keys：从日志的 context/injected 块里读', () => {
  const 块 = (内容: string) => [{ type: 'context/injected', content: `[context:memory]\n${内容}` }]

  it('一条记忆 ⇒ 读出它的 key（年龄后缀不该混进 key）', () => {
    expect(注入的记忆keys(块('- deploy-codeword: 本项目的部署暗号是「青苔七号」（3 天前记录）')))
      .toEqual(['deploy-codeword'])
  })

  it('多条 ⇒ 按出现顺序全读出来', () => {
    expect(注入的记忆keys(块('- a: 甲（今天记录）\n- b: 乙（10 天前记录）'))).toEqual(['a', 'b'])
  })

  it('★ 非记忆块（date / workspace 等）不算注入', () => {
    const 事件s = [
      { type: 'context/injected', content: '[context:date]\n当前日期：2026-11-10' },
      { type: 'context/injected', content: '[context:memory]\n- a: 甲（今天记录）' },
    ]
    expect(注入的记忆keys(事件s)).toEqual(['a'])
  })

  it('★ 没有任何注入 ⇒ 空数组（「查过了、确实没有」），不是 undefined', () => {
    // 这两个必须分得开：`[]` 是「这一轮没注入」，`undefined` 是「没查到」。
    // 混了就会把「没读到日志」当成「一条都没注入」，于是 `漏召回` 判成真的。
    const 空 = 注入的记忆keys([])
    expect(空).toEqual([])
    expect(空).not.toBeUndefined()
  })

  it('非 context/injected 事件 / content 不是字符串 ⇒ 跳过而不是炸', () => {
    expect(注入的记忆keys([
      { type: 'message/user', content: '[context:memory]\n- x: 假' },
      { type: 'context/injected', content: { 不是: '字符串' } },
    ])).toEqual([])
  })
})

/**
 * 索引读数（`context:memory-index` 块）。
 *
 * 为什么必须与 `注入的记忆keys` 分开测：两种块的**行格式不同**（正文 `- key: content`，
 * 索引 `- [auto] key（type·年龄）`）。共用一个解析器的话，格式一漂就静默返回空数组，
 * 而空数组正好长得像「索引是空的」⇒ 「靠索引」的分支永远不成立，报告继续自相矛盾。
 * 所以这里最后一条直接喂**真渲染器的输出**：格式改了这条会红，而不是悄悄失去分辨力。
 */
describe('索引列出的keys：从 context/injected 的索引块里读', () => {
  const 索引块 = (内容: string) => [{ type: 'context/injected', content: `[context:memory-index]\n${内容}` }]

  it('带来源标与类型·年龄的常规行 ⇒ 只取 key', () => {
    expect(索引列出的keys(索引块('- [auto] use-strict（project·3 天前）\n- [model] 别的（user）')))
      .toEqual(['use-strict', '别的'])
  })

  it('manual 不打来源标 ⇒ 也认（`- key（project）`）', () => {
    expect(索引列出的keys(索引块('- release-passphrase（project）'))).toEqual(['release-passphrase'])
  })

  it('★ 首行「记忆索引（共 N 条…）」与尾行「…还有 N 条…」都不是 key', () => {
    // 尾行确实是 `…还有 12 条更早的未列出（用记忆检索工具按关键词查）`：括号、数字都有，
    // 只有「行首必须是 `- `」这一条能把它挡掉。挡不住的话期望注入 会被一个假 key 顶掉。
    expect(索引列出的keys(索引块('记忆索引（共 2 条，最近的在前）：\n- a（project）\n…还有 12 条更早的未列出（用记忆检索工具按关键词查）')))
      .toEqual(['a'])
  })

  it('★ 只读索引块：同一个 content 里的正文块（`[context:memory]`）不算进来', () => {
    // 两种块同属 `context/injected`，段落切分错了就会把正文行读成索引 key。
    // 顺序取**真实现的那个**：`memory-context-parts.ts` 先推索引、后推正文（块去重靠前缀关系），
    // 所以索引块后面跟着正文块 —— 段边界写错（贪婪到末尾）时这条才红。
    const 事件s = [{
      type: 'context/injected',
      content: '[context:memory-index]\n- use-strict（project）\n\n[context:memory]\n- deploy-codeword: 暗号是青苔七号（3 天前记录）',
    }]
    expect(索引列出的keys(事件s)).toEqual(['use-strict'])
    // 反向也要成立：正文解析器不能把索引行当正文（两条正则各钉一种格式）。
    expect(注入的记忆keys(事件s)).toEqual(['deploy-codeword'])
  })

  it('没有索引块 ⇒ 空数组（不是 undefined：这一轮查过了，索引是空的）', () => {
    expect(索引列出的keys([{ type: 'context/injected', content: '[context:date]\n当前日期：2026-11-12' }])).toEqual([])
    expect(索引列出的keys([])).toEqual([])
  })

  it('★ 真渲染器的输出能读全（格式一漂这条就红）', () => {
    // 直接喂 `renderMemoryIndex` 的产出，而不是手写行：这是唯一能钉住「渲染格式与解析器同源」的判据。
    // 两条来源各一：`manual` 不打来源标、`auto` 打 `[auto] ` —— 两条分支都得认。
    const 今天 = Date.parse('2026-11-12T00:00:00.000Z')
    const 事实 = (key: string, source: string): MemoryFact => ({
      key, content: `${key} 的正文`, seq: 1, ts: new Date(今天 - 3 * 86400_000).toISOString(),
      memoryType: 'project', confidence: 0.9, source,
    }) as MemoryFact
    const 文本 = renderMemoryIndex([事实('a', 'manual'), 事实('b', 'auto')], { now: 今天 })
    expect(文本).toContain('- [auto] ')
    expect(索引列出的keys(索引块(文本))).toEqual(['a', 'b'])
  })
})

describe('判分辨力：两组都不过时，分「用例坏」与「召回器没选中」', () => {
  const 面 = (开组注入: string[], 期望注入?: string, 关组注入: string[] = []) => ({
    开组注入, 关组注入, ...(期望注入 !== undefined ? { 期望注入 } : {}),
  })

  it('★ 开组没注入那条必需的 ⇒ 漏召回（不是「坏」）', () => {
    // 词面不撞的用例就是这个形状：词法打分要 term 撞上才算候选，撞不上就一条都不召回，
    // 于是开组 == 关组、两组都不过。照「坏」去修用例会把一条好用例改坏。
    expect(判分辨力(false, false, false, 面([], 'deploy-codeword')).分辨力).toBe('漏召回')
  })

  it('★ 开组注入了那条、两组还是不过 ⇒ 坏（这才是用例 / 模型的问题）', () => {
    // 与上一条只差「注入里有没有那个 key」—— 这一维就是分开两种形态的唯一依据。
    expect(判分辨力(false, false, false, 面(['deploy-codeword'], 'deploy-codeword')).分辨力).toBe('坏')
  })

  it('开组注入了**别的**记忆、就是没注入那条 ⇒ 漏召回（不能因为「有注入」就算用例没问题）', () => {
    expect(判分辨力(false, false, false, 面(['别的key'], 'deploy-codeword')).分辨力).toBe('漏召回')
  })

  it('用例没声明期望注入 ⇒ 判不出，退回坏（不许猜）', () => {
    expect(判分辨力(false, false, false, 面([])).分辨力).toBe('坏')
  })

  it('没给注入面（缺账）⇒ 退回旧三布尔判定，判坏而不是漏召回', () => {
    expect(判分辨力(false, false).分辨力).toBe('坏')
    expect(判分辨力(false, false, false, undefined).分辨力).toBe('坏')
  })

  it('★ 漏召回只在「两组都不过」时才成立：开组过了就轮不到它', () => {
    expect(判分辨力(true, false, false, 面([], 'deploy-codeword')).分辨力).toBe('有')
    expect(判分辨力(true, true, false, 面([], 'deploy-codeword')).分辨力).toBe('无')
    expect(判分辨力(false, true, false, 面([], 'deploy-codeword')).分辨力).toBe('反向')
  })
})

describe('判分辨力：关组不该注入任何记忆', () => {
  it('★ 关组也注入了 ⇒ 开关失效（否则会被读成「无」，方向完全反）', () => {
    // 旋钮静默失效时两组都是「开」，两组都过 ⇒ 判「无」（任务不靠记忆）。
    // 报告看起来完全正常，而结论与真相相反 —— 这是最贵的假绿。
    expect(判分辨力(true, true, false, { 开组注入: ['a'], 关组注入: ['a'] }).分辨力).toBe('开关失效')
  })

  it('关组注入了、开组反而失败，也先报开关失效（整批不成立优先于任何单条结论）', () => {
    expect(判分辨力(false, true, false, { 开组注入: [], 关组注入: ['a'] }).分辨力).toBe('开关失效')
  })

  it('开关失效压过污染（两个都让这批数作废，但先说更根本的那个）', () => {
    expect(判分辨力(true, true, true, { 开组注入: ['a'], 关组注入: ['a'] }).分辨力).toBe('开关失效')
  })

  it('关组注入为空 ⇒ 正常判定（这条对照钉住「别把空数组当失效」）', () => {
    expect(判分辨力(true, false, false, { 开组注入: ['a'], 关组注入: [] }).分辨力).toBe('有')
  })
})

/**
 * 「靠索引」与「索引给了但没取用」—— 2026-11-12 实测逼出来的两种读数。
 *
 * 起因是 `eval/suites/memory-index` 那批用例：词法零命中 ⇒ 正文块根本不 push，开组能注进去的
 * 只有常驻索引。于是报告会出现「开过 / 关失败 ⇒ 有」+「注入：开组 无」+「注入确实在起作用」
 * 三行自相矛盾；而真·两组都不过那时被记成 `漏召回`（处置「换选择者」），可**索引本身就是选择者**。
 */
describe('判分辨力：常驻索引算不算「起作用」要分开读', () => {
  const 面 = (开组注入: string[], 期望注入?: string, 开组索引?: string[]) => ({
    开组注入,
    关组注入: [],
    ...(开组索引 !== undefined ? { 开组索引 } : {}),
    ...(期望注入 !== undefined ? { 期望注入 } : {}),
  })

  it('★ 正文一条没注入、索引里列着那条 ⇒ 仍然「有」，但说明要指向索引', () => {
    const 判 = 判分辨力(true, false, false, 面([], 'use-strict', ['use-strict', '别的']))
    expect(判.分辨力).toBe('有')
    expect(判.说明).toContain('索引')
    // 「注入确实在起作用」是**正文块**的说法；这里正文一条都没有，套那句就是假账。
    expect(判.说明).not.toContain('注入确实在起作用')
  })

  it('对照：正文注入了同一条 ⇒ 说明回到「注入确实在起作用」（不能都归给索引）', () => {
    const 判 = 判分辨力(true, false, false, 面(['use-strict'], 'use-strict', ['use-strict']))
    expect(判.分辨力).toBe('有')
    expect(判.说明).toContain('注入确实在起作用')
  })

  it('★ 索引里列着、两组都不过 ⇒ 未取用（不是漏召回：选择者已经给了 key 清单）', () => {
    const 判 = 判分辨力(false, false, false, 面([], 'use-strict', ['use-strict']))
    expect(判.分辨力).toBe('未取用')
    expect(判.说明).toContain('索引')
    expect(判.说明).not.toContain('召回器没选中')
  })

  it('★ 索引里**没有**那条 ⇒ 仍判漏召回（不能因为「有索引字段」就推给模型）', () => {
    expect(判分辨力(false, false, false, 面([], 'use-strict', ['别的key'])).分辨力).toBe('漏召回')
  })

  it('索引读数缺省（老日志没有 memory-index 块）⇒ 退回旧说明，不当成「索引是空的」', () => {
    expect(判分辨力(true, false, false, 面([], 'use-strict')).说明).toContain('注入确实在起作用')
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

describe('汇总消融：漏召回与开关失效的退出码归属', () => {
  it('★ 有漏召回 ⇒ 退出码**不进 1**（那是读数，不是「用例写错了要修」）', () => {
    // 把「词面不撞的实验证实了词法召回失效」报成红，等于让唯一想要的证据看起来像失败。
    const 汇 = 汇总消融(['有', '漏召回'])
    expect(汇.漏召回).toBe(1)
    expect(汇.有效).toBe(1)
    expect(汇.退出码).toBe(0)
  })

  it('全是漏召回 ⇒ 退出码 2（没有可读条目），不是 1', () => {
    expect(汇总消融(['漏召回', '漏召回']).退出码).toBe(2)
  })

  it('有开关失效 ⇒ 退出码 1（对照组不成立，必须先查旋钮）', () => {
    expect(汇总消融(['有', '开关失效']).退出码).toBe(1)
  })

  it('★ 有未取用 ⇒ 退出码**不进 1**（同漏召回：是读数，不是「用例要修」）', () => {
    const 汇 = 汇总消融(['有', '未取用'])
    expect(汇.未取用).toBe(1)
    expect(汇.有效).toBe(1)
    expect(汇.退出码).toBe(0)
  })

  it('八种形态两两互不相同（塌任何一个都说明判定丢了维度）', () => {
    const 八种 = 汇总消融(['有', '无', '坏', '反向', '污染', '漏召回', '未取用', '开关失效'])
    expect(八种.有效).toBe(1)
    expect(八种.坏).toBe(1)
    expect(八种.反向).toBe(1)
    expect(八种.污染).toBe(1)
    expect(八种.漏召回).toBe(1)
    expect(八种.未取用).toBe(1)
    expect(八种.开关失效).toBe(1)
    expect(八种.总).toBe(8)
  })
})

describe('结论：新形态各说各的，别互相盖掉', () => {
  it('★ 有开关失效时先说它（不能被「空转」或「有分辨力」盖掉）', () => {
    const 话 = 结论(汇总消融(['有', '开关失效']))
    expect(话).toContain('关组也注入了记忆')
    expect(话).not.toContain('空转')
  })

  it('★ 全是漏召回时说「召回器没选中」，不说「用例坏了」，也不说「没有分辨力」', () => {
    const 话 = 结论(汇总消融(['漏召回', '漏召回']))
    expect(话).toContain('召回器没选中')
    expect(话).not.toContain('先修用例')
    // 「没有任何分辨力」那句是**空转**的措辞：这里读到的不是空转，是召回器选不中。
    expect(话).not.toContain('没有任何分辨力')
  })

  it('漏召回与有分辨力并存 ⇒ 两件事都说清（别用一条盖掉另一条）', () => {
    const 话 = 结论(汇总消融(['有', '漏召回']))
    expect(话).toContain('召回器没选中')
    expect(话).toContain('1/2')
  })

  it('★ 全是未取用 ⇒ 说「模型没顺着目录走」，不说「召回器没选中」，也不说「先修用例」', () => {
    const 话 = 结论(汇总消融(['未取用', '未取用']))
    expect(话).toContain('索引')
    expect(话).toContain('没顺着目录')
    expect(话).not.toContain('召回器没选中')
    expect(话).not.toContain('先修用例')
  })

  it('★ 漏召回与未取用同批出现 ⇒ 两句话都在（处置方向相反，不许合成一条）', () => {
    const 话 = 结论(汇总消融(['漏召回', '未取用']))
    expect(话).toContain('召回器没选中')
    expect(话).toContain('没顺着目录')
  })
})

/**
 * 装配的判据（2026-11-10 自审补的）。
 *
 * `拼注入面` 是 `run-evals.ts` 里「两轮结果 + 用例声明 ⇒ 判定入参」那一小段。它原来只由一次
 * **真实跑的肉眼读数**担保（04–06 打出「这条靠 release-passphrase 才做对」）。而这段装配
 * 断掉不会报错，只会**静默改判**，所以必须能对着假数据测。
 */
describe('拼注入面：缺账不许冒充「一条都没注入」', () => {
  const 有账 = (keys: string[]) => ({ 注入的记忆: keys })

  it('两边都有账 ⇒ 开组保持原顺序（含重复），关组照实传', () => {
    expect(拼注入面(有账(['a', 'a', 'b']), 有账([]), { 期望注入: 'a' })).toEqual({
      开组注入: ['a', 'a', 'b'],
      关组注入: [],
      期望注入: 'a',
    })
  })

  it('★ 用例没声明 ⇒ 不带这个字段（不是带一个空串/空数组）', () => {
    // 带空串的话，`期望注入 !== undefined` 成立 ⇒ 判定会去找 key=''，永远找不到，
    // 于是每条「两组都不过」都被读成 `漏召回` —— 比缺字段更坏。
    const 面 = 拼注入面(有账(['a']), 有账([]), {})
    expect(面).toBeDefined()
    expect('期望注入' in 面!).toBe(false)
  })

  it('★ 空数组 ≠ undefined：真的没注入要照实往下传', () => {
    // 这两种塌成一种，关组的「注入了 0 条」（`无`/`坏` 的分母）就和「没读到日志」（缺账）分不开，
    // 而 `开关失效` 恰恰靠「关组是不是 0 条」判。
    expect(拼注入面(有账([]), 有账([]), {})).toEqual({ 开组注入: [], 关组注入: [] })
  })

  it('★ 开组没账 ⇒ 整块 undefined（退回「只看过不过」）', () => {
    expect(拼注入面({}, 有账([]), { 期望注入: 'a' })).toBeUndefined()
  })

  it('★ 关组没账 ⇒ 整块 undefined（不能只填开组，那会让「关组 0 条」变成默认结论）', () => {
    expect(拼注入面(有账(['a']), {}, { 期望注入: 'a' })).toBeUndefined()
  })

  it('★ 这条装配决定处置方向：期望注入 接上 ⇒ 漏召回，没接上 ⇒ 坏', () => {
    // 同一批真实数据（两组都不过、开组一条没注入），唯一的差别是装配有没有把 `期望注入` 带进来。
    // 这就是「必须抽成纯函数」的全部理由：这条判据红了，说明报告会静默把「换选择者」
    // 说成「去修一条没问题的用例」。
    expect(判分辨力(false, false, false, 拼注入面(有账([]), 有账([]), { 期望注入: 'release-passphrase' })).分辨力)
      .toBe('漏召回')
    expect(判分辨力(false, false, false, 拼注入面(有账([]), 有账([]), {})).分辨力).toBe('坏')
  })

  it('★ 索引读数接上 ⇒ 同一条用例从「漏召回」改判「未取用」（处置方向整个反过来）', () => {
    // 同一批数据（两组都不过、正文一条没注入、期望 key = use-strict），唯一的差别是
    // **日志里有没有读到索引**。索引里列着它 ⇒ 选择者已经给了 key 清单，处置是「查模型为什么没去取」；
    // 没读到索引（老日志）⇒ 只能按「召回器没选中」说。
    const 带索引 = 拼注入面({ 注入的记忆: [], 索引列出的keys: ['use-strict'] }, 有账([]), { 期望注入: 'use-strict' })
    expect(判分辨力(false, false, false, 带索引).分辨力).toBe('未取用')
    const 无索引 = 拼注入面(有账([]), 有账([]), { 期望注入: 'use-strict' })
    expect(判分辨力(false, false, false, 无索引).分辨力).toBe('漏召回')
  })
})

describe('拼注入面：索引读数（常驻目录）', () => {
  it('给了就带上，保持原顺序', () => {
    expect(拼注入面({ 注入的记忆: [], 索引列出的keys: ['a', 'b'] }, { 注入的记忆: [] }, {}))
      .toEqual({ 开组注入: [], 关组注入: [], 开组索引: ['a', 'b'] })
  })

  it('★ 没给就**不带这个字段**（老日志 / 没读到 ⇒ 判定退回旧说明，不冒充「索引是空的」）', () => {
    expect('开组索引' in 拼注入面({ 注入的记忆: [] }, { 注入的记忆: [] }, {})!).toBe(false)
  })

  it('空数组 ≠ undefined：查过了、索引里一条都没有，要照实传', () => {
    expect(拼注入面({ 注入的记忆: [], 索引列出的keys: [] }, { 注入的记忆: [] }, {}))
      .toEqual({ 开组注入: [], 关组注入: [], 开组索引: [] })
  })

  it('★ 开组没账 ⇒ 整块 undefined（索引再全也不救：判定要的是两组都有账）', () => {
    expect(拼注入面({ 索引列出的keys: ['a'] }, { 注入的记忆: [] }, {})).toBeUndefined()
  })
})

/**
 * 「这一对读数能不能判」—— 2026-11-11 真跑撞出来的假读数（provider 余额耗尽 / HTTP 402）。
 *
 * 一次请求都没成功的那一组，`ok` 同样是 `false`，于是它会被 `判分辨力` 读成 `坏` 或 `漏召回`。
 * 两种都是**假读数**，而且报告的每一行看起来都正常。所以判据要钉两件事：
 * ①两组都真答过才放行；②报错必须指出**是哪一组**（否则修环境得靠猜）。
 */
describe('没跑起来：一次都没答过的那一组不许进判定', () => {
  const 好 = { 未执行: undefined }

  it('两组都真答过 ⇒ 放行（返回 undefined）', () => {
    expect(没跑起来(好, 好)).toBeUndefined()
  })

  it('★ 开组没跑起来 ⇒ 报开组，并带上原因', () => {
    const 话 = 没跑起来({ 未执行: '一条模型回复都没有；HTTP 402' }, 好)
    expect(话).toContain('开组')
    expect(话).toContain('402')
  })

  it('★ 关组没跑起来 ⇒ 报关组（开组正常不能把它挡住）', () => {
    const 话 = 没跑起来(好, { 未执行: '一条模型回复都没有' })
    expect(话).toContain('关组')
  })

  it('★ 处置方向：同一批「两组都不过」的数据，有缺账要说「没跑起来」，没缺账才是「坏」', () => {
    // 这条是抽成纯函数的全部理由：缺了它，余额耗尽的那一条会在报告里变成「先修用例」。
    expect(没跑起来({ 未执行: 'x' }, { 未执行: 'x' })).toBeDefined()
    expect(判分辨力(false, false, false, 拼注入面({ 注入的记忆: [] }, { 注入的记忆: [] }, {})).分辨力).toBe('坏')
  })
})

/**
 * 消融维度的**关组形态**。
 *
 * 判的不是「有没有某个字段」，而是关组必须不铺记忆库：只关自动注入的话，`recall` 工具还能
 * 把同一份记忆取回来 ⇒ 那不是一个对照组。
 */
describe('消融维度：关组形态', () => {
  it('★ 关组不铺记忆库（否则 recall 工具会绕过开关）', () => {
    expect(取消融维度('auto-recall')?.关组不铺记忆库).toBe(true)
  })

  it('★ 开关名必须来自产品那份常量', () => {
    expect(Object.keys(取消融维度('auto-recall')?.开 ?? {})).toEqual([自动召回旋钮])
  })

  it('不认识的名字返回 undefined（拼错的维度会让两组跑出一样的结果）', () => {
    expect(取消融维度('semantic-recall')).toBeUndefined() // **已撤回**的维度名（向量召回整条线删了）
    expect(取消融维度('')).toBeUndefined()
  })
})
