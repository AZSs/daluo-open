import { describe, expect, it } from 'vitest'

import { visionForModel, inputTypesForModel, type ProviderEntry } from '../../src/session/user-config.ts'

/**
 * 当前模型支不支持图片输入的唯一规则（2026-11-05 用户裁定「本模型不支持图片」）：
 * **当前提供方下该模型的 `vision` > 当前提供方的 `vision` > false（fail-closed）**。
 *
 * 与 CLI 生成 `DALUO_LLM_VISION_MODELS` / `DALUO_LLM_VISION` 同源（`cli/user-config.ts`），
 * 也与「换模型 = 在同一个连接上换 model」这条实际发送语义一致：连接还是当前提供方那条。
 */
const 提供方 = (patch: Partial<ProviderEntry> = {}): ProviderEntry => ({
  id: 'pv',
  name: '测试',
  baseUrl: 'https://api.test/v1',
  ...patch,
})

describe('visionForModel：模型级 > 提供方级 > false', () => {
  it('★ 模型级 true 压过提供方级 false', () => {
    expect(visionForModel(提供方({ vision: false, models: [{ name: 'looker', vision: true }] }), 'looker')).toBe(true)
  })

  it('★ 模型级 false 压过提供方级 true（同一家可以一个能看、一个不能）', () => {
    expect(visionForModel(提供方({ vision: true, models: [{ name: 'blind', vision: false }] }), 'blind')).toBe(false)
  })

  it('模型没声明 ⇒ 随提供方级', () => {
    expect(visionForModel(提供方({ vision: true, models: [{ name: 'inherit' }] }), 'inherit')).toBe(true)
    expect(visionForModel(提供方({ models: [{ name: 'inherit' }] }), 'inherit')).toBe(false)
  })

  it('模型没出现在清单里 ⇒ 随提供方级兜底（与 CLI 的 `DALUO_LLM_VISION` 同一个口径）', () => {
    expect(visionForModel(提供方({ vision: true, models: [{ name: 'other', vision: true }] }), 'unknown')).toBe(true)
    expect(visionForModel(提供方({ vision: true, models: [{ name: 'other', vision: true }] }), undefined)).toBe(true)
    expect(visionForModel(提供方({ models: [{ name: 'other' }] }), 'unknown')).toBe(false)
  })

  it('关掉的模型条目不参与判定（关掉的不该还能凭它改结果）', () => {
    expect(visionForModel(提供方({ vision: true, models: [{ name: 'off', vision: false, enabled: false }] }), 'off')).toBe(true)
  })

  it('没有提供方 ⇒ undefined（交给运行连接自己的能力位兜底）', () => {
    expect(visionForModel(undefined, 'any')).toBeUndefined()
  })
})

/**
 * 2026-12-06（`spec/web-ui.md` 决策 92）：面板的「输入类型」两格写的是 `inputTypes`，
 * `vision` 退成**只读旧位**（手改过的老配置不该因为一次面板保存就丢掉能力位）。
 * 查找序只有一份：`inputTypes` > 旧位 `vision` > 提供方级 `vision` > false。
 */
describe('inputTypes 新位：与旧位同序、旧位照样认', () => {
  it('★ 新位含 image ⇒ 能看图', () => {
    expect(visionForModel(提供方({ models: [{ name: 'see', inputTypes: ['text', 'image'] }] }), 'see')).toBe(true)
  })

  it('★ 新位只有 text ⇒ 不能看图，**压过**提供方的 vision:true（显式选择优先）', () => {
    expect(visionForModel(提供方({ vision: true, models: [{ name: 'blind', inputTypes: ['text'] }] }), 'blind')).toBe(false)
  })

  it('★ 新旧两位都在 ⇒ 新位赢（面板保存后旧位可能还留着，别让它翻案）', () => {
    expect(visionForModel(提供方({ models: [{ name: 'm', vision: true, inputTypes: ['text'] }] }), 'm')).toBe(false)
    expect(visionForModel(提供方({ models: [{ name: 'm', vision: false, inputTypes: ['text', 'image'] }] }), 'm')).toBe(true)
  })

  it('★ 旧位仍然生效（手改过 config.json 的机器不因为升级就丢图片能力）', () => {
    expect(visionForModel(提供方({ models: [{ name: 'old', vision: true }] }), 'old')).toBe(true)
  })
})

describe('inputTypesForModel：回「声明了哪几种」（面板画两个勾用它）', () => {
  it('★ 四档查找序', () => {
    expect(inputTypesForModel(提供方({ models: [{ name: 'a', inputTypes: ['text', 'image'] }] }), 'a')).toEqual(['text', 'image'])
    expect(inputTypesForModel(提供方({ models: [{ name: 'a', vision: true }] }), 'a')).toEqual(['text', 'image'])
    expect(inputTypesForModel(提供方({ vision: true, models: [{ name: 'a' }] }), 'a')).toEqual(['text', 'image'])
    expect(inputTypesForModel(提供方({ models: [{ name: 'a' }] }), 'a'), '谁都没声明 ⇒ undefined，交给面板落「文本」').toBeUndefined()
    expect(inputTypesForModel(undefined, 'a')).toBeUndefined()
  })

  it('★ 关掉的模型条目不算数（与 visionForModel 同一条「只认启用的条目」纪律）', () => {
    expect(inputTypesForModel(提供方({ models: [{ name: 'off', inputTypes: ['image'], enabled: false }] }), 'off')).toBeUndefined()
  })
})
