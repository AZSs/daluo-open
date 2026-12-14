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

/**
 * `fs.watch` 的投递延迟由内核/负载决定，不是一个可断言的常数：全量 vitest（6 worker）下实测
 * 3s 会在 40ms 轮询里耗尽，单跑同一文件却稳定 <1s。判据仍是「最终生效」，只把上限放宽到 8s ——
 * 真的没触发时照样失败，只是不再把「机器忙」误判成「热重载坏了」。
 */
async function 等到(判据: () => boolean, 毫秒 = 8000): Promise<boolean> {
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
  await writeFile(join(根, 'one.tsx'), 'module.exports.register = function ($) { $.ui.status("one"); $.store.set("k", 1) }\n', 'utf8')
  return 根
}

describe('热重载（AC-42）', () => {
  it('[AC-42] ★ 新增/改内容/删除都生效，且同一 store（订阅者不换对象）', async () => {
    const 根 = await 包()
    const 日志: string[] = []
    const m = createModManager({ dir: 根, watch: true, 日志: (_l, t) => { 日志.push(t) } })
    let 通知 = 0
    m.订阅(() => { 通知 += 1 })
    const 版本0 = m.版本()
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

    // store 复用：订阅者跨重载仍收到通知，版本单调
    expect(通知).toBeGreaterThan(0)
    expect(m.版本()).toBeGreaterThan(版本0)
    m.关闭()
  })

  it('[AC-42] ★ 删除带命令的 mod / 改小不再报树 / 编译失败：旧面都清掉', async () => {
    const 根 = await mkdtemp(join(tmpdir(), 'daluo-hot2-'))
    dirs.push(根)
    await writeFile(join(根, 'plugin.json'), JSON.stringify({ name: 'hot' }), 'utf8')
    await writeFile(join(根, 'one.tsx'), `
      module.exports.register = function ($) {
        $.ui.设状态带(<Text>旧树</Text>)
        $.ui.status("one")
        $.command.register("onecmd", { description: "旧命令" })
      }
    `, 'utf8')
    const m = createModManager({ dir: 根, watch: true, 日志: () => {} })
    expect(m.树s().get('one.tsx')).toBeTruthy()
    expect(m.命令s()[0]?.commands.onecmd).toBeTruthy()

    // 改小：不再报树、不再注册命令
    await writeFile(join(根, 'one.tsx'), 'module.exports.register = function ($) { $.ui.status("one2") }\n', 'utf8')
    expect(await 等到(() => m.状态行s()[0] === 'one2')).toBe(true)
    expect(m.树s().get('one.tsx')).toBeUndefined()
    expect(m.命令s()).toEqual([])

    // 编译失败：坏掉可见，旧面不残留
    await writeFile(join(根, 'one.tsx'), 'export const x = ;\n', 'utf8')
    expect(await 等到(() => m.坏掉.length > 0)).toBe(true)
    expect(m.装上).toEqual([])
    expect(m.树s().get('one.tsx')).toBeUndefined()
    expect(m.命令s()).toEqual([])
    m.关闭()
  })

  it('[AC-42] ★ 关闭后手动重载不复活', async () => {
    const 根 = await 包()
    const m = createModManager({ dir: 根, watch: false, 日志: () => {} })
    m.关闭()
    const 前 = m.装上
    m.重载()
    expect(m.装上).toEqual(前)
    expect(m.状态行s()).toEqual([])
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
