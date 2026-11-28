import { describe, expect, it } from 'vitest'

import { 解析远程输入, 解析远程清单, 序列化远程清单, 空远程清单 } from '../src/remotes.ts'

/**
 * **[AC-47] 远程清单与一行输入（`D-19` UI 入口）**：菜单要列出「连过的远端」，
 * 而表单/环境变量/清单三处**必须同一个格式** —— 所以解析器只有这一份。
 */
describe('[AC-47] 远程清单：坏条目要挡掉', () => {
  it('★ 合法条目留着；缺目标/缺 token/端口非法/超范围 一律丢掉', () => {
    const 清单 = 解析远程清单(JSON.stringify({
      remotes: [
        { 名称: '盒子', 目标: 'me@box', 端口: 3901, 令牌: 't' },
        { 目标: '', 端口: 3901, 令牌: 't' },
        { 目标: 'me@box', 端口: 3901 },
        { 目标: 'me@box', 端口: 0, 令牌: 't' },
        { 目标: 'me@box', 端口: 70000, 令牌: 't' },
        { 目标: 'me@box', 端口: '3901', 令牌: 't' },
      ],
    }))
    expect(清单.remotes.map((r) => r.目标)).toEqual(['me@box'])
  })

  it('★ 没写名称就用目标当名字（菜单里总得有个能点的文案）', () => {
    const 清单 = 解析远程清单(JSON.stringify({ remotes: [{ 目标: 'me@box', 端口: 3901, 令牌: 't' }] }))
    expect(清单.remotes[0]?.名称).toBe('me@box')
  })

  it('★ 坏 JSON / 不是数组 ⇒ 空清单（不许拿半个清单去画菜单）', () => {
    expect(解析远程清单('{')).toEqual(空远程清单)
    expect(解析远程清单('{"remotes":{}}')).toEqual(空远程清单)
    expect(解析远程清单(undefined)).toEqual(空远程清单)
  })

  it('★ 往返一致', () => {
    const 清单 = 解析远程清单(JSON.stringify({ remotes: [{ 名称: 'a', 目标: 'me@a', 端口: 1, 令牌: 't' }] }))
    expect(解析远程清单(序列化远程清单(清单))).toEqual(清单)
  })
})

describe('[AC-47] 一行输入：格式错误要说清缺什么', () => {
  it('★ 合法：`user@host:端口:token`', () => {
    expect(解析远程输入('me@box:3901:abc')).toEqual({ ok: true, 条目: { 名称: 'me@box', 目标: 'me@box', 端口: 3901, 令牌: 'abc' } })
  })

  it('★ 段数不对 ⇒ 说清格式；缺目标/缺 token/端口非法 各有各的话', () => {
    expect(解析远程输入('')).toMatchObject({ ok: false })
    expect(解析远程输入('me@box:3901')).toMatchObject({ ok: false, 原因: expect.stringContaining('三段') as unknown as string })
    expect(解析远程输入(':3901:t')).toMatchObject({ ok: false, 原因: expect.stringContaining('ssh 目标') as unknown as string })
    expect(解析远程输入('me@box:3901:')).toMatchObject({ ok: false, 原因: expect.stringContaining('token') as unknown as string })
    expect(解析远程输入('me@box:x:t')).toMatchObject({ ok: false, 原因: expect.stringContaining('端口') as unknown as string })
    expect(解析远程输入('me@box:70000:t')).toMatchObject({ ok: false })
  })
})
