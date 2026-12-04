/**
 * 条件规则（`spec/project-docs.md` 决策 9 / `AC-19`、`AC-20`）：frontmatter `paths` 命中才注入、
 * 读或写都触发、走动态块、排除模式生效、切过目录后相对路径不再解析。
 */
import { describe, expect, it } from 'vitest'

import {
  conditionalDocParts, conditionalRulesFor, parseRuleFrontmatter, renderConditionalRulesBlock,
} from '../../src/agent/project-docs-conditional.ts'
import { READ_FILE, WRITE_FILE, EDIT } from '../../src/agent/tools/names.ts'
import type { ProjectDocsFs } from '../../src/agent/project-docs-fs.ts'
import { dirname, join } from 'node:path'

const HOME = '/home/u'

function fakeFs(files: Readonly<Record<string, string>>, dirs: readonly string[] = []): ProjectDocsFs {
  const allDirs = new Set<string>(dirs)
  for (const p of Object.keys(files)) {
    let cur = dirname(p)
    for (;;) {
      allDirs.add(cur)
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  return {
    platform: () => 'linux',
    root: () => '/',
    home: () => HOME,
    readFile: (p) => files[p] ?? null,
    readdir: (p) => {
      if (!allDirs.has(p)) return null
      const prefix = `${p}/`
      const names = new Set<string>()
      for (const f of [...Object.keys(files), ...[...allDirs].filter((d) => d.startsWith(prefix))]) {
        if (!f.startsWith(prefix)) continue
        const rest = f.slice(prefix.length)
        if (rest === '' || rest.includes('/')) continue
        names.add(rest)
      }
      return [...names].map((name) => ({ name, isDirectory: allDirs.has(join(p, name)), isFile: join(p, name) in files, isSymlink: false }))
    },
    lstat: (p) => (p in files
      ? { name: '', isDirectory: false, isFile: true, isSymlink: false }
      : allDirs.has(p) ? { name: '', isDirectory: true, isFile: false, isSymlink: false } : null),
    realpath: (p) => (p in files || allDirs.has(p) ? p : null),
    exists: (p) => p in files || allDirs.has(p),
    statSize: (p) => (p in files ? Buffer.byteLength(files[p]!, 'utf8') : null),
  }
}

const 规则 = (paths: string | string[], body = '规则正文') =>
  `---\nname: r\n${Array.isArray(paths) ? `paths: [${paths.join(', ')}]` : `paths:\n  - ${paths}`}\n---\n\n${body}`

function 调用(toolName: string, path: string, output: unknown = { content: 'ok' }) {
  return { toolName, input: { path }, output }
}

describe('frontmatter 解析', () => {
  it('行内数组与块列表都认；没有 paths ⇒ undefined（那是无条件规则）', () => {
    expect(parseRuleFrontmatter(规则(['src/**/*.ts', 'lib/**']))?.globs).toEqual(['src/**/*.ts', 'lib/**'])
    expect(parseRuleFrontmatter(规则('src/**'))?.globs).toEqual(['src/**'])
    expect(parseRuleFrontmatter('---\nname: x\n---\n正文')).toBeUndefined()
    expect(parseRuleFrontmatter('没有 frontmatter')).toBeUndefined()
  })
})

describe('条件规则命中', () => {
  it('[AC-19] ★ 命中路径才注入：读 src/a.ts 出现，读 docs/a.md 不出现', () => {
    const fs = fakeFs({
      '/repo/.claude/rules/ts.md': 规则('src/**/*.ts'),
      '/repo/src/a.ts': 'x',
      '/repo/docs/a.md': 'y',
    })
    const 命中 = conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/src/a.ts')] })
    expect(命中.rules.map((r) => r.path)).toEqual(['/repo/.claude/rules/ts.md'])
    const 不命中 = conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/docs/a.md')] })
    expect(不命中.rules).toEqual([])
  })

  it('[AC-19] ★ 写/编辑也算触碰（规则管「该怎么改」，改之前就该知道）', () => {
    const fs = fakeFs({ '/repo/.claude/rules/ts.md': 规则('src/**/*.ts'), '/repo/src/a.ts': 'x' })
    for (const tool of [WRITE_FILE, EDIT]) {
      const r = conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(tool, '/repo/src/a.ts')] })
      expect(r.rules).toHaveLength(1)
    }
  })

  it('[AC-20] ★ 同一规则在本轮只出现一次；没有触碰历史就不注入（压缩后自然消失）', () => {
    const fs = fakeFs({ '/repo/.claude/rules/ts.md': 规则('src/**') })
    const calls = [
      调用(READ_FILE, '/repo/src/a.ts'),
      调用(EDIT, '/repo/src/a.ts'),
      调用(WRITE_FILE, '/repo/src/b.ts'),
    ]
    const r = conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls })
    expect(r.rules).toHaveLength(1)
    expect(conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [] }).rules).toEqual([])
  })

  it('排除模式对条件规则同样生效；切过目录后相对路径不再解析', () => {
    const fs = fakeFs({ '/repo/.claude/rules/ts.md': 规则('src/**') })
    const calls = [调用(READ_FILE, '/repo/src/a.ts')]
    expect(conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls, excludes: ['/repo/.claude/rules/*.md'] }).rules).toEqual([])
    expect(conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, 'src/a.ts')], 切过目录: true }).rules).toEqual([])
  })

  it('无条件规则（没有 paths）不会走条件通道', () => {
    const fs = fakeFs({ '/repo/.claude/rules/plain.md': '---\nname: p\n---\n普通规则' })
    expect(conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/a.ts')] }).rules).toEqual([])
  })

  it('渲染：空结果不出块；命中后带头与出处', () => {
    expect(renderConditionalRulesBlock({ rules: [], 没放下: [] })).toBeUndefined()
    const fs = fakeFs({ '/repo/.claude/rules/ts.md': 规则('src/**', '必须用 tsx 跑') })
    const parts = conditionalDocParts({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/src/a.ts')] })
    expect(parts).toHaveLength(1)
    expect(parts[0]!.kind).toBe('project-rules')
    expect(parts[0]!.text).toContain('按路径生效')
    expect(parts[0]!.text).toContain('/repo/.claude/rules/ts.md')
    expect(parts[0]!.text).toContain('必须用 tsx 跑')
  })
})

describe('条件通道的判界与递归（对抗回归）', () => {
  it('[AC-24] ★ rules 目录是软链接指向工作区外：整个目录不读', () => {
    const fs = fakeFs({
      '/repo/.git/HEAD': 'ref: refs/heads/main',
      '/outside/rules/cond.md': 规则('**', 'EXTERNAL-COND'),
    }, ['/repo/.git'])
    // 把 /repo/.claude/rules 指到 /outside/rules
    fs.readdir = ((orig) => (p: string) => (p === '/repo/.claude/rules' ? [{ name: 'cond.md', isDirectory: false, isFile: true, isSymlink: false }] : orig(p)))(fs.readdir)
    fs.realpath = ((orig) => (p: string) => (p === '/repo/.claude/rules' ? '/outside/rules' : orig(p)))(fs.realpath)
    fs.readFile = ((orig) => (p: string) => (p === '/repo/.claude/rules/cond.md' ? 规则('**', 'EXTERNAL-COND') : orig(p)))(fs.readFile)
    const r = conditionalRulesFor({
      cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/src/a.ts')],
    })
    expect(r.rules).toEqual([])
  })

  it('[AC-28] ★ 条件规则在 rules 子目录里也要递归加载', () => {
    const fs = fakeFs({
      '/repo/.claude/rules/sub/c.md': 规则('src/**', 'NESTED-COND'),
    })
    const r = conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/src/a.ts')] })
    expect(r.rules.map((x) => x.content)).toContain('NESTED-COND')
  })

  it('软链接指向工作区内的规则文件仍可读（只拦越界）', () => {
    const fs = fakeFs({
      '/repo/real/c.md': 规则('src/**', 'REAL'),
    }, ['/repo/real'])
    fs.readdir = ((orig) => (p: string) => (p === '/repo/.claude/rules'
      ? [{ name: 'c.md', isDirectory: false, isFile: false, isSymlink: true }]
      : orig(p)))(fs.readdir)
    fs.lstat = ((orig) => (p: string) => (p === '/repo/.claude/rules/c.md'
      ? { name: '', isDirectory: false, isFile: true, isSymlink: true }
      : orig(p)))(fs.lstat)
    fs.realpath = ((orig) => (p: string) => (p === '/repo/.claude/rules/c.md' ? '/repo/real/c.md' : orig(p)))(fs.realpath)
    fs.readFile = ((orig) => (p: string) => (p === '/repo/real/c.md' || p === '/repo/.claude/rules/c.md' ? 规则('src/**', 'REAL') : orig(p)))(fs.readFile)
    const r = conditionalRulesFor({ cwd: '/repo', fs, env: {}, calls: [调用(READ_FILE, '/repo/src/a.ts')] })
    expect(r.rules.map((x) => x.content)).toContain('REAL')
  })
})
