import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SkillRegistry } from '../../src/skill/registry.ts'
import { FileSystemSkillProvider, parseSkillMd } from '../../src/skill/fs-provider.ts'
import { skillDeclarationsOf } from '../../src/skill/provider.ts'
import { 技能用户级根开着 } from '../../src/skill/roots-knob.ts'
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

// ---------------------------------------------------------------------------
// 用户级发现根开关（`DALUO_SKILL_USER`，2026-11-13）：`DALUO_SKILL_ROOTS` 走 `extraRoots` —— 它只把根
// **排到最前**，**不排除**默认根 ⇒ 设了它也挡不住 `~/.claude/skills`。「本项目独占这套技能」需要一个
// 能**减**根的口子，否则同一请求在开发机与容器里是两套行为（且技能名 + 描述每轮都占 prompt）。
// ---------------------------------------------------------------------------

describe('用户级发现根开关（DALUO_SKILL_USER）', () => {
  /** 四层夹具：项目级 / user（`<configHome>/skills`）/ claude-user（`<home>/.claude/skills`）各一个异名技能。 */
  async function 造四层(): Promise<{ cwd: string; home: string; configHome: string }> {
    const cwd = await tempDir()
    const home = await tempDir()
    const configHome = join(cwd, 'cfg')
    await writeSkill(join(configHome, 'skills'), 'user-only', '---\nname: user-only\ndescription: 用户级那份\n---\nA')
    await writeSkill(join(home, '.claude', 'skills'), 'claude-only', '---\nname: claude-only\ndescription: claude 用户级\n---\nB')
    await writeSkill(join(cwd, '.daluo', 'skills'), 'proj-only', '---\nname: proj-only\ndescription: 项目级\n---\nC')
    return { cwd, home, configHome }
  }

  it('★ 关掉 ⇒ 两个用户级根都不读（异名技能不出现）；阳性对照：开着时两者都在', async () => {
    const { cwd, home, configHome } = await 造四层()
    const 关 = new FileSystemSkillProvider({ cwd, configHome, home, includeUserRoots: false })
    expect((await 候选(关, cwd)).map((c) => c.name), '用户级异名技能一个都不该出现').toEqual(['proj-only'])

    // 阳性前提：同一个夹具、同一个 provider，只把门打开 ⇒ 两个用户级技能都出现（否则上面那条可能只是「夹具没造对」）
    const 开 = new FileSystemSkillProvider({ cwd, configHome, home })
    expect((await 候选(开, cwd)).map((c) => `${c.name}:${c.source}`))
      .toEqual(['proj-only:project', 'user-only:user', 'claude-only:claude-user'])
  })

  it('★ 同名时项目级赢；关掉后用户级那份从候选里彻底消失（不是"读到了被盖住"）', async () => {
    const { cwd, home, configHome } = await 造四层()
    await writeSkill(join(configHome, 'skills'), 'dup', '---\nname: dup\ndescription: user 的 dup\n---\nU')
    await writeSkill(join(home, '.claude', 'skills'), 'dup', '---\nname: dup\ndescription: claude-user 的 dup\n---\nH')

    // 项目级还没有 dup：开着 ⇒ 用户级那份在（且 `user` 排在 `claude-user` 之前 ⇒ first-wins 取 user）
    const 开 = await 候选(new FileSystemSkillProvider({ cwd, configHome, home }), cwd)
    expect(开.filter((c) => c.name === 'dup').map((c) => `${c.description}:${c.source}`))
      .toEqual(['user 的 dup:user'])
    // 关掉 ⇒ 它**连候选都不是**（阴性断言配阳性前提：上一条已证明同一夹具里它存在）
    const 关 = await 候选(new FileSystemSkillProvider({ cwd, configHome, home, includeUserRoots: false }), cwd)
    expect(关.map((c) => c.name)).not.toContain('dup')

    // 再放一份项目级的 dup ⇒ 项目级赢（排在前），开关不改变这个结论
    await writeSkill(join(cwd, '.daluo', 'skills'), 'dup', '---\nname: dup\ndescription: 项目级的 dup\n---\nP')
    for (const 门 of [true, false] as const) {
      const 表 = await 候选(new FileSystemSkillProvider({ cwd, configHome, home, includeUserRoots: 门 }), cwd)
      expect(表.filter((c) => c.name === 'dup'), 门 ? '开着：项目级赢' : '关着：只有项目级').toEqual([
        expect.objectContaining({ description: '项目级的 dup', source: 'project' }),
      ])
    }
  })

  it('根不存在 ⇒ 开关照样工作（关掉是"不读"，不是"读不到"）：项目级技能仍在', async () => {
    // 家目录/配置目录整个不存在时，开着也不该多出技能——这条钉住「没有用户级技能」与「门关着」两种空白不会混淆
    const cwd = await tempDir()
    await writeSkill(join(cwd, '.daluo', 'skills'), 'only', '---\nname: only\ndescription: 项目级\n---\nX')
    const 无用户级 = { cwd, configHome: join(cwd, '缺'), home: join(cwd, '也缺') }
    expect((await 候选(new FileSystemSkillProvider(无用户级), cwd)).map((c) => c.name)).toEqual(['only'])
    expect((await 候选(new FileSystemSkillProvider({ ...无用户级, includeUserRoots: false }), cwd)).map((c) => c.name))
      .toEqual(['only'])
  })

  it('门本身：缺省读、写 0/off 关、坏值 fail loud（写成 abc 却当读 ⇒ 运维以为已项目独占）', () => {
    expect(技能用户级根开着({})).toBe(true)
    expect(技能用户级根开着({ DALUO_SKILL_USER: '0' })).toBe(false)
    expect(技能用户级根开着({ DALUO_SKILL_USER: ' off ' })).toBe(false)
    expect(() => 技能用户级根开着({ DALUO_SKILL_USER: 'abc' })).toThrow(/DALUO_SKILL_USER=abc 不认识/)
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

/**
 * **技能级 frontmatter 声明面**（`K-01`）：`aliases` / `disallowed-tools` / `hooks`。
 *
 * 判据钉四件事：①解析（三种键的写法与去重）；②别名真的能调用（`get` 走正名）；
 * ③别名冲突的处置（与真名撞 / 两个技能抢同一别名）；④加载结果把「不用的工具」「不执行的 hooks」
 * 如实带给模型（**不假装生效**）。
 */
describe('frontmatter 声明面（K-01）', () => {
  const 声明 = (fm: Record<string, string | readonly string[]>, name = 'x'): ReturnType<typeof skillDeclarationsOf> =>
    skillDeclarationsOf(fm, name)

  it('★ 解析：别名/禁用工具/hooks 三种键都认（含下划线与连字符写法、逗号串、去重、去空）', () => {
    const d = 声明({
      aliases: ['a', 'b', 'a', ' x ', ''],
      'disallowed-tools': 'Bash, write_file',
      hooks: ['pre-commit'],
    }, 'other') // 技能名是 other，所以别名 `x` 该留着（去空格后）
    expect(d.aliases).toEqual(['a', 'b', 'x'])
    expect(d.disallowedTools).toEqual(['Bash', 'write_file'])
    expect(d.hooks).toEqual(['pre-commit'])
    // 下划线写法也认（CC 用连字符，别让人因为一个字符白写）
    expect(声明({ disallowed_tools: ['rm'] }).disallowedTools).toEqual(['rm'])
  })

  it('★ 别名为空 / 等于自身 name ⇒ 丢掉（否则 listing 会出现 `x (别名: x)`）', () => {
    expect(声明({ aliases: ['x', ''] }, 'x').aliases).toEqual([])
  })

  it('★ 没有声明面 ⇒ 四个空数组（零回归；`allowedTools` 见 spec/builtin-skills.md）', () => {
    expect(声明({})).toEqual({ aliases: [], disallowedTools: [], hooks: [], allowedTools: [] })
  })

  it('★ **别名真的能调用**：`get(别名)` 走正名加载到同一份正文', async () => {
    const dir = await 技能目录('alpha', '---\nname: alpha\ndescription: A\naliases: [a1]\n---\n# alpha 正文\n')
    const reg = new SkillRegistry({ warn: () => {} })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    expect(reg.resolveName('a1')).toBe('alpha')
    expect(reg.aliasesOf('alpha')).toEqual(['a1'])
    const 一 = await reg.get('a1', { cwd: dir })
    const 二 = await reg.get('alpha', { cwd: dir })
    expect(一?.name).toBe('alpha')
    expect(一?.content).toBe(二?.content)
  })

  it('★ 别名与**真实技能名**撞 ⇒ 别名不生效（真名优先，否则调用会指错技能）', async () => {
    const dir = await 技能目录(
      ['alpha', 'beta'],
      ['---\nname: alpha\ndescription: A\naliases: [beta]\n---\n# alpha\n', '---\nname: beta\ndescription: B\n---\n# beta\n'],
    )
    const 警告: string[] = []
    const reg = new SkillRegistry({ warn: (m) => 警告.push(m) })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    expect(reg.resolveName('beta'), 'beta 是真实技能，别名不许抢它').toBe('beta')
    expect((await reg.get('beta', { cwd: dir }))?.name).toBe('beta')
    expect(警告.join('\n')).toContain('与一个真实技能同名')
  })

  it('★ 两个技能抢同一别名 ⇒ 先列者胜，并出声', async () => {
    const dir = await 技能目录(
      ['alpha', 'gamma'],
      ['---\nname: alpha\ndescription: A\naliases: [dup]\n---\n# alpha\n', '---\nname: gamma\ndescription: G\naliases: [dup]\n---\n# gamma\n'],
    )
    const 警告: string[] = []
    const reg = new SkillRegistry({ warn: (m) => 警告.push(m) })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    expect(['alpha', 'gamma']).toContain(reg.resolveName('dup'))
    expect(警告.join('\n')).toContain('已被')
  })
})

/** `K-01` 夹具：造一个技能根（单条或成对），返回根目录。 */
async function 技能目录(名s: string | readonly string[], 内容s?: string | readonly string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-skillk01-'))
  const 列表: readonly string[] = typeof 名s === 'string' ? [名s] : 名s
  const 内容列表: readonly string[] | undefined = 内容s === undefined ? undefined : typeof 内容s === 'string' ? [内容s] : 内容s
  for (let i = 0; i < 列表.length; i += 1) {
    const 名 = 列表[i]!
    const 正文 = 内容列表?.[i] ?? `---\nname: ${名}\ndescription: ${名}\n---\n# ${名}\n`
    await mkdir(join(dir, 名), { recursive: true })
    await writeFile(join(dir, 名, 'SKILL.md'), 正文, 'utf8')
  }
  dirs.push(dir)
  return dir
}

/** 用 `extraRoots` 指到夹具根；用户级根关掉（不读开发机家目录，判据才可重复）。 */
const createFsSkillProvider = (opts: { roots: readonly { dir: string; source: string }[] }): FileSystemSkillProvider =>
  new FileSystemSkillProvider({
    cwd: join(opts.roots[0]!.dir, '..'),
    configHome: join(opts.roots[0]!.dir, '..', 'nope'),
    home: join(opts.roots[0]!.dir, '..', 'nohome'),
    extraRoots: opts.roots.map((r) => ({ dir: r.dir, source: r.source })),
    includeUserRoots: false,
  })

/** 第一轮审查的四条 P1：别名 × 白名单 / listing 可发现 / no-op 出声 / 先列者胜。 */
describe('K-01 审查回归', () => {
  it('★ **别名 + 白名单**：`allowed` 写正名、调用用别名 ⇒ 放行（否则带白名单的档里别名静默不可用）', async () => {
    const dir = await 技能目录('alpha', '---\nname: alpha\ndescription: A\naliases: [a1]\n---\n# 正文\n')
    const reg = new SkillRegistry({ warn: () => {} })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    const { createSkillTool } = await import('../../src/agent/tools/skill.ts')
    const tool = createSkillTool({ registry: reg, cwd: dir, allowed: ['alpha'] })
    const r = await tool.run({ name: 'a1' })
    expect(r.kind, '用别名调用不该被白名单挡掉').toBe('success')
  })

  it('★ **装配面的 allowlist 也认别名**（用户在 `skills:` 里写别名要生效）', async () => {
    const dir = await 技能目录('alpha', '---\nname: alpha\ndescription: A\naliases: [a1]\n---\n# 正文\n')
    const reg = new SkillRegistry({ warn: () => {} })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    const { 装配技能面 } = await import('../../src/agent/tools/skill.ts')
    const 面 = await 装配技能面(reg, dir, ['a1'])
    expect(面.candidates.map((c) => c.name), 'allowlist 写别名 ⇒ 该技能仍在面上').toEqual(['alpha'])
  })

  it('★ listing 里**能看见别名**（否则模型根本不知道别名存在）', async () => {
    const dir = await 技能目录('alpha', '---\nname: alpha\ndescription: A\naliases: [a1, 甲]\n---\n# 正文\n')
    const reg = new SkillRegistry({ warn: () => {} })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    const 候选 = await reg.list({ cwd: dir })
    const { renderSkillListing } = await import('../../src/agent/tools/skill.ts')
    const 表 = renderSkillListing(候选) ?? ''
    expect(表).toContain('别名：a1、甲')
  })

  it('★ 声明面里有「本版不生效」的项 ⇒ 给人一次出声（配置者不该被静默 no-op）', async () => {
    const dir = await 技能目录('alpha', '---\nname: alpha\ndescription: A\nhooks: [pre-commit]\ndisallowed-tools: [bash]\n---\n# 正文\n')
    const 警告: string[] = []
    const reg = new SkillRegistry({ warn: (m) => 警告.push(m) })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    const 全文 = 警告.join('\n')
    expect(全文).toContain('hooks')
    expect(全文).toContain('不执行')
    expect(全文).toContain('disallowed-tools')
    expect(全文).toContain('不由 policy 强制')
  })

  it('★ 别名表的顺序**不随输入顺序漂**（跨文件系统一致：字典序在前者胜）', async () => {
    const { 别名表Of } = await import('../../src/skill/provider.ts')
    const a = { name: 'aaa', description: '', provider: 'p', source: 's', metadata: { aliases: ['dup'] } }
    const b = { name: 'bbb', description: '', provider: 'p', source: 's', metadata: { aliases: ['dup'] } }
    expect(别名表Of([a, b]).get('dup')).toBe('aaa')
    expect(别名表Of([b, a]).get('dup'), '输入反过来也该是同一个胜者').toBe('aaa')
  })

  it('★ allowlist 只认**未被裁掉**的别名（被真名抢占的别名不许把技能塞进面）', async () => {
    const dir = await 技能目录(
      ['alpha', 'beta'],
      ['---\nname: alpha\ndescription: A\naliases: [beta]\n---\n# alpha\n', '---\nname: beta\ndescription: B\n---\n# beta\n'],
    )
    const reg = new SkillRegistry({ warn: () => {} })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    const { 装配技能面 } = await import('../../src/agent/tools/skill.ts')
    // `beta` 是真实技能名 ⇒ alpha 的 `beta` 别名不生效；白名单写 `beta` 只能拿到真技能 beta
    const 面 = await 装配技能面(reg, dir, ['beta'])
    expect(面.candidates.map((c) => c.name)).toEqual(['beta'])
  })

  it('★ 抢别名时**先列者胜**（方向要钉死，不能只断言「是其中之一」）', async () => {
    const dir = await 技能目录(
      ['aaa', 'bbb'],
      ['---\nname: aaa\ndescription: A\naliases: [dup]\n---\n# aaa\n', '---\nname: bbb\ndescription: B\naliases: [dup]\n---\n# bbb\n'],
    )
    const reg = new SkillRegistry({ warn: () => {} })
    reg.registerProvider(createFsSkillProvider({ roots: [{ dir, source: 'project' }] }))
    await reg.list({ cwd: dir })
    // 候选按 name 排序 ⇒ aaa 先；别名表在该顺序上建立 ⇒ aaa 胜
    expect(reg.resolveName('dup')).toBe('aaa')
  })
})
