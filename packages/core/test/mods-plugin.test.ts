import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { applyMods, modsPlugin } from '../src/mods/plugin.ts'
import { MODS_SERVICE } from '../src/mods/service.ts'

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-mods-plugin-'))
  dirs.push(d)
  await writeFile(join(d, 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
  return d
}
afterEach(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))) })

describe('mods 作为 cordis 插件/服务（AC-20）', () => {
  it('[AC-41] ★ applyMods 重复调用换 fsWrite ⇒ 出声并保留第一次的装配', () => {
    const ctx = new Context()
    const 日志: string[] = []
    const a = applyMods(ctx, { dir: '', 日志: (_l, t) => { 日志.push(t) } })
    const b = applyMods(ctx, { dir: '', fsWrite: 'deny', watch: true, 日志: (_l, t) => { 日志.push(t) } })
    expect(b).toBe(a)
    expect(日志.join('\n')).toContain('fsWrite=deny')
    expect(日志.join('\n')).toContain('watch=true')
  })

  it('[AC-20] ★ applyMods 同步提供 ctx.mods；dispose 幂等', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'hello.tsx'), `
      module.exports.register = function ($) { $.ui.status("service-ok") }
    `, 'utf8')
    const ctx = new Context()
    const svc = applyMods(ctx, { dir })
    expect(ctx.get(MODS_SERVICE)).toBe(svc)
    expect(applyMods(ctx, { dir }), '重复 apply 幂等').toBe(svc)
    expect(svc.manager.状态行s()).toEqual(['service-ok'])
    expect(() => { svc.dispose(); svc.dispose() }).not.toThrow()
  })

  it('[AC-20] ★ dispose 清掉 toast 定时器', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'toast.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="t" label="T" onPress={function () { $.ui.toast("x", { ttlMs: 10000 }) }} /></Box>)
      }
    `, 'utf8')
    const ctx = new Context()
    const svc = applyMods(ctx, { dir })
    expect((await svc.manager.事件('toast.tsx', 'press', 't')).错误).toBeUndefined()
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    svc.dispose()
    expect(clearSpy).toHaveBeenCalled()
    clearSpy.mockRestore()
  })

  it('[AC-20] ★ modsPlugin 经 cordis 调度后也能拿到同一个服务形状', async () => {
    const dir = await 临时目录()
    const ctx = new Context()
    const fiber = ctx.plugin(modsPlugin({ dir })) as unknown as { await(): Promise<unknown> }
    await fiber.await()
    const svc = ctx.get(MODS_SERVICE) as { manager: { 快照(): readonly string[] }; dispose(): void }
    expect(typeof svc.manager.快照).toBe('function')
    svc.dispose()
  })
})
