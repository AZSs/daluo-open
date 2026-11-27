import { describe, expect, it } from 'vitest'

import { 取桌面桥 } from '../src/desktopBridge.ts'

/**
 * 桌面桥检测（`spec/web-desktop-shell.md` AC-8）。
 *
 * 这层必须在**浏览器**里安全：没有 preload 时 `window.daluoDesktop` 不存在，
 * 或者被别的脚本塞了个形状不对的对象。认错形状的症状是「点了按钮没反应」或「把垃圾路径
 * 送进 POST /workspace」，所以每种坏形状都要有阴性样本。
 */
describe('桌面桥：只在形状正确时认（浏览器里恒为 null）', () => {
  it('[AC-8] ★ 没有桥 / 坏形状一律 null；合法桥只透出非空字符串路径', async () => {
    expect(取桌面桥(undefined)).toBeNull()
    expect(取桌面桥(null)).toBeNull()
    expect(取桌面桥('window')).toBeNull()
    expect(取桌面桥({})).toBeNull()
    expect(取桌面桥({ daluoDesktop: null })).toBeNull()
    expect(取桌面桥({ daluoDesktop: {} })).toBeNull()
    expect(取桌面桥({ daluoDesktop: { pickDirectory: 'not-a-function' } })).toBeNull()

    const 桥 = 取桌面桥({ daluoDesktop: { pickDirectory: async () => '/Users/me/project' } })
    expect(桥).not.toBeNull()
    expect(await 桥?.pickDirectory()).toBe('/Users/me/project')

    // 取消（null）与非法形状（数字 / 空串）都归一成 null——不把垃圾送进切根接口。
    expect(await 取桌面桥({ daluoDesktop: { pickDirectory: async () => null } })?.pickDirectory()).toBeNull()
    expect(await 取桌面桥({ daluoDesktop: { pickDirectory: async () => 42 } })?.pickDirectory()).toBeNull()
    expect(await 取桌面桥({ daluoDesktop: { pickDirectory: async () => '' } })?.pickDirectory()).toBeNull()
  })
})
