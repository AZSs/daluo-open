/**
 * `/model` 候选合并的判据（spec/tui.md 刀16 / spec/session-model.md 决策 2 的三条规矩）。
 *
 * 为什么这三条值得单独钉：它们都不是「画得对不对」，而是**这张表说不说实话**——
 * 当前模型会不会在自己的可选列表里消失、探不到清单时是「就这些」还是「只探到这些」。
 * 混在装配闭包里时，这些只有起一个真 pty 才验得到（而 pty 里验不了失败路径）。
 */
import { describe, expect, it } from 'vitest'

import { modelChoices } from '../src/tui/models.ts'

const 成功 = (list: string[]) => async (): Promise<string[]> => list
const 失败 = (msg: string) => async (): Promise<string[]> => { throw new Error(msg) }

describe('modelChoices（`/model` 的候选合并）', () => {
  it('★ 当前在用的模型**永远在列表里**（探不到它也不许消失——否则显示自相矛盾）', async () => {
    const r = await modelChoices({ current: 'glm-5.3', declared: 成功([]), probe: 成功(['a', 'b']) })
    expect(r.models[0]).toBe('glm-5.3')
    expect(r.models).toEqual(['glm-5.3', 'a', 'b'])
  })

  it('次序 = 当前 → 设置里声明的 → 探到的（两份来源各自的顺序都不被「排个序」抹掉）', async () => {
    const r = await modelChoices({
      current: 'now',
      declared: 成功(['d2', 'd1']),
      probe: 成功(['p2', 'p1']),
    })
    expect(r.models).toEqual(['now', 'd2', 'd1', 'p2', 'p1'])
  })

  it('去重：三份来源里重名的只留第一次出现的位置', async () => {
    const r = await modelChoices({
      current: 'x',
      declared: 成功(['x', 'y', 'z']),
      probe: 成功(['z', 'w', 'x']),
    })
    expect(r.models).toEqual(['x', 'y', 'z', 'w'])
  })

  it('★ 探测失败**不是错误**（决策 2）：照样给出当前 + 声明的，但要说清这张表不完整', async () => {
    const r = await modelChoices({ current: 'now', declared: 成功(['d1']), probe: 失败('HTTP 404') })
    expect(r.models).toEqual(['now', 'd1'])
    expect(r.note).toContain('列模型失败：HTTP 404')
    expect(r.note, '要看得出「只探到这些」而不是「就是这些」').toContain('不是完整清单')
  })

  it('读设置失败同样不废掉探测（两份来源各自兜底）', async () => {
    const r = await modelChoices({ current: 'now', declared: 失败('坏 JSON'), probe: 成功(['p1']) })
    expect(r.models).toEqual(['now', 'p1'])
    expect(r.note).toContain('读用户配置失败：坏 JSON')
    expect(r.note).not.toContain('列模型失败')
  })

  it('两份都失败：候选只剩当前（不是空表），两条原因都在 note 里', async () => {
    const r = await modelChoices({ current: 'now', declared: 失败('坏 JSON'), probe: 失败('超时') })
    expect(r.models).toEqual(['now'])
    expect(r.note).toContain('读用户配置失败：坏 JSON')
    expect(r.note).toContain('列模型失败：超时')
  })

  it('两份都成功 ⇒ note 为空（没话说就不画一行）', async () => {
    expect((await modelChoices({ current: 'now', declared: 成功(['d']), probe: 成功(['p']) })).note).toBe('')
  })

  it('★ 前缀幂等：探测自己抛的已经是「列模型失败：…」（`llm/client.ts` 就这么抛）⇒ 不叠第二层', async () => {
    // 80 列实帧里在 `/model` 面板上读到的是「列模型失败：列模型失败：HTTP 404（GET …）」——
    // 两边都以为自己是唯一那个加前缀的人。判据按**出现次数**写，不按 `not.toContain` 写得更细。
    const r = await modelChoices({
      current: 'now',
      declared: 成功([]),
      probe: 失败('列模型失败：HTTP 404（GET http://127.0.0.1:9/v1/models）'),
    })
    expect(r.note.match(/列模型失败：/g), '只许有一层前缀').toHaveLength(1)
    expect(r.note).toContain('HTTP 404')
    expect(r.note, '「为什么只有这几条」这句还得在').toContain('不是完整清单')
  })
})
