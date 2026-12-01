import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createModManager } from '../src/mods/manager.ts'

/**
 * **热重载**（AC-42）：watch 插件目录 → 防抖 → **同一个 store** 上重建 manager。
 * 判据：新增/删除/改内容都生效；`.daluo-store` 的落盘不触发；关闭后停监听。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 等到(判据: () => boolean, 毫秒 = 3000): Promise<boolean> {
  const 起 = Date.now()
  while (Date.now() - 起 < 毫秒) {
    if (判据()) return true
    await new Promise((r) => setTimeout(r, 40))
  }
  return 判据()
}

async function 包(): Promise<string> {
  const 根 = await mkdtemp(join(tmpdir(), 'daluo-hot-'))
  dirs.push(根)
  await writeFile(join(根, 'plugin.json'), JSON.stringify({ name: 'hot' }), 'utf8')
  await writeFile(join(根, 'one.tsx'), 'module.exports.register = function ($) { $.ui.status("one") }\n', 'utf8')
  return 根
}

describe('热重载（AC-42）', () => {
  it('[AC-42] ★ 新增/改内容/删除都生效，且同一 store（订阅者不换对象）', async () => {
    const 根 = await 包()
    const 日志: string[] = []
    const m = createModManager({ dir: 根, watch: true, 日志: (_l, t) => { 日志.push(t) } })
    const 快照引用 = m.快照
    expect(m.装上).toEqual(['one.tsx'])

    await writeFile(join(根, 'two.tsx'), 'module.exports.register = function ($) { $.ui.status("two") }\n', 'utf8')
    expect(await 等到(() => m.装上.includes('two.tsx')), 日志.join('\n')).toBe(true)
    expect(m.状态行s()).toEqual(['one', 'two'])

    // 改内容（同一文件）
    await writeFile(join(根, 'one.tsx'), 'module.exports.register = function ($) { $.ui.status("ONE2") }\n', 'utf8')
    expect(await 等到(() => m.状态行s().includes('ONE2'))).toBe(true)

    // 删除
    await unlink(join(根, 'two.tsx'))
    expect(await 等到(() => !m.装上.includes('two.tsx'))).toBe(true)
    expect(m.状态行s()).toEqual(['ONE2'])

    // 快照函数仍是同一个（store 复用）
    expect(m.快照).toBe(快照引用)
    m.关闭()
  })

  it('[AC-42] ★ `.daluo-store` 落盘不触发重载；关闭后停监听', async () => {
    const 根 = await 包()
    const 日志: string[] = []
    const m = createModManager({ dir: 根, watch: true, 日志: (_l, t) => { 日志.push(t) } })
    const 重载次数 = (): number => 日志.filter((t) => t.includes('mods 已重载')).length
    await writeFile(join(根, 'two.tsx'), 'module.exports.register = function ($) {}\n', 'utf8')
    expect(await 等到(() => 重载次数() >= 1)).toBe(true)
    const 基线 = 重载次数()

    await mkdir(join(根, '.daluo-store'), { recursive: true })
    await writeFile(join(根, '.daluo-store', 'x.json'), '{}', 'utf8')
    await new Promise((r) => setTimeout(r, 600))
    expect(重载次数()).toBe(基线)

    m.关闭()
    await writeFile(join(根, 'three.tsx'), 'module.exports.register = function ($) {}\n', 'utf8')
    await new Promise((r) => setTimeout(r, 600))
    expect(m.装上).not.toContain('three.tsx')
  })
})
