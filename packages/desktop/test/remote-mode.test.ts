import { describe, expect, it } from 'vitest'

import {
  主窗口附加参数,
  可切换本机项目,
  可记录本机最近,
  是远端参数,
  远程模式,
  解析远程入口,
  远端参数,
  远端项目切换提示,
} from '../src/remote-mode.ts'

/**
 * `V-09` AC-4：`DALUO_REMOTE` 与 preload 标记**共用一个判定源**。
 *
 * 缺陷对象（对抗审查 P1-1）：`DALUO_REMOTE` 启动时主窗口直接 `new BrowserWindow`、不过窗口槽，
 * 也不带 `--daluo-remote` ⇒ 拖入/选目录/Finder 三处在「首个窗口直连远端」时原样存在。
 * 现在 main 主窗口与槽记录都用这里的 `远程模式`/`远端参数`。
 */
describe('[AC-4] 远端模式的单源判定', () => {
  it('★ 三段式合法 ⇒ 远端模式；空/坏格式 ⇒ 本地（不出现半态）', () => {
    expect(远程模式({ DALUO_REMOTE: 'me@box:3901:tok' })).toBe(true)
    expect(解析远程入口({ DALUO_REMOTE: 'me@box:3901:tok' })).toEqual({ 目标: 'me@box', 远端端口: 3901, 令牌: 'tok' })
    for (const 坏 of ['', 'me@box', 'me@box:0:tok', 'me@box:abc:tok', 'a:b:c:d']) {
      expect(远程模式({ DALUO_REMOTE: 坏 }), `坏值 ${JSON.stringify(坏)} 应按本地`).toBe(false)
      expect(解析远程入口({ DALUO_REMOTE: 坏 })).toBeNull()
    }
  })

  it('★ 主窗口附加参数：远端模式带标记，本地为空（不写 additionalArguments）', () => {
    expect(主窗口附加参数(true)).toEqual([远端参数])
    expect(主窗口附加参数(false)).toEqual([])
  })

  it('★ preload 只看 argv 里的唯一字面量标记', () => {
    expect(是远端参数([远端参数])).toBe(true)
    expect(是远端参数(['--other', 远端参数])).toBe(true)
    expect(是远端参数([])).toBe(false)
    expect(是远端参数(['--daluo-remote-typo'])).toBe(false)
  })
})

/**
 * `V-09` AC-5：远端模式下**本机路径不能发给远端**（菜单最近项目 / Dock 拖目录 / 切项目同一道守卫）。
 */
describe('[AC-5] 远端模式拒绝切换本机项目', () => {
  it('★ 远端 ⇒ 拒绝并说明；本地 ⇒ 允许', () => {
    expect(可切换本机项目(true)).toEqual({ ok: false, message: 远端项目切换提示 })
    expect(可切换本机项目(false)).toEqual({ ok: true })
  })

  it('★ 远端模式不写本机最近项目（存最近 的判定）', () => {
    expect(可记录本机最近(true)).toBe(false)
    expect(可记录本机最近(false)).toBe(true)
  })
})
