import { describe, expect, it } from 'vitest'

import { 校验引导输入 } from '../src/onboarding-input.ts'

/**
 * **[AC-2] 引导输入当场校验（`D-20`）**：真实现场是用户把 **API Key 粘进了「API 地址」那一栏**，
 * 引导照单全收并保存，直到 `daluo serve` 才炸「非法值 DALUO_LLM_BASE_URL」。
 * 报错位置错了两步：①当场就该拒；②等 serve 才炸会让人以为"配置坏了"而不是"我填错栏"。
 */
describe('[AC-2] 引导输入：粘错栏要当场说清', () => {
  it('★ 地址栏粘了 API Key ⇒ 明确指出「这看起来是 API Key，Key 填在下一行」', () => {
    const r = 校验引导输入('baseUrl', 'sk-test-00000000000000000000000000000000')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.原因).toContain('API Key')
      expect(r.原因).toContain('下一行')
    }
  })

  it('★ 合法地址放行（含 http 与 https）', () => {
    expect(校验引导输入('baseUrl', 'https://api.deepseek.com/v1').ok).toBe(true)
    expect(校验引导输入('baseUrl', 'http://127.0.0.1:11434/v1').ok).toBe(true)
  })

  it('★ 地址缺协议 / 不是 URL / 空 ⇒ 各自给可照做的话', () => {
    const 缺协议 = 校验引导输入('baseUrl', 'api.deepseek.com/v1')
    expect(缺协议.ok).toBe(false)
    if (!缺协议.ok) expect(缺协议.原因).toContain('https:// 开头')
    expect(校验引导输入('baseUrl', '   ').ok).toBe(false)
    // **有协议但没主机**：前缀检查会放行，必须靠 URL 校验兜住
    expect(校验引导输入('baseUrl', 'https://').ok, '★ `https://` 不是合法 URL').toBe(false)
    expect(校验引导输入('baseUrl', 'http://?x=1').ok).toBe(false)
  })

  it('★ Key 栏粘了地址 ⇒ 也反过来说清（不是只说"不合法"）', () => {
    const r = 校验引导输入('apiKey', 'https://api.deepseek.com/v1')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.原因).toContain('上一行')
  })

  it('★ Key 与模型名：非空即可（不替用户猜格式）', () => {
    expect(校验引导输入('apiKey', 'sk-abc').ok).toBe(true)
    expect(校验引导输入('apiKey', '  ').ok).toBe(false)
    expect(校验引导输入('model', 'deepseek-chat').ok).toBe(true)
    expect(校验引导输入('model', '').ok).toBe(false)
  })
})

/**
 * `V-03` P2：**本机 endpoint 可留空 key**，其它地址仍必填。
 * 不给上下文时保持旧行为（必填）——老调用方/判据不被放宽。
 */
describe('[P2] apiKey 可空只对本机回环端点', () => {
  it('★ loopback（localhost/127.0.0.1/[::1]）+ 空 key ⇒ 接受', () => {
    expect(校验引导输入('apiKey', '', { baseUrl: 'http://127.0.0.1:11434/v1' }).ok).toBe(true)
    expect(校验引导输入('apiKey', '', { baseUrl: 'http://localhost:11434/v1' }).ok).toBe(true)
    expect(校验引导输入('apiKey', '', { baseUrl: 'http://[::1]:11434/v1' }).ok).toBe(true)
  })

  it('★ 非 loopback / 无上下文 / 0.0.0.0 + 空 key ⇒ 拒', () => {
    expect(校验引导输入('apiKey', '', { baseUrl: 'https://api.example.com/v1' }).ok).toBe(false)
    expect(校验引导输入('apiKey', '', { baseUrl: 'http://0.0.0.0:11434/v1' }).ok).toBe(false)
    expect(校验引导输入('apiKey', '').ok).toBe(false)
  })
})
