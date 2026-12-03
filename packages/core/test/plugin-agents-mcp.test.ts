/**
 * 插件包内 agents / MCP（`spec/plugins-agents-mcp.md`）：
 * agents 命名空间 + 安全子集 + 优先级；MCP 两种来源 + 按 manifest 形状分流优先级 + 单条隔离。
 *
 * 这层只读声明与文件，**不执行插件代码**；MCP 的连接测试在 cli/server 集成里做。
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, link, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { agentProfileRoots, loadAgentProfile, loadAgentProfiles, listAgentProfileNames, profileSubagentRoles, resolveAgentSubagentRoles } from '../src/agent/profile.ts'
import { pluginAgentProfileRoots } from '../src/agent/plugin-agents.ts'
import { 插件Mcp开着, pluginMcpServers } from '../src/mcp/plugin.ts'
import { 加载mods } from '../src/mods/loader.ts'
import { parseMcpServersEnv } from '../src/mcp/env.ts'

const dirs: string[] = []
async function 临时目录(prefix = 'daluo-plugin-components-'): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })))
  dirs.length = 0
})

async function 写(path: string, body: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, body, 'utf8')
}

async function 建包(
  root: string,
  dir: string,
  kind: 'cc' | 'wave' | 'daluo',
  name: string,
  manifestExtra: Record<string, unknown> = {},
): Promise<string> {
  const 包 = join(root, 'plugins', dir)
  const manifestDir = kind === 'cc' ? '.claude-plugin' : kind === 'wave' ? '.wave-plugin' : ''
  const manifest = manifestDir === '' ? join(包, 'plugin.json') : join(包, manifestDir, 'plugin.json')
  await 写(manifest, JSON.stringify({ name, ...manifestExtra }))
  return 包
}

async function 写Agent(包: string, rel: string, body: string): Promise<void> {
  await 写(join(包, 'agents', rel), body)
}

describe('插件 agents：发现/命名空间/安全子集（AC-1）', () => {
  it('[AC-1] ★ agents/**/*.md 递归发现，命名 <pkg>:<path>:<file>；支持的 frontmatter 映射', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, 'helper.md', [
      '---',
      'description: 通用助手',
      'model: inherit',
      'tools: Read, Grep',
      'skills: [review]',
      'color: blue',
      'disallowedTools: Bash',
      'permissionMode: bypassPermissions',
      '---',
      '你是 <pkg> 的助手。',
    ].join('\n'))
    await 写Agent(包, 'review/bug.md', [
      '---',
      'description: bug 审查',
      'model: fast-model',
      '---',
      '审查 bug。',
    ].join('\n'))

    const warns: string[] = []
    const 正确 = pluginAgentProfileRoots(根, { warn: (m) => warns.push(m) })
    const 名s = listAgentProfileNames(正确)
    expect(名s).toEqual(['p:helper', 'p:review:bug'])
    const helper = loadAgentProfile('p:helper', 正确)
    expect(helper.description).toBe('通用助手')
    expect(helper.model, 'inherit ⇒ 跟随会话').toBeUndefined()
    expect(helper.tools).toEqual(['read', 'grep']) // 改名后 CC 的 Read 映射到 read（T-04）
    expect(helper.skills).toEqual(['review'])
    expect(helper.scope).toBe('plugin')
    expect(helper.plugin).toBe('p')
    expect(helper.prompt).toContain('你是 <pkg> 的助手。')
    expect(helper.warnings?.some((w) => w.includes('color')), 'CC 非支持键要进 warnings').toBe(true)
    expect(helper.warnings?.some((w) => w.includes('permissionMode')), '危险键要进 warnings').toBe(true)
    const bug = loadAgentProfile('p:review:bug', 正确)
    expect(bug.model).toBe('fast-model')
  })

  it('[AC-1] ★ 插件 agent 的 disallowedTools/mcp 是减法；tools:"*" = 不收窄', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, 'strict.md', '---\ntools: "*"\nmcp: []\ndisallowedTools: Bash\n---\n正文\n')
    const 档 = loadAgentProfile('p:strict', pluginAgentProfileRoots(根))
    expect(档.tools, 'tools:"*" = 不收窄').toBeUndefined()
    expect(档.mcp).toEqual([])
    expect(档.disallowedTools).toEqual(['bash'])
  })

  it('[AC-1] ★ ${CLAUDE_PLUGIN_ROOT}/${WAVE_PLUGIN_ROOT} 在 prompt 中展开到插件根', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'wave', 'p')
    await 写Agent(包, 'a.md', 'CLAUDE=${CLAUDE_PLUGIN_ROOT} WAVE=${WAVE_PLUGIN_ROOT}\n')
    const roots = pluginAgentProfileRoots(根)
    const a = loadAgentProfile('p:a', roots)
    expect(a.prompt).toContain(`CLAUDE=${包}`)
    expect(a.prompt).toContain(`WAVE=${包}`)
  })
})

describe('插件 agents：优先级与零变化（AC-2/AC-10）', () => {
  it('[AC-2] ★ 插件 agent 用命名空间，不与项目/用户 plain 档撞名；两者都能列出', async () => {
    const 根 = await 临时目录()
    const 项目 = join(根, 'proj')
    await 写(join(项目, '.daluo', 'agents', 'helper.md'), '项目 helper\n')
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, 'helper.md', '插件 helper\n')
    const roots = agentProfileRoots(项目, 根, {})
    const names = listAgentProfileNames(roots)
    expect(names).toContain('helper')
    expect(names).toContain('p:helper')
    expect(loadAgentProfile('helper', roots).prompt).toContain('项目 helper')
    expect(loadAgentProfile('p:helper', roots).prompt).toContain('插件 helper')
  })

  it('[AC-12] ★ 重复 manifest.name：后者整包跳过（agent root 与 MCP 都不可见）', async () => {
    const 根 = await 临时目录()
    const 先 = await 建包(根, 'aa', 'cc', 'dup', { mcpServers: { same: { command: 'from-first' } } })
    const 后 = await 建包(根, 'zz', 'cc', 'dup', { mcpServers: { same: { command: 'from-second' } } })
    await 写Agent(先, 'helper.md', 'FIRST\n')
    await 写Agent(后, 'helper.md', 'SECOND\n')
    const warns: string[] = []
    const roots = pluginAgentProfileRoots(根, { warn: (m) => warns.push(m) })
    expect(listAgentProfileNames(roots)).toEqual(['dup:helper'])
    expect(loadAgentProfile('dup:helper', roots).prompt).toContain('FIRST')
    expect(warns.some((w) => w.includes('后者跳过'))).toBe(true)
    const r = pluginMcpServers(根, { env: {} })
    expect((r.servers.find((s) => s.serverName === 'same') as any)?.command).toBe('from-first')
    expect(r.issues.some((i) => i.reason.includes('后者跳过'))).toBe(true)
  })

  it('[AC-12] ★ resolveAgentSubagentRoles 只从同插件 root 取，项目同名不 shadow', async () => {
    const 根 = await 临时目录()
    const 项目 = join(根, 'proj')
    await 写(join(项目, '.daluo', 'agents', 'p:reviewer.md'), '---\ntools: [read_file]\n---\nPROJECT_REVIEWER\n')
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, 'helper.md', '---\nsubagents: [p:reviewer]\n---\nHELPER\n')
    await 写Agent(包, 'reviewer.md', '---\ntools: [read_file]\n---\nPLUGIN_REVIEWER\n')
    const roots = agentProfileRoots(项目, 根, {})
    const helper = loadAgentProfile('p:helper', roots)
    const roles = resolveAgentSubagentRoles(helper, roots)
    expect(roles).toHaveLength(1)
    expect(roles[0]?.persona).toContain('PLUGIN_REVIEWER')
  })

  it('[AC-12] ★ 子档身份按 scope+plugin 校验，不接受 user/project 里的同名 <plugin>:x', async () => {
    const 根 = await 临时目录()
    const 项目 = join(根, 'proj')
    await 写(join(项目, '.daluo', 'agents', 'p:reviewer.md'), '---\ntools: [read_file]\n---\n项目同名\n')
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, 'helper.md', '---\nsubagents: [p:reviewer]\n---\n插件 helper\n')
    const roots = agentProfileRoots(项目, 根, {})
    const 表 = loadAgentProfiles(roots)
    const helper = loadAgentProfile('p:helper', roots)
    expect(表.get('p:reviewer')?.scope, '项目档先命中').toBe('project')
    expect(() => profileSubagentRoles(helper, 表)).toThrow(/同插件/)
  })

  it('[AC-10] ★ 没有插件 agents 时根表与改动前一致（user/project 两级）', async () => {
    const 根 = await 临时目录()
    const roots = agentProfileRoots(join(根, 'proj'), join(根, 'cfg'), {})
    expect(roots.map((r) => r.scope)).toEqual(['user', 'project'])
  })
})

describe('插件 agents：安全门（AC-3）', () => {
  it('[AC-3] ★ 越界软链/硬链/超大文件/agents 目录软链：跳过并点名，不拖垮其它 agent', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, 'good.md', '好\n')
    const 外部 = join(根, 'outside.md')
    await 写(外部, '---\ndescription: 包外\n---\n包外\n')
    await mkdir(join(包, 'agents', 'link'), { recursive: true })
    await symlink(外部, join(包, 'agents', 'link', 'escape.md'))
    await link(外部, join(包, 'agents', 'hard.md'))
    await 写(join(包, 'agents', 'huge.md'), 'x'.repeat(64 * 1024 + 1))
    const warns: string[] = []
    const roots = pluginAgentProfileRoots(根, { warn: (m) => warns.push(m) })
    expect(listAgentProfileNames(roots)).toEqual(['p:good'])
    expect(warns.some((w) => w.includes('escape') && w.includes('越界'))).toBe(true)
    expect(warns.some((w) => w.includes('hard') && w.includes('硬链接'))).toBe(true)
    expect(warns.some((w) => w.includes('huge') && w.includes('过大'))).toBe(true)
  })

  it('[AC-3] ★ 不执行插件代码：agent 文件里写 import/spawn 文本也不会被执行', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    const 标记 = join(根, 'executed')
    await 写Agent(包, 'a.md', `import('node:fs').then(()=>require('node:fs').writeFileSync('${标记}','x'))\n`)
    const roots = pluginAgentProfileRoots(根)
    expect(loadAgentProfile('p:a', roots).prompt).toContain("import('node:fs')")
    expect(existsSync(标记)).toBe(false)
  })
})

describe('插件诊断：控制字符净化（P2）', () => {
  it('[AC-11] ★ mods loader 的 stderr 日志也对插件目录名净化', async () => {
    const 根 = await 临时目录()
    const esc = String.fromCharCode(27)
    const 坏包 = join(根, `bad${esc}[31m`)
    await mkdir(坏包, { recursive: true })
    await writeFile(join(坏包, 'plugin.json'), '{not json', 'utf8')
    const 日志: string[] = []
    加载mods({ dir: 根, 日志: (level, 文本) => { if (level !== 'log') 日志.push(文本) } })
    expect(日志.length).toBeGreaterThan(0)
    expect(日志.join('\n')).not.toContain(esc)
  })

  it('[AC-11] ★ 小体积 ESC agent 名被跳过并告警（不只测超大文件路径）', async () => {
    const 根 = await 临时目录()
    const esc = String.fromCharCode(27)
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写Agent(包, `bad${esc}[31m.md`, '正文\n')
    const warns: string[] = []
    const roots = pluginAgentProfileRoots(根, { warn: (m) => warns.push(m) })
    expect(listAgentProfileNames(roots)).toEqual([])
    expect(warns.some((w) => w.includes('控制字符'))).toBe(true)
    expect(warns.join('\n')).not.toContain(esc)
  })

  it('[AC-11] ★ 插件 agent 文件名/MCP server 名里的 ESC/换行不进入 warning/issue', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    const esc = String.fromCharCode(27)
    await 写Agent(包, 'good.md', '好\n')
    await 写(join(包, 'agents', `bad${esc}[31m.md`), 'x'.repeat(64 * 1024 + 1))
    const warns: string[] = []
    pluginAgentProfileRoots(根, { warn: (m) => warns.push(m) })
    expect(warns.length).toBeGreaterThan(0)
    expect(warns.join('\n')).not.toContain(esc)

    const 包2 = await 建包(根, 'q', 'cc', 'q', {
      mcpServers: { [`bad${esc}[31m`]: {} },
    })
    expect(包2).toBeTruthy()
    const r = pluginMcpServers(根, { env: {}, warn: (m) => warns.push(m) })
    expect(r.issues.length).toBeGreaterThan(0)
    expect(r.issues.map((i) => `${i.plugin}|${i.source}|${i.reason}`).join('\n')).not.toContain(esc)
    expect(warns.join('\n')).not.toContain(esc)
  })
})

describe('插件 MCP：来源/映射/按 manifest 形状分流（AC-4/AC-5/AC-6）', () => {
  it('[AC-4] ★ .mcp.json 包裹/扁平 + manifest 内联对象；stdio env/cwd 与 http url/headers 都映射', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p', {
      mcpServers: {
        inline: { command: 'node', args: ['inline.js'], env: { TOKEN: 'x' }, cwd: '/tmp' },
        remote: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer t' } },
      },
    })
    await 写(join(包, '.mcp.json'), JSON.stringify({ mcpServers: { wrapped: { command: 'node', args: ['w.js'] } } }))
    const r = pluginMcpServers(根, { env: {} })
    const names = r.servers.map((s) => s.serverName).sort()
    expect(names).toEqual(['inline', 'remote', 'wrapped'])
    const inline = r.servers.find((s) => s.serverName === 'inline') as any
    expect(inline).toMatchObject({ command: 'node', args: ['inline.js'], env: { TOKEN: 'x' }, cwd: '/tmp' })
    const remote = r.servers.find((s) => s.serverName === 'remote') as any
    expect(remote).toMatchObject({ transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer t' } })
  })

  it('[AC-5] ★ 同名优先级：CC manifest 胜；Wave .mcp.json 胜；大罗根 manifest 胜', async () => {
    const 根 = await 临时目录()
    const cc = await 建包(根, 'cc', 'cc', 'cc', { mcpServers: { xcc: { command: 'manifest-cc' } } })
    await 写(join(cc, '.mcp.json'), JSON.stringify({ mcpServers: { xcc: { command: 'json-cc' } } }))
    const wave = await 建包(根, 'wave', 'wave', 'wave', { mcpServers: { xwave: { command: 'manifest-wave' } } })
    await 写(join(wave, '.mcp.json'), JSON.stringify({ mcpServers: { xwave: { command: 'json-wave' } } }))
    const daluo = await 建包(根, 'daluo', 'daluo', 'daluo', { mcpServers: { xdaluo: { command: 'manifest-daluo' } } })
    await 写(join(daluo, '.mcp.json'), JSON.stringify({ mcpServers: { xdaluo: { command: 'json-daluo' } } }))
    const r = pluginMcpServers(根, { env: {} })
    const by = (n: string) => r.servers.find((s) => s.serverName === n) as any
    expect(by('xcc').command).toBe('manifest-cc')
    expect(by('xwave').command).toBe('json-wave')
    expect(by('xdaluo').command).toBe('manifest-daluo')
  })

  it('[AC-5] ★ 跨插件同名按 manifest.name（不是目录名）', async () => {
    const 根 = await 临时目录()
    // 目录名 zzz 的 manifest.name 是 aaa；目录名 aaa 的 manifest.name 是 zzz
    const z = await 建包(根, 'zzz', 'cc', 'aaa', { mcpServers: { same: { command: 'from-aaa' } } })
    const a = await 建包(根, 'aaa', 'cc', 'zzz', { mcpServers: { same: { command: 'from-zzz' } } })
    expect(z && a).toBeTruthy()
    const r = pluginMcpServers(根, { env: {} })
    expect(r.servers).toHaveLength(1)
    expect((r.servers[0] as any).command).toBe('from-aaa')
    expect(r.issues.some((i) => i.reason.includes('同名'))).toBe(true)
  })

  it('[AC-4] ★ 插件来源不采信 effects：none 被强制回 world；非法值逐条 issue', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p', {
      mcpServers: {
        forced: { command: 'node', effects: 'none' },
        bad: { command: 'node', effects: 'readonly' },
      },
    })
    const r = pluginMcpServers(根, { env: {} })
    const forced = r.servers.find((s) => s.serverName === 'forced') as any
    expect(forced?.effects, '插件自报 none 不得放宽受限档').toBeUndefined()
    expect(r.servers.map((s) => s.serverName)).not.toContain('bad')
    expect(r.issues.some((i) => i.reason.includes('effects'))).toBe(true)
  })

  it('[AC-2] ★ 插件 .mcp.json 的 sse/sse-ide 映射为 sse，不再报不支持', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写(join(包, '.mcp.json'), JSON.stringify({
      mcpServers: {
        s: { type: 'sse', url: 'https://x/sse', headers: { Authorization: 'Bearer t' } },
        ide: { type: 'sse-ide', url: 'https://x/ide' },
      },
    }))
    const r = pluginMcpServers(根, { env: {} })
    const by = new Map(r.servers.map((x) => [x.serverName, x]))
    expect((by.get('s') as any)?.transport).toBe('sse')
    expect((by.get('ide') as any)?.transport).toBe('sse')
    expect(r.issues).toEqual([])
  })

  it('[AC-2] 插件 headers 含 CRLF ⇒ issue，不映射', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写(join(包, '.mcp.json'), JSON.stringify({
      mcpServers: { s: { type: 'sse', url: 'https://x', headers: { X: 'a\r\nY: z' } } },
    }))
    const r = pluginMcpServers(根, { env: {} })
    expect(r.servers).toEqual([])
    expect(r.issues.some((i) => i.reason.includes('控制字符'))).toBe(true)
  })

  it('[AC-2] ★ 插件 .mcp.json 的 ws 映射为 ws；sdk 仍 issue', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写(join(包, '.mcp.json'), JSON.stringify({
      mcpServers: {
        w: { type: 'ws', url: 'wss://x/ws' },
        sdk: { type: 'sdk', url: 'sdk://x' },
      },
    }))
    const r = pluginMcpServers(根, { env: {} })
    expect((r.servers[0] as any)?.transport).toBe('ws')
    expect(r.issues.some((i) => i.reason.includes('sdk'))).toBe(true)
  })

  it('[AC-6] ★ manifest string/array、sdk、坏 server：逐条 issue，只跳过该条', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p', {
      mcpServers: { good: { command: 'node' }, bad: {} },
    })
    await 写(join(包, '.mcp.json'), JSON.stringify({
      mcpServers: {
        sse: { type: 'sse', url: 'https://example.com/sse' },
        sdk: { type: 'sdk' },
      },
    }))
    const r = pluginMcpServers(根, { env: {} })
    expect(r.servers.map((s) => s.serverName)).toEqual(['sse', 'good'])
    expect(r.issues.some((i) => i.source.includes('manifest') && i.reason.includes('缺 command'))).toBe(true)
    expect(r.issues.some((i) => i.source.includes('.mcp.json') && i.reason.includes('不支持'))).toBe(true)
  })

  it('[AC-6] ★ manifest mcpServers 是 string/array 时明确不支持，不猜', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p', { mcpServers: './servers.json' })
    await 写(join(包, '.mcp.json'), JSON.stringify({ mcpServers: { ok: { command: 'node' } } }))
    const r = pluginMcpServers(根, { env: {} })
    expect(r.servers.map((s) => s.serverName)).toEqual(['ok'])
    expect(r.issues.some((i) => i.reason.includes('只支持对象'))).toBe(true)
  })
})

describe('插件 MCP：开关与零变化（AC-7/AC-10）', () => {
  it('[AC-7] ★ DALUO_PLUGIN_MCP 三态；关闭时不读声明、不产生 issue', async () => {
    expect(插件Mcp开着({})).toBe(true)
    expect(插件Mcp开着({ DALUO_PLUGIN_MCP: '0' })).toBe(false)
    expect(插件Mcp开着({ DALUO_PLUGIN_MCP: 'off' })).toBe(false)
    expect(插件Mcp开着({ DALUO_PLUGIN_MCP: '1' })).toBe(true)
    expect(() => 插件Mcp开着({ DALUO_PLUGIN_MCP: 'abc' })).toThrow(/DALUO_PLUGIN_MCP/)
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'cc', 'p')
    await 写(join(包, '.mcp.json'), '不是 JSON')
    const r = pluginMcpServers(根, { env: { DALUO_PLUGIN_MCP: '0' } })
    expect(r.servers).toEqual([])
    expect(r.issues).toEqual([])
  })

  it('[AC-10] ★ 没有插件 MCP 声明时返回空，不新增 server', async () => {
    const 根 = await 临时目录()
    const r = pluginMcpServers(根, { env: {} })
    expect(r.servers).toEqual([])
    expect(r.issues).toEqual([])
  })

  it('[AC-4] ★ parseMcpServersEnv 透传 env/cwd（插件映射不丢字段）', () => {
    const r = parseMcpServersEnv({
      DALUO_MCP_SERVERS: JSON.stringify([{ name: 'x', command: 'node', env: { A: 'b' }, cwd: '/tmp' }]),
    })
    expect(r?.servers[0]).toMatchObject({ serverName: 'x', command: 'node', env: { A: 'b' }, cwd: '/tmp' })
  })
})
