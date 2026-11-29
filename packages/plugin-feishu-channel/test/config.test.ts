import { describe, expect, it } from 'vitest'

import { 解析飞书配置 } from '../src/config.ts'

/** 飞书配置：缺必填项 fail loud；allowFrom 是 L-01 首次引入的访问控制。 */
describe('飞书配置', () => {
  it('缺 appId / appSecret / allowFrom 各自报错并点名字段', () => {
    expect('错误' in 解析飞书配置({})).toBe(true)
    if ('错误' in 解析飞书配置({})) expect((解析飞书配置({}) as { 错误: string }).错误).toContain('appId')
    expect((解析飞书配置({ appId: 'a' }) as { 错误: string }).错误).toContain('appSecret')
    expect((解析飞书配置({ appId: 'a', appSecret: 's' }) as { 错误: string }).错误).toContain('allowFrom')
    expect((解析飞书配置({ appId: 'a', appSecret: 's', allowFrom: ['  '] }) as { 错误: string }).错误).toContain('空')
  })

  it('正常配置：trim + 去重 + 缺省 baseUrl', () => {
    const r = 解析飞书配置({ appId: ' app ', appSecret: ' sec ', allowFrom: [' ou_a ', 'ou_a', 'ou_b'] })
    expect('配置' in r).toBe(true)
    if ('配置' in r) {
      expect(r.配置.appId).toBe('app')
      expect(r.配置.allowFrom).toEqual(['ou_a', 'ou_b'])
      expect(r.配置.daluoBaseUrl).toBe('http://127.0.0.1:3000')
    }
  })

  it('enabled:false 时不校验其它字段（关掉的通道不该被缺凭证拦住启动）', () => {
    const r = 解析飞书配置({ enabled: false })
    expect('配置' in r).toBe(true)
    if ('配置' in r) expect(r.配置.enabled).toBe(false)
  })
})
