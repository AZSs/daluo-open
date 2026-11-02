/**
 * 工作区选择器**编排**的判据（`src/workspace/data.ts`，假 api 注入、无 jsdom）：
 *   · 读不到 / 回执不认 ⇒ 一句如实的 note，**绝不**画成空列表/空目录；
 *   · 切换成功才 `reload: true`（`location.reload()` 在 hook 层，纯函数不碰浏览器）；
 *   · 文案逐字对旧页（`切不过去：` / `切不了：` / `移除失败：` / `读不到：…（code）`）。
 *
 * ★ 违规样本条目：把失败折成「空」的样本（`dirs: []` / 空菜单）——宽松实现会让它们静默通过，
 * 这里的断言要求 note 非空且 listing 为 null。
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import type { WorkspaceApi } from '../../src/workspace/api.ts'
import {
  activeWorkspaceRoot,
  chooseDir,
  loadDirs,
  loadMenu,
  switchToRoot,
  unregisterRoot,
} from '../../src/workspace/data.ts'

const 已登记 = {
  workspaceId: 'w-1',
  name: 'other',
  root: '/Users/z/other',
  active: false,
  exists: true,
}

/** 假 api：每个用例只覆盖自己关心的那条端点，其余给健康回包。 */
function fakeApi(overrides: Partial<WorkspaceApi> = {}): WorkspaceApi {
  return {
    loadWorkspace: async () => ({ root: '/Users/z/daluo', name: 'daluo', roots: ['/Users/z'], lastActive: null, registered: true }),
    loadWorkspaces: async () => ({ active: '/Users/z/daluo', workspaces: [已登记] }),
    listDirs: async () => ({ path: '/Users/z', dirs: [{ name: 'projects', path: '/Users/z/projects' }], truncated: false }),
    switchTo: async () => ({ root: '/Users/z/other', name: 'other', workspaceId: 'w-1', registered: true }),
    unregister: async () => ({ ok: true }),
    ...overrides,
  }
}

describe('loadMenu：菜单数据', () => {
  it('★ 正常：回包 → 菜单行（含小字与可否移除）', async () => {
    const menu = await loadMenu(fakeApi())
    expect(menu.note).toBe('')
    expect(menu.rows).toHaveLength(1)
    expect(menu.rows[0]).toMatchObject({ root: '/Users/z/other', sub: 'other', canUnregister: true })
  })

  it('★ 违规样本：回执不认 ⇒ note 说「回执不认」，不许当「没有工作区」', async () => {
    const menu = await loadMenu(fakeApi({ loadWorkspaces: async () => ({ active: '/x' }) }))
    expect(menu.rows).toEqual([])
    expect(menu.note).toBe('读不到工作区列表：回执不认')
  })

  it('★ 服务端原话直出（不吞、不换措辞）：读不到工作区列表：<message>', async () => {
    const menu = await loadMenu(
      fakeApi({
        loadWorkspaces: async () => {
          throw new ApiError('数据库锁住了', 500, 'internal')
        },
      }),
    )
    expect(menu.note).toBe('读不到工作区列表：数据库锁住了')
  })
})

describe('activeWorkspaceRoot：picker 的起点', () => {
  it('★ 正常：GET /workspace 的 root；失败/回执不认 ⇒ 空串（服务端缺省第一个允许根）', async () => {
    expect(await activeWorkspaceRoot(fakeApi())).toBe('/Users/z/daluo')
    expect(
      await activeWorkspaceRoot(
        fakeApi({
          loadWorkspace: async () => {
            throw new Error('断网')
          },
        }),
      ),
    ).toBe('')
    expect(await activeWorkspaceRoot(fakeApi({ loadWorkspace: async () => ({ name: 'no-root' }) }))).toBe('')
  })
})

describe('loadDirs：逐层浏览', () => {
  it('★ 正常：listing 取到，note 为空', async () => {
    const loaded = await loadDirs(fakeApi(), '/Users/z')
    expect(loaded.note).toBe('')
    expect(loaded.listing?.path).toBe('/Users/z')
    expect(loaded.listing?.dirs.map((dir) => dir.name)).toEqual(['projects'])
  })

  it('★ 违规样本：读不到 ⇒ listing null + 如实 note（不许变成「这里没有子目录」）', async () => {
    const loaded = await loadDirs(
      fakeApi({
        listDirs: async () => {
          throw new ApiError('没有这个目录：/Users/z/nope', 404, 'not-found')
        },
      }),
    )
    expect(loaded.listing).toBeNull()
    expect(loaded.note).toBe('读不到：没有这个目录：/Users/z/nope（not-found）')
  })

  it('★ 违规样本：200 但回执不认 ⇒ listing null +「回执不认」，不许当空目录', async () => {
    const loaded = await loadDirs(fakeApi({ listDirs: async () => ({ path: '/x' }) }))
    expect(loaded.listing).toBeNull()
    expect(loaded.note).toBe('读不到：回执不认（HTTP 200）')
  })

  it('非 ApiError（断网）只写原话、不编 code', async () => {
    const loaded = await loadDirs(
      fakeApi({
        listDirs: async () => {
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    expect(loaded.note).toBe('读不到：Failed to fetch')
  })
})

describe('switchToRoot：菜单里一步切根', () => {
  it('★ 成功 ⇒ ok + reload（整页重载由 hook 做，纯函数不碰 location）', async () => {
    const outcome = await switchToRoot(fakeApi(), '/Users/z/other')
    expect(outcome).toEqual({ ok: true, reload: true, note: '' })
  })

  it('★ 有会话在跑（409 busy）⇒ 不 reload、原话如实（旧页前缀「切不过去：」）', async () => {
    const outcome = await switchToRoot(
      fakeApi({
        switchTo: async () => {
          throw new ApiError('有会话在跑：切项目会拆掉它正在用的资源，等它结束再切', 409, 'busy')
        },
      }),
      '/Users/z/other',
    )
    expect(outcome.ok).toBe(false)
    expect(outcome.reload).toBe(false)
    expect(outcome.note).toBe('切不过去：有会话在跑：切项目会拆掉它正在用的资源，等它结束再切')
  })

  it('★ 违规样本：200 但回执不认 ⇒ 不 reload（假装切好了比报错更坏）', async () => {
    const outcome = await switchToRoot(fakeApi({ switchTo: async () => ({}) }), '/Users/z/other')
    expect(outcome).toEqual({ ok: false, reload: false, note: '切不过去：回执不认（HTTP 200）' })
  })
})

describe('chooseDir：picker「选中此目录」', () => {
  it('★ 还没读到目录就点 ⇒ 没反应（旧页 page.js:3536 的 `if (pickerPath === "") return`）', async () => {
    expect(await chooseDir(fakeApi(), '')).toEqual({ ok: false, reload: false, note: '' })
  })

  it('★ 成功 ⇒ reload；失败前缀是「切不了：」且带 code（与菜单那条「切不过去：」不同是旧页原样）', async () => {
    expect(await chooseDir(fakeApi(), '/p2')).toEqual({ ok: true, reload: true, note: '' })
    const busy = await chooseDir(
      fakeApi({
        switchTo: async () => {
          throw new ApiError('有会话在跑：切项目会拆掉它正在用的资源，等它结束再切', 409, 'busy')
        },
      }),
      '/p2',
    )
    expect(busy.note).toBe('切不了：有会话在跑：切项目会拆掉它正在用的资源，等它结束再切（busy）')
    expect(busy.reload).toBe(false)
  })
})

describe('unregisterRoot：菜单「移除登记」', () => {
  it('★ 成功 ⇒ ok；失败 ⇒「移除失败：」原话', async () => {
    expect(await unregisterRoot(fakeApi(), 'w-1')).toEqual({ ok: true, note: '' })
    const failed = await unregisterRoot(
      fakeApi({
        unregister: async () => {
          throw new ApiError('当前工作区不能移除', 409, 'busy')
        },
      }),
      'w-1',
    )
    expect(failed).toEqual({ ok: false, note: '移除失败：当前工作区不能移除' })
  })
})
