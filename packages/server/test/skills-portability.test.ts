import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, delimiter } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { FileSystemSkillProvider, LlmClient, SkillRegistry, parseSkillMd, skillRootsFromEnv } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { 载体实现源 } from './carrier-source.ts'

/**
 * 技能资产可移植（spec/skills-portability.md）：**R15 目录可配** + **R17 frontmatter**。
 *
 * R16（技能目录进只读白名单）的判据在 core 包：策略那半在 `core/test/agent/policy.test.ts`、
 * 沙箱那半在 `core/test/agent/sandbox-c4.test.ts`——那条路的两道墙都在 core 里，
 * 判据跟着实现走（跨包相对引 src 是本仓不做的事）。
 */

const dirs: string[] = []
async function tempDir(prefix = 'daluo-skills-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个技能：`<root>/<name>/SKILL.md`（+ 可选附带脚本）。 */
async function 造技能(root: string, name: string, md: string, scripts: Record<string, string> = {}): Promise<string> {
  const dir = join(root, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), md)
  for (const [file, body] of Object.entries(scripts)) await writeFile(join(dir, file), body)
  return dir
}

describe('R17：frontmatter 块标量与列表', () => {
  it('★ `>-` 折叠块拼成一行；`|` 字面块保留换行（结尾换行看 `metadata`，`description` 按设计 trim）', () => {
    // `description` 是**列给模型看的那一行**，既有回退链就依赖 trim（`fm.description?.trim() || 首行 || name`）
    // ⇒ 块标量的"保留结尾换行"这条语义只能在 `metadata.description` 上观察到。
    // 两层都断言：listing 用 trim 后的，原文用 metadata 里的。
    const 折 = parseSkillMd(`---\nname: a\ndescription: >-\n  第一段\n  第二段\n---\n正文`, 'a')!
    expect(折.description, '折叠：换行变空格 + 去尾').toBe('第一段 第二段')
    expect(折.metadata.description, '同一条在 metadata 里也是去尾的').toBe('第一段 第二段')

    const 折保尾 = parseSkillMd(`---\nname: a\ndescription: >\n  一段\n---\n正文`, 'a')!
    expect(折保尾.metadata.description, '`>` 保留结尾换行（YAML 语义）').toBe('一段\n')
    expect(折保尾.description, '`description` 那一行照旧 trim（不把换行带进 listing）').toBe('一段')

    const 字 = parseSkillMd(`---\nname: a\ndescription: |-\n  第一行\n  第二行\n---\n正文`, 'a')!
    expect(字.description, '字面块保留内部换行，`-` 去掉结尾换行').toBe('第一行\n第二行')

    expect(parseSkillMd(`---\nname: a\ndescription: |\n  第一行\n---\n正文`, 'a')!.metadata.description, '`|` 保留结尾换行').toBe('第一行\n')
  })

  it('★ 续行的判据是**缩进**：块外的行不被吞（回到顶层键）', () => {
    const r = parseSkillMd(`---\nname: a\ndescription: >-\n  只有这行是续行\nversion: 2\ntags: [x]\n---\n正文`, 'a')!
    expect(r.description).toBe('只有这行是续行')
    expect(r.metadata.version, '块外的顶层键照常解析').toBe('2')
    expect(r.metadata.tags).toEqual(['x'])
  })

  it('★ 列表两种写法（块式与内联）都解出来，且**真的送到候选上**（有读者才做这条）', async () => {
    const 根 = await tempDir()
    await 造技能(根, 'block-list', `---\nname: block-list\ndescription: 块式\ntags:\n  - alpha\n  - beta\ntools: [read, write]\n---\n正文`)
    // 技能在**附加根**里（`<root>/<name>/SKILL.md`）；默认根是 `<cwd>/.daluo/skills`
    const provider = new FileSystemSkillProvider({
      cwd: 根,
      home: 根,
      configHome: join(根, 'cfg'),
      extraRoots: [{ dir: 根, source: 'test' }],
    })
    const 发现1 = await provider.list({ cwd: 根 })
    const [候选] = 'candidates' in 发现1 ? 发现1.candidates : 发现1
    expect(候选, '技能被发现').toBeDefined()
    expect(候选!.metadata?.tags, '块式列表').toEqual(['alpha', 'beta'])
    expect(候选!.metadata?.tools, '内联列表').toEqual(['read', 'write'])
    expect(typeof 候选!.metadata?.description, '标量仍是字符串（不做类型推断）').toBe('string')
  })

  it('★ 老行为不变：标量含冒号（既有约定）、引号、注释、未知键', () => {
    const r = parseSkillMd(`---\n# 注释\nname: a\ndescription: 触发场景：(1) 这样\nx: "带引号"\ny: '单引号'\nz: 平值\n---\n正文`, 'a')!
    expect(r.description, '按第一个冒号切（既有约定）').toBe('触发场景：(1) 这样')
    expect(r.metadata.x).toBe('带引号')
    expect(r.metadata.y).toBe('单引号')
    expect(r.metadata.z).toBe('平值')
  })

  it('★ 不猜：锚点/别名与不支持的块头都按标量原样留着（不静默变语义）', () => {
    const r = parseSkillMd(`---\nname: a\na: &anchor 1\nb: *anchor\nc: >+\n  块\n---\n正文`, 'a')!
    expect(r.metadata.a, '锚点不解析').toBe('&anchor 1')
    expect(r.metadata.b, '别名不解析').toBe('*anchor')
    // `>+` 不是支持的块头 ⇒ 按标量留下（而不是当成块开头把后续行吞掉）
    expect(r.metadata.c).toBe('>+')
  })
})

describe('R15：技能目录可配（含 HTTP 那条路）', () => {
  it('★ 附加根生效且**排在默认根之前**（同名技能由产品仓说了算）', async () => {
    const 产品仓 = await tempDir()
    const 工作区 = await tempDir()
    await 造技能(产品仓, 'shared', `---\nname: shared\ndescription: 产品仓那份\n---\n产品的正文`)
    await 造技能(join(工作区, '.daluo', 'skills'), 'shared', `---\nname: shared\ndescription: 默认根那份\n---\n默认的正文`)
    const provider = new FileSystemSkillProvider({
      cwd: 工作区,
      home: 工作区,
      configHome: join(工作区, 'cfg'),
      extraRoots: [{ dir: 产品仓, source: 'product' }],
    })
    const 发现2 = await provider.list({ cwd: 工作区 })
    const 候选表 = 'candidates' in 发现2 ? 发现2.candidates : 发现2
    const shared = 候选表.find((s) => s.name === 'shared')!
    expect(shared.description, '附加根优先（first-wins 的顺序是定死的）').toBe('产品仓那份')
    expect(shared.source).toBe('product')
  })

  it('★ `DALUO_SKILL_ROOTS`：路径分隔符分隔、相对路径丢掉、空白剥掉、没设回空', () => {
    const 绝对 = process.platform === 'win32' ? 'C:\\repo\\skills' : '/repo/skills'
    const 另一个 = process.platform === 'win32' ? 'D:\\other\\skills' : '/other/skills'
    expect(skillRootsFromEnv({ DALUO_SKILL_ROOTS: `${绝对}${delimiter}${另一个}` }).map((r) => r.dir)).toEqual([绝对, 另一个])
    expect(skillRootsFromEnv({ DALUO_SKILL_ROOTS: `${绝对}${delimiter}relative/dir` }).map((r) => r.dir), '相对路径基准会随 cwd 漂，不是可配项该有的样子').toEqual([绝对])
    expect(skillRootsFromEnv({ DALUO_SKILL_ROOTS: ` ${绝对} ` }).map((r) => r.dir)).toEqual([绝对])
    expect(skillRootsFromEnv({ DALUO_SKILL_ROOTS: '' })).toEqual([])
    expect(skillRootsFromEnv({})).toEqual([])
  })

  it('★ `skills` 与 `skillRoots` 同时给 ⇒ `skills` 赢 + **warn 一句**（不静默）', async () => {
    const 根 = await tempDir()
    await 造技能(根, 'ignored', `---\nname: ignored\ndescription: 不该出现\n---\n`)
    const warns: string[] = []
    const 原warn = console.warn
    console.warn = (m: unknown) => warns.push(String(m))
    let h: Awaited<ReturnType<typeof startServer>> | undefined
    try {
      h = await startServer({ skillRoots: [{ dir: 根, source: 'x' }], skills: new SkillRegistry() })
    } finally {
      console.warn = 原warn
    }
    try {
      expect(warns.some((w) => w.includes('skills') && w.includes('skillRoots')), '两个都给必须 warn').toBe(true)
    } finally {
      await h?.close()
    }
  })

  it('★ **HTTP 那条路真的把技能传进 run 了**（R15 的实质缺口：此前服务端全文没有 `skills`）', async () => {
    // 这条**必须**是结构断言：`skills` 是传给 `runner.run` 的**内部入参**，从 HTTP 面上看不见
    // （没有"列出我有哪些技能"的端点，本片也不为此新开端点）。钉住的是那两行接线本身——
    // 谁把它删了，判据立刻红（变异验证见 .scratch/web-skills/mutate-skills-gates.mjs）。
    const src = 载体实现源()
    expect(src, 'buildSkills 建了注册表').toContain('const buildSkills = (): SkillRegistry | undefined => {')
    expect(src, 'skillRoots 变成 provider 的额外根').toMatch(/extraRoots: (?:opts|deps\.opts)\.skillRoots,/)
    expect(src, '每 run 建一次（发现根要跟着当前工作区走）').toMatch(/const runSkills = (?:deps\.)?buildSkills\(\)/)
    expect(src, '**真的传进 run**').toContain('...(runSkills === undefined ? {} : { skills: runSkills }),')
    // 反方向：不配就该**不传**（缺省行为与改动前逐字相同——不去偷偷扫用户的 home）
    const h = await startServer()
    try {
      // 71 = 68（迁移 60 + R10 的三条 `/runs` 那组 + R25 的 `/sessions/labels` + S-02 的 `/grants` 两条
      // + **G7-20 的 `GET /tokens`** + **G2-40 的 `GET /watch`** + **G2-44 的 `POST /command/stop`**
      // − **P6 删除的 `GET /ui.js`**）
      // + 插件页面接缝 2（spec/plugin-page.md）+ P6 之后的 `/assets/:file`（`/app` 外壳随旧页一起删）
      // ——与 routes.test.ts / auth.test.ts 同源
      //（三处一起改，理由同上：动端点要带理由）。
      // 77 + 模块 11 的 /plugins、/plugins/toggle 两条 + 模块 13 的 5 条 + 模块 18 的 /goal、/plan-mode 两条 + 模块 19 的三条 + 人格 /personas 一条 = 90
      // **2026-11 +2**：工作区实体面第 1 刀（`/workspace/select`、`/workspaces/rename`）
      expect(h.routes.length, '不配也能正常装配（内建 98 条都在：78 + 技能清单 `GET /skills` 1 + 就绪探针 `GET /ready` 1（2026-12-02，spec/web-readiness.md）+ mods 2 + 模块 11 插件管理 2 + 模块 13 五条 + 模块 18 两条 + 模块 19 三条 + 人格 1 + 客户端插件清单 1 + 分支列表/切换 2 + 本机命令 1 + 读位 2（`D-17`）+ 提醒 4（`D-16`）+ 建空会话 1（`D-27` `POST /sessions`）+ 提交本轮改动 1（`D-24` 第十四刀 `POST /git/commit`））').toBe(108)
    } finally {
      await h.close()
    }
  })

  it('★ 技能真能从配好的根里被发现（含附带脚本的 resourceBase）', async () => {
    const 根 = await tempDir()
    const 技能目录 = await 造技能(根, 'probe-skill', `---\nname: probe-skill\ndescription: 产品仓里的技能\n---\n正文`, {
      'fetch.sh': 'echo hi',
    })
    const registry = new SkillRegistry()
    registry.registerProvider(new FileSystemSkillProvider({ cwd: 根, home: 根, configHome: join(根, 'cfg'), extraRoots: [{ dir: 根, source: 'product' }] }))
    const list = await registry.list({ cwd: 根 })
    const 命中 = list.find((s) => s.name === 'probe-skill')!
    expect(命中.source).toBe('product')
    expect(命中.resourceBase, '附带脚本的落点（R16 要的就是它进只读白名单）').toBe(技能目录)
  })
})

async function startServer(
  extra: Record<string, unknown> = {},
): Promise<{ base: string; cookie: string; routes: readonly unknown[]; close: () => Promise<void> }> {
  const dir = await tempDir('daluo-skills-srv-')
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, ...extra })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, routes: server.routes, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}
