import { describe, expect, it } from 'vitest'

import { 沙箱出网开 } from '../../../src/agent/tools/sandbox-network.ts'

/**
 * 沙箱出网开关（`spec/sandbox.md` 演进「默认放行，`DALUO_SANDBOX_NETWORK=0` 关闭」）。
 *
 * 2026-11-27 用户拍板翻默认值：daluo 执行命令要能联网（连 MySQL、`npm install` 等）。
 * 语义：**未设置 / `1` / `true` ⇒ 放行**；`0` / `false` / `off` ⇒ 禁网（大小写、空白宽容）。
 * 保留变量名是为了兼容已有的 `=1` 用法。
 */
describe('沙箱出网：环境变量解析', () => {
  it('★ 未设置 ⇒ 放行（默认值翻过来了）', () => {
    expect(沙箱出网开({})).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: undefined })).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: '' })).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: '   ' })).toBe(true)
  })

  it('★ `1` / `true` ⇒ 放行（兼容已有 `=1` 写法，大小写与空白宽容）', () => {
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: '1' })).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: 'true' })).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: 'TRUE' })).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: '  True  ' })).toBe(true)
  })

  it('★ `0` / `false` / `off` ⇒ 禁网（显式关闭）', () => {
    for (const 值 of ['0', 'false', 'off', 'FALSE', 'Off', '  0  ', ' off ']) {
      expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: 值 }), `值 ${JSON.stringify(值)} 应当禁网`).toBe(false)
    }
  })

  it('认不出的值按默认（放行）处理——不静默把网关掉', () => {
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: 'yes' })).toBe(true)
    expect(沙箱出网开({ DALUO_SANDBOX_NETWORK: '2' })).toBe(true)
  })
})
