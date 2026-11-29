import { describe, expect, it } from 'vitest'

import { defaultConfigDir, 解析飞书配置 } from '../src/config.ts'

/** 飞书配置：必填 fail loud；id 口径与触发闸都有显式取值。 */

const 好 = {
  appId: 'cli_0123456789abcdef',
  appSecret: 'sec',
  allowFrom: ['ou_alice'],
}

describe('飞书配置', () => {
  it('缺 appId / appSecret / allowFrom 各自报错并点名字段', () => {
    expect((解析飞书配置({}) as { 错误: string }).错误).toContain('appId')
    expect((解析飞书配置({ appId: 好.appId }) as { 错误: string }).错误).toContain('appSecret')
    expect((解析飞书配置({ ...好, allowFrom: undefined }) as { 错误: string }).错误).toContain('allowFrom')
    expect((解析飞书配置({ ...好, allowFrom: ['  '] }) as { 错误: string }).错误).toContain('空')
  })

  it('★ appId 形态按 SDK 要求校验（形态错时 SDK 只打日志、不建连）', () => {
    const r = 解析飞书配置({ ...好, appId: 'abc' })
    expect('错误' in r).toBe(true)
    if ('错误' in r) expect(r.错误).toContain('形态')
  })

  it('★ allowFromIdType 与 id 形态必须一致（不一致会「配了却不生效」）', () => {
    const 声明错 = 解析飞书配置({ ...好, allowFromIdType: 'union_id' })
    expect('错误' in 声明错).toBe(true)
    if ('错误' in 声明错) expect(声明错.错误).toContain('union_id')
    const 好配 = 解析飞书配置({ ...好, allowFromIdType: 'user_id', allowFrom: ['u_alice'] })
    expect('配置' in 好配).toBe(true)
    // user_id 不能长得像 open_id/union_id（否则同样的「配了却不生效」）
    expect((解析飞书配置({ ...好, allowFromIdType: 'user_id', allowFrom: ['ou_alice'] }) as { 错误: string }).错误).toContain('user_id')
  })

  it('groupTrigger：缺省 prefix；mention 档缺 botOpenId 直接报错', () => {
    const 缺省 = 解析飞书配置(好)
    if ('配置' in 缺省) {
      expect(缺省.配置.groupTrigger).toBe('prefix')
      expect(缺省.配置.triggerPrefix).toBe('大罗')
      expect(缺省.配置.daluoBaseUrl).toBe('http://127.0.0.1:3000')
    }
    const mention = 解析飞书配置({ ...好, groupTrigger: 'mention' })
    expect('错误' in mention).toBe(true)
    if ('错误' in mention) expect(mention.错误).toContain('botOpenId')
  })

  it('enabled 必须是布尔：字符串 "false" 不能当成"开着"', () => {
    const r = 解析飞书配置({ ...好, enabled: 'false' })
    expect('错误' in r).toBe(true)
    if ('错误' in r) expect(r.错误).toContain('enabled')
  })

  it('enabled:false 时不校验其它字段（关掉的通道不该被缺凭证拦住启动）', () => {
    const r = 解析飞书配置({ enabled: false })
    expect('配置' in r).toBe(true)
    if ('配置' in r) expect(r.配置.enabled).toBe(false)
  })
})

describe('用户级配置目录', () => {
  it('XDG_CONFIG_HOME 优先，否则 ~/.config，都加 daluo', () => {
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '/x' }, '/h')).toBe('/x/daluo')
    expect(defaultConfigDir({}, '/h')).toBe('/h/.config/daluo')
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '  ' }, '/h')).toBe('/h/.config/daluo')
  })
})
