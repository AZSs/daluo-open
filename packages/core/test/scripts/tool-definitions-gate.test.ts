import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  MIN_描述节点,
  查环境量,
  数描述,
  扫目录,
  扫描目录,
  禁用名,
} from '../../../../scripts/check-tool-definitions.ts'

/**
 * **工具定义静态闸**（`P1-36`）：工具定义（`description`）是每一次请求的**最前缀**，
 * 掺进一个随环境变化的量（`process.cwd()` / `Date.now()` / `os.homedir()`）就意味着
 * **每个新会话的第一次请求**前缀都不同 ⇒ 前缀缓存从第一个 token 起就废。
 *
 * **为什么不判「装配两次比定义」**：`daluoTools` 是模块级单例，两次装配拿到同一批对象，
 * 那种判据**结构上永远绿**（实测：把 `read_file` 描述改成 `process.cwd() + …` 照样通过）。
 * 动态量只可能来自**加载期读环境**，所以只能静态看源码。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')

const 包一层 = (描述表达式: string, 位置: '工具' | '参数' = '工具'): string =>
  位置 === '工具'
    ? `const t = { name: 'x', description: ${描述表达式}, parameters: { type: 'object' } }\n`
    : `const t = { name: 'x', description: 'x', parameters: { type: 'object', properties: { p: { description: ${描述表达式} } } } }\n`

describe('工具定义闸（P1-36）：description 里不许掺运行环境量', () => {
  it('★ 真扫本仓：零违规，且扫描面远高于下限（下限是防「空扫永远绿」）', () => {
    const { 违规们, 描述数 } = 扫目录(仓根)
    expect(违规们.map((v) => `${v.file}:${v.line} ${v.名}`)).toEqual([])
    expect(描述数, `下游：${扫描目录} 的 description 节点应远多于下限 ${MIN_描述节点}`).toBeGreaterThanOrEqual(MIN_描述节点)
  })

  it('★ `process.cwd()` 拼进描述 ⇒ 报一条，且只报一条（AST 上 `process` 与 `cwd` 是兄弟节点）', () => {
    const 违规们 = 查环境量(包一层('`当前目录 ${process.cwd()}`'), 'x.ts')
    expect(违规们).toHaveLength(1)
    expect(违规们[0]!.名, '报根因（process.cwd），不报两个碎片').toBe('process.cwd')
  })

  it('参数级的 description 一样算（模型读到的定义里它同样在最前缀）', () => {
    expect(查环境量(包一层('`${Date.now()}`', '参数'), 'x.ts').map((v) => v.名)).toEqual(['Date.now'])
  })

  it('几种典型环境量都能认出来（裸调用 / 常量 / 随机）', () => {
    const 各 = ['Date.now()', 'process.platform', '`${os.homedir()}`', '`${tmpdir()}`', '`${Math.random()}`']
    const 名s = 各.flatMap((e) => 查环境量(包一层(e), 'x.ts').map((v) => v.名))
    expect(名s).toHaveLength(各.length)
    expect(名s, '成员访问报根因').toContain('os.homedir')
    expect(名s, '裸调用也认（`import { tmpdir } from \'node:os\'` 的形态）').toContain('tmpdir')
    expect(名s).toContain('Math.random')
  })

  it('★ 只在**字符串与注释**里提到环境量 ⇒ 不算（描述里写「用 process.cwd() 判」是讲知识，不是掺量）', () => {
    const 源 = "// 别把 process.cwd() 写进描述\nconst t = { description: '用 `process.cwd()` 判当前目录', parameters: {} }\n"
    expect(查环境量(源, 'x.ts')).toEqual([])
  })

  it('插模块常量是合法的（真实写法：`${BASH_DEFAULT_TIMEOUT_MS / 1000}`）—— 否则会把全部工具判红', () => {
    expect(查环境量(包一层('`超时（默认 ${BASH_DEFAULT_TIMEOUT_MS / 1000}s）`'), 'x.ts')).toEqual([])
  })

  it('目录不存在 ⇒ 描述数 0（交给下限判失效，不在这里抛）', () => {
    expect(扫目录(join(仓根, 'no-such-dir')).描述数).toBe(0)
  })

  it('`数描述` 认两种键写法（`description:` 与 `\'description\':`）', () => {
    expect(数描述("const a = { description: 'x' }\nconst b = { 'description': 'y' }\n")).toBe(2)
  })

  it('禁用表本身是「环境量」的闭集（不加宽到普通标识符——`TASK_LIST` 这类常量必须留活路）', () => {
    expect(禁用名).toContain('process')
    expect(禁用名).not.toContain('TASK_LIST')
  })
})
