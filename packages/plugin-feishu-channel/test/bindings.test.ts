import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  列全部,
  文件绑定存储,
  写一条,
  删一条,
  最多会话,
  绑定目录,
  键文件名,
  读一条,
  解析一条,
} from '../src/bindings.ts'

/** 绑定是「进程外运行态」：一键一文件，多进程各写各的，不会互相覆盖。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-feishu-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 绑定 = (file: string, ts = '2026-11-29T00:00:00.000Z') => ({ sessionFile: file, lastUsedAt: ts })

describe('飞书会话绑定（一键一文件）', () => {
  it('解析：坏 JSON / 形状不对都带原因；好行回绑定', () => {
    expect(解析一条('not-json').损坏原因).toContain('JSON')
    expect(解析一条('{"sessionFile":""}').损坏原因).toContain('形状')
    expect(解析一条(JSON.stringify(绑定('s-1.jsonl'))).绑定).toEqual(绑定('s-1.jsonl'))
  })

  it('★ 两个实例（=两个进程形状）各写不同键：两份都在，互不覆盖', async () => {
    const dir = await tempDir()
    const 甲 = 文件绑定存储.打开(dir)
    const 乙 = 文件绑定存储.打开(dir)
    await 甲.put('group:oc_a', 绑定('a.jsonl'))
    await 乙.put('group:oc_b', 绑定('b.jsonl'))
    // 关键：乙是"先打开后写"，没有缓存可回滚甲的键
    expect(await 读一条(绑定目录(dir), 'group:oc_a')).toMatchObject({ 绑定: { sessionFile: 'a.jsonl' } })
    expect(Object.keys(await 列全部(绑定目录(dir))).sort()).toEqual(['group:oc_a', 'group:oc_b'])
    expect((await 甲.get('group:oc_b'))?.sessionFile).toBe('b.jsonl')
  })

  it('同键覆盖：后写的生效；remove 只删自己那个键', async () => {
    const dir = await tempDir()
    const 存储 = 文件绑定存储.打开(dir)
    await 存储.put('group:oc_a', 绑定('a.jsonl'))
    await 存储.put('group:oc_a', 绑定('a2.jsonl', '2026-11-30T00:00:00.000Z'))
    expect((await 存储.get('group:oc_a'))?.sessionFile).toBe('a2.jsonl')
    await 存储.put('group:oc_b', 绑定('b.jsonl'))
    await 存储.remove('group:oc_a')
    expect(await 存储.get('group:oc_a')).toBeUndefined()
    expect((await 存储.get('group:oc_b'))?.sessionFile).toBe('b.jsonl')
  })

  it('★ 坏文件不被静默覆盖：先备份成 .corrupt-<ts> 再写新值', async () => {
    const dir = await tempDir()
    const 目录 = 绑定目录(dir)
    await mkdir(目录, { recursive: true })
    await writeFile(join(目录, 键文件名('group:oc_a')), '{坏掉的手改文件', 'utf8')
    await 写一条(目录, 'group:oc_a', 绑定('a.jsonl'))
    expect((await 读一条(目录, 'group:oc_a')).绑定?.sessionFile).toBe('a.jsonl')
    expect((await readdir(目录)).some((n) => n.includes('.corrupt-'))).toBe(true)
  })

  it('超过 最多会话 时按 lastUsedAt 淘汰最旧的', async () => {
    const dir = await tempDir()
    const 目录 = 绑定目录(dir)
    for (let i = 0; i < 最多会话; i++) {
      await 写一条(目录, `group:oc_${String(i)}`, 绑定(`s-${String(i)}.jsonl`, `2026-11-01T00:00:${String(i).padStart(2, '0')}.000Z`))
    }
    await 写一条(目录, 'group:oc_new', 绑定('new.jsonl', '2026-12-01T00:00:00.000Z'))
    const 全部 = await 列全部(目录)
    expect(Object.keys(全部)).toHaveLength(最多会话)
    expect(全部['group:oc_0']).toBeUndefined()
    expect(全部['group:oc_new']).toBeDefined()
  })

  it('读不存在的键 ⇒ 空（正常情况，不算损坏）', async () => {
    const dir = await tempDir()
    const r = await 读一条(绑定目录(dir), 'group:none')
    expect(r.绑定).toBeUndefined()
    expect(r.损坏原因).toBeUndefined()
  })

  it('删不存在的键不抛', async () => {
    const dir = await tempDir()
    await expect(删一条(绑定目录(dir), 'group:none')).resolves.toBeUndefined()
  })
})
