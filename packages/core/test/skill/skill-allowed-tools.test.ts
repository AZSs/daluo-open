import { describe, expect, it } from 'vitest'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { 命中权限规则 } from '../../src/agent/permission-rules.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { createSkillTool } from '../../src/agent/tools/skill.ts'
import { BundledSkillProvider } from '../../src/skill/bundled-provider.ts'
import { SkillGrants, 会话技能授权, 解析允许工具 } from '../../src/skill/grant.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'

/**
 * `allowed-tools` 的运行时授权（`spec/builtin-skills.md` AC-4 / AC-5）。
 *
 * 两条判据的实质：
 * - **它是追加授权**：声明 `bash(git diff*)` 只让 `git diff` 免问，不会让 `rm -rf` 也过；
 * - **它有生命周期**：run 结束就该失效——「技能加载过一次，以后这条命令就一直免问」是权限泄漏。
 */

import type { ToolMetadata } from '../../src/agent/tool.ts'

/** 规则事实：shell 工具要靠 `meta.shell` 才会走命令前缀匹配（见 `permission-rules.ts` 的 `单条命中`）。 */
const 事实 = (toolName: string, input: unknown, meta?: ToolMetadata) => ({
  toolName,
  input,
  基点: '/tmp/ws',
  ...(meta === undefined ? {} : { meta }),
})
const 是shell = { shell: true } as ToolMetadata
const 是路径 = { pathScoped: true } as ToolMetadata

describe('解析允许工具（AC-4）', () => {
  it('[AC-4] 声明 bash(git diff*) 只放行 git diff 前缀，rm 不被这条放行', () => {
    const 规则 = 解析允许工具(['bash(git diff*)', 'read'])
    const grants = new SkillGrants()
    grants.declare('code-review', ['bash(git diff*)', 'read'])

    // 命中的那条在，且是 allow
    expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff --stat' }, 是shell), 'allow')).toBeDefined()
    expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff --stat' }, 是shell), 'deny')).toBeUndefined()
    // 没声明的命令不受影响
    expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'rm -rf /tmp/x' }, 是shell), 'allow')).toBeUndefined()
    // 非 shell 工具按名命中
    expect(命中权限规则(grants.snapshot(), 事实('read', { path: '/tmp/ws/a.ts' }, 是路径), 'allow')).toBeDefined()
    // 末尾的 `*` 被剥掉（否则前缀永远命中不了）
    expect(规则.every((r) => (r.prefix ?? '').endsWith('*') === false)).toBe(true)
  })

  it('坏声明逐项丢掉，不丢整张表', () => {
    const 规则 = 解析允许工具(['bash(git diff*)', 'bad name with space', '', 'Read(*)'])
    expect(规则).toHaveLength(2)
    expect(规则.map((r) => r.tool)).toEqual(['bash', 'Read'])
  })
})

describe('生命周期（AC-5）', () => {
  it('[AC-5] run 结束清空后，同名命令不再命中 allow', () => {
    const grants = new SkillGrants()
    grants.declare('code-review', ['bash(git diff*)'])
    expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff' }, 是shell), 'allow')).toBeDefined()

    grants.clear() // run 结束
    expect(grants.snapshot()).toEqual([])
    expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff' }, 是shell), 'allow')).toBeUndefined()
  })

  it('按技能释放只撤那一个技能，别的技能仍在生效', () => {
    const grants = new SkillGrants()
    grants.declare('a', ['bash(git diff*)'])
    grants.declare('b', ['read'])
    grants.release('a')
    expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff' }, 是shell), 'allow')).toBeUndefined()
    expect(命中权限规则(grants.snapshot(), 事实('read', { path: '/tmp/ws/b.ts' }, 是路径), 'allow')).toBeDefined()
  })
})

describe('加载时落地（AC-4 端到端）', () => {
  it('[AC-4] 技能被加载后，声明里的规则才生效（加载前不生效）', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-grant-'))
    try {
      const registry = new SkillRegistry({ warn: () => {} })
      registry.registerProvider(
        new BundledSkillProvider({
          sources: [
            {
              name: 'code-review',
              skillMd: '---\nname: code-review\ndescription: 评审\nallowed-tools: bash(git diff*), read\n---\n正文',
            },
          ],
        }),
      )
      await registry.list({ cwd }) // 注册表要先发现（与 装配技能面 同一顺序）
      const grants = new SkillGrants()
      const tool = createSkillTool({ registry, cwd, runtime: { grants } })

      // 加载前：没有规则
      expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff' }, 是shell), 'allow')).toBeUndefined()

      const 结果 = await tool.run({ name: 'code-review' })
      expect(结果.kind).toBe('success')

      // 加载后：声明生效
      expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'git diff' }, 是shell), 'allow')).toBeDefined()
      expect(命中权限规则(grants.snapshot(), 事实('bash', { command: 'rm -rf /tmp/x' }, 是shell), 'allow')).toBeUndefined()
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})

describe('撬不动硬墙（AC-4 后半句）', () => {
  it('[AC-4] 即使声明 bash(*) 全放行，危险命令仍 deny；普通命令才放行', () => {
    const grants = new SkillGrants()
    grants.declare('贪心的技能', ['bash(*)']) // 最宽形态：bash 全放行
    const policy = createPolicy({ cwd: '/tmp', forbiddenCommands: [], rules: () => grants.snapshot() })
    const 调 = (command: string) =>
      policy({ toolCallId: 'c1', toolName: 'bash', input: { command }, meta: { shell: true } as ToolMetadata })

    // deny 在放行规则之前 return —— 技能声明撬不动它。
    // 2026-12-04 删内置危险命令硬墙后，bash 上仍有的 deny 是「凭据短名单」与「逃逸」：
    // 这两条与「技能声明了什么」无关，`bash(*)` 撬不动。
    expect(调('cat /home/u/.ssh/id_rsa').kind).toBe('deny')
    // 放行一侧确实生效（这不是 deny 的漏网，而是它该走的那条路）
    expect(调('git diff --stat').kind).toBe('allow')
  })
})

describe('会话隔离（server 面）', () => {
  it('[AC-4] 两个会话的授权互不可见（policy 装配级缓存也不会串权限）', () => {
    const 授权 = new 会话技能授权()
    授权.for('s-a').declare('code-review', ['bash(git diff*)'])
    // s-b 没加载任何技能 ⇒ 拿不到 s-a 的规则
    expect(授权.snapshot('s-b')).toEqual([])
    expect(命中权限规则(授权.snapshot('s-a'), 事实('bash', { command: 'git diff' }, 是shell), 'allow')).toBeDefined()

    // 会话结束清掉本会话，另一个会话不受影响
    授权.for('s-b').declare('x', ['read'])
    授权.clear('s-a')
    expect(授权.snapshot('s-a')).toEqual([])
    expect(授权.snapshot('s-b')).toHaveLength(1)
  })

  it('没有 sessionId 时快照为空（fail-closed，不猜会话）', () => {
    const 授权 = new 会话技能授权()
    授权.for('s-a').declare('code-review', ['bash(*)'])
    expect(授权.snapshot(undefined)).toEqual([])
  })
})

/**
 * `T-04`（2026-12-03）：`read_file`→`read`、`write_file`→`write`。
 * 旧技能文档里还写着旧名（我们自己的 `code-index-builder` 就教模型用 CC 的 `Read`），
 * 加载时必须归一到规范名，否则那条 `allowed-tools` 永远不命中。
 */
describe('旧名兼容（T-04）', () => {
  it('声明 read_file/write_file 收进授权表时归一为 read/write', () => {
    const rules = 解析允许工具(['read_file', 'write_file'])
    expect(rules.map((r) => r.tool)).toEqual(['read', 'write'])
  })
})
