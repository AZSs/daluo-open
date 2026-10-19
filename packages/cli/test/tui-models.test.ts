/**
 * `/model` 候选合并的判据（spec/tui.md 刀16 / 刀53，spec/session-model.md 决策 2 的三条规矩 + 供应商维度）。
 *
 * 为什么这几条值得单独钉：它们都不是「画得对不对」，而是**这张表说不说实话**——
 * 当前那个会不会在自己的可选列表里消失、探不到清单时是「就这些」还是「只探到这些」、
 * 两家有同名模型时会不会被合成一条（刀53 之后最要紧的一条：合成掉就切不到另一家了）。
 * 混在装配闭包里时，这些只有起一个真 pty 才验得到（而 pty 里验不了失败路径）。
 */
import { describe, expect, it } from 'vitest'

import { modelChoices, 模型值, 解模型值, sameTarget, type DeclaredProvider, type ModelChoice } from '../src/tui/models.ts'

const 成功 = (list: string[]) => async (): Promise<string[]> => list
const 失败 = (msg: string) => async (): Promise<string[]> => { throw new Error(msg) }
const 家 = (id: string, name: string, models: string[] = []): DeclaredProvider => ({ id, name, models })
const 甲: ModelChoice = { providerId: 'p1', providerName: '甲乙', model: 'now' }

describe('modelChoices（`/model` 的候选合并）', () => {
  it('★ 当前在用的那个**永远在列表里**（探不到它也不许消失——否则显示自相矛盾）', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙')],
      probe: 成功(['a', 'b']),
    })
    expect(r.choices[0]).toEqual(甲)
    expect(r.choices.map((c) => c.model)).toEqual(['now', 'a', 'b'])
  })

  it('次序 = 当前 → 当前家声明的 → 当前家探到的 → 别家声明的（三份来源各自的顺序都不被「排个序」抹掉）', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙', ['d2', 'd1']), 家('p2', '丙丁', ['o2', 'o1'])],
      probe: 成功(['p2', 'p1']),
    })
    expect(r.choices.map(模型值)).toEqual([
      模型值(甲), 模型值({ providerId: 'p1', model: 'd2' }), 模型值({ providerId: 'p1', model: 'd1' }),
      模型值({ providerId: 'p1', model: 'p2' }), 模型值({ providerId: 'p1', model: 'p1' }),
      模型值({ providerId: 'p2', model: 'o2' }), 模型值({ providerId: 'p2', model: 'o1' }),
    ])
  })

  it('去重按「哪家的哪个模型」：同一家重名的留第一次，**两家同名各留一条**（合成掉就切不到另一家）', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙', ['now', 'x']), 家('p2', '丙丁', ['now', 'x'])],
      probe: 成功(['x', 'now']),
    })
    expect(r.choices.map(模型值)).toEqual([
      模型值({ providerId: 'p1', model: 'now' }),
      模型值({ providerId: 'p1', model: 'x' }),
      模型值({ providerId: 'p2', model: 'now' }),
      模型值({ providerId: 'p2', model: 'x' }),
    ])
  })

  it('每条都带提供方名（面板要标来源；没有它「两家同名」在屏上分不开）', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙'), 家('p2', '丙丁', ['同款'])],
      probe: 成功([]),
    })
    expect(r.choices.find((c) => c.model === '同款')?.providerName).toBe('丙丁')
  })

  it('★ 别家**只列已声明的**（探测只对当前家做）：没声明就说清，不假装探过', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙'), 家('p2', '丙丁')],
      probe: 成功(['only-current']),
    })
    expect(r.choices.map(模型值)).toEqual([模型值(甲), 模型值({ providerId: 'p1', model: 'only-current' })])
    expect(r.note).toContain('丙丁 没有声明模型')
  })

  it('★ 探测失败**不是错误**（决策 2）：照样给出能给的，但要说清这张表不完整且是哪家的', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙', ['d1'])],
      probe: 失败('HTTP 404'),
    })
    expect(r.choices.map((c) => c.model)).toEqual(['now', 'd1'])
    expect(r.note).toContain('列模型失败：HTTP 404')
    expect(r.note, '要看得出「只探到这些」而不是「就是这些」').toContain('不是甲乙的完整清单')
  })

  it('★ 读配置失败 ⇒ **探测照跑**（当前家的身份在启动时就定了，探到的挂它名下）', async () => {
    // 这条判据的方向值得说明：直觉是「读配置失败就什么都别做」，但当前连接并不是从这次读里来的——
    // 它在装配会话时就定了（`会话选择.providerId`）。拿不到别家的声明，不该顺带把**当前家**的
    // 探测也废掉：那会让纯 env 环境（`DALUO_LLM_*`，CI 与 e2e 常见，压根没有 config.json）里
    // `/model` 面板空到只剩一条。两份来源各自兜底，正是 `models.ts` 里两个 try 分开的原因。
    const r = await modelChoices({
      current: 甲,
      providers: async (): Promise<readonly DeclaredProvider[]> => { throw new Error('坏 JSON') },
      probe: 成功(['p1']),
    })
    expect(r.choices).toEqual([甲, { providerId: 'p1', providerName: '甲乙', model: 'p1' }])
    expect(r.note).toContain('读用户配置失败：坏 JSON')
    expect(r.note).not.toContain('列模型失败')
  })

  it('两份都成功、别家也都有声明 ⇒ note 为空（没话说就不画一行）', async () => {
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙'), 家('p2', '丙丁', ['o'])],
      probe: 成功(['p']),
    })
    expect(r.note).toBe('')
  })

  it('★ 前缀幂等：探测自己抛的已经是「列模型失败：…」（`llm/client.ts` 就这么抛）⇒ 不叠第二层', async () => {
    // 80 列实帧里在 `/model` 面板上读到的是「列模型失败：列模型失败：HTTP 404（GET …）」——
    // 两边都以为自己是唯一那个加前缀的人。判据按**出现次数**写，不按 `not.toContain` 写得更细。
    const r = await modelChoices({
      current: 甲,
      providers: async () => [家('p1', '甲乙')],
      probe: 失败('列模型失败：HTTP 404（GET http://127.0.0.1:9/v1/models）'),
    })
    expect(r.note.match(/列模型失败：/g), '只许有一层前缀').toHaveLength(1)
    expect(r.note).toContain('HTTP 404')
    expect(r.note, '「为什么只有这几条」这句还得在').toContain('不是甲乙的完整清单')
  })
})

describe('模型值的编解码（面板 `DialogItem.value` 只装字符串）', () => {
  it('往返：providerId 与 model 都原样回来', () => {
    expect(解模型值(模型值({ providerId: 'pv-abc', model: 'deepseek-flash' }))).toEqual({ providerId: 'pv-abc', model: 'deepseek-flash' })
  })

  it('模型名里带冒号/斜杠也不串味（分隔符是控制字符 U+001F，模型名不可能有）', () => {
    expect(解模型值(模型值({ providerId: 'p', model: 'org/model:free' }))).toEqual({ providerId: 'p', model: 'org/model:free' })
  })

  it('坏值 ⇒ undefined（不猜、也不让空字段走到切换那一步）', () => {
    for (const 坏 of ['', 'pv-abc', 'pv-abc\u001f', 'not-ours']) {
      expect(解模型值(坏), 坏).toBeUndefined()
    }
  })

  it('★ 空 providerId 是**合法**值：纯 env 配置（没有「提供方」这个概念）里选择项就是「当前连接的这个模型」', () => {
    // 判成坏值会让 `/model` 在 CI/e2e 那种环境里「面板能开、Enter 没反应」——最糟的一种假支持。
    expect(解模型值(模型值({ providerId: '', model: 'deepseek-flash' }))).toEqual({ providerId: '', model: 'deepseek-flash' })
  })

  it('sameTarget 只比 (provider, model)：显示名不同不算换家', () => {
    expect(sameTarget({ providerId: 'p', model: 'm' }, { providerId: 'p', model: 'm' })).toBe(true)
    expect(sameTarget({ providerId: 'p', model: 'm' }, { providerId: 'p2', model: 'm' }), '同名不同家不是同一个').toBe(false)
  })
})
