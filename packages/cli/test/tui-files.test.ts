import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { applyMention, mentionAt, rankPaths } from '../src/tui/files.ts'
import { buildFileIndex, clearFileIndexCache, fileIndex, MAX_INDEX_FILES } from '../src/tui/file-index.ts'
import { editorAt, editorCursorOffset, editorFromText } from '../src/tui/editor.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-mention-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  clearFileIndexCache()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

describe('TUI `@` 提及（files，spec/tui.md 刀10）', () => {
  it('mentionAt：刚敲下 `@` ⇒ query 为空（列表该弹全量）', () => {
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionAt('看下 @', 4)).toEqual({ start: 3, query: '' })
  })

  it('mentionAt：返回 `@` 的下标与它到光标之间的内容（采纳时整段替换）', () => {
    expect(mentionAt('@src/tu', 7)).toEqual({ start: 0, query: 'src/tu' })
    expect(mentionAt('看下 @src/tu 这个', 10)).toEqual({ start: 3, query: 'src/tu' })
  })

  it('mentionAt：只在**光标之前**找——光标后面的 `@foo` 不算', () => {
    expect(mentionAt('@foo 后面', 0)).toBe(null)
    expect(mentionAt('abc', 3)).toBe(null) // 压根没有 @
  })

  it('mentionAt：撞到空白/引号/括号就断 ⇒ 那是上一句的提及，不是正在打的（不误弹）', () => {
    expect(mentionAt('@foo bar', 8)).toBe(null) // 中间有空格
    expect(mentionAt('"@foo" ', 6)).toBe(null)
    expect(mentionAt('@foo,', 5)).toBe(null)
    // 分隔符**在 `@` 之前**不算断（`(@foo` 是常见写法：括号包着提及，正在打）
    expect(mentionAt('(@foo', 5)).toEqual({ start: 1, query: 'foo' })
  })

  it('mentionAt：`a@b` 不是提及（`@` 前是拉丁词字符）——否则邮箱/装饰符会误触发', () => {
    expect(mentionAt('foo@bar', 7)).toBe(null)
    expect(mentionAt('foo @bar', 8)).toEqual({ start: 4, query: 'bar' }) // 前面有空格就正常
  })

  it('mentionAt：`@` 前是**中文** ⇒ 仍算提及（中文不打空格，`看下@a` 必须弹）', () => {
    expect(mentionAt('看下@a', 4)).toEqual({ start: 2, query: 'a' })
    expect(mentionAt('改一下文件@src/tu', 12)).toEqual({ start: 5, query: 'src/tu' })
  })

  it('mentionAt：中文标点也算收尾（`@a，` 里的逗号是终点，不是查询内容）', () => {
    expect(mentionAt('@foo，', 5)).toBe(null) // 扫到 `，` 就断：逗号在光标前，说明这段已经结束了
    expect(mentionAt('@app.ts，', 7)).toEqual({ start: 0, query: 'app.ts' }) // 光标在逗号之前 ⇒ 提及正常
  })

  it('mentionAt：第二个 `@` 起新一段（取最近的 `@`）', () => {
    expect(mentionAt('@a @b', 5)).toEqual({ start: 3, query: 'b' })
  })

  it('mentionAt：越界的光标被夹住（不抛）', () => {
    expect(mentionAt('@ab', 99)).toEqual({ start: 0, query: 'ab' })
    expect(mentionAt('@ab', -5)).toBe(null)
  })

  it('rankPaths：三档排序——文件名前缀 > 路径前缀 > 路径里含', () => {
    const paths = ['docs/util.md', 'src/util.ts', 'src/cli/util-cmd.ts', 'util/index.ts']
    // 'util' 的文件名前缀命中：util/index.ts（basename 'index.ts'? 不——basename 是 index.ts）
    const got = rankPaths(paths, 'util', 10)
    // src/util.ts 与 util-cmd.ts 的 basename 以 util 开头（tier0），docs/util.md 是路径含（tier2）
    expect(got[0]).toBe('src/util.ts') // basename 'util.ts' 前缀命中，且最短
    expect(got).toContain('util-cmd.ts'.includes('util') ? 'src/cli/util-cmd.ts' : 'src/cli/util-cmd.ts')
    expect(got.indexOf('src/util.ts')).toBeLessThan(got.indexOf('docs/util.md'))
  })

  it('rankPaths：大小写不敏感；命中不到就给空（不是「全量」）', () => {
    expect(rankPaths(['Src/A.TS'], 'src', 5)).toEqual(['Src/A.TS'])
    expect(rankPaths(['a.ts'], 'zzz', 5)).toEqual([])
  })

  it('rankPaths：空查询返回全量、**短路径优先**（刚敲 `@` 时浅层文件更可能是想要的）', () => {
    const got = rankPaths(['a/b/c/deep.ts', 'x.ts', 'ab.ts'], '', 5)
    expect(got).toEqual(['x.ts', 'ab.ts', 'a/b/c/deep.ts'])
  })

  it('rankPaths：limit 生效（列表不会被一个热门后缀灌满）', () => {
    const many = Array.from({ length: 50 }, (_, i) => `f${i}.ts`)
    expect(rankPaths(many, '', 3)).toHaveLength(3)
  })

  it('applyMention：把 `@query` 整段换成 `@path `，并给出新光标位置', () => {
    const text = '看下 @sr 这个'
    const m = mentionAt(text, 6)
    expect(m).toEqual({ start: 3, query: 'sr' })
    const r = applyMention(text, m!, 'src/tui/app.ts')
    expect(r.text).toBe('看下 @src/tui/app.ts  这个')
    expect(r.text.slice(0, r.col)).toBe('看下 @src/tui/app.ts ') // 光标正好落在替换段之后
    // 换出来的文本交回编辑器时，光标要落对（editorAt 与扁平偏移同一坐标系）
    const ed = editorAt(r.text, r.col)
    expect(editorCursorOffset(ed)).toBe(r.col)
    expect(ed.col).toBe(r.col)
  })

  it('applyMention：中途提及（后面还有字）也只换那一段', () => {
    const text = '@a 尾巴'
    const m = mentionAt(text, 2)
    expect(applyMention(text, m!, 'alpha.ts').text).toBe('@alpha.ts  尾巴')
  })
})

describe('工作区文件索引（file-index，刀10 刀10）', () => {
  it('buildFileIndex：非 git 目录回落有界遍历，且排除 node_modules/.daluo 一类', async () => {
    const d = await tempDir()
    await writeFile(join(d, 'a.ts'), 'x', 'utf8')
    await mkdir(join(d, 'src'), { recursive: true })
    await writeFile(join(d, 'src', 'b.ts'), 'x', 'utf8')
    await mkdir(join(d, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(d, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8')
    await mkdir(join(d, '.daluo', 'sessions'), { recursive: true })
    await writeFile(join(d, '.daluo', 'sessions', 's.jsonl'), 'x', 'utf8')

    // 临时目录在 /var/folders 下，**不是** git 仓库 ⇒ 走遍历档（用 buildFileIndex 直接量这一档）
    const idx = await buildFileIndex(d)
    expect(idx.source).toBe('walk')
    expect(idx.files).toContain('a.ts')
    expect(idx.files).toContain('src/b.ts')
    expect(idx.files.some((f) => f.includes('node_modules'))).toBe(false)
    expect(idx.files.some((f) => f.includes('.daluo'))).toBe(false)
    expect(idx.truncated).toBe(false)
    // 排序稳定（同一次索引两次调用一致）
    expect([...idx.files]).toEqual([...idx.files].sort())
  })

  it('buildFileIndex：**本仓库**（git 仓库）走 git 档，且 ignore 生效', async () => {
    const root = join(import.meta.dirname, '..', '..', '..')
    const idx = await buildFileIndex(root)
    expect(idx.source).toBe('git')
    expect(idx.files).toContain('packages/cli/src/tui/app.ts')
    // `node_modules` 与 `.daluo` 都被 git ignore（或本来就不在 ls-files 里）⇒ 索引里没有
    expect(idx.files.some((f) => f.startsWith('node_modules/'))).toBe(false)
    expect(idx.files.length).toBeLessThanOrEqual(MAX_INDEX_FILES)
  })

  it('fileIndex：按 cwd 缓存（同一目录只取一次；clear 后重取）', async () => {
    const d = await tempDir()
    await writeFile(join(d, 'only.ts'), 'x', 'utf8')
    const a = await fileIndex(d)
    const b = await fileIndex(d)
    expect(a).toBe(b) // 同一个 promise 对象 ⇒ 真的只取了一次
    clearFileIndexCache()
    const c = await fileIndex(d)
    expect(c).not.toBe(a)
    expect(c.files).toEqual(a.files)
  })
})
