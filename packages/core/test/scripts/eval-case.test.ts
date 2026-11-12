/**
 * `期望注入` 的来源校验（`scripts/eval/case.ts`，`G4-56` 自审补的）。
 *
 * 这个字段是消融的**比对标尺**：只回答「开组有没有把那条记忆送进去」。它写错的后果不是
 * 「用例红」，而是**报告绿着说谎** —— schema 只挡字段名（`strictObject`），值写成
 * `release-passphrases` 照样装载，真跑时开组注入了 `release-passphrase` 而 `includes` 为假
 * ⇒ 判 `漏召回`，而 `漏召回` 按设计不进退出码 1 ⇒ 退出码 0、方向还把「有分辨力」说成
 * 「召回器选不中」。所以判据钉两件事：**装载时就红**，以及**别写死记忆文件名**。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 读用例集, 校验期望注入, 铺进去的记忆key, type 用例 } from '../../../../scripts/eval/case.ts'

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')

const dirs: string[] = []
function 临时目录(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-eval-case-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 一行记忆事件（用例里铺记忆的形态：JSONL 头 + 一条 `memory/write`）。 */
function 记忆行(key: string, 正文 = '随便什么'): string {
  return JSON.stringify({
    seq: 1, ts: '2026-01-01T00:00:00.000Z', type: 'memory/write', key,
    content: 正文, memoryType: 'project', source: 'manual', origin: { kind: 'user' },
  })
}
const 记忆文件 = (key: string): string => `{"$daluoFormat":1}\n${记忆行(key)}\n`

function 用例(over: Partial<用例> = {}): 用例 {
  return {
    name: '用例',
    工作目录文件: { '.daluo/memory.jsonl': 记忆文件('release-passphrase') },
    提示: '问点什么',
    工具: [],
    断言: { 末条文本含: ['青苔七号'] },
    期望注入: 'release-passphrase',
    ...over,
  }
}

describe('铺进去的记忆key：从用例自己铺的文件里数', () => {
  it('认 `memory/write` 的 key，并记住它在哪个文件里', () => {
    const keys = 铺进去的记忆key({ '.daluo/memory.jsonl': 记忆文件('a') })
    expect([...keys.keys()]).toEqual(['a'])
    expect(keys.get('a')).toBe('.daluo/memory.jsonl')
  })

  it('★ 不认死文件名：记忆铺在别的路径下也数得到', () => {
    // 写死 `.daluo/memory.jsonl` 的话，产品一改文件名，这条校验会**静默变空**——
    // 于是每条声明了 `期望注入` 的用例都会被判「没有来源」，或者反过来永远查不到。
    const keys = 铺进去的记忆key({ 'notes/知识库.jsonl': 记忆文件('b') })
    expect([...keys.keys()]).toEqual(['b'])
  })

  it('多个文件一起数（同一 key 记第一次出现的地方）', () => {
    const keys = 铺进去的记忆key({
      'one.jsonl': 记忆文件('a'),
      'two.jsonl': 记忆文件('b') + 记忆行('a'),
    })
    expect([...keys.keys()]).toEqual(['a', 'b'])
    expect(keys.get('a')).toBe('one.jsonl')
  })

  it('★ 非 JSONL 的内容不误报：坏行跳过，正常事件照数', () => {
    const 混合 = '# README\n{\n{不是 json}\n' + 记忆行('c') + '\n'
    expect([...铺进去的记忆key({ 'm.jsonl': 混合 }).keys()]).toEqual(['c'])
  })

  it('别的 type 不算（`memory/recall` 之类的读事件不塑造 key）', () => {
    const 行 = JSON.stringify({ type: 'memory/recall', key: 'x' })
    expect(铺进去的记忆key({ 'm.jsonl': 行 }).size).toBe(0)
  })

  it('没有工作目录文件 ⇒ 空（不是「有一个 undefined key」）', () => {
    expect(铺进去的记忆key(undefined).size).toBe(0)
  })
})

describe('校验期望注入：写错就装载时红，别等报告绿着说谎', () => {
  it('声明与铺进去的一致 ⇒ 没问题', () => {
    expect(校验期望注入(用例())).toBeUndefined()
  })

  it('★ 多一个字母 ⇒ 报错，并指出「是不是想写」哪一个', () => {
    // 这就是那条会静默变成 `漏召回` 的写法：`includes` 为假、退出码仍是 0。
    const 错 = 校验期望注入(用例({ 期望注入: 'release-passphrases' }))
    expect(错).toContain('不在它自己铺的记忆里')
    expect(错).toContain('是不是想写「release-passphrase」')
    expect(错).toContain('漏召回')
  })

  it('★ 压根没铺记忆 ⇒ 报错说的是「没有来源」，不是「key 名拼错」', () => {
    const 错 = 校验期望注入(用例({ 工作目录文件: { 'a.txt': 'AAA\n' } }))
    expect(错).toContain('没有任何 memory/write')
  })

  it('没声明 `期望注入` ⇒ 不查（普通用例不该被这条绊住）', () => {
    expect(校验期望注入(用例({ 期望注入: undefined, 工作目录文件: {} }))).toBeUndefined()
  })

  it('★ 装载时就抛，且带上用例路径（错在哪个文件一眼可见）', () => {
    const 目录 = 临时目录()
    writeFileSync(join(目录, 'x.json'), JSON.stringify(用例({ 期望注入: 'nope' })), 'utf8')
    expect(() => 读用例集(目录)).toThrow(/x\.json/)
    expect(() => 读用例集(目录)).toThrow(/期望注入「nope」/)
  })

  it('★ 真用例集全部通过校验（这条才是「以后改 key 会红」的真守卫）', () => {
    // 上面全是构造数据；这条直接读仓里的套件目录，钉住「现役用例都自洽」。
    // `memory-index` 是 2026-11-12 新加的套件（索引专用）—— 不在这条里过一遍，它就变成
    // 「写了却没人校验」的那一片（`期望注入` 写错一个字母只会在真跑时静默改判）。
    for (const 套件 of ['memory', 'memory-index']) {
      expect(() => 读用例集(join(仓根, 'eval', 'suites', 套件)), 套件).not.toThrow()
    }
  })
})
