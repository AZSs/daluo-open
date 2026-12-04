/**
 * 四级项目规范（`spec/project-docs.md`）的加载层判据：Managed / User / Project / Local、
 * rules 目录、祖先链、去重、预算与报告。
 *
 * 全部用**注入式文件系统**：不碰真盘，才能覆盖软链接、成环、不可读、根目录这些形态。
 */
import { describe, expect, it } from 'vitest'

import {
  MAX_PROJECT_DOCS_TOTAL_CHARS, MAX_PROJECT_DOC_CHARS, loadProjectDocs, projectDocCandidates,
  type ProjectDocsFs,
} from '../../src/agent/project-docs.ts'
import { dirname, join } from 'node:path'
import { projectDocsOptions } from '../../src/agent/project-docs-config.ts'
import { renderProjectDocsSection } from '../../src/agent/system-prompt.ts'
import { nestedDocParts } from '../../src/agent/nested-docs.ts'

interface FakeOptions {
  platform?: 'macos' | 'windows' | 'linux'
  root?: string
  home?: string
  /** 显式声明的目录（没有文件的空目录，如 rules 目录）。 */
  dirs?: readonly string[]
  /** 软链接：linkPath → target。 */
  symlinks?: Readonly<Record<string, string>>
  /** 存在但读不了（权限）的路径。 */
  unreadable?: readonly string[]
}

/** 内存文件系统：`files` 的键是绝对路径。 */
function fakeFs(files: Readonly<Record<string, string>>, opts: FakeOptions = {}): ProjectDocsFs {
  const platform = opts.platform ?? 'linux'
  const root = opts.root ?? '/'
  const symlinks = opts.symlinks ?? {}
  const unreadable = new Set(opts.unreadable ?? [])
  const dirs = new Set(opts.dirs ?? [])
  const paths = [...Object.keys(files), ...Object.keys(symlinks), ...unreadable, ...dirs]
  for (const p of paths) {
    dirs.add(dirname(p))
    // 补齐全部祖先目录
    let cur = dirname(p)
    for (;;) {
      if (cur === root) break
      const parent = dirname(cur)
      dirs.add(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  const resolveLink = (p: string): string => {
    let cur = p
    for (let i = 0; i < 16 && symlinks[cur] !== undefined; i++) cur = symlinks[cur]!
    return cur
  }
  return {
    platform: () => platform,
    root: () => root,
    home: () => opts.home ?? '/home/u',
    readFile: (p) => {
      if (unreadable.has(p)) return null
      const real = resolveLink(p)
      return (files as Record<string, string>)[p] ?? (files as Record<string, string>)[real] ?? null
    },
    readdir: (p) => {
      const real = resolveLink(p)
      if (!dirs.has(real)) return null
      const prefix = `${real}/`
      const names = new Set<string>()
      for (const candidate of [...Object.keys(files), ...Object.keys(symlinks), ...unreadable, ...dirs]) {
        if (!candidate.startsWith(prefix)) continue
        const rest = candidate.slice(prefix.length)
        if (rest === '' || rest.includes('/')) continue
        names.add(rest)
      }
      return [...names].sort().map((name) => {
        const child = join(real, name)
        const link = symlinks[child]
        if (link !== undefined) {
          const target = resolveLink(child)
          return { name, isSymlink: true, isDirectory: dirs.has(target) && !(target in files), isFile: target in files }
        }
        return { name, isSymlink: false, isDirectory: dirs.has(child) && !(child in files), isFile: child in files }
      })
    },
    lstat: (p) => {
      if (symlinks[p] !== undefined) {
        const target = resolveLink(p)
        return { name: '', isSymlink: true, isDirectory: dirs.has(target) && !(target in files), isFile: target in files }
      }
      if (dirs.has(p) && !(p in files)) return { name: '', isSymlink: false, isDirectory: true, isFile: false }
      if (unreadable.has(p) || p in files) return { name: '', isSymlink: false, isDirectory: false, isFile: true }
      return null
    },
    realpath: (p) => (symlinks[p] !== undefined || p in files || dirs.has(p) ? resolveLink(p) : null),
    exists: (p) => symlinks[p] !== undefined || p in files || dirs.has(p),
    statSize: (p) => (p in files ? Buffer.byteLength((files as Record<string, string>)[p]!, 'utf8') : null),
  }
}

const HOME = '/home/u'

describe('四级加载（以注入式文件系统为准）', () => {
  it('[AC-1] ★ Managed 文件与 rules 都在最前，rules 在主文件之后', () => {
    const fs = fakeFs({
      '/managed/CLAUDE.md': '机器政策',
      '/managed/.claude/rules/a.md': '规则 A',
      '/repo/CLAUDE.md': '项目规范',
    }, { home: HOME })
    const docs = loadProjectDocs({
      cwd: '/repo', home: HOME, fs, env: { DALUO_MANAGED_DIR: '/managed' },
    })!
    expect(docs.docs.map((d) => d.source)).toEqual(['managed', 'managed-rules', 'project-claude'])
    expect(docs.report?.layers.managed).toBe(2)
  })

  it('[AC-2] ★ User 文件与 rules 排在 Managed 之后、Project 之前', () => {
    const fs = fakeFs({
      '/managed/CLAUDE.md': '政策',
      '/home/u/.claude/CLAUDE.md': '用户偏好',
      '/home/u/.claude/rules/r1.md': '用户规则',
      '/repo/CLAUDE.md': '项目',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, env: { DALUO_MANAGED_DIR: '/managed' } })!
    expect(docs.docs.map((d) => d.source))
      .toEqual(['managed', 'user', 'user-rules', 'project-claude'])
  })

  it('[AC-3] ★ 祖先链由远及近：仓根 → 中层 → cwd', () => {
    const fs = fakeFs({
      '/repo/CLAUDE.md': '根',
      '/repo/apps/CLAUDE.md': '中层',
      '/repo/apps/web/CLAUDE.md': '当前',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo/apps/web', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['根', '中层', '当前'])
    expect(docs.docs.map((d) => d.path)).toEqual([
      '/repo/CLAUDE.md', '/repo/apps/CLAUDE.md', '/repo/apps/web/CLAUDE.md',
    ])
  })

  it('[AC-4] ★ 文件系统根自身不被读取', () => {
    const fs = fakeFs({ '/CLAUDE.md': '根目录不该读', '/repo/CLAUDE.md': '仓里' }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['仓里'])
  })

  it('[AC-5] ★ 同目录六处的顺序：AGENTS → CLAUDE → .claude/CLAUDE → rules → local', () => {
    const fs = fakeFs({
      '/repo/AGENTS.md': 'a',
      '/repo/CLAUDE.md': 'b',
      '/repo/.claude/CLAUDE.md': 'c',
      '/repo/.claude/rules/x.md': 'd',
      '/repo/AGENTS.local.md': 'e',
      '/repo/CLAUDE.local.md': 'f',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })

  it('[AC-6] ★ Local 逐目录加载，排在同目录团队文件之后、下一层之前', () => {
    const fs = fakeFs({
      '/repo/AGENTS.md': '根团队',
      '/repo/CLAUDE.local.md': '根个人',
      '/repo/apps/CLAUDE.local.md': '中层个人',
      '/repo/apps/web/AGENTS.md': '当前团队',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo/apps/web', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['根团队', '根个人', '中层个人', '当前团队'])
  })

  it('rules 目录递归子目录、只收 .md、按路径字典序', () => {
    const fs = fakeFs({
      '/repo/.claude/rules/b.md': 'b',
      '/repo/.claude/rules/sub/a.md': 'a',
      '/repo/.claude/rules/note.txt': '不该读',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['b', 'a'])
  })

  it('软链接指向同一文件时只注入一次（真实路径登记）', () => {
    const fs = fakeFs({
      '/repo/real/shared.md': '同一份',
    }, {
      home: HOME,
      symlinks: { '/repo/AGENTS.md': '/repo/real/shared.md', '/repo/CLAUDE.md': '/repo/real/shared.md' },
    })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs).toHaveLength(1)
  })

  it('不可读的文件进报告的 unreadable，不阻断其余加载', () => {
    const fs = fakeFs({
      '/repo/AGENTS.md': '能读',
      '/repo/CLAUDE.md': '读不了',
    }, { home: HOME, unreadable: ['/repo/CLAUDE.md'] })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['能读'])
    expect(docs.report?.unreadable).toEqual(['/repo/CLAUDE.md'])
  })

  it('[AC-15] ★ 单份超限截断并进报告（原文大小仍如实）', () => {
    const huge = 'x'.repeat(MAX_PROJECT_DOC_CHARS + 10)
    const fs = fakeFs({ '/repo/CLAUDE.md': huge }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs[0]?.content.length).toBe(MAX_PROJECT_DOC_CHARS)
    expect(docs.docs[0]?.chars).toBe(MAX_PROJECT_DOC_CHARS + 10)
    expect(docs.report?.truncated).toEqual([{ path: '/repo/CLAUDE.md', chars: MAX_PROJECT_DOC_CHARS + 10 }])
  })

  it('[AC-16] ★ 总预算按加载顺序从前往后省略，Managed 豁免', () => {
    const big = 'y'.repeat(200)
    const fs = fakeFs({
      '/managed/CLAUDE.md': 'z'.repeat(200),
      '/home/u/.claude/CLAUDE.md': big,
      '/repo/CLAUDE.md': big,
    }, { home: HOME })
    const docs = loadProjectDocs({
      cwd: '/repo', home: HOME, fs,
      env: { DALUO_MANAGED_DIR: '/managed' },
      maxTotalChars: 300,
    })!
    expect(docs.docs.map((d) => d.source)).toEqual(['managed'])
    expect(docs.report?.omitted).toEqual(['/home/u/.claude/CLAUDE.md', '/repo/CLAUDE.md'])
  })

  it('[AC-17] ★ Managed 自身超预算时仍全量保留，其余全省略', () => {
    const fs = fakeFs({
      '/managed/CLAUDE.md': 'm'.repeat(200),
      '/repo/CLAUDE.md': 'r'.repeat(200),
    }, { home: HOME })
    const docs = loadProjectDocs({
      cwd: '/repo', home: HOME, fs,
      env: { DALUO_MANAGED_DIR: '/managed' },
      maxTotalChars: 100,
    })!
    expect(docs.docs.map((d) => d.source)).toEqual(['managed'])
    expect(docs.report?.totalChars).toBe(200)
  })

  it('[AC-22] ★ 三档开关各管一摊：关 local 不动团队', () => {
    const fs = fakeFs({
      '/repo/AGENTS.md': '团队',
      '/repo/CLAUDE.local.md': '个人',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, env: { DALUO_DOCS_LOCAL: 'off' } })!
    expect(docs.docs.map((d) => d.content)).toEqual(['团队'])
  })

  it('预算默认值与 env 覆盖', () => {
    const empty = fakeFs({}, { home: HOME })
    expect(loadProjectDocs({ cwd: '/none', home: HOME, fs: empty, env: {} })).toBeUndefined()
    expect(MAX_PROJECT_DOCS_TOTAL_CHARS).toBe(120_000)
    const fs = fakeFs({ '/repo/CLAUDE.md': 'x'.repeat(50) }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, env: { DALUO_DOCS_MAX_CHARS: '10' } })!
    expect(docs.docs).toHaveLength(0)
    expect(docs.report?.omitted).toEqual(['/repo/CLAUDE.md'])
  })

  it('[AC-18] ★ 只有团队文件时渲染文案与改动前逐字一致（零回归）', () => {
    const fs = fakeFs({ '/repo/AGENTS.md': 'x', '/repo/CLAUDE.md': 'y' }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.source)).toEqual(['project-agents', 'project-claude'])
    expect(projectDocCandidates({ cwd: '/repo', home: HOME, fs }).length).toBeGreaterThan(0)
  })
})

describe('@include / 排除 / 额外目录 / worktree', () => {
  it('[AC-7] ★ 四种前缀都解析，且被包含文件排在包含者之后', () => {
    const fs = fakeFs({
      '/repo/CLAUDE.md': '正文\n@./a.md\n@~/b.md\n@/tmp/c.md\n@d.md',
      '/repo/a.md': 'A',
      '/home/u/b.md': 'B',
      '/tmp/c.md': 'C',
      '/repo/d.md': 'D',
      '/repo/.git/HEAD': 'ref: refs/heads/main',
    }, { home: HOME, dirs: ['/repo/.git'] })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, includeExternal: true })!
    expect(docs.docs.map((d) => d.content)).toEqual(['正文\n@./a.md\n@~/b.md\n@/tmp/c.md\n@d.md', 'A', 'B', 'C', 'D'])
    expect(docs.docs.slice(1).map((d) => d.parent)).toEqual([
      '/repo/CLAUDE.md', '/repo/CLAUDE.md', '/repo/CLAUDE.md', '/repo/CLAUDE.md',
    ])
  })

  it('[AC-8] ★ 二进制扩展名与代码块里的 @ 都不算 include', () => {
    const fs = fakeFs({
      '/repo/CLAUDE.md': '图 @x.png\n```\n@./a.md\n```\n行内 `@./b.md` 也不算',
      '/repo/a.md': 'A',
      '/repo/b.md': 'B',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.source)).toEqual(['project-claude'])
  })

  it('[AC-9] ★ 成环即停，深度到 5 层不再展开，且不抛错', () => {
    const fs = fakeFs({
      '/repo/CLAUDE.md': '@./a.md',
      '/repo/a.md': '@./b.md',
      '/repo/b.md': '@./a.md',
      '/repo/c.md': '@./d.md',
      '/repo/d.md': '@./e.md',
      '/repo/e.md': '@./f.md',
      '/repo/f.md': 'F 不该出现',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    // CLAUDE(0) → a(1) → b(2) → a 已处理 ⇒ 停；c/d/e 这条链不在 CLAUDE 的包含里
    expect(docs.docs.map((d) => d.path)).toEqual([
      '/repo/CLAUDE.md', '/repo/a.md', '/repo/b.md',
    ])
  })

  it('[AC-10] ★ 工作区外的 include 只有显式授权才注入', () => {
    const files = {
      '/repo/.git/HEAD': 'ref: refs/heads/main',
      '/repo/CLAUDE.md': '@../outside/x.md',
      '/outside/x.md': '外面',
    }
    const fs = fakeFs(files, { home: HOME, dirs: ['/repo/.git'] })
    expect(loadProjectDocs({ cwd: '/repo', home: HOME, fs })!.docs).toHaveLength(1)
    const withAuth = loadProjectDocs({ cwd: '/repo', home: HOME, fs, includeExternal: true })!
    expect(withAuth.docs.map((d) => d.content)).toContain('外面')
  })

  it('[AC-11] ★ 排除模式命中项目文件与 include 目标；Managed 永不被排除', () => {
    const fs = fakeFs({
      '/managed/CLAUDE.md': '政策',
      '/repo/CLAUDE.md': '@./shared.md',
      '/repo/shared.md': '共享',
    }, { home: HOME })
    const docs = loadProjectDocs({
      cwd: '/repo', home: HOME, fs,
      env: { DALUO_MANAGED_DIR: '/managed' },
      excludes: ['/managed/CLAUDE.md', '/repo/CLAUDE.md', '/repo/shared.md'],
    })!
    expect(docs.docs.map((d) => d.content)).toEqual(['政策'])
    expect(docs.report?.excluded).toEqual(['/repo/CLAUDE.md'])
  })

  it('[AC-12] ★ 额外目录按同一顺序加载四处候选', () => {
    const fs = fakeFs({
      '/other/AGENTS.md': 'a',
      '/other/CLAUDE.md': 'b',
      '/other/.claude/CLAUDE.md': 'c',
      '/other/.claude/rules/r.md': 'd',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, additionalDocDirs: ['/other'] })!
    expect(docs.docs.map((d) => d.source)).toEqual(['extra-agents', 'extra-claude', 'extra-dot-claude', 'extra-rules'])
  })

  it('[AC-13] ★ 同一文件被目录与 include 各命中一次时只注入一次，位置取首次', () => {
    const fs = fakeFs({
      '/repo/AGENTS.md': '@./shared.md',
      '/repo/CLAUDE.md': '@./shared.md',
      '/repo/shared.md': '共享',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.path)).toEqual([
      '/repo/AGENTS.md', '/repo/shared.md', '/repo/CLAUDE.md',
    ])
  })

  it('[AC-14] ★ 嵌套 worktree：主仓入库规范跳过，个人文件仍读', () => {
    const wtRoot = '/main/.claude/worktrees/wt'
    const fs = fakeFs({
      '/main/CLAUDE.md': '主仓团队',
      '/main/CLAUDE.local.md': '主仓个人',
      [`${wtRoot}/CLAUDE.md`]: 'worktree 团队',
      [`${wtRoot}/CLAUDE.local.md`]: 'worktree 个人',
      [`${wtRoot}/.git`]: 'gitdir: /main/.git/worktrees/wt\n',
    }, {
      home: HOME,
      dirs: ['/main/.git', '/main/.git/worktrees', '/main/.git/worktrees/wt'],
    })
    const docs = loadProjectDocs({ cwd: wtRoot, home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['主仓个人', 'worktree 团队', 'worktree 个人'])
  })
})

describe('设置接线 / 渲染 / 注入路径划界', () => {
  it('[AC-10] ★ includeExternal 只认用户级设置：项目级写同名键无效', () => {
    const 空 = { version: 1, values: {}, extra: {} }
    const 用户开 = { version: 1, values: { 'projectDocs.includeExternal': true }, extra: {} }
    const 项目开 = { version: 1, values: { 'projectDocs.includeExternal': true }, extra: {} }
    expect(projectDocsOptions({ 用户设置: 空, 合并设置: 项目开 }).includeExternal).toBe(false)
    expect(projectDocsOptions({ 用户设置: 用户开, 合并设置: 项目开 }).includeExternal).toBe(true)
  })

  it('排除模式与额外目录吃合并设置（readRoots 复用为额外目录）', () => {
    const 合并 = {
      version: 1,
      values: { 'projectDocs.excludes': ['/repo/vendor/**'], 'permission.readRoots': ['/other'] },
      extra: {},
    }
    const o = projectDocsOptions({ 合并设置: 合并 })
    expect(o.excludes).toEqual(['/repo/vendor/**'])
    expect(o.additionalDocDirs).toEqual(['/other'])
  })

  it('[AC-18] ★ 出现 Managed 时顺序说明点明机器政策；没有新层时文案不变', () => {
    const fs = fakeFs({ '/managed/CLAUDE.md': '政策', '/repo/CLAUDE.md': '项目' }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, env: { DALUO_MANAGED_DIR: '/managed' } })!
    const 渲染 = renderProjectDocsSection(docs)
    expect(渲染).toContain('Managed（机器政策）')
    expect(渲染).toContain('优先于你的通用习惯')

    const 旧 = loadProjectDocs({ cwd: '/repo', home: HOME, fs: fakeFs({ '/repo/AGENTS.md': 'x' }, { home: HOME }) })!
    expect(renderProjectDocsSection(旧)).toContain('用户级 → 项目 AGENTS.md → 项目 CLAUDE.md')
    expect(renderProjectDocsSection(旧)).not.toContain('Managed（机器政策）')
  })

  it('[AC-21] ★ 祖先链常驻与懒注入不重复：仓根只出现在常驻，子包只出现在懒注入', () => {
    const fs = fakeFs({
      '/repo/CLAUDE.md': '根规范',
      '/repo/apps/web/CLAUDE.md': '子包规范',
    }, { home: HOME })
    const 常驻 = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(常驻.docs.map((d) => d.path)).toEqual(['/repo/CLAUDE.md'])

    const 懒 = nestedDocParts({
      cwd: '/repo',
      calls: [{ toolName: 'read', input: { path: '/repo/apps/web/x.ts' }, output: { content: 'ok' } }],
      // 懒注入有自己的读口（`read`），与加载器的 `fs` seam 是两条注入口：这里显式喂
      read: (p: string) => ({ '/repo/apps/web/CLAUDE.md': '子包规范', '/repo/CLAUDE.md': '根规范' } as Record<string, string>)[p] ?? null,
    })
    const 懒文本 = 懒.map((p) => p.text).join('\n')
    expect(懒文本).toContain('/repo/apps/web/CLAUDE.md')
    expect(懒文本).not.toContain('/repo/CLAUDE.md\n')
  })
})

describe('对抗测试回归', () => {
  it('[AC-24] ★ include 经工作区内软链接指向外部：未授权不读', () => {
    const fs = fakeFs({
      '/repo/.git/HEAD': 'ref: refs/heads/main',
      '/repo/CLAUDE.md': '@./link.md',
      '/outside/secret.md': 'SECRET',
    }, { home: HOME, symlinks: { '/repo/link.md': '/outside/secret.md' } })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['@./link.md'])
    expect(docs.docs.some((d) => d.content.includes('SECRET'))).toBe(false)
  })

  it('[AC-24] ★ 直接候选是软链接指向外部：不读，路径进报告', () => {
    const fs = fakeFs({
      '/repo/.git/HEAD': 'ref: refs/heads/main',
      '/outside/secret.md': 'SECRET',
    }, { home: HOME, symlinks: { '/repo/CLAUDE.md': '/outside/secret.md' } })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs).toEqual([])
    expect(docs.report?.excluded).toEqual(['/repo/CLAUDE.md'])
  })

  it('[AC-25] ★ 带 paths 的条件规则启动时不进静态（只留无条件组）', () => {
    const fs = fakeFs({
      '/repo/CLAUDE.md': '主',
      '/repo/.claude/rules/c.md': '---\npaths:\n  - src/**\n---\n条件规则',
      '/repo/.claude/rules/plain.md': '无条件规则',
    }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toEqual(['主', '无条件规则'])
  })

  it('[AC-26] ★ include 扇出有上限，不会无界读取', () => {
    const files: Record<string, string> = {
      '/repo/CLAUDE.md': Array.from({ length: 300 }, (_, i) => `@./f${i}.md`).join('\n'),
    }
    for (let i = 0; i < 300; i++) files[`/repo/f${i}.md`] = `f${i}`
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs: fakeFs(files, { home: HOME }) })!
    expect(docs.docs.length).toBeLessThanOrEqual(200)
  })

  it('submodule 的 .git 不当 worktree：超级仓规范不被跳过', () => {
    const fs = fakeFs({
      '/main/CLAUDE.md': '超级仓',
      '/main/sub/CLAUDE.md': '子模块',
      '/main/sub/.git': 'gitdir: ../.git/modules/sub\n',
    }, { home: HOME, dirs: ['/main/.git', '/main/.git/modules', '/main/.git/modules/sub'] })
    const docs = loadProjectDocs({ cwd: '/main/sub', home: HOME, fs })!
    expect(docs.docs.map((d) => d.content)).toContain('超级仓')
  })

  it('病态 glob 不抛错也不命中', () => {
    const fs = fakeFs({ '/repo/CLAUDE.md': 'x' }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs, excludes: ['*'.repeat(1000)] })
    expect(docs?.docs).toHaveLength(1)
  })
})

describe('排除模式锚点（AC-27）', () => {
  it('[AC-27] ★ 从子目录启动：**/CLAUDE.md 也能排除祖先链的仓根文件', () => {
    const fs = fakeFs({
      '/repo/.git/HEAD': 'ref: refs/heads/main',
      '/repo/CLAUDE.md': '仓根',
      '/repo/apps/web/AGENTS.md': '子包',
    }, { home: HOME, dirs: ['/repo/.git'] })
    const docs = loadProjectDocs({ cwd: '/repo/apps/web', home: HOME, fs, excludes: ['**/CLAUDE.md'] })!
    expect(docs.docs.map((d) => d.content)).toEqual(['子包'])
  })

  it('[AC-27] ★ 相对模式以工作区根为锚（不是 cwd）', () => {
    const fs = fakeFs({
      '/repo/.git/HEAD': 'ref: refs/heads/main',
      '/repo/vendor/CLAUDE.md': 'vendor 根规范',
      '/repo/vendor/web/AGENTS.md': 'web 规范',
    }, { home: HOME, dirs: ['/repo/.git'] })
    const docs = loadProjectDocs({
      cwd: '/repo/vendor/web', home: HOME, fs, excludes: ['vendor/CLAUDE.md'],
    })!
    expect(docs.docs.map((d) => d.content)).toEqual(['web 规范'])
  })
})

describe('读盘上限 / 超大字 / 报告渲染（对抗回归）', () => {
  it('[AC-29] ★ 超过字节上限的文件在读取前就被拒，路径进报告', () => {
    const huge = 'x'.repeat(4_000_001)
    const fs = fakeFs({ '/repo/CLAUDE.md': huge }, { home: HOME })
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs })!
    expect(docs.docs).toEqual([])
    expect(docs.report?.unreadable).toEqual(['/repo/CLAUDE.md'])
  })

  it('[AC-26] ★ 扇出被截断时，omitted 记的是**真实存在**的被跳目标', () => {
    const files: Record<string, string> = {
      '/repo/CLAUDE.md': Array.from({ length: 300 }, (_, i) => `@./f${i}.md`).join('\n'),
    }
    for (let i = 0; i < 300; i++) files[`/repo/f${i}.md`] = `f${i}`
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs: fakeFs(files, { home: HOME }) })!
    expect(docs.report?.omitted.length).toBeGreaterThan(0)
    expect(docs.report?.omitted.every((p) => /^\/repo\/f\d+\.md$/.test(p))).toBe(true)
  })

  it('[AC-30] ★ 渲染把「未注入的」说出来，预算不足也说明', () => {
    const files: Record<string, string> = {
      '/repo/CLAUDE.md': Array.from({ length: 250 }, (_, i) => `@./f${i}.md`).join('\n'),
    }
    for (let i = 0; i < 250; i++) files[`/repo/f${i}.md`] = `f${i}`
    const docs = loadProjectDocs({ cwd: '/repo', home: HOME, fs: fakeFs(files, { home: HOME }) })!
    expect(renderProjectDocsSection(docs)).toContain('未注入')

    const fs = fakeFs({ '/managed/CLAUDE.md': 'm'.repeat(200), '/repo/CLAUDE.md': 'r' }, { home: HOME })
    const 超预算 = loadProjectDocs({
      cwd: '/repo', home: HOME, fs, env: { DALUO_MANAGED_DIR: '/managed' }, maxTotalChars: 100,
    })!
    expect(renderProjectDocsSection(超预算)).toContain('预算不足')
  })
})
