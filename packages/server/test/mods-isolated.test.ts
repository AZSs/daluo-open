import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createLazyModsService } from '../src/mods.ts'

/**
 * **server 侧隔离切换**（spec/mods-isolation.md AC-7）：`DALUO_MODS_ISOLATE=1` 时
 * `createLazyModsService` 装配的是常驻子进程；命令/状态经镜像回到父进程。
 */
const 临时: string[] = []
afterEach(async () => {
  delete process.env.DALUO_MODS_ISOLATE
  await Promise.all(临时.map((d) => rm(d, { recursive: true, force: true })))
  临时.length = 0
})

async function 夹具(): Promise<string> {
  const 家 = await mkdtemp(join(tmpdir(), 'daluo-srv-iso-'))
  临时.push(家)
  const 包 = join(家, 'plugins', 'p')
  await mkdir(包, { recursive: true })
  await writeFile(join(包, 'plugin.json'), JSON.stringify({ name: 'p', mods: ['p.js'] }), 'utf8')
  await writeFile(join(包, 'p.js'), `module.exports.register = function ($, on) {
    $.ui.status("iso-srv")
    on("session.start", function () { $.ui.status("iso-hooked") })
    $.command.register("advance", { description: "推进", run: function () { $.ui.status("iso-2") } })
  }
`, 'utf8')
  return 家
}

describe('server 隔离开关（AC-7）', () => {
  it('[AC-7] ★ 开隔离 ⇒ 真子进程执行，命令/钩子镜像可见，dispose 停子进程', async () => {
    const 家 = await 夹具()
    process.env.DALUO_MODS_ISOLATE = '1'
    const bridge = createLazyModsService(() => 家, () => 家, process.env)
    const svc = bridge.get()
    try {
      await svc.manager.就绪
      const pid = (svc.manager as { pid?: number }).pid
      expect(pid, '隔离模式应有子进程 pid').toBeTypeOf('number')
      expect(svc.manager.装上).toEqual(['p.js'])
      expect(svc.manager.状态行s()).toEqual(['iso-srv'])
      expect((await svc.manager.运行命令('p.js', 'advance')).错误).toBeUndefined()
      expect(svc.manager.状态行s()).toEqual(['iso-2'])
      expect((await svc.manager.钩子('session.start', {})).some((r) => r.id === 'p.js')).toBe(true)
      expect(svc.manager.状态行s()).toEqual(['iso-hooked'])
    } finally {
      const pid = (svc.manager as { pid?: number }).pid
      bridge.dispose()
      // dispose 是同步 API；子进程退出是异步的，轮询一小会
      let 死了 = false
      for (let i = 0; i < 40 && pid !== undefined; i += 1) {
        try { process.kill(pid, 0) } catch { 死了 = true; break }
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(死了, 'dispose 后隔离子进程应退出').toBe(true)
    }
  }, 20_000)

  it('[AC-7] ★ 不设开关 ⇒ 仍是进程内 manager（无 pid、行为不变）', async () => {
    const 家 = await 夹具()
    delete process.env.DALUO_MODS_ISOLATE
    const bridge = createLazyModsService(() => 家, () => 家, process.env)
    const svc = bridge.get()
    try {
      expect((svc.manager as { pid?: number }).pid).toBeUndefined()
      expect(svc.manager.状态行s()).toEqual(['iso-srv'])
      expect((await svc.manager.运行命令('p.js', 'advance')).错误).toBeUndefined()
    } finally {
      bridge.dispose()
    }
  }, 10_000)
})
