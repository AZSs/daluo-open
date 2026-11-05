import { describe, expect, it } from 'vitest'

import { visionForModel, type ProviderEntry } from '../../src/session/user-config.ts'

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
