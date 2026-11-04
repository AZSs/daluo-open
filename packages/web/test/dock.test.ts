import { describe, expect, it } from 'vitest'

import {
  夹取宽,
  读取面板宽,
  保存面板宽,
  读取面板tab,
  保存面板tab,
  面板宽键,
  面板tab键,
  面板最大宽,
  面板最小宽,
  面板默认宽,
  文件类型,
  可否文本预览,
  拆分路径,
  格式化字节,
  解析补丁,
  语法着色行,
  终端状态文本,
  改动字母,
  绝对路径,
  文件菜单项,
  type 着色段,
} from '../src/dock.ts'
import type { TerminalStatus } from '../src/api.ts'

describe('dock：面板宽度（拖拽/记忆，测不到就给缺省值）', () => {
  it('★ 记忆：读坏值回落缺省、写时夹取；storage 不可用不抛（隐私模式/配额满）', () => {
    const map = new Map<string, string>()
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
      removeItem: (key: string) => { map.delete(key) },
    }
    expect(读取面板宽(storage)).toBe(面板默认宽)
    保存面板宽(storage, 9999)
    expect(map.get(面板宽键)).toBe(String(面板最大宽))
    expect(读取面板宽(storage)).toBe(面板最大宽)
    map.set(面板宽键, '坏值')
    expect(读取面板宽(storage)).toBe(面板默认宽)
    const broken = {
      getItem: () => { throw new Error('nope') },
      setItem: () => { throw new Error('nope') },
      removeItem: () => { throw new Error('nope') },
    }
    expect(读取面板宽(broken)).toBe(面板默认宽)
    expect(保存面板宽(broken, 500)).toBe(500)
    // tab：认得的才记，认不得回文件
    expect(读取面板tab(storage)).toBe('files')
    保存面板tab(storage, 'term')
    expect(读取面板tab(storage)).toBe('term')
    map.set(面板tab键, 'bogus')
    expect(读取面板tab(storage)).toBe('files')
  })

  it('★ 夹取到 280–640；越界/非数/空走缺省 420', () => {
    expect(夹取宽(420)).toBe(420)
    expect(夹取宽(100)).toBe(面板最小宽)
    expect(夹取宽(9999)).toBe(面板最大宽)
    expect(夹取宽(Number.NaN)).toBe(面板默认宽)
    expect(夹取宽(null)).toBe(面板默认宽)
    expect(夹取宽('520')).toBe(520)
    expect(夹取宽('不是数')).toBe(面板默认宽)
  })
})

describe('dock：文件类型与路径', () => {
  it('★ 按扩展名分类（图片/ Markdown / 代码 / 纯文本 / 其它二进制）', () => {
    expect(文件类型('a/b/logo.PNG')).toBe('image')
    expect(文件类型('README.md')).toBe('markdown')
    expect(文件类型('x.tsx')).toBe('code')
    expect(文件类型('main.py')).toBe('code')
    expect(文件类型('package.json')).toBe('code')
    expect(文件类型('notes.txt')).toBe('text')
    expect(文件类型('LICENSE')).toBe('text')
    expect(文件类型('a.wasm')).toBe('binary')
    expect(文件类型('a.pdf')).toBe('binary')
  })

  it('★ 只有能按文本读的类型才走文本预览（图片走字节、二进制说不支持）', () => {
    expect(可否文本预览('code')).toBe(true)
    expect(可否文本预览('markdown')).toBe(true)
    expect(可否文本预览('text')).toBe(true)
    expect(可否文本预览('image')).toBe(false)
    expect(可否文本预览('binary')).toBe(false)
  })

  it('★ 绝对路径：根尾斜杠不产生 //、root 空就原样回；右键菜单三项且 hint 是真路径', () => {
    expect(绝对路径('/w/daluo', 'packages/web/src/Dock.tsx')).toBe('/w/daluo/packages/web/src/Dock.tsx')
    expect(绝对路径('/w/daluo/', 'a.ts')).toBe('/w/daluo/a.ts')
    expect(绝对路径('', 'a.ts')).toBe('a.ts')
    expect(文件菜单项('/w/daluo/', 'docs/README.md').map((item) => item.id)).toEqual(['copy-rel', 'copy-abs', 'reveal'])
    expect(文件菜单项('/w/daluo', 'docs/README.md')[1]?.hint).toBe('/w/daluo/docs/README.md')
    expect(文件菜单项('', 'docs/README.md').map((item) => item.id)).toEqual(['copy-rel', 'copy-abs'])
  })

  it('★ 改动字母：worktree 优先、未跟踪 ?、重命名归 R、纯 index 变化算 M', () => {
    expect(改动字母({ index: ' ', worktree: 'M' })).toBe('M')
    expect(改动字母({ index: 'M', worktree: ' ' })).toBe('M')
    expect(改动字母({ index: '?', worktree: '?' })).toBe('?')
    expect(改动字母({ index: 'A', worktree: ' ' })).toBe('A')
    expect(改动字母({ index: 'D', worktree: ' ' })).toBe('D')
    expect(改动字母({ index: 'R', worktree: ' ' })).toBe('R')
    expect(改动字母({ index: ' ', worktree: ' ' })).toBe('?')
  })

  it('拆分路径：目录 + 文件名；根上的文件目录为空', () => {
    expect(拆分路径('packages/web/src/Dock.tsx')).toEqual({ dir: 'packages/web/src', name: 'Dock.tsx' })
    expect(拆分路径('README.md')).toEqual({ dir: '', name: 'README.md' })
  })

  it('字节格式：B / KB / MB，一位小数', () => {
    expect(格式化字节(512)).toBe('512 B')
    expect(格式化字节(2048)).toBe('2.0 KB')
    expect(格式化字节(5_242_880)).toBe('5.0 MB')
  })
})

describe('dock：补丁解析（真实 unified diff 口径）', () => {
  const 真补丁 = [
    'diff --git a/a.ts b/a.ts',
    'index 111..222 100644',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -10,4 +10,5 @@ export function f() {',
    ' const a = 1',
    '-const b = 2',
    '+const b = 3',
    '+const c = 4',
    ' return a',
    '\\ No newline at end of file',
  ].join('\n')

  it('★ 行号双列：删除行只有旧号、新增行只有新号、上下文两个都有', () => {
    const { 行, 增, 删 } = 解析补丁(真补丁)
    expect(增).toBe(2)
    expect(删).toBe(1)
    const 内容 = 行.filter((row) => row.kind !== 'hunk' && row.kind !== 'meta')
    expect(内容.map((row) => [row.kind, row.oldLine, row.newLine, row.text])).toEqual([
      ['ctx', 10, 10, 'const a = 1'],
      ['del', 11, null, 'const b = 2'],
      ['add', null, 11, 'const b = 3'],
      ['add', null, 12, 'const c = 4'],
      ['ctx', 12, 13, 'return a'],
    ])
  })

  it('hunk 行的行号不进内容列（它自己带原文）', () => {
    const hunk = 解析补丁(真补丁).行.find((row) => row.kind === 'hunk')!
    expect(hunk.text).toContain('export function f()')
    expect(hunk.oldLine).toBeNull()
    expect(hunk.newLine).toBeNull()
  })

  it('空补丁 / 只有文件头的补丁：零行零增删，不炸', () => {
    expect(解析补丁('')).toEqual({ 行: [], 增: 0, 删: 0 })
    const onlyHeader = 解析补丁('diff --git a/x b/x\nindex 1..2 100644\n')
    expect(onlyHeader.增).toBe(0)
    expect(onlyHeader.删).toBe(0)
  })
})

describe('dock：代码着色（纯函数，返回段而不是 HTML）', () => {
  const 类 = (segments: readonly 着色段[]): string[] => segments.map((segment) => segment.cls)

  it('★ 关键词/字符串/注释/数字各归其类，其余是普通文本', () => {
    expect(类(语法着色行('const a = 1'))).toContain('k')
    expect(类(语法着色行('const a = 1'))).toContain('n')
    expect(语法着色行('const s = "hi"').some((segment) => segment.cls === 's' && segment.text.includes('"hi"'))).toBe(true)
    expect(语法着色行('// 注释').every((segment) => segment.cls === 'c')).toBe(true)
    // 注释里的关键词不再单独着色（整段归注释）
    expect(语法着色行('// const x')).toHaveLength(1)
  })

  it('普通行只有一段普通文本（渲染层好拼）', () => {
    const segments = 语法着色行('普通文本 hello')
    expect(segments).toHaveLength(1)
    expect(segments[0]).toEqual({ cls: '', text: '普通文本 hello' })
    expect(语法着色行('')).toEqual([{ cls: '', text: '' }])
  })

  it('字符串里的 // 不当注释（顺序敏感）', () => {
    const segments = 语法着色行('const url = "http://x" // 尾巴')
    const 字符串 = segments.filter((segment) => segment.cls === 's').map((segment) => segment.text).join('')
    expect(字符串).toContain('"http://x"')
    expect(segments[segments.length - 1]!.cls).toBe('c')
  })
})

describe('dock：终端状态文案', () => {
  const 状态 = (status: TerminalStatus): string => 终端状态文本(status)
  it('运行中 / 已退出（带码）/ 信号退出', () => {
    expect(状态({ kind: 'running' })).toBe('运行中')
    expect(状态({ kind: 'exited', exitCode: 0, signal: null })).toBe('已退出 0')
    expect(状态({ kind: 'exited', exitCode: null, signal: 'SIGTERM' })).toBe('已退出 SIGTERM')
  })
})
