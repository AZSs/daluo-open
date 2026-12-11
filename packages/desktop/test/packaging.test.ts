import { describe, expect, it } from 'vitest'

import { macBundleInfo, macCodeSignArgs, WINDOWS_已知差异, 能打这个目标 } from '../src/packaging.ts'

/**
 * **[AC-56] 打包目标只能在同平台打（`D-21`）**：Electron 运行时是**按平台分发**的二进制
 * （`Electron.app` / `electron.exe`），我们的手工组装是「拷一份运行时 + 塞 app 资源」。
 *
 * 第一版只有 macOS 一条路：在 Windows 上跑会得到一句说不清的「缺 Electron.app」，
 * 更糟的是**在 macOS 上误以为能出 Windows 包**。这条判据钉住「哪个组合合法」。
 */

describe('macOS 签名：稳定 designated requirement（防每次重装重问 TCC）', () => {
  it('★ 显式 identifier + 只按 bundle id 的 designated requirement，不能退回隐式 CDHash', () => {
    const args = macCodeSignArgs('/tmp/大罗.app')
    expect(args).toContain('--identifier')
    expect(args[args.indexOf('--identifier') + 1]).toBe('com.daluo.desktop')
    expect(args).toContain('--requirements')
    const req = args[args.indexOf('--requirements') + 1]
    expect(req).toContain('designated')
    expect(req).toContain('identifier "com.daluo.desktop"')
    expect(req, 'CDHash 会随每次构建变化，不能进 DR').not.toContain('cdhash')
    expect(args.at(-1)).toBe('/tmp/大罗.app')
  })
})

describe('[AC-55] 打包目标 × 平台', () => {
  it('★ 同平台才能打：mac@darwin / win@win32 合法', () => {
    expect(能打这个目标('mac', 'darwin')).toEqual({ ok: true, 产物: 'packages/desktop/release/大罗.app' })
    expect(能打这个目标('win', 'win32')).toEqual({ ok: true, 产物: 'packages/desktop/release/大罗-win32-x64' })
  })

  it('★ 跨平台必须 **fail loud**，且原因说得清「缺什么、为什么」', () => {
    const mac在Win = 能打这个目标('mac', 'win32')
    expect(mac在Win.ok).toBe(false)
    if (!mac在Win.ok) {
      expect(mac在Win.原因).toContain('只能在 macOS 上打')
      expect(mac在Win.原因).toContain('Electron.app')
    }
    const win在Mac = 能打这个目标('win', 'darwin')
    expect(win在Mac.ok).toBe(false)
    if (!win在Mac.ok) {
      expect(win在Mac.原因).toContain('electron.exe')
      expect(win在Mac.原因).toContain('交叉下载')
    }
    expect(能打这个目标('win', 'linux').ok).toBe(false)
    expect(能打这个目标('mac', 'linux').ok).toBe(false)
  })

  it('[AC-55] ★ macOS Info.plist 的产品版本来自 desktop manifest，不是 Electron 版本', () => {
    const m = Object.fromEntries(macBundleInfo('0.6.0'))
    expect(m.CFBundleDisplayName).toBe('大罗')
    expect(m.CFBundleIdentifier).toBe('com.daluo.desktop')
    expect(m.CFBundleShortVersionString).toBe('0.6.0')
    expect(m.CFBundleVersion).toBe('0.6.0')
    expect(() => macBundleInfo('45.5')).toThrow(/semver/)
  })

  it('★ Windows 的已知差异要写全（SmartScreen / 无 Dock / 菜单栏 / 沙箱 / 路径与 pty）', () => {
    const 文 = WINDOWS_已知差异.join('\n')
    for (const 关键词 of ['SmartScreen', 'Dock', '菜单栏', '沙箱', 'node-pty']) {
      expect(文, `★ 差异清单漏了「${关键词}」`).toContain(关键词)
    }
  })
})
