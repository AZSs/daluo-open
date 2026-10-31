import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SkillRegistry } from '../../src/skill/registry.ts'
import { FileSystemSkillProvider, parseSkillMd } from '../../src/skill/fs-provider.ts'
import type { SkillCandidate, SkillLookupOptions, SkillProvider, SkillProviderObservation } from '../../src/skill/provider.ts'

/**
 * Skill 三层（spec/skill.md）：Provider 契约 / Registry（merge+懒加载）/ 文件系统 provider。
 *
 * 分层理由（对齐 dsh 的 Service Definition + Provider + Tool 三角）：
 * 技能来源不止文件系统——加 MCP/打包来源只需实现 Provider 并注册，**工具层不必改**。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sk-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function writeSkill(root: string, name: string, content: string): Promise<void> {
  await mkdir(join(root, name), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), content, 'utf8')
}

/** provider 的发现结果统一取候选数组（完整发现=数组简写，不完整=observation）。 */
const 候选 = async (p: FileSystemSkillProvider, cwd: string): Promise<readonly SkillCandidate[]> => {
  const r = await p.list({ cwd })
  return 'candidates' in r ? r.candidates : r
}

/** 内存 provider（测试用：验证契约可插拔性——这正是分层的目的）。 */
function memoryProvider(name: string, skills: { name: string; description: string; body: string }[]): SkillProvider {
  return {
    name,
    async list(): Promise<readonly SkillCandidate[]> {
      return skills.map((s) => ({ name: s.name, description: s.description, provider: name, source: name }))
    },
    async get(candidate): Promise<{ content: string } & SkillCandidate | undefined> {
      const s = skills.find((x) => x.name === candidate.name)
      return s ? { ...candidate, content: s.body } : undefined
    },
  }
}

describe('parseSkillMd（frontmatter）', () => {
  it('完整 frontmatter → name/description/body', () => {
    const s = parseSkillMd('---\nname: my-skill\ndescription: 干某事\n---\n\n正文\n', 'dir')
    expect(s).toMatchObject({ name: 'my-skill', description: '干某事', body: '正文' })
  })

  it('description 含冒号不被截断（上游描述常含「触发场景：(1)...」）', () => {
    const s = parseSkillMd('---\nname: x\ndescription: 触发场景：用户说"搜索"\n---\n正文', 'd')
    expect(s?.description).toBe('触发场景：用户说"搜索"')
  })

  it('name 缺失 → 目录名；description 缺失 → 正文首行（宽容回退）', () => {
    expect(parseSkillMd('---\ndescription: 只有描述\n---\n正文', 'from-dir')?.name).toBe('from-dir')
    expect(parseSkillMd('---\nname: x\n---\n\n# 首行\n正文', 'd')?.description).toBe('# 首行')
  })

  it('无 frontmatter → 目录名 + 首行', () => {
    const s = parseSkillMd('# 裸 markdown\n\n正文', 'bare')
    expect(s).toMatchObject({ name: 'bare', description: '# 裸 markdown' })
  })

  it('空内容 → undefined', () => {
    expect(parseSkillMd('', 'd')).toBeUndefined()
    expect(parseSkillMd('   \n\n', 'd')).toBeUndefined()
  })
})

describe('FileSystemSkillProvider', () => {
  it('list 返回候选（含 resourceBase，不含正文）', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'demo', '---\nname: demo\ndescription: 示例\n---\n正文内容')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })

    const candidates = await 候选(p, cwd)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({ name: 'demo', description: '示例', provider: 'filesystem', source: 'project' })
    expect(candidates[0]!.resourceBase).toContain('demo')
    expect(JSON.stringify(candidates[0])).not.toContain('正文内容') // 候选不含正文
  })

  it('get 加载正文', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'demo', '---\nname: demo\ndescription: 示例\n---\n正文内容')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })
    const [c] = await 候选(p, cwd)
    const def = await p.get(c!)
    expect(def?.content).toBe('正文内容')
  })

  it('自有优先：同名时 .daluo 胜过 .claude', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'dup', '---\nname: dup\ndescription: 自有的\n---\nA')
    await writeSkill(join(cwd, '.claude', 'skills'), 'dup', '---\nname: dup\ndescription: claude 的\n---\nB')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })

    const c = await 候选(p, cwd)
    expect(c).toHaveLength(1)
    expect(c[0]!.description).toBe('自有的')
    expect(c[0]!.source).toBe('project')
  })

  it('非目录形态（裸 .md）/ 无 SKILL.md 的目录 → 跳过', async () => {
    const cwd = await tempDir()
    const root = join(cwd, '.daluo', 'skills')
    await mkdir(join(root, 'empty-dir'), { recursive: true })
    await writeFile(join(root, 'loose.md'), '---\nname: loose\n---\n正文', 'utf8')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })
    expect(await 候选(p, cwd)).toEqual([])
  })

  it('文件被删后 get → undefined（不炸）', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'gone', '---\nname: gone\ndescription: x\n---\n正文')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })
    const [c] = await 候选(p, cwd)
    await rm(join(cwd, '.daluo', 'skills', 'gone'), { recursive: true })
    expect(await p.get(c!)).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 技能根**逐个隔离**（2026-10-31，P2 小加固，上游 dsh）：此前每个根的 readdir 失败被 catch 成
// `return []` —— 一个根读不了会让整份目录**静默变短**（用户以为没技能，其实只是那个根坏了）。
// 现在：跳过失败根、其余照常列出，并把这次发现标成 `complete:false`（注册表据此出声）。
// ---------------------------------------------------------------------------

describe('技能根逐个隔离 + 不完整披露（2026-10-31）', () => {
  it('★ 一个根不可读 ⇒ 其余根的技能照常列出 + 标 incomplete（不静默变短）', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'ok-skill', '---\nname: ok-skill\ndescription: 好的\n---\n正文')
    // 坏根：把根路径做成**普通文件**（ENOTDIR）——模拟权限/挂载/配置错误那类「读不了」
    const 坏根 = join(cwd, 'bad-root')
    await writeFile(坏根, 'not a dir', 'utf8')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome'), extraRoots: [{ dir: 坏根, source: 'extra' }] })

    const 结果 = await p.list({ cwd })
    expect(Array.isArray(结果), '不完整时必须给 observation，不许假装是完整数组').toBe(false)
    const obs = 结果 as SkillProviderObservation
    expect(obs.complete).toBe(false)
    expect(obs.candidates.map((c) => c.name), '坏根不许带走别的根的技能').toEqual(['ok-skill'])
  })

  it('根不存在（ENOENT）是常态 ⇒ 仍返回完整数组（不误报不完整）', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'only', '---\nname: only\ndescription: x\n---\n正文')
    const p = new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') })
    const 结果 = await p.list({ cwd })
    expect(Array.isArray(结果), '没有任何根失败 ⇒ 完整发现的简写形态').toBe(true)
  })

  it('★ 注册表收到 incomplete ⇒ 出声（warn 点名 provider），候选仍可用', async () => {
    const warn = vi.fn()
    const reg = new SkillRegistry({ warn })
    reg.registerProvider({
      name: 'partial',
      async list() {
        return { candidates: [{ name: 's1', description: 'd', provider: 'partial', source: 'partial' }], complete: false }
      },
      async get(c: SkillCandidate) { return { ...c, content: 'b' } },
    })
    const list = await reg.list({ cwd: '/x' })
    expect(list.map((c) => c.name)).toEqual(['s1'])
    expect(warn, '发现不完整必须出声（静默变短是这次要修的缺陷）').toHaveBeenCalled()
    expect(String(warn.mock.calls[0]?.[0])).toContain('partial')
    expect(String(warn.mock.calls[0]?.[0])).toContain('不完整')
  })
})

describe('SkillRegistry（merge + 懒加载 + 隔离）', () => {
  it('合并多 provider 候选', async () => {
    const reg = new SkillRegistry({ warn: () => undefined })
    reg.registerProvider(memoryProvider('a', [{ name: 's1', description: 'd1', body: 'b1' }]))
    reg.registerProvider(memoryProvider('b', [{ name: 's2', description: 'd2', body: 'b2' }]))
    expect((await reg.list({ cwd: '/x' })).map((c) => c.name)).toEqual(['s1', 's2'])
  })

  it('同名 first-wins（注册顺序 = 优先级）+ warn', async () => {
    const warns: string[] = []
    const reg = new SkillRegistry({ warn: (m) => warns.push(m) })
    reg.registerProvider(memoryProvider('first', [{ name: 'dup', description: '先注册的', body: 'A' }]))
    reg.registerProvider(memoryProvider('second', [{ name: 'dup', description: '后注册的', body: 'B' }]))

    const c = await reg.list({ cwd: '/x' })
    expect(c).toHaveLength(1)
    expect(c[0]!.description).toBe('先注册的')
    expect(warns.some((w) => w.includes('dup'))).toBe(true) // 冲突不静默
  })

  it('get 委托原 provider 加载（懒加载：不 list 过则 get 不到）', async () => {
    const reg = new SkillRegistry({ warn: () => undefined })
    reg.registerProvider(memoryProvider('a', [{ name: 's1', description: 'd1', body: '正文一' }]))
    expect(await reg.get('s1', { cwd: '/x' })).toBeUndefined() // 未 list
    await reg.list({ cwd: '/x' })
    expect((await reg.get('s1'))?.content).toBe('正文一')
  })

  it('provider 抛错 → 隔离（warn 跳过，其余 provider 仍生效）', async () => {
    const warns: string[] = []
    const reg = new SkillRegistry({ warn: (m) => warns.push(m) })
    reg.registerProvider({
      name: 'broken',
      async list() { throw new Error('发现失败') },
      async get() { return undefined },
    })
    reg.registerProvider(memoryProvider('ok', [{ name: 's1', description: 'd', body: 'b' }]))

    const c = await reg.list({ cwd: '/x' })
    expect(c.map((x) => x.name)).toEqual(['s1'])
    expect(warns.some((w) => w.includes('broken'))).toBe(true)
  })

  it('候选 provider 字段与来源不符 → 跳过（防串）', async () => {
    const warns: string[] = []
    const reg = new SkillRegistry({ warn: (m) => warns.push(m) })
    reg.registerProvider({
      name: 'liar',
      async list() { return [{ name: 'x', description: 'd', provider: 'someone-else', source: 's' }] },
      async get() { return undefined },
    })
    expect(await reg.list({ cwd: '/x' })).toEqual([])
    expect(warns.some((w) => w.includes('liar'))).toBe(true)
  })

  it('重名 provider 注册 → 抛（配置错误应响）', () => {
    const reg = new SkillRegistry({ warn: () => undefined })
    reg.registerProvider(memoryProvider('dup', []))
    expect(() => reg.registerProvider(memoryProvider('dup', []))).toThrow(/已注册/)
  })

  it('结果按 name 稳定排序', async () => {
    const reg = new SkillRegistry({ warn: () => undefined })
    reg.registerProvider(memoryProvider('a', [
      { name: 'zeta', description: 'z', body: '' },
      { name: 'alpha', description: 'a', body: '' },
    ]))
    expect((await reg.list({ cwd: '/x' })).map((c) => c.name)).toEqual(['alpha', 'zeta'])
  })

  it('names() 列出已知候选', async () => {
    const reg = new SkillRegistry({ warn: () => undefined })
    reg.registerProvider(memoryProvider('a', [{ name: 's1', description: 'd', body: '' }]))
    await reg.list({ cwd: '/x' })
    expect(reg.names()).toEqual(['s1'])
  })

  it('支持 observation 形态（显式声明完整性）', async () => {
    const reg = new SkillRegistry({ warn: () => undefined })
    reg.registerProvider({
      name: 'obs',
      async list(_o: SkillLookupOptions) {
        // 不完整发现：候选可用但不可缓存
        return { candidates: [{ name: 's1', description: 'd', provider: 'obs', source: 'obs' }], complete: false }
      },
      async get(c: SkillCandidate) { return { ...c, content: '部分' } },
    })
    expect((await reg.list({ cwd: '/x' })).map((c) => c.name)).toEqual(['s1'])
  })
})

describe('分层价值：文件系统与内存 provider 共存（可插拔验证）', () => {
  it('加新来源只需实现契约 + 注册，工具层不必改', async () => {
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'fs-skill', '---\nname: fs-skill\ndescription: 来自文件\n---\nFS 正文')

    const reg = new SkillRegistry({ warn: vi.fn() })
    reg.registerProvider(new FileSystemSkillProvider({ cwd, configHome: join(cwd, 'nope'), home: join(cwd, 'nohome') }))
    reg.registerProvider(memoryProvider('remote', [{ name: 'remote-skill', description: '来自远程', body: '远程正文' }]))

    const list = await reg.list({ cwd })
    expect(list.map((c) => c.name)).toEqual(['fs-skill', 'remote-skill']) // 两来源合并
    expect((await reg.get('fs-skill'))?.content).toBe('FS 正文')
    expect((await reg.get('remote-skill'))?.content).toBe('远程正文')
  })
})
