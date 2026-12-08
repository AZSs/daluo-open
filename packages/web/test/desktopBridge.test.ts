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

/**
 * **[AC-23] 桥的可选能力（`D-10`）**：老 preload 只有 `pickDirectory`，它**仍然是桥**——
 * 缺了新能力只是"这一版不支持"，不能因此把目录选择一起废掉（那会让老客户端整个退回浏览器体验）。
 */
describe('[AC-23] 可选能力：缺了不影响桥本身（D-10）', () => {
  const 基础 = { pickDirectory: async () => '/p' }

  it('★ 只有 pickDirectory 的旧桥 ⇒ 仍是桥；新能力为 undefined', () => {
    const 桥 = 取桌面桥({ daluoDesktop: 基础 })
    expect(桥).not.toBeNull()
    expect(桥?.揭示).toBeUndefined()
    expect(桥?.打开).toBeUndefined()
    expect(桥?.拖入路径).toBeUndefined()
    expect(桥?.pathForFile).toBeUndefined()
  })

  it('★ **不再提供「揭示/打开」的桥**（`D-10` 取舍）：页面侧已有 `/open-external` 通道，两条就是两个真相', () => {
    const 桥 = 取桌面桥({ daluoDesktop: { ...基础, 揭示: async () => ({ ok: true }), 打开: async () => ({ ok: true }) } })
    // 即使 preload 塞了同名函数，桥也**不映射**它们——避免与 `/open-external` 形成两条实现。
    expect((桥 as unknown as Record<string, unknown>)['揭示']).toBeUndefined()
    expect((桥 as unknown as Record<string, unknown>)['打开']).toBeUndefined()
  })

  it('★ 拖入路径只留非空字符串（坏形状全丢，不把垃圾当路径）', () => {
    const 桥 = 取桌面桥({ daluoDesktop: { ...基础, 拖入路径: () => ['/a', 3, null, '', '/b'] } })
    expect(桥?.拖入路径?.('x')).toEqual(['/a', '/b'])
    expect(取桌面桥({ daluoDesktop: { ...基础, 拖入路径: () => 'not-array' } })?.拖入路径?.('x')).toEqual([])
  })

  it('★ pathForFile 只回字符串（合成 File 在真机上会返回空串 ⇒ 页面当"拿不到"）', () => {
    const 桥 = 取桌面桥({ daluoDesktop: { ...基础, pathForFile: () => '' } })
    expect(桥?.pathForFile?.({} as File)).toBe('')
    expect(取桌面桥({ daluoDesktop: { ...基础, pathForFile: () => 42 } })?.pathForFile?.({} as File)).toBe('')
  })
})

/**
 * `V-09` AC-1：**远端标记必须在桥的字段过滤里幸存**（形状校验别把它当未知键丢掉）。
 * 只认布尔：`'true'`/`1` 这类垃圾值当没有（缺省 = 本地），避免误关本地入口。
 */
describe('[AC-1] 桌面桥保留 远程 标记', () => {
  it('★ 远程:true / false 原样保留；非布尔缺省为 undefined（本地）', () => {
    const 基础 = { pickDirectory: async () => null }
    expect(取桌面桥({ daluoDesktop: { ...基础, 远程: true } })?.远程).toBe(true)
    expect(取桌面桥({ daluoDesktop: { ...基础, 远程: false } })?.远程).toBe(false)
    expect(取桌面桥({ daluoDesktop: { ...基础, 远程: 'true' } })?.远程).toBeUndefined()
    expect(取桌面桥({ daluoDesktop: { ...基础, 远程: 1 } })?.远程).toBeUndefined()
    expect(取桌面桥({ daluoDesktop: 基础 })?.远程).toBeUndefined()
  })
})

/**
 * **模块 23 帧 11**：自绘标题栏只在 macOS 画（平台由 preload 给，页面不猜），
 * 「新窗口」是可选能力（老 preload 没有就不画入口）。
 */
describe('模块 23 帧 11：平台标记与新窗口能力', () => {
  const 基础 = { pickDirectory: async () => null }

  it('平台只认非空字符串：缺省 = undefined（保留系统标题栏），垃圾值丢弃', () => {
    expect(取桌面桥({ daluoDesktop: 基础 })?.平台).toBeUndefined()
    expect(取桌面桥({ daluoDesktop: { ...基础, 平台: 'darwin' } })?.平台).toBe('darwin')
    expect(取桌面桥({ daluoDesktop: { ...基础, 平台: 42 } })?.平台).toBeUndefined()
    expect(取桌面桥({ daluoDesktop: { ...基础, 平台: '' } })?.平台).toBeUndefined()
  })

  it('★ 新窗口：非 true 的返回值与抛错都归一成 false（按钮据此如实报「不支持」）', async () => {
    const 真 = 取桌面桥({ daluoDesktop: { ...基础, 新窗口: async () => true } })
    expect(await 真?.新窗口?.()).toBe(true)
    const 假 = 取桌面桥({ daluoDesktop: { ...基础, 新窗口: async () => 'yes' } })
    expect(await 假?.新窗口?.()).toBe(false)
    const 抛 = 取桌面桥({ daluoDesktop: { ...基础, 新窗口: async () => { throw new Error('boom') } } })
    expect(await 抛?.新窗口?.()).toBe(false)
    expect(取桌面桥({ daluoDesktop: 基础 })?.新窗口).toBeUndefined()
  })
})
