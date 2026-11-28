import { describe, expect, it, vi } from 'vitest'

/**
 * **[AC-45] 窗口槽（`D-18` 多窗口）**：一个窗口 = 一份分区 + 一份 host + 一个 BrowserWindow。
 *
 * 判据要点（都是**会静默坏**的地方）：
 * ① 两个窗口必须拿到**不同**分区（同一分区 ⇒ `protocol.handle` 后者覆盖前者 ⇒ 两个窗口看同一个项目）；
 * ② 协议必须在**开窗之前**注册（否则页面一开始加载就撞「没 handler」，白屏且只打在主进程日志里）；
 * ③ `dispose()` 幂等（关窗 / 退出 / 装配失败三条路都会调）。
 */
describe('[AC-45] 窗口槽：分区、顺序、幂等', () => {
  it('★ 分区名带 `persist:` 且按序号唯一（跨重启保留 cookie/缓存）', async () => {
    const { 分区名 } = await import('../src/window-slot.ts')
    expect(分区名(1)).toBe('persist:win-1')
    expect(分区名(2)).not.toBe(分区名(1))
  })

  it('★ 协议注册发生在**开窗之前**（否则首页白屏且只打在日志里）', async () => {
    const 调用序: string[] = []
    vi.resetModules()
    vi.doMock('electron', () => ({
      session: {
        fromPartition: (name: string) => ({
          protocol: {
            handle: () => { 调用序.push(`handle:${name}`) },
            unhandle: () => { 调用序.push('unhandle') },
          },
        }),
      },
      BrowserWindow: class {},
    }))
    const { 造窗口槽 } = await import('../src/window-slot.ts')
    const 槽 = await 造窗口槽({
      序号: 1,
      webDir: '/tmp/ui',
      资源: { 图标Icns: '', 图标Png: '', preload: '/tmp/preload.cjs' },
      造host: async () => ({ fetch: async () => new Response('ok'), dispose: async () => { 调用序.push('host-dispose') } }),
      造窗: () => { 调用序.push('window'); return {} as never },
    })
    expect(调用序[0], '★ handle 必须在 window 之前').toBe('handle:persist:win-1')
    expect(调用序).toContain('window')
    await 槽.dispose()
    vi.doUnmock('electron')
    vi.resetModules()
  })

  it('★ `dispose()` 幂等：连调两次，host 只收一次', async () => {
    let 收 = 0
    vi.resetModules()
    vi.doMock('electron', () => ({
      session: { fromPartition: () => ({ protocol: { handle: () => undefined, unhandle: () => undefined } }) },
      BrowserWindow: class {},
    }))
    const { 造窗口槽 } = await import('../src/window-slot.ts')
    const 槽 = await 造窗口槽({
      序号: 3,
      webDir: '/tmp/ui',
      资源: { 图标Icns: '', 图标Png: '', preload: '/tmp/preload.cjs' },
      造host: async () => ({ fetch: async () => new Response('ok'), dispose: async () => { 收 += 1 } }),
      造窗: () => ({} as never),
    })
    await 槽.dispose()
    await 槽.dispose()
    expect(收, '★ 收两次会让 SSE 断两次、子进程收两轮').toBe(1)
    vi.doUnmock('electron')
    vi.resetModules()
  })
})
