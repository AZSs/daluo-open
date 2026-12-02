import { describe, expect, it } from 'vitest'

import { createDesktopVerifyTool, DESKTOP_VERIFY_INSTALL_HINT } from '../../src/agent/tools/desktop-verify.ts'

/**
 * `desktop_verify`（`spec/verify.md` AC-9）：Playwright `_electron` 按需加载。
 *
 * 本组只钉「缺失依赖的诚实降级」与参数校验；真启动 Electron 属冒烟（需要 electron 依赖与可启动的 app）。
 */

// 显式给「加载不到」：本机装了 Playwright 时也能钉住缺失路径
const tool = createDesktopVerifyTool({ load: async () => undefined })

describe('[AC-9] 桌面驱动参数与缺失依赖', () => {
  it('[AC-9] 缺 appPath 直接报错（不起应用）', async () => {
    const r = await tool.run({})
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('appPath')
  })

  it('[AC-9] 没装 Playwright ⇒ 安装提示（含 electron 前置说明）', async () => {
    const r = await tool.run({ appPath: 'dist/main.js' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toBe(DESKTOP_VERIFY_INSTALL_HINT)
      expect(r.message).toContain('npm i -D playwright')
      expect(r.message).toContain('electron')
    }
  })

  it('[AC-9] 动作序列校验：坏 kind 点名第几条', async () => {
    const r = await tool.run({ appPath: 'dist/main.js', actions: [{ kind: 'hover', selector: '#a' }] })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('actions[0].kind')
  })
})
