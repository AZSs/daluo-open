import { describe, expect, it } from 'vitest'

import { 夹取宽, 读取面板宽, 保存面板宽, 读取面板tab, 保存面板tab, 面板宽键, 面板tab键, 面板最大宽, 面板最小宽, 面板默认宽, 文件类型, 可否文本预览, 拆分路径, 格式化字节, 解析补丁, 语法着色行, 终端状态文本, 改动字母, 绝对路径, 文件菜单项, 办公文档标签, 缺省浮出矩形, 夹取浮出矩形, 解析浮出矩形, 读取浮出矩形, 保存浮出矩形, 读取浮出, 保存浮出, 读取分栏, 保存分栏, 夹取分栏比, 读取分栏比, 保存分栏比, 附栏首选tab, 读取附栏tab, 保存附栏tab, 读取终端分屏, 保存终端分屏, 夹取分屏比, 读取分屏比, 保存分屏比, 分屏比键, 浮出矩形键, 浮出键, 分栏键, 分栏比键, 附栏tab键, 终端分屏键, 浮出最小宽, 浮出最小高, 浮出缺省宽, 浮出缺省高, 布局键, 读取布局, 保存布局, 有效布局, 夹取树宽, 读取树宽, 保存树宽, 树宽键, 树最小宽, 树最大宽, 树缺省宽, 读取浮出固定, 保存浮出固定, 浮出固定键, type 浮出矩形, type 着色段, 切片diff } from '../src/dock.ts'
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
    expect(文件类型('a.pdf')).toBe('pdf')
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

describe('dock P2：浮出面板的矩形（拖动/缩放/记忆，坏值一律回落）', () => {
  const 视口 = { width: 1440, height: 900 }
  const 内存 = (): { storage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem: (k: string) => void }; map: Map<string, string> } => {
    const map = new Map<string, string>()
    return {
      map,
      storage: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => { map.set(key, value) },
        removeItem: (key: string) => { map.delete(key) },
      },
    }
  }

  it('缺省矩形在视口内且水平居中', () => {
    const rect = 缺省浮出矩形(视口)
    expect(rect.width).toBe(浮出缺省宽) // 620（原型 01 卡）
    expect(rect.height).toBe(浮出缺省高)
    expect(rect.x * 2 + rect.width).toBe(视口.width)
    expect(rect.y).toBeGreaterThanOrEqual(0)
  })

  it('夹取：宽高不越下限/视口，x/y 不会把整块拖出屏幕', () => {
    expect(夹取浮出矩形({ width: 1, height: 1, x: -999, y: -999 }, 视口)).toEqual({
      x: 8, y: 8, width: 浮出最小宽, height: 浮出最小高,
    })
    const 超 = 夹取浮出矩形({ width: 9999, height: 9999, x: 9999, y: 9999 }, 视口)
    expect(超.width).toBe(视口.width - 16)
    expect(超.height).toBe(视口.height - 16)
    expect(超.x + 超.width).toBeLessThanOrEqual(视口.width - 8)
    expect(超.y + 超.height).toBeLessThanOrEqual(视口.height - 8)
  })

  it('坏字段（字符串/NaN/缺字段）逐字段回落，不是整块丢弃', () => {
    const rect = 夹取浮出矩形({ x: '不是数', width: '520', y: 40 }, 视口)
    expect(rect.width).toBe(520)
    expect(rect.y).toBe(40)
    expect(rect.x).toBe(缺省浮出矩形(视口).x)
  })

  it('★ 记忆：save→read 走同一夹取；坏 JSON/坏类型回落缺省；storage 不可用不抛', () => {
    const { storage, map } = 内存()
    expect(读取浮出矩形(storage, 视口)).toEqual(缺省浮出矩形(视口))
    const saved = 保存浮出矩形(storage, { x: 100, y: 80, width: 620, height: 500 }, 视口)
    expect(saved).toEqual({ x: 100, y: 80, width: 620, height: 500 })
    expect(JSON.parse(map.get(浮出矩形键) ?? '')).toEqual(saved)
    expect(读取浮出矩形(storage, 视口)).toEqual(saved)
    map.set(浮出矩形键, '不是 JSON')
    expect(读取浮出矩形(storage, 视口)).toEqual(缺省浮出矩形(视口))
    map.set(浮出矩形键, '{"width":"x"}')
    expect(读取浮出矩形(storage, 视口).width).toBe(浮出缺省宽)
    const 抛 = { getItem: () => { throw new Error('privacy') }, setItem: () => { throw new Error('privacy') }, removeItem: () => {} }
    expect(读取浮出矩形(抛, 视口)).toEqual(缺省浮出矩形(视口))
    expect(() => 保存浮出矩形(抛, { width: 500 }, 视口)).not.toThrow()
  })

  it('解析浮出矩形：空/坏串走缺省，好串照读', () => {
    expect(解析浮出矩形(null, 视口)).toEqual(缺省浮出矩形(视口))
    expect(解析浮出矩形('  ', 视口)).toEqual(缺省浮出矩形(视口))
    expect(解析浮出矩形('{"x":10,"y":20,"width":600,"height":400}', 视口)).toEqual({ x: 10, y: 20, width: 600, height: 400 })
  })

  it('浮出开关：缺省关、写完记住、坏值当关', () => {
    const { storage, map } = 内存()
    expect(读取浮出(storage)).toBe(false)
    保存浮出(storage, true)
    expect(map.get(浮出键)).toBe('1')
    expect(读取浮出(storage)).toBe(true)
    map.set(浮出键, 'yes')
    expect(读取浮出(storage)).toBe(false)
  })
})

describe('dock P2：分栏（主栏 + 附栏）与终端分屏的记忆', () => {
  const 内存 = (): { storage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem: (k: string) => void }; map: Map<string, string> } => {
    const map = new Map<string, string>()
    return {
      map,
      storage: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => { map.set(key, value) },
        removeItem: (key: string) => { map.delete(key) },
      },
    }
  }

  it('★ 分栏比夹在 25%–75%，坏值回落 50%', () => {
    expect(夹取分栏比(0.1)).toBe(0.25)
    expect(夹取分栏比(0.9)).toBe(0.75)
    expect(夹取分栏比('0.62')).toBe(0.62)
    expect(夹取分栏比('坏值')).toBe(0.5)
    expect(夹取分栏比(Number.NaN)).toBe(0.5)
  })

  it('分栏开关与比例的记忆（坏值回落）', () => {
    const { storage, map } = 内存()
    expect(读取分栏(storage)).toBe(false)
    expect(读取分栏比(storage)).toBe(0.5)
    保存分栏(storage, true)
    保存分栏比(storage, 0.66)
    expect(map.get(分栏键)).toBe('1')
    expect(读取分栏(storage)).toBe(true)
    expect(读取分栏比(storage)).toBe(0.66)
    map.set(分栏比键, '不是数')
    expect(读取分栏比(storage)).toBe(0.5)
    expect(保存分栏比(storage, 9)).toBe(0.75)
  })

  it('★ 附栏页签永远不等于主栏（存的是主栏那页 ⇒ 换首选）', () => {
    const { storage, map } = 内存()
    expect(附栏首选tab('files')).toBe('term')
    expect(附栏首选tab('term')).toBe('files')
    expect(附栏首选tab('diff')).toBe('term')
    expect(读取附栏tab(storage, 'files')).toBe('term')
    保存附栏tab(storage, 'diff')
    expect(map.get(附栏tab键)).toBe('diff')
    expect(读取附栏tab(storage, 'files')).toBe('diff')
    expect(读取附栏tab(storage, 'diff')).toBe('term')
    map.set(附栏tab键, '不存在的页签')
    expect(读取附栏tab(storage, 'term')).toBe('files')
  })

  it('终端分屏开关的记忆（坏值当关）', () => {
    const { storage, map } = 内存()
    expect(读取终端分屏(storage)).toBe(false)
    保存终端分屏(storage, true)
    expect(map.get(终端分屏键)).toBe('1')
    expect(读取终端分屏(storage)).toBe(true)
    map.set(终端分屏键, '')
    expect(读取终端分屏(storage)).toBe(false)
  })

  it('终端分屏比例：夹 25%–75%、坏值回落 50%；开关与比例各自记忆', () => {
    expect(夹取分屏比(0.1)).toBe(0.25)
    expect(夹取分屏比(0.9)).toBe(0.75)
    expect(夹取分屏比('坏值')).toBe(0.5)
    const { storage, map } = 内存()
    expect(读取分屏比(storage)).toBe(0.5)
    保存分屏比(storage, 0.4)
    expect(map.get(分屏比键)).toBe('0.4')
    expect(读取分屏比(storage)).toBe(0.4)
    map.set(分屏比键, 'x')
    expect(读取分屏比(storage)).toBe(0.5)
  })

  it('★ 布局三态：坏值回单栏；按宽度降级（三栏需主栏=文件且 ≥560，双栏 ≥460）', () => {
    const { storage, map } = 内存()
    expect(读取布局(storage)).toBe('单栏')
    保存布局(storage, '三栏')
    expect(map.get(布局键)).toBe('三栏')
    expect(读取布局(storage)).toBe('三栏')
    map.set(布局键, '九栏')
    expect(读取布局(storage)).toBe('单栏')
    expect(有效布局('三栏', 640, 'files')).toBe('三栏')
    expect(有效布局('三栏', 640, 'term')).toBe('双栏')
    expect(有效布局('三栏', 500, 'files')).toBe('双栏')
    expect(有效布局('三栏', 459, 'files')).toBe('单栏')
    expect(有效布局('双栏', 460, 'term')).toBe('双栏')
    expect(有效布局('双栏', 459, 'files')).toBe('单栏')
    expect(有效布局('单栏', 900, 'files')).toBe('单栏')
  })

  it('三栏里文件树宽度夹 140–240、缺省 176，记忆坏值回落', () => {
    expect(夹取树宽(100)).toBe(树最小宽)
    expect(夹取树宽(999)).toBe(树最大宽)
    expect(夹取树宽('不是数')).toBe(树缺省宽)
    expect(夹取树宽(null)).toBe(树缺省宽)
    const { storage, map } = 内存()
    expect(读取树宽(storage)).toBe(树缺省宽)
    保存树宽(storage, 200)
    expect(map.get(树宽键)).toBe('200')
    expect(读取树宽(storage)).toBe(200)
    map.set(树宽键, 'x')
    expect(读取树宽(storage)).toBe(树缺省宽)
  })

  it('浮层固定到右栏的开关记忆（坏值当关）', () => {
    const { storage, map } = 内存()
    expect(读取浮出固定(storage)).toBe(false)
    保存浮出固定(storage, true)
    expect(map.get(浮出固定键)).toBe('1')
    expect(读取浮出固定(storage)).toBe(true)
    map.set(浮出固定键, 'yes')
    expect(读取浮出固定(storage)).toBe(false)
  })

  it('浮出矩形/分栏的常量口径（下限小于缺省，缺省不超上限）', () => {
    const rect: 浮出矩形 = 缺省浮出矩形()
    expect(rect.width).toBeGreaterThanOrEqual(浮出最小宽)
    expect(rect.height).toBeGreaterThanOrEqual(浮出最小高)
    expect(浮出缺省宽).toBeGreaterThanOrEqual(浮出最小宽)
    expect(浮出缺省高).toBeGreaterThanOrEqual(浮出最小高)
  })
})

describe('dock P2：文件类型 —— PDF 单独一档，Office 仍是 binary（边界卡自己说清）', () => {
  it('★ .pdf 归 pdf（浏览器能内嵌），不再落 binary', () => {
    expect(文件类型('docs/验收.pdf')).toBe('pdf')
    expect(文件类型('A.PDF')).toBe('pdf')
    expect(可否文本预览('pdf' as never)).toBe(false)
  })

  it('Office 扩展名给大写标签；非办公文档回 null', () => {
    expect(办公文档标签('spec/模块10-验收.docx')).toBe('DOCX')
    expect(办公文档标签('a.XLSX')).toBe('XLSX')
    expect(办公文档标签('slides.pptx')).toBe('PPTX')
    expect(办公文档标签('legacy.doc')).toBe('DOC')
    expect(办公文档标签('notes.md')).toBe(null)
    expect(办公文档标签('LICENSE')).toBe(null)
    expect(办公文档标签('README')).toBe(null)
    expect(文件类型('a.docx')).toBe('binary')
    expect(文件类型('a.xlsx')).toBe('binary')
  })
})

/**
 * **[AC-59] diff 段的行切片（`D-24`）**：长 diff 只渲染前 N 行，剩余给「显示更多行」按钮。
 * 这是**截断**逻辑，必须能被判据钉住 —— 悄悄只显示前 200 行而不说，比不显示更糟。
 */
describe('[AC-59] 切片diff', () => {
  const 行 = Array.from({ length: 450 }, (_, i) => ({ text: `line-${String(i)}` }))

  it('★ 默认只给前 200 行，并如实报**还剩多少**', () => {
    const 片 = 切片diff(行, false)
    expect(片.显示).toHaveLength(200)
    expect(片.剩余).toBe(250)
  })

  it('★ 全部展开 ⇒ 全给、剩余 0', () => {
    const 片 = 切片diff(行, true)
    expect(片.显示).toHaveLength(450)
    expect(片.剩余).toBe(0)
  })

  it('★ 不足上限 ⇒ 不报剩余（别显示「还有 0 行」）', () => {
    expect(切片diff(行.slice(0, 3), false)).toEqual({ 显示: 行.slice(0, 3), 剩余: 0 })
  })

  it('★ 空 diff ⇒ 空、剩余 0（不是异常）', () => {
    expect(切片diff([], false)).toEqual({ 显示: [], 剩余: 0 })
  })

  it('★ 上限可注入（判据不必依赖 200 这个具体数字）', () => {
    expect(切片diff(行, false, 10).剩余).toBe(440)
  })
})
