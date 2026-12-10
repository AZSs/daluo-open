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

  it('★ #125 窗口构造抛错 ⇒ 注销协议、释放 host，并原样抛出装配错误', async () => {
    let disposed = 0
    let unhandled = 0
    const 原始 = new Error('window construction failed')
    vi.resetModules()
    vi.doMock('electron', () => ({
      session: {
        fromPartition: () => ({
          protocol: {
            handle: () => undefined,
            unhandle: () => { unhandled += 1 },
          },
        }),
      },
      BrowserWindow: class {},
    }))
    const { 造窗口槽 } = await import('../src/window-slot.ts')
    await expect(
      造窗口槽({
        序号: 77,
        webDir: '/tmp/ui',
        资源: { 图标Icns: '', 图标Png: '', preload: '/tmp/preload.cjs' },
        造host: async () => ({ fetch: async () => new Response('ok'), dispose: async () => { disposed += 1 } }),
        造窗: () => { throw 原始 },
      }),
    ).rejects.toBe(原始)
    expect(disposed, '装配失败必须回收已创建 host').toBe(1)
    expect(unhandled, '装配失败必须注销 app:// handler').toBe(1)
    vi.doUnmock('electron')
    vi.resetModules()
  })

  it('★ #125 协议注册抛错 ⇒ 释放 host，不残留半装配资源', async () => {
    let disposed = 0
    const 原始 = new Error('protocol handle failed')
    vi.resetModules()
    vi.doMock('electron', () => ({
      session: {
        fromPartition: () => ({
          protocol: {
            handle: () => { throw 原始 },
            unhandle: () => undefined,
          },
        }),
      },
      BrowserWindow: class {},
    }))
    const { 造窗口槽 } = await import('../src/window-slot.ts')
    await expect(
      造窗口槽({
        序号: 78,
        webDir: '/tmp/ui',
        资源: { 图标Icns: '', 图标Png: '', preload: '/tmp/preload.cjs' },
        造host: async () => ({ fetch: async () => new Response('ok'), dispose: async () => { disposed += 1 } }),
        造窗: () => ({} as never),
      }),
    ).rejects.toBe(原始)
    expect(disposed, 'handle 抛错也要回收 host').toBe(1)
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

/**
 * `V-09` AC-3：**远端窗口不能用本机 Finder 揭示项目**。
 *
 * 判定是纯函数 `可揭示本机项目`（策略不写在 main.ts 的 Electron 分支里）：
 * 远端槽 ⇒ 拒绝并给出用户可读说明；本地/未知槽 ⇒ 放行。
 */
describe('[AC-3] 远端窗口的 Finder 揭示策略', () => {
  it('★ 远端槽 ⇒ 拒绝并说明；本地/无槽 ⇒ 允许', async () => {
    const { 可揭示本机项目, 远端Finder提示, 未知窗口提示 } = await import('../src/window-slot.ts')
    expect(可揭示本机项目({ 远程: true })).toEqual({ ok: false, message: 远端Finder提示 })
    expect(可揭示本机项目({ 远程: false })).toEqual({ ok: true })
    expect(可揭示本机项目({})).toEqual({ ok: true })
    // fail-closed：找不到槽（启动窗/未知窗口）就不揭示——不确定是否远端时按远端口径拒绝
    expect(可揭示本机项目(undefined)).toEqual({ ok: false, message: 未知窗口提示 })
  })

  it('★ 远端槽把 --daluo-remote 传给 preload（additionalArguments）；本地不带', async () => {
    vi.resetModules()
    vi.doMock('electron', () => ({
      session: { fromPartition: () => ({ protocol: { handle: () => undefined, unhandle: () => undefined } }) },
      BrowserWindow: class {},
    }))
    const { 造窗口槽 } = await import('../src/window-slot.ts')
    const 造host = async (): Promise<{ fetch(request: Request): Promise<Response>; dispose(): Promise<void> }> => ({
      fetch: async () => new Response('ok'),
      dispose: async () => undefined,
    })
    let 远端参数: readonly string[] | undefined
    const 远端 = await 造窗口槽({
      序号: 5,
      webDir: '/tmp/ui',
      资源: { 图标Icns: '', 图标Png: '', preload: '/tmp/preload.cjs' },
      远程: true,
      造host,
      造窗: (opts) => {
        远端参数 = opts.webPreferences?.additionalArguments
        return {} as never
      },
    })
    expect(远端参数, '远端窗口必须带标记参数').toEqual(['--daluo-remote'])
    await 远端.dispose()

    let 本地参数: readonly string[] | undefined
    const 本地 = await 造窗口槽({
      序号: 6,
      webDir: '/tmp/ui',
      资源: { 图标Icns: '', 图标Png: '', preload: '/tmp/preload.cjs' },
      造host,
      造窗: (opts) => {
        本地参数 = opts.webPreferences?.additionalArguments
        return {} as never
      },
    })
    expect(本地参数, '本地窗口保持与改动前逐字相同（不带该参数）').toBeUndefined()
    await 本地.dispose()
    vi.doUnmock('electron')
    vi.resetModules()
  })
})
