/**
 * 工作区回包解析 + 菜单行形态的**纯函数判据**（`spec/settings.md` 决策 2/4）。
 *
 * 形状以服务端为准：`GET /workspace`（`server.ts:2011-2030`）、`GET /workspaces`（`:2032-2062`）、
 * `GET /fs-dirs`（`:2064-2081` → `project.ts:94-145` 的 `DirListing`）、`POST /workspace`（`:2083-2133`）。
 *
 * ★ 违规样本条目 = 把「没答」当「答了」的样本（缺 `registered` 不许当已登记、缺 `exists` 不许诬告
 * 目录不在、坏行不许被跳过画成半份菜单）——这些样本若被宽松实现放过，对应断言就会红。
 */
import { describe, expect, it } from 'vitest'

import {
  baseName,
  menuRows,
  parseDirListing,
  parseSwitchReceipt,
  parseWorkspace,
  parseWorkspaces,
} from '../../src/workspace/model.ts'

describe('回包解析：GET /workspace', () => {
  it('★ 正常回包：root/name/roots/lastActive/registered 全取到', () => {
    const info = parseWorkspace({
      root: '/Users/z/daluo',
      name: 'daluo',
      roots: ['/Users/z', '/Volumes/work'],
      lastActive: '/Users/z/old',
      registered: true,
    })
    expect(info).toEqual({
      root: '/Users/z/daluo',
      name: 'daluo',
      roots: ['/Users/z', '/Volumes/work'],
      lastActive: '/Users/z/old',
      registered: true,
    })
  })

  it('★ 违规样本：缺 registered ⇒ 未登记（不许把「没答」当「登记了」）', () => {
    const info = parseWorkspace({ root: '/p', name: 'p' })
    expect(info).not.toBeNull()
    expect(info?.registered).toBe(false)
    // registered 只认严格的 true（字符串 "yes"/1 都不算）
    expect(parseWorkspace({ root: '/p', name: 'p', registered: 'yes' })?.registered).toBe(false)
    expect(parseWorkspace({ root: '/p', name: 'p', registered: 1 })?.registered).toBe(false)
  })

  it('缺 lastActive ⇒ null（不是空串：空串会被画成「上次活跃在空路径」）', () => {
    const info = parseWorkspace({ root: '/p', name: 'p', lastActive: 7 })
    expect(info?.lastActive).toBeNull()
    // roots 里的非字符串项被丢掉（不把 undefined 画进允许根列表）
    expect(parseWorkspace({ root: '/p', name: 'p', roots: ['/a', 3, null] })?.roots).toEqual(['/a'])
  })

  it('回执不认：缺 root / 空 root / 不是对象 ⇒ null（调用方据此说「回执不认」）', () => {
    expect(parseWorkspace({ name: 'p' })).toBeNull()
    expect(parseWorkspace({ root: '', name: 'p' })).toBeNull()
    expect(parseWorkspace([])).toBeNull()
    expect(parseWorkspace(null)).toBeNull()
  })
})

describe('回包解析：GET /workspaces（菜单行）', () => {
  const 好回包 = {
    active: '/Users/z/daluo',
    workspaces: [
      { workspaceId: 'active', name: 'daluo', root: '/Users/z/daluo', active: true, exists: true },
      { workspaceId: 'w-2', name: 'other', root: '/Users/z/other', active: false, exists: false },
    ],
  }

  it('★ 正常回包：两行都取到，name 缺省回落到 root', () => {
    const entries = parseWorkspaces({
      workspaces: [
        { workspaceId: 'w-1', root: '/a', active: true, exists: true },
        { workspaceId: 'w-2', name: 'b', root: '/b', active: false, exists: true },
      ],
    })
    expect(entries).toEqual([
      { workspaceId: 'w-1', name: '/a', root: '/a', active: true, exists: true },
      { workspaceId: 'w-2', name: 'b', root: '/b', active: false, exists: true },
    ])
    expect(parseWorkspaces(好回包)).toHaveLength(2)
  })

  it('★ 违规样本：任一行缺 root ⇒ 整份 null（不许跳过坏行画半份菜单——少一行就是少一条回去的路）', () => {
    expect(parseWorkspaces({ workspaces: [{ workspaceId: 'w-1', name: 'a' }] })).toBeNull()
    expect(parseWorkspaces({ workspaces: [{ workspaceId: '', root: '/a' }] })).toBeNull()
    expect(parseWorkspaces({ workspaces: [{ workspaceId: 'w-1', root: '' }] })).toBeNull()
  })

  it('★ 违规样本：active 只认严格 true；exists 缺省当 true（缺字段不许诬告「目录不在」）', () => {
    const entries = parseWorkspaces({
      workspaces: [
        { workspaceId: 'w-1', root: '/a' }, // 两个字段都没答
        { workspaceId: 'w-2', root: '/b', active: 'true', exists: 0 },
      ],
    })
    expect(entries?.[0]).toMatchObject({ active: false, exists: true })
    expect(entries?.[1]).toMatchObject({ active: false, exists: true })
  })

  it('回执不认：没有 workspaces 数组 / 不是对象 ⇒ null', () => {
    expect(parseWorkspaces({ active: '/x' })).toBeNull()
    expect(parseWorkspaces({ workspaces: 'nope' })).toBeNull()
    expect(parseWorkspaces(undefined)).toBeNull()
  })
})

describe('回包解析：GET /fs-dirs（DirListing）', () => {
  it('★ 正常回包：path/dirs 原样，parent 有就带、没有就 null', () => {
    const listing = parseDirListing({
      path: '/Users/z/projects',
      parent: '/Users/z',
      dirs: [
        { name: 'daluo', path: '/Users/z/projects/daluo' },
        { name: 'tmp', path: '/Users/z/projects/tmp' },
      ],
      truncated: true,
    })
    expect(listing?.path).toBe('/Users/z/projects')
    expect(listing?.parent).toBe('/Users/z')
    expect(listing?.dirs.map((dir) => dir.name)).toEqual(['daluo', 'tmp'])
    expect(listing?.truncated).toBe(true)
    // 根那层：服务端省略 parent（project.ts:138-142），视图必须能区分「根」与「上一层的路径丢了」
    expect(parseDirListing({ path: '/Users/z', dirs: [] })?.parent).toBeNull()
  })

  it('★ 违规样本：dirs 不是数组 ⇒ null（不许当空目录——「这里没有子目录」是把故障画成事实）', () => {
    expect(parseDirListing({ path: '/p' })).toBeNull()
    expect(parseDirListing({ path: '/p', dirs: null })).toBeNull()
    expect(parseDirListing({ path: '', dirs: [] })).toBeNull()
  })

  it('★ 违规样本：任一行坏 ⇒ null（半份列表会让用户以为目录真的只有这些）', () => {
    expect(parseDirListing({ path: '/p', dirs: [{ name: 'ok', path: '/p/ok' }, { name: 'bad' }] })).toBeNull()
    expect(parseDirListing({ path: '/p', dirs: [{ name: '', path: '/p/x' }] })).toBeNull()
    expect(parseDirListing({ path: '/p', dirs: [{ name: 'x', path: '/p/x' }], truncated: 'yes' })?.truncated).toBe(false)
  })
})

describe('回包解析：POST /workspace（切换回执）', () => {
  it('★ 正常回包：200 的 {root,name,workspaceId,registered} 全取到', () => {
    expect(
      parseSwitchReceipt({ root: '/p2', name: 'p2', workspaceId: 'w-9', registered: true }),
    ).toEqual({ root: '/p2', name: 'p2', workspaceId: 'w-9', registered: true })
  })

  it('★ 违规样本：200 但缺 root ⇒ null（调用方据此**不 reload**：假装切好了比报错更坏）', () => {
    expect(parseSwitchReceipt({})).toBeNull()
    expect(parseSwitchReceipt({ name: 'p' })).toBeNull()
    expect(parseSwitchReceipt({ root: '' })).toBeNull()
    expect(parseSwitchReceipt('ok')).toBeNull()
  })
})

describe('baseName：菜单右侧那枚小字（旧页 page.js:1435 的末段）', () => {
  it('★ 普通路径取末段；尾斜杠不算一段；反斜杠根也认（Windows 上不许整串显示）', () => {
    expect(baseName('/Users/z/daluo')).toBe('daluo')
    expect(baseName('/Users/z/daluo/')).toBe('daluo')
    expect(baseName('/')).toBe('')
    expect(baseName('C:\\work\\daluo')).toBe('daluo')
    expect(baseName('relative')).toBe('relative')
  })
})

describe('menuRows：菜单行的文案与「移除」资格（旧页 page.js:1434-1446）', () => {
  const rows = menuRows([
    { workspaceId: 'active', name: 'daluo', root: '/Users/z/daluo', active: true, exists: true },
    { workspaceId: 'w-1', name: 'work', root: '/Volumes/work/other', active: false, exists: true },
    { workspaceId: 'w-2', name: 'gone', root: '/Volumes/gone', active: false, exists: false },
  ])

  it('★ 小字：当前 =「当前」；目录不在 =「目录不在」；其余 = 末段目录名；不重复全局 path', () => {
    expect(rows.map((row) => row.sub)).toEqual(['当前', 'other', '目录不在'])
  })

  it('★ 违规样本：活动根/当前项不许有「移除」入口（合成项不在注册表里，摆出来就是假 affordance）', () => {
    expect(rows[0]?.canUnregister).toBe(false) // 活动根合成项（id 'active'）
    expect(rows[1]?.canUnregister).toBe(true)
    expect(rows[2]?.canUnregister).toBe(true)
    // 当前项永远是 false——即便服务端哪天给了个真 id
    expect(
      menuRows([{ workspaceId: 'w-real', name: 'cwd', root: '/cwd', active: true, exists: true }])[0]?.canUnregister,
    ).toBe(false)
  })
})
