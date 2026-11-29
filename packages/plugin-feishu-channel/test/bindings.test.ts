import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 绑定文件名, 文件绑定存储, 读取绑定文件, 解析绑定文件, 写入绑定文件 } from '../src/bindings.ts'

/** 会话绑定是「进程外运行态」：不进事件日志、可丢弃、但必须可持久化并可读回。 */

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

describe('飞书会话绑定文件', () => {
  it('坏 JSON / 版本不符 ⇒ 回空**并给原因**（不静默当成"本来就没有"）', () => {
    expect(解析绑定文件('not-json').损坏原因).toContain('JSON')
    expect(解析绑定文件('{"version":2,"bindings":{}}').损坏原因).toContain('版本')
    expect(解析绑定文件('{"version":1,"bindings":{}}').文件).toEqual({ version: 1, bindings: {} })
  })

  it('形状不对的条目被丢弃，并报告丢了几条', () => {
    const r = 解析绑定文件(JSON.stringify({
      version: 1,
      bindings: {
        'group:oc_1': { sessionFile: 's-1.jsonl', lastUsedAt: '2026-11-29T00:00:00.000Z' },
        'group:oc_bad': { sessionFile: '' },
      },
    }))
    expect(Object.keys(r.文件.bindings)).toEqual(['group:oc_1'])
    expect(r.损坏原因).toContain('1 条')
  })

  it('写入后读回一致；换进程重开（新实例）仍读得到', async () => {
    const dir = await tempDir()
    const 存储 = await 文件绑定存储.打开(dir)
    await 存储.put('group:oc_1', { sessionFile: 's-1.jsonl', lastUsedAt: '2026-11-29T00:00:00.000Z' })
    expect(存储.get('group:oc_1')?.sessionFile).toBe('s-1.jsonl')
    expect((await 读取绑定文件(join(dir, 绑定文件名))).文件.bindings['group:oc_1']?.sessionFile).toBe('s-1.jsonl')

    const 重开 = await 文件绑定存储.打开(dir)
    expect(重开.get('group:oc_1')?.sessionFile).toBe('s-1.jsonl')
    await 重开.remove('group:oc_1')
    expect(重开.get('group:oc_1')).toBeUndefined()
    expect((await 读取绑定文件(join(dir, 绑定文件名))).文件.bindings).toEqual({})
  })

  it('并发 put 不互相覆盖（写串行）', async () => {
    const dir = await tempDir()
    const 存储 = await 文件绑定存储.打开(dir)
    await Promise.all([
      存储.put('group:a', { sessionFile: 'a.jsonl', lastUsedAt: 't' }),
      存储.put('group:b', { sessionFile: 'b.jsonl', lastUsedAt: 't' }),
      存储.put('group:c', { sessionFile: 'c.jsonl', lastUsedAt: 't' }),
    ])
    expect(Object.keys((await 读取绑定文件(join(dir, 绑定文件名))).文件.bindings).sort()).toEqual(['group:a', 'group:b', 'group:c'])
  })

  it('读不存在的文件 ⇒ 空（正常情况，不算损坏）', async () => {
    const dir = await tempDir()
    const r = await 读取绑定文件(join(dir, 绑定文件名))
    expect(r.文件).toEqual({ version: 1, bindings: {} })
    expect(r.损坏原因).toBeUndefined()
  })

  it('写入时保留对外形状（version + bindings）', async () => {
    const dir = await tempDir()
    await 写入绑定文件(join(dir, 绑定文件名), { version: 1, bindings: {} })
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(join(dir, 绑定文件名), 'utf8'))).toEqual({ version: 1, bindings: {} })
  })
})
