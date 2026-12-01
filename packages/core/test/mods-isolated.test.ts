import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createIsolatedModManager } from '../src/mods/isolated/client.ts'
import { createModManager } from '../src/mods/manager.ts'

/**
 * **子进程隔离（spec/mods-isolation.md 阶段 1）**：执行在子进程，父进程只镜像渲染态。
 * 判据：加载/命令/状态镜像、死循环不阻塞父进程、子进程崩溃可感知、关闭幂等。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 包(文件s: Record<string, string>): Promise<string> {
  const 根 = await mkdtemp(join(tmpdir(), 'daluo-iso-'))
  dirs.push(根)
  await writeFile(join(根, 'plugin.json'), JSON.stringify({ name: 'iso', mods: Object.keys(文件s) }), 'utf8')
  for (const [名, 内容] of Object.entries(文件s)) await writeFile(join(根, 名), 内容, 'utf8')
  return 根
}

const 管理 = (dir: string) => createIsolatedModManager({ dir })

describe('隔离子进程（AC-1..3）', () => {
  it('[AC-3] ★ 加载/命令/状态都镜像到父进程', async () => {
    const dir = await 包({
      'one.tsx': `module.exports.register = function ($) {
        $.ui.status("iso")
        $.command.register("advance", { description: "推进", run: function () {
          $.ui.status("iso-2")
          $.ui.设状态带({ type: 'Text', text: "T2" })
        } })
      }`,
    })
    const m = 管理(dir)
    try {
      await m.启动()
      expect(m.装上).toEqual(['one.tsx'])
      expect(m.状态行s()).toEqual(['iso'])
      expect(m.命令s()[0]?.commands.advance).toBeTruthy()
      const r = await m.运行命令('one.tsx', 'advance')
      expect(r.错误).toBeUndefined()
      expect(m.状态行s()).toEqual(['iso-2'])
      expect(m.树s().get('one.tsx')).toMatchObject({ type: 'Text', text: 'T2' })
    } finally {
      await m.关闭()
    }
  })

  it('[AC-1] ★ 命令死循环不阻塞父进程事件循环，5s 后按超时返回', async () => {
    const dir = await 包({
      'spin.tsx': `module.exports.register = function ($) {
        $.command.register("spin", { run: function () { while (true) {} } })
      }`,
    })
    const m = 管理(dir)
    try {
      await m.启动()
      let 跳 = 0
      const 表 = setInterval(() => { 跳 += 1 }, 50)
      const 起 = Date.now()
      const 等结果 = m.运行命令('spin.tsx', 'spin')
      await new Promise((r) => setTimeout(r, 900))
      clearInterval(表)
      expect(跳, '父进程事件循环必须还活着').toBeGreaterThanOrEqual(10)
      const r = await 等结果
      expect(await 等结果.catch(() => ({ 错误: 'rejected' }))).toBe(r) // 不抛，返回错误结果
      expect(r.错误).toBeTruthy()
      expect(Date.now() - 起).toBeLessThan(12_000)
    } finally {
      await m.关闭()
    }
  }, 20_000)

  it('[AC-2] ★ 子进程崩溃后请求被拒绝、退出原因可见', async () => {
    const dir = await 包({
      'one.tsx': 'module.exports.register = function ($) { $.ui.status("x") }',
    })
    const m = 管理(dir)
    await m.启动()
    try {
      process.kill(m.pid!, 'SIGKILL')
      // 等 exit 事件被收到
      for (let i = 0; i < 40 && m.退出原因 === undefined; i += 1) await new Promise((r) => setTimeout(r, 50))
      expect(m.退出原因).toContain('隔离宿主退出')
      await expect(m.运行命令('one.tsx', 'x')).rejects.toThrow(/隔离宿主退出/)
    } finally {
      await m.关闭()
    }
  }, 10_000)
  it('[AC-4] ★ 非隔离模式行为不变：同一份夹具用进程内 manager 仍正常', async () => {
    const dir = await 包({
      'one.tsx': `module.exports.register = function ($) {
        $.ui.status("inproc")
        $.command.register("advance", { description: "推进", run: function () { $.ui.status("inproc-2") } })
      }`,
    })
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.装上).toEqual(['one.tsx'])
    expect(m.状态行s()).toEqual(['inproc'])
    expect(m.运行命令('one.tsx', 'advance').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['inproc-2'])
    m.关闭()
  })

  it('[AC-5] ★ 子进程命令超时后不留半帧：status/树回到调用前', async () => {
    const dir = await 包({
      'half.tsx': `module.exports.register = function ($) {
        $.ui.status("before")
        $.command.register("half", { run: function () {
          $.ui.status("half")
          $.ui.设状态带({ type: 'Text', text: "HALF" })
          while (true) {}
        } })
      }`,
    })
    const m = 管理(dir)
    try {
      await m.启动()
      expect(m.状态行s()).toEqual(['before'])
      const r = await m.运行命令('half.tsx', 'half')
      expect(r.错误).toBeTruthy()
      expect(m.状态行s()).toEqual(['before'])
      expect(m.树s().get('half.tsx')).toBeUndefined()
    } finally {
      await m.关闭()
    }
  }, 20_000)
})
