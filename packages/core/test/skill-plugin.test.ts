/**
 * 插件包内 skills（`spec/mods-cc.md`「插件包内 skills」+ AC-20..25/27）：
 * 发现 / 同名冲突 / 路径变量 / 安全限额 / 生命周期 / 无关插件零变化。
 *
 * 这一层只依赖 `SkillProvider` 契约，不经过 mods 沙箱——插件技能与 mod 是两种能力：
 * 技能是**给模型读的正文**，mod 是**跑在 vm 里的界面代码**。
 */
import { chmod, cp, link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderSkillListing } from '../src/agent/tools/skill.ts'
import { 发现插件包s, 读插件包 } from '../src/mods/packages.ts'
import { FileSystemSkillProvider } from '../src/skill/fs-provider.ts'
import {
  PluginSkillProvider,
  PLUGIN_SKILLS_ENV,
  PLUGIN_SKILL_MAX_BYTES,
  PLUGIN_SKILL_MAX_DIRS,
  PLUGIN_SKILL_MAX_PACKAGES,
  PLUGIN_SKILL_MAX_SKILLS,
  插件技能开着,
} from '../src/skill/plugin-provider.ts'
import { SkillRegistry } from '../src/skill/registry.ts'
import type { SkillCandidate, SkillLookupOptions } from '../src/skill/provider.ts'

const dirs: string[] = []
async function 临时目录(prefix = 'daluo-plugin-skill-'): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 写文件(path: string, body: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, body, 'utf8')
}

async function 写Manifest(包: string, kind: 'cc' | 'wave' | 'daluo', name: string): Promise<void> {
  const dir = kind === 'cc' ? '.claude-plugin' : kind === 'wave' ? '.wave-plugin' : ''
  const path = dir === '' ? join(包, 'plugin.json') : join(包, dir, 'plugin.json')
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, JSON.stringify({ name, version: '0.0.1' }), 'utf8')
}

async function 写技能(包: string, rel: string, body: string): Promise<string> {
  const dir = join(包, 'skills', rel)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), body, 'utf8')
  return dir
}

async function 候选(p: PluginSkillProvider, cwd = '/tmp'): Promise<readonly SkillCandidate[]> {
  const r = await p.list({ cwd } satisfies SkillLookupOptions)
  return 'candidates' in r ? r.candidates : r
}

/** 新建「一个插件包」：manifest + 可选 skill。 */
async function 建包(root: string, dir: string, name: string, kind: 'cc' | 'wave' | 'daluo' = 'cc'): Promise<string> {
  const 包 = join(root, dir)
  await mkdir(包, { recursive: true })
  await 写Manifest(包, kind, name)
  return 包
}

describe('插件包内 skills：发现（AC-20）', () => {
  it('[AC-20] ★ CC 与 Wave manifest 都被识别；skills/**/SKILL.md 递归发现；source=plugin:<包名>', async () => {
    const 根 = await 临时目录()
    const cc = await 建包(根, 'ccpkg', 'ccpkg', 'cc')
    const ccDir = await 写技能(cc, 'alpha', '---\nname: alpha\ndescription: CC 技能\n---\n正文 alpha\n')
    const wave = await 建包(根, 'wavepkg', 'wavepkg', 'wave')
    const waveDir = await 写技能(wave, 'nested/beta', '# Wave fallback\n正文 beta\n')
    // 没有 manifest 的目录即使有 skills/ 也不算插件包
    const 裸 = join(根, 'nomanifest')
    await 写技能(裸, 'ghost', '---\nname: ghost\n---\n不该出现\n')

    const p = new PluginSkillProvider({ pluginsDir: 根 })
    const list = await 候选(p)
    expect(list.map((c) => c.name).sort()).toEqual(['alpha', 'beta'])
    const alpha = list.find((c) => c.name === 'alpha')!
    const beta = list.find((c) => c.name === 'beta')!
    expect(alpha.source).toBe('plugin:ccpkg')
    expect(alpha.description).toBe('CC 技能')
    expect(alpha.resourceBase).toBe(ccDir)
    expect(alpha.provider).toBe('plugin-skills')
    // frontmatter 缺 name/description：目录名 + 正文首行
    expect(beta.source).toBe('plugin:wavepkg')
    expect(beta.description).toBe('# Wave fallback')
    expect(beta.resourceBase).toBe(waveDir)
    // **P0 回归**：Wave manifest 只进 skills 发现面，不能顺手让 mods loader 也认它
    //（否则 Wave 包的 hooks/commands 会进可执行面）
    expect(读插件包(wave), 'mods 侧仍不认 Wave-only 包').toBeUndefined()
    expect(发现插件包s(根).packages.map((p) => p.name), 'mods 只发现 CC 包').toEqual(['ccpkg'])
    // 来源要进 listing（模型可见），不是只躺在候选对象里
    expect(renderSkillListing(list)).toContain('〔来源：plugin:ccpkg〕')
  })

  it('[AC-20] ★ frontmatter 缺失/坏形状都容忍：目录名 + 正文首行回退；空技能跳过', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'p')
    await 写技能(包, 'plain', '没有 frontmatter 的正文首行\n第二行\n')
    await 写技能(包, 'broken', '---\nname:\n---\n正文\n')
    await 写技能(包, 'empty', '')

    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const list = await 候选(p)
    expect(list.map((c) => c.name).sort()).toEqual(['broken', 'plain'])
    expect(list.find((c) => c.name === 'plain')?.description).toBe('没有 frontmatter 的正文首行')
    // 坏 frontmatter 不炸：name 回退目录名
    expect(list.find((c) => c.name === 'broken')?.description).toBe('正文')
    expect(warns.some((w) => w.includes('empty') && w.includes('空技能'))).toBe(true)
  })
})

describe('插件包内 skills：同名冲突（AC-21）', () => {
  it('[AC-21] ★ 两个插件抢同名：按包名字典序 first-wins，并点名被忽略的包', async () => {
    const 根 = await 临时目录()
    const b = await 建包(根, 'b-pkg', 'b-pkg')
    await 写技能(b, 'same', '---\nname: same\ndescription: b\n---\nB\n')
    const a = await 建包(根, 'a-pkg', 'a-pkg')
    await 写技能(a, 'same', '---\nname: same\ndescription: a\n---\nA\n')

    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const list = await 候选(p)
    expect(list).toHaveLength(1)
    expect(list[0]!.source).toBe('plugin:a-pkg')
    expect(warns.some((w) => w.includes('plugin:a-pkg') && w.includes('plugin:b-pkg')), '冲突必须点名两边').toBe(true)
  })

  it('[AC-21] ★ 包间按 manifest.name、包内按相对路径码点序；同名冲突点名两个来源', async () => {
    const 根 = await 临时目录()
    // 目录名与 manifest.name 故意相反：赢家必须是 manifest.name 字典序在前的 aaa
    const zDir = await 建包(根, 'zzz-dir', 'aaa')
    await 写技能(zDir, 'same', '---\nname: same\ndescription: 来自 zzz-dir/aaa\n---\nA\n')
    const aDir = await 建包(根, 'aaa-dir', 'zzz')
    await 写技能(aDir, 'same', '---\nname: same\ndescription: 来自 aaa-dir/zzz\n---\nZ\n')
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const list = await 候选(p)
    expect(list).toHaveLength(1)
    expect(list[0]!.source).toBe('plugin:aaa')
    expect(list[0]!.description).toContain('来自 zzz-dir/aaa')
    expect(warns.some((w) => w.includes('plugin:zzz') && w.includes('plugin:aaa')), '要同时点名赢家与输家').toBe(true)

    // 包内：`skills/a-b/SKILL.md` 的码点序在 `skills/a/SKILL.md` 之前（'-' < '/'）
    const 根2 = await 临时目录()
    const 包 = await 建包(根2, 'p', 'p')
    await 写技能(包, 'a', '---\nname: intra\ndescription: 来自 a\n---\nA\n')
    await 写技能(包, 'a-b', '---\nname: intra\ndescription: 来自 a-b\n---\nB\n')
    const p2 = new PluginSkillProvider({ pluginsDir: 根2 })
    const [内] = await 候选(p2)
    expect(内?.description).toContain('来自 a-b')
  })

  it('[AC-21] ★ 项目技能优先于插件技能（注册顺序 first-wins），插件同名被 warn 点名、不静默覆盖', async () => {
    const 根 = await 临时目录()
    const cwd = join(根, 'proj')
    const 项目技能 = join(cwd, '.daluo', 'skills', 'same')
    await mkdir(项目技能, { recursive: true })
    await writeFile(join(项目技能, 'SKILL.md'), '---\nname: same\ndescription: 项目版\n---\n项目\n', 'utf8')
    const 插件 = await 建包(join(根, 'cfg', 'plugins'), 'plug', 'plug')
    await 写技能(插件, 'same', '---\nname: same\ndescription: 插件版\n---\n插件\n')

    const warns: string[] = []
    const reg = new SkillRegistry({ warn: (m) => warns.push(m) })
    reg.registerProvider(new FileSystemSkillProvider({ cwd, home: cwd, configHome: join(根, 'cfg') }))
    reg.registerProvider(new PluginSkillProvider({ pluginsDir: join(根, 'cfg', 'plugins'), warn: (m) => warns.push(m) }))
    const list = await reg.list({ cwd })
    expect(list.map((c) => c.name)).toEqual(['same'])
    expect(list[0]!.source).toBe('project')
    expect(warns.some((w) => w.includes('plugin:plug') && w.includes('project')), '插件被忽略要出声且点名胜出者').toBe(true)
  })
})

describe('插件包内 skills：开关（AC-22）', () => {
  it('[AC-22] ★ 缺省关；1/on 开；0/off 关；坏值 fail loud', () => {
    expect(插件技能开着({})).toBe(false)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: '0' })).toBe(false)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'false' })).toBe(false)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'off' })).toBe(false)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'no' })).toBe(false)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: '1' })).toBe(true)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'true' })).toBe(true)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'on' })).toBe(true)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'yes' })).toBe(true)
    // 容忍 trim/大小写是**产品口径**：显式配置不该因为多一个空格就静默关掉
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: ' 1 ' })).toBe(true)
    expect(插件技能开着({ [PLUGIN_SKILLS_ENV]: 'TRUE' })).toBe(true)
    expect(() => 插件技能开着({ [PLUGIN_SKILLS_ENV]: '2' })).toThrow(/DALUO_PLUGIN_SKILLS/)
    expect(() => 插件技能开着({ [PLUGIN_SKILLS_ENV]: 'abc' })).toThrow(/DALUO_PLUGIN_SKILLS/)
  })
})

describe('插件包内 skills：路径变量与脚本（AC-23）', () => {
  it('[AC-23] ★ ${CLAUDE_PLUGIN_ROOT}/${WAVE_PLUGIN_ROOT} 展开到包根；resourceBase 是技能目录；加载不执行脚本', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'pkg', 'pkg', 'wave')
    const 标记 = join(根, 'script-ran')
    const 脚本 = join(包, 'scripts', 'ping.sh')
    await 写文件(脚本, `#!/bin/sh\ntouch "${标记}"\n`)
    await chmod(脚本, 0o755)
    // 再放一个 Node 脚本：它若被 require 会立刻写标记（证明「加载期不执行」不是只因为 .sh 跑不了）
    const cjs = join(包, 'scripts', 'side-effect.cjs')
    await 写文件(cjs, `require('node:fs').writeFileSync(${JSON.stringify(标记)}, 'x')\n`)
    const 技能目录 = await 写技能(
      包,
      'run',
      `---\nname: run\ndescription: CLAUDE=\${CLAUDE_PLUGIN_ROOT} WAVE=\${WAVE_PLUGIN_ROOT}\n---\n` +
        'CLAUDE="${CLAUDE_PLUGIN_ROOT}/scripts/ping.sh"\n' +
        'WAVE="${WAVE_PLUGIN_ROOT}/scripts/side-effect.cjs"\n',
    )

    const p = new PluginSkillProvider({ pluginsDir: 根 })
    const [c] = await 候选(p)
    const 真包 = await (await import('node:fs/promises')).realpath(包)
    expect(c!.description).toContain(`CLAUDE=${真包}`)
    expect(c!.description).toContain(`WAVE=${真包}`)
    expect(c!.description).not.toContain('${CLAUDE_PLUGIN_ROOT}')
    expect(c!.description).not.toContain('${WAVE_PLUGIN_ROOT}')
    const loaded = await p.get(c!, { cwd: '/tmp' })
    expect(loaded?.content).toContain(`${真包}/scripts/ping.sh`)
    expect(loaded?.content).toContain(`${真包}/scripts/side-effect.cjs`)
    expect(loaded?.content).not.toContain('${CLAUDE_PLUGIN_ROOT}')
    expect(loaded?.content).not.toContain('${WAVE_PLUGIN_ROOT}')
    expect(loaded?.resourceBase).toBe(技能目录)
    // 脚本可执行，但 list/get 阶段绝不该跑它
    expect((await stat(脚本)).mode & 0o111).not.toBe(0)
    expect(existsSync(标记), '加载阶段执行了脚本').toBe(false)
    expect(loaded?.content).toContain(`${真包}/scripts/side-effect.cjs`)
  })
})

describe('插件包内 skills：安全与限额（AC-24）', () => {
  it('[AC-24] ★ 越界软链跳过并点名；包内软链可读；超大文件跳过并点名', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'pkg', 'pkg')
    await 写技能(包, 'good', '---\nname: good\n---\n好\n')
    // 包内软链：允许
    const realDir = join(包, 'real-skill')
    await mkdir(realDir, { recursive: true })
    await writeFile(join(realDir, 'SKILL.md'), '---\nname: linked\n---\n包内软链\n', 'utf8')
    await mkdir(join(包, 'skills', 'linked'), { recursive: true })
    await symlink(join(realDir, 'SKILL.md'), join(包, 'skills', 'linked', 'SKILL.md'))
    // 越界软链：拒绝
    const 外部 = join(根, 'outside')
    await mkdir(外部, { recursive: true })
    await writeFile(join(外部, 'SKILL.md'), '---\nname: escape\n---\n不该读\n', 'utf8')
    await mkdir(join(包, 'skills', 'escape'), { recursive: true })
    await symlink(join(外部, 'SKILL.md'), join(包, 'skills', 'escape', 'SKILL.md'))
    // 超大文件：拒绝
    await mkdir(join(包, 'skills', 'big'), { recursive: true })
    await writeFile(join(包, 'skills', 'big', 'SKILL.md'), 'x'.repeat(PLUGIN_SKILL_MAX_BYTES + 1), 'utf8')

    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const list = await 候选(p)
    expect(list.map((c) => c.name).sort()).toEqual(['good', 'linked'])
    expect(warns.some((w) => w.includes('pkg') && w.includes('escape') && w.includes('越界'))).toBe(true)
    expect(warns.some((w) => w.includes('pkg') && w.includes('big') && w.includes('过大'))).toBe(true)
  })

  it('[AC-24] ★ 单次发现超过 200 条：只收前 200 条，并点名超限', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'many', 'many')
    for (let i = 0; i < PLUGIN_SKILL_MAX_SKILLS + 1; i += 1) {
      await 写技能(包, `s-${String(i).padStart(3, '0')}`, `---\nname: s-${i}\n---\n正文\n`)
    }
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const list = await 候选(p)
    expect(list).toHaveLength(PLUGIN_SKILL_MAX_SKILLS)
    expect(warns.some((w) => w.includes('超过') && w.includes(String(PLUGIN_SKILL_MAX_SKILLS)))).toBe(true)
  })
})

describe('插件包内 skills：更深的安全限额（AC-24）', () => {
  it('[AC-24] ★ 深度 ≤8 可收，9 层跳过并点名', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'deep', 'deep')
    const d8 = Array.from({ length: 8 }, (_, i) => `d${i + 1}`).join('/')
    const d9 = Array.from({ length: 9 }, (_, i) => `x${i + 1}`).join('/')
    await 写技能(包, d8, '---\nname: deep8\n---\n八层\n')
    await 写技能(包, d9, '---\nname: deep9\n---\n九层\n')
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const list = await 候选(p)
    expect(list.map((c) => c.name)).toEqual(['deep8'])
    expect(warns.some((w) => w.includes('最大深度'))).toBe(true)
  })

  it('[AC-24] ★ 硬链接指向包外：拒绝并点名（realpath 只能证明路径，证明不了 inode）', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'hard', 'hard')
    const 外部 = join(根, 'outside.md')
    await writeFile(外部, '---\nname: hard\n---\n包外内容\n', 'utf8')
    const 技能 = join(包, 'skills', 'hard')
    await mkdir(技能, { recursive: true })
    await link(外部, join(技能, 'SKILL.md'))
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    expect(await 候选(p)).toHaveLength(0)
    expect(warns.some((w) => w.includes('硬链接'))).toBe(true)
  })

  it('[AC-24] ★ plugins 条目数超过上限：只扫前 N 个，并置 complete:false（防十万空包）', async () => {
    const 根 = await 临时目录()
    for (let i = 0; i <= PLUGIN_SKILL_MAX_PACKAGES; i += 1) {
      await 建包(根, `p-${String(i).padStart(4, '0')}`, `name-${i}`)
    }
    // 超限后的最后一个包里放有效技能：必须不出现
    const 最后 = join(根, `p-${String(PLUGIN_SKILL_MAX_PACKAGES).padStart(4, '0')}`)
    await 写技能(最后, 'late', '---\nname: late\n---\n不该出现\n')
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const r = await p.list({ cwd: 根 })
    expect('candidates' in r ? r.candidates : r).toHaveLength(0)
    expect('candidates' in r ? r.complete : true).toBe(false)
    expect(warns.some((w) => w.includes('条目数超过'))).toBe(true)
  })

  it('[AC-24] ★ 目录数超过上限：停止遍历并点名（防无界 IO）', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'many-dirs', 'many-dirs')
    for (let i = 0; i <= PLUGIN_SKILL_MAX_DIRS; i += 1) {
      await mkdir(join(包, 'skills', `d-${String(i).padStart(4, '0')}`), { recursive: true })
    }
    // 超限后的目录里放一条有效技能：必须**不出现**（证明不是只 warn 然后继续扫）
    await writeFile(
      join(包, 'skills', `d-${String(PLUGIN_SKILL_MAX_DIRS).padStart(4, '0')}`, 'SKILL.md'),
      '---\nname: after-cap\n---\n不该出现\n',
      'utf8',
    )
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    const r = await p.list({ cwd: 根 })
    expect('candidates' in r ? r.candidates : r).toHaveLength(0)
    expect('candidates' in r ? r.complete : true, '超限截断必须声明发现不完整').toBe(false)
    expect(warns.some((w) => w.includes('目录数超过'))).toBe(true)
  })

  it('[AC-24] ★ manifest 软链指向包外：跳过并点名（不读包外 manifest）', async () => {
    const 根 = await 临时目录()
    const 包 = join(根, 'bad')
    await mkdir(join(包, '.wave-plugin'), { recursive: true })
    const 外部 = join(根, 'outside-manifest.json')
    await writeFile(外部, JSON.stringify({ name: 'outside' }), 'utf8')
    await symlink(外部, join(包, '.wave-plugin', 'plugin.json'))
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    expect(await 候选(p)).toHaveLength(0)
    expect(warns.some((w) => w.includes('manifest 越界'))).toBe(true)
  })
})

describe('插件包内 skills：名称/二进制与资源耗尽（AC-24/AC-28）', () => {
  it('[AC-24] ★ 技能名含控制字符或正文是二进制/NUL：跳过并点名', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'bad', 'bad')
    const esc = await 写技能(包, 'esc', '---\nname: bad\u001b[31m\n---\n正文\n')
    const bin = await 写技能(包, 'bin', '\u0000\u0001\u0002binary')
    expect(esc.endsWith('esc')).toBe(true)
    expect(bin.endsWith('bin')).toBe(true)
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    expect(await 候选(p)).toHaveLength(0)
    expect(warns.some((w) => w.includes('技能名非法'))).toBe(true)
    expect(warns.some((w) => w.includes('二进制'))).toBe(true)
  })

  it('[AC-28] ★ 256KB 内的大量空行块标量：解析线性完成，不冻住事件循环', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'slow', 'slow')
    // 旧实现每个空行都 lines.slice().find() ⇒ O(n²)；50k 空行约 50KB，远低于 256KB 上限
    const body = `---\ndescription: >\n${'\n'.repeat(50_000)}  x\n---\n正文\n`
    await 写技能(包, 'slow', body)
    const p = new PluginSkillProvider({ pluginsDir: 根 })
    const 开始 = performance.now()
    const list = await 候选(p)
    const 耗时 = performance.now() - 开始
    expect(list.map((c) => c.name)).toEqual(['slow'])
    expect(耗时, `解析耗时 ${耗时.toFixed(0)}ms（旧实现会到秒级/更久）`).toBeLessThan(1_500)
  })

  it('[AC-28] ★ skills 只读 manifest 元数据：不碰 hooks/commands（它们可能是目录/FIFO/巨型文件）', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'meta', 'meta')
    await 写技能(包, 'ok', '---\nname: ok\n---\n正文\n')
    // hooks.json 是目录：完整读包会得到 "hooks.json 读不了"；仅元数据必须完全不读
    await mkdir(join(包, 'hooks', 'hooks.json'), { recursive: true })
    await mkdir(join(包, 'commands'), { recursive: true })
    const 元 = 读插件包(包, { manifestPaths: ['.claude-plugin/plugin.json'], 仅元数据: true })
    expect(元?.name).toBe('meta')
    expect(元?.warnings).toEqual([])
    expect(元?.commands).toEqual([])
    expect(元?.shellHooks).toEqual([])
    // 完整读包（mods 面）仍会尝试 hooks 并记一条 warning（证明这条分支真的存在）
    const 全 = 读插件包(包)
    expect(全?.warnings.some((w) => w.includes('hooks.json'))).toBe(true)
  })

  it('[AC-28] ★ 超大 manifest：拒绝并点名（不把巨型 JSON 读进内存）', async () => {
    const 根 = await 临时目录()
    const 包 = join(根, 'huge')
    await mkdir(join(包, '.claude-plugin'), { recursive: true })
    await writeFile(join(包, '.claude-plugin', 'plugin.json'), `{"name":"huge","pad":"${'x'.repeat(300_000)}"}`, 'utf8')
    const warns: string[] = []
    const p = new PluginSkillProvider({ pluginsDir: 根, warn: (m) => warns.push(m) })
    expect(await 候选(p)).toHaveLength(0)
    expect(warns.some((w) => w.includes('过大'))).toBe(true)
  })
})

describe('插件包内 skills：生命周期（AC-25）', () => {
  it('[AC-25] ★ 删除后下一次 list 消失；旧候选 get 返回 undefined；放回后恢复', async () => {
    const 根 = await 临时目录()
    const 包 = await 建包(根, 'p', 'p')
    const 技能 = await 写技能(包, 'tmp', '---\nname: tmp\ndescription: 在\n---\n正文\n')
    const p = new PluginSkillProvider({ pluginsDir: 根 })
    const [first] = await 候选(p)
    expect(first?.name).toBe('tmp')
    expect((await p.get(first!, { cwd: '/tmp' }))?.content).toBe('正文')

    await rm(join(技能, 'SKILL.md'))
    // 还没重新 list：旧候选也不能悬空
    expect(await p.get(first!, { cwd: '/tmp' })).toBeUndefined()
    expect(await 候选(p)).toHaveLength(0)

    await writeFile(join(技能, 'SKILL.md'), '---\nname: tmp\n---\n回来了\n', 'utf8')
    expect((await 候选(p)).map((c) => c.name)).toEqual(['tmp'])

    await rm(包, { recursive: true, force: true })
    expect(await 候选(p)).toHaveLength(0)
  })
})

describe('插件包内 skills：无 skills 的插件零变化（AC-27）', () => {
  it('[AC-27] ★ 官方 code-modernization 夹具（只有 hooks/commands/mods）开关开/关都零技能', async () => {
    const 根 = await 临时目录()
    const plugins = join(根, 'plugins')
    await mkdir(plugins, { recursive: true })
    await cp(new URL('./fixtures/plugins/code-modernization', import.meta.url), join(plugins, 'code-modernization'), {
      recursive: true,
    })

    const 关 = new SkillRegistry({ warn: () => {} })
    关.registerProvider(new FileSystemSkillProvider({ cwd: 根, home: 根, configHome: join(根, 'cfg') }))
    const 关列表 = await 关.list({ cwd: 根 })

    const warns: string[] = []
    const 开 = new SkillRegistry({ warn: (m) => warns.push(m) })
    开.registerProvider(new FileSystemSkillProvider({ cwd: 根, home: 根, configHome: join(根, 'cfg') }))
    开.registerProvider(new PluginSkillProvider({ pluginsDir: plugins, warn: (m) => warns.push(m) }))
    const 开列表 = await 开.list({ cwd: 根 })

    expect(开列表).toEqual(关列表)
    expect(开列表).toHaveLength(0)
    expect(warns).toEqual([])
  })
})
