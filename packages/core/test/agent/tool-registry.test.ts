import { describe, expect, it, vi } from 'vitest'

import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import type { Tool } from '../../src/agent/tool.ts'

/** 工具注册表（spec/tool-registry.md）：register/get/scope 链 nearest-wins/restrict/schemas 白名单投影/dispose。 */

const tool = (name: string, readOnly = true): Tool => ({
  name,
  description: `desc-${name}`,
  parameters: { type: 'object', properties: {} },
  readOnly,
  run: async () => ({ kind: 'success', output: name }),
})

describe('ToolRegistry', () => {
  it('register/get/has/list/unregister', () => {
    const reg = new ToolRegistry()
    const t = tool('a')
    const dispose = reg.register(t)
    expect(reg.has('a')).toBe(true)
    expect(reg.get('a')).toBe(t)
    expect(reg.list().map((x) => x.name)).toEqual(['a'])
    expect(reg.unregister('a')).toBe(true)
    expect(reg.has('a')).toBe(false)
    dispose() // 幂等
  })

  it('schemas() 只投影 name/description/parameters（元数据/run 不过墙）', () => {
    const reg = new ToolRegistry()
    reg.register(tool('a'))
    reg.register({ ...tool('b'), readOnly: false, pathScoped: true, fileAccess: { op: 'write' }, shell: true, capability: 'todo', maxResultSizeChars: 42 })
    const schemas = reg.schemas()
    expect(schemas).toHaveLength(2)
    for (const s of schemas) {
      const f = s.function as Record<string, unknown>
      expect(f).toHaveProperty('name')
      expect(f).toHaveProperty('description')
      expect(f).toHaveProperty('parameters')
      expect(f).not.toHaveProperty('readOnly')
      expect(f).not.toHaveProperty('pathScoped')
      expect(f).not.toHaveProperty('fileAccess')
      expect(f).not.toHaveProperty('shell')
      expect(f).not.toHaveProperty('capability')
      expect(f).not.toHaveProperty('maxResultSizeChars')
      expect(f).not.toHaveProperty('run')
    }
  })

  it('scope 链 nearest-wins：子层覆盖父层同名', () => {
    const parent = new ToolRegistry()
    const p = tool('a')
    parent.register(p)
    const child = parent.child()
    const c = tool('a')
    child.register(c)
    expect(child.get('a')).toBe(c) // 本层优先
    expect(parent.get('a')).toBe(p)
    expect(child.list().map((x) => x.name)).toEqual(['a'])
  })

  it('restrict 过滤本层可见性；父层未遮蔽工具仍可见', () => {
    const parent = new ToolRegistry()
    const sub = tool('subagent')
    const read = tool('read')
    parent.register(sub)
    parent.register(read)
    const child = parent.child()
    child.restrict((t) => t.name !== 'subagent') // 子层排除 subagent（单层防递归）
    expect(child.get('subagent')).toBeUndefined()
    expect(child.get('read')).toBe(read)
    expect(child.list().map((x) => x.name)).toEqual(['read'])
  })

  it('disposeAll 调全部 disposer；register 附带的 dispose 生效', () => {
    const reg = new ToolRegistry()
    const d1 = vi.fn()
    const d2 = vi.fn()
    reg.register(tool('a'), d1)
    reg.register(tool('b'), d2)
    reg.disposeAll()
    expect(d1).toHaveBeenCalledTimes(1)
    expect(d2).toHaveBeenCalledTimes(1)
  })
})

/**
 * `T-04`：模型写的名字 → 规范名。四层顺序：精确 → 旧名 → 跨 harness 别名 → 大小写不敏感且唯一。
 * 两条硬约束：**歧义不猜**、**restriction 不放行的名字不能借归一变得可用**。
 */
describe('resolveName', () => {
  const regWith = (...names: string[]): ToolRegistry => {
    const reg = new ToolRegistry()
    for (const n of names) reg.register(tool(n))
    return reg
  }

  it('精确名原样返回', () => {
    expect(regWith('read', 'bash').resolveName('read')).toBe('read')
  })

  it('★ 精确名优先于别名（删掉精确层会红）：同时注册 task 与 subagent ⇒ task 指 task 自身', () => {
    // 别名表里 `task`→`subagent`；没有精确层时 `task` 会被别名抢走。
    expect(regWith('task', 'subagent').resolveName('task')).toBe('task')
    // 大小写变体同样优先于别名（`Task` 在真有 `task` 时指 `task`，不是 `subagent`）。
    expect(regWith('task', 'subagent').resolveName('Task')).toBe('task')
  })

  it('大小写不敏感且唯一命中：Read→read、BASH→bash', () => {
    const reg = regWith('read', 'bash')
    expect(reg.resolveName('Read')).toBe('read')
    expect(reg.resolveName('BASH')).toBe('bash')
  })

  it('本仓旧名：read_file→read、write_file→write', () => {
    const reg = regWith('read', 'write')
    expect(reg.resolveName('read_file')).toBe('read')
    expect(reg.resolveName('write_file')).toBe('write')
  })

  it('跨 harness 别名：TodoWrite→todo_write、Task/Agent→subagent、WebFetch→web_fetch', () => {
    const reg = regWith('todo_write', 'subagent', 'web_fetch')
    expect(reg.resolveName('TodoWrite')).toBe('todo_write')
    expect(reg.resolveName('Task')).toBe('subagent')
    expect(reg.resolveName('Agent')).toBe('subagent')
    expect(reg.resolveName('WebFetch')).toBe('web_fetch')
  })

  it('歧义不猜：同层同时有 read 与 Read ⇒ 大小写不敏感那层放弃', () => {
    const reg = regWith('read', 'Read')
    expect(reg.resolveName('READ')).toBeUndefined()
  })

  it('未知名 / 空串 ⇒ undefined（不模糊匹配）', () => {
    const reg = regWith('read')
    expect(reg.resolveName('reed')).toBeUndefined()
    expect(reg.resolveName('')).toBeUndefined()
  })

  it('restriction 不放行的名字不能借归一变得可用', () => {
    const reg = regWith('subagent')
    reg.restrict((t) => t.name !== 'subagent')
    expect(reg.resolveName('Task')).toBeUndefined()
  })

  it('★ 归一口径与派发一致：子层注册、父层 restriction 挡住的工具不可归一（`list()` 会错觉可见）', () => {
    const parent = new ToolRegistry()
    const child = parent.child()
    child.register(tool('foo'))
    parent.restrict((t) => t.name !== 'foo')
    // list() 认为可见，get() 拒绝 ⇒ 归一必须跟 get()（否则「归一到 foo、dispatch 却拒绝」）
    expect(child.list().map((t) => t.name)).toEqual(['foo'])
    expect(child.get('foo')).toBeUndefined()
    expect(child.resolveName('foo')).toBeUndefined()
  })
})
