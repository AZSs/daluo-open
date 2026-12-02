import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createModManager } from '@daluo/core/internal'
import { createDaluoFetch, type DaluoFetchHandle } from '../src/server.ts'
import { createLazyModsService } from '../src/mods.ts'
import { createToolAssembly } from '../src/tool-assembly.ts'
import { MODS_SERVICE, type ModsService } from '@daluo/core/internal'

/**
 * **桌面端的 mods 装配**（`X-03` 演进，spec/mods.md）：桌面端跑的是 Electron 进程内的 server，
 * 它必须和 CLI 共用 core 的同一份加载器，而不是把 vm 沙箱再抄一遍。
 *
 * 判据钉三件：①`<configHome>/mods` 里的 mod 能经 `handle.mods` 看到（装上 + 状态带行）；
 * ②没有目录时是空管理器、不是错误；③坏 mod 的 `⚠` 行同样留在面上（与 TUI 同一份语义）。
 */
const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-server-mods-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function 造服务(cwd: string, configHome: string): DaluoFetchHandle {
  return createDaluoFetch({
    llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'test', model: 'test' }),
    cwd,
    configHome,
    guardian: false,
  })
}

async function 装mod(configHome: string, 文件: string, 源码: string): Promise<void> {
  await mkdir(join(configHome, 'plugins'), { recursive: true })
  await writeFile(join(configHome, 'plugins', 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
  await writeFile(join(configHome, 'plugins', 文件), 源码, 'utf8')
}

describe('桌面端 mods 装配（AC-3）', () => {
  it('[AC-5] ★ 与 CLI 共用 core 加载器：同一目录下 `handle.mods` 与 `createModManager` 逐项一致', async () => {
    const dir = await 临时目录()
    const configHome = join(dir, 'cfg')
    await 装mod(
      configHome,
      'hello.js',
      'module.exports.register = function ($) { $.ui.设状态带({type:"Text",text:"桌面你好"}) }\n',
    )
    const handle = 造服务(dir, configHome)
    try {
      expect(handle.mods.装上).toEqual(['hello.js'])
      expect(handle.mods.快照()).toEqual(['桌面你好'])
      expect(handle.mods.mods()).toEqual(['hello.js'])
      // AC-5 的「两端一致」：CLI 用的是同一个 core 入口，这里拿它和 server 的惰性 manager 逐项比
      const 直 = createModManager({ dir: join(configHome, 'plugins'), 日志: () => {} })
      expect(handle.mods.装上).toEqual(直.装上)
      expect(handle.mods.快照()).toEqual(直.快照())
    } finally {
      await handle.close()
    }
  })

  it('[AC-3] ★ 没有 mods 目录 ⇒ 空管理器，不是错误', async () => {
    const dir = await 临时目录()
    const handle = 造服务(dir, join(dir, 'cfg'))
    try {
      expect(handle.mods.装上).toEqual([])
      expect(handle.mods.快照()).toEqual([])
      expect(handle.mods.坏掉).toEqual([])
    } finally {
      await handle.close()
    }
  })

  it('[AC-20] ★ server 经 applyMods 提供 ctx.mods，不再手工 createModManager', async () => {
    const src = await readFile(new URL('../src/mods.ts', import.meta.url), 'utf8')
    expect(src).toContain('applyMods(ctx,')
    expect(src).not.toContain('createModManager(')
  })

  it('[AC-20] ★ decisionFor 的 ctx 上挂的是 service（不是裸 manager）', async () => {
    const 家 = await mkdtemp(join(tmpdir(), 'daluo-mods-decision-'))
    dirs.push(家)
    await mkdir(join(家, 'plugins'), { recursive: true })
    await writeFile(join(家, 'plugins', 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
    const bridge = createLazyModsService(() => 家, () => 家, process.env)
    const svc = bridge.get()
    const 工具 = createToolAssembly({
      opts: {} as never,
      root: () => 家,
      configDir: () => 家,
      llm: () => ({}) as never,
      profile: () => 'danger-full',
      singleActiveChannel: () => undefined,
      mods: () => svc,
    })
    const a = await 工具.decisionFor(undefined, [])
    expect(a.ctx.get(MODS_SERVICE)).toBe(svc)
    await 工具.close()
    bridge.dispose()
  })

  it('[AC-20] ★ handle.close 清掉 toast 定时器（不是只 dispose bridge）', async () => {
    const 家 = await mkdtemp(join(tmpdir(), 'daluo-mods-close-'))
    dirs.push(家)
    await mkdir(join(家, 'plugins'), { recursive: true })
    await writeFile(join(家, 'plugins', 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
    await writeFile(join(家, 'plugins', 't.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="t" label="T" onPress={function () { $.ui.toast("x", { ttlMs: 10000 }) }} /></Box>)
      }
    `, 'utf8')
    const h = createDaluoFetch({ configHome: 家, cwd: 家 } as never)
    h.mods.事件('t.tsx', 'press', 't')
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    await h.close()
    expect(clearSpy, 'handle.close 必须 dispose mods 服务').toHaveBeenCalled()
    clearSpy.mockRestore()
  })

  it('[AC-20] ★ 惰性服务 dispose 真清 toast 定时器且幂等', async () => {
    const 家 = await mkdtemp(join(tmpdir(), 'daluo-mods-lazy-'))
    dirs.push(家)
    await mkdir(join(家, 'plugins'), { recursive: true })
    await writeFile(join(家, 'plugins', 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
    await writeFile(join(家, 'plugins', 't.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="t" label="T" onPress={function () { $.ui.toast("x", { ttlMs: 10000 }) }} /></Box>)
      }
    `, 'utf8')
    const bridge = createLazyModsService(() => 家, () => 家, process.env)
    const svc = bridge.get()
    expect(bridge.get().manager).toBe(svc.manager)
    expect((await svc.manager.事件('t.tsx', 'press', 't')).错误).toBeUndefined()
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    bridge.dispose()
    expect(clearSpy, 'dispose 必须清掉 toast 定时器').toHaveBeenCalled()
    expect(() => bridge.dispose()).not.toThrow()
    clearSpy.mockRestore()
  })

  it('★ 惰性：不访问 `handle.mods` 就不读盘；访问后才出现诊断', async () => {
    const dir = await 临时目录()
    const configHome = join(dir, 'cfg')
    await mkdir(configHome, { recursive: true })
    // 把 `mods` 做成文件（不是目录）：一旦被读，loader 会说「目录读不了」——用它当读盘探针
    await writeFile(join(configHome, 'plugins'), 'not a dir', 'utf8')
    const warns: string[] = []
    const spy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warns.push(args.map((a) => String(a)).join(' '))
    })
    const handle = 造服务(dir, configHome)
    try {
      expect(warns.filter((w) => w.includes('mods')).length, '没访问就不该读盘').toBe(0)
      void handle.mods.快照()
      expect(warns.join('\n')).toContain('mods 目录读不了')
    } finally {
      spy.mockRestore()
      await handle.close()
    }
  })

  it('[AC-3] ★ 坏 mod 的 `⚠` 行同样留在面上（与 TUI 同一份语义）', async () => {
    const dir = await 临时目录()
    const configHome = join(dir, 'cfg')
    await 装mod(configHome, 'bad.js', 'throw new Error("炸了")\n')
    const handle = 造服务(dir, configHome)
    try {
      expect(handle.mods.装上).toEqual([])
      expect(handle.mods.坏掉.map((b) => b.文件)).toEqual(['bad.js'])
      expect(handle.mods.快照().join('\n')).toContain('⚠ mod bad.js 坏了：炸了')
    } finally {
      await handle.close()
    }
  })
})
