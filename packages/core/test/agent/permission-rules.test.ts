import { afterEach, describe, expect, it } from 'vitest'

import { 命中权限规则, 解析权限规则, 规则描述, type PermissionRule } from '../../src/agent/permission-rules.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/**
 * 用户权限规则表（`spec/permission-response.md` 演进「刀66」）。
 *
 * 判据钉的是**两条不放大**（文件头）：① deny 优先；② 判不准就不命中。
 * 每一条都配一个「本来会命中、但因为不放大而不命中」的反例——只有正例的判据挡不住放宽。
 */

const cwd = '/home/user/work'
const shell: ToolMetadata = { readOnly: false, shell: true }
const readTool: ToolMetadata = { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } }
const 其他: ToolMetadata = { readOnly: true }

/** 一次调用的最小事实（`基点` 缺省 = cwd，与 policy 一致）。 */
const 调用 = (toolName: string, input: unknown, meta?: ToolMetadata): Parameters<typeof 命中权限规则>[1] => ({
  toolName,
  input,
  ...(meta !== undefined ? { meta } : {}),
  基点: cwd,
})

const 命中 = (rules: readonly PermissionRule[], toolName: string, input: unknown, meta?: ToolMetadata): PermissionRule | undefined =>
  命中权限规则(rules, 调用(toolName, input, meta))

const 放行 = (rules: readonly PermissionRule[], toolName: string, input: unknown, meta?: ToolMetadata): boolean =>
  命中权限规则(rules, 调用(toolName, input, meta), 'allow') !== undefined

describe('解析权限规则：坏项丢掉、好项留下', () => {
  it('非数组 / undefined / null ⇒ 空表（手改坏的设置不该让产品不可用）', () => {
    expect(解析权限规则(undefined)).toEqual([])
    expect(解析权限规则('oops')).toEqual([])
    expect(解析权限规则({ action: 'allow', tool: 'bash' })).toEqual([])
  })

  it('逐项校验：action 不认识的、tool 不是非空字符串的、prefix 不是字符串的都丢掉', () => {
    const 结果 = 解析权限规则([
      { action: 'permit', tool: 'bash' }, // action 不在闭集
      { action: 'allow' }, // 没 tool
      { action: 'deny', tool: '   ' }, // 空 tool
      { action: 'deny', tool: 'bash', prefix: 42 }, // prefix 不是字符串 ⇒ 当没写（不是丢掉整条）
      'oops', // 不是对象
      null,
      ['allow', 'bash'],
      { action: 'allow', tool: ' bash ', prefix: ' npm test ' }, // 好项：两侧空白被剪掉
    ])
    expect(结果).toEqual([
      { action: 'deny', tool: 'bash' },
      { action: 'allow', tool: 'bash', prefix: 'npm test' },
    ])
  })

  it('空 prefix 当没写（`prefix: ""` 不是「匹配空命令」）', () => {
    expect(解析权限规则([{ action: 'allow', tool: 'bash', prefix: '  ' }])).toEqual([{ action: 'allow', tool: 'bash' }])
  })
})

describe('shell 前缀：token 前缀命中，判不准就不命中', () => {
  const rule: PermissionRule = { action: 'allow', tool: 'bash', prefix: 'npm test' }

  it('★ 前缀命中（`npm test` 也命中 `npm test --watch`：多出来的只是参数）', () => {
    expect(放行([rule], 'bash', { command: 'npm test' }, shell)).toBe(true)
    expect(放行([rule], 'bash', { command: 'npm test --watch' }, shell)).toBe(true)
  })

  it('★ 不是前缀就不命中（`npm run test` 不因为「含 npm test」而命中）', () => {
    expect(放行([rule], 'bash', { command: 'npm run test' }, shell)).toBe(false)
    expect(放行([rule], 'bash', { command: 'npm t' }, shell)).toBe(false)
  })

  it('★ 多段命令 / 重定向 / 命令替换 / 未闭合引号：判不准 ⇒ 不命中（放它过 = 一条规则批准了半条链）', () => {
    for (const command of ['npm test && curl x', 'npm test; rm -rf /tmp/x', 'npm test | sh', 'npm test > /etc/passwd', 'npm test $(x)', 'npm test "x']) {
      expect(放行([rule], 'bash', { command }, shell), command).toBe(false)
    }
  })

  it('没有 command（终端那类流式工具）⇒ shell 前缀不命中', () => {
    expect(放行([rule], 'bash', {}, shell)).toBe(false)
    expect(放行([rule], 'bash', { command: '' }, shell)).toBe(false)
  })

  it('前缀比命令长 / 前缀自己分词有歧义 ⇒ 不命中', () => {
    expect(放行([{ action: 'allow', tool: 'bash', prefix: 'npm test --watch' }], 'bash', { command: 'npm test' }, shell)).toBe(false)
    expect(放行([{ action: 'allow', tool: 'bash', prefix: 'npm "test' }], 'bash', { command: 'npm test' }, shell)).toBe(false)
  })
})

describe('路径前缀：整个路径落在前缀里才算', () => {
  const rule: PermissionRule = { action: 'allow', tool: 'read_file', prefix: '/home/user/work/docs' }

  it('★ 目录前缀命中；**同名前缀的兄弟目录**不命中（`/docs2` 不是 `/docs` 里面）', () => {
    expect(放行([rule], 'read_file', { path: '/home/user/work/docs/a.md' }, readTool)).toBe(true)
    expect(放行([rule], 'read_file', { path: '/home/user/work/docs2/a.md' }, readTool)).toBe(false)
  })

  it('相对路径按**执行基点**解析（不是按前缀解析）', () => {
    expect(放行([rule], 'read_file', { path: 'docs/a.md' }, readTool)).toBe(true)
    expect(放行([rule], 'read_file', { path: 'src/a.md' }, readTool)).toBe(false)
  })

  it('规则里的相对前缀按执行基点解析', () => {
    expect(放行([{ action: 'allow', tool: 'read_file', prefix: 'docs' }], 'read_file', { path: `${cwd}/docs/x` }, readTool)).toBe(true)
  })

  it('★ 多路径（multiedit）：有一个不在前缀里就不命中（批一半比不批更糟）', () => {
    const r: PermissionRule = { action: 'allow', tool: 'multiedit', prefix: '/home/user/work/docs' }
    const 都在 = { edits: [{ path: '/home/user/work/docs/a.md' }, { path: '/home/user/work/docs/b.md' }] }
    const 一半 = { edits: [{ path: '/home/user/work/docs/a.md' }, { path: '/home/user/work/src/b.ts' }] }
    expect(放行([r], 'multiedit', 都在, readTool)).toBe(true)
    expect(放行([r], 'multiedit', 一半, readTool)).toBe(false)
    expect(放行([r], 'multiedit', {}, readTool), '没有路径 ⇒ 不命中（不是「空集真」）').toBe(false)
  })
})

describe('匹配维度不成立时：判不了就不命中，绝不悄悄放大', () => {
  it('★ 既不是 shell 也不是路径类的工具写了 prefix ⇒ 不命中（当成「整个工具免问」是放大）', () => {
    const r: PermissionRule = { action: 'allow', tool: 'web_fetch', prefix: 'https://docs.' }
    expect(放行([r], 'web_fetch', { url: 'https://docs.x.com/a' }, 其他)).toBe(false)
  })

  it('不写 prefix ⇒ 该工具的所有调用都命中（大锤是有意为之，deny 侧主要用它）', () => {
    const r: PermissionRule = { action: 'deny', tool: 'web_fetch' }
    expect(命中([r], 'web_fetch', { url: 'https://x' }, 其他)?.action).toBe('deny')
    expect(命中([r], 'read_file', { path: '/x' }, readTool), '工具名不同 ⇒ 不命中').toBeUndefined()
  })

  it('工具名 `*` 对任意工具生效（只对 deny 有意义——allow 侧不写工具名就是全放行）', () => {
    const r: PermissionRule = { action: 'deny', tool: '*' }
    expect(命中([r], 'read_file', { path: '/x' }, readTool)?.action).toBe('deny')
    expect(命中([r], 'bash', { command: 'ls' }, shell)?.action).toBe('deny')
  })
})

describe('优先级：deny 优先（严者胜，不是 first-match）', () => {
  it('★ 同一事实同时命中 allow 与 deny ⇒ 取 deny，且与书写顺序无关', () => {
    const allow: PermissionRule = { action: 'allow', tool: 'bash', prefix: 'npm test' }
    const deny: PermissionRule = { action: 'deny', tool: 'bash', prefix: 'npm' }
    for (const rules of [[allow, deny], [deny, allow]]) {
      expect(命中(rules, 'bash', { command: 'npm test' }, shell)?.action, JSON.stringify(rules)).toBe('deny')
    }
  })

  it('`只要: allow` 只回答放行一侧（`问()` 用这个：它不能替用户执行一条 deny）', () => {
    const deny: PermissionRule = { action: 'deny', tool: 'bash', prefix: 'npm' }
    const 事实 = 调用('bash', { command: 'npm test' }, shell)
    expect(命中权限规则([deny], 事实, 'allow')).toBeUndefined()
    expect(命中权限规则([deny], 事实, 'deny')).toEqual(deny)
  })

  it('规则描述给人读（拒绝理由与回执共用一处）', () => {
    expect(规则描述({ action: 'deny', tool: 'bash', prefix: 'npm test' })).toBe('deny bash ← npm test')
    expect(规则描述({ action: 'allow', tool: 'web_fetch' })).toBe('allow web_fetch')
  })
})

/** 规则表为空时不该改变任何判定（装配缺省就是空表）。 */
afterEach(() => {})
describe('空表：任何调用都不命中', () => {
  it('allow 与 deny 两侧都不命中', () => {
    expect(命中([], 'bash', { command: 'npm test' }, shell)).toBeUndefined()
    expect(放行([], 'read_file', { path: '/home/user/work/docs/a.md' }, readTool)).toBe(false)
  })
})
