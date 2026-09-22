import { describe, expect, it } from 'vitest'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'

import {
  MEMORY_GRANTS_SETTING_KEY,
  memoryAccess,
  memoryGrantTargetFor,
  normalizeMemoryGrants,
  setMemoryGrant,
  type MemoryGrantTarget,
} from '../../src/memory/authorization.ts'

/**
 * 记忆是**可授权对象**且**可撤销**（spec/a4-memory.md 演进，G4-04 后半 / A§3.2）。
 *
 * 缺口：失效标记（invalidate-don't-delete）解决了「记忆能不能失效」，但没解决**「谁能动这份记忆」**。
 * 参考语义（天枢 desktop-guide 的「授权总览」）：**已知项目的记忆**与其他三类并列，是**逐项可授权/可撤销**
 * 的对象——即「对某个项目，agent 有没有记忆权限」本身是一条**用户决定**，且随时可收回。
 *
 * 本仓形态：授权账本落在**用户设置文件**（用户级决定，不写进项目日志）+ 在**工具面**强制
 * （拒绝时给可行动原因）。**缺省已授权** ⇒ 零回归；撤销后**历史记忆不删**（只是不再可及）——
 * 与 invalidate-don't-delete 同款纪律：撤销的是**通路**，不是**数据**。
 */

const 项目 = (cwd: string): MemoryGrantTarget => ({ scope: 'project', project: cwd })

describe('账本（纯函数：可授权 + 可撤销 + 幂等）', () => {
  it('缺省（没记过）⇒ **已授权**（零回归：既有用户不会因为升级而突然不能记）', () => {
    expect(memoryAccess({}, 项目('/w'))).toEqual({ allowed: true })
  })

  it('★ 撤销 ⇒ 拒绝，且原因**可行动**（说清在哪恢复、恢复后如何生效）', () => {
    const { granted: ledger } = setMemoryGrant({}, 项目('/w'), false, { at: '2026-09-22T00:00:00.000Z' })
    const access = memoryAccess(ledger, 项目('/w'))
    expect(access.allowed).toBe(false)
    expect(access.reason).toContain('/w')
    expect(access.reason, '要说清怎么恢复').toContain('授权')
  })

  it('★ 授权是按**项目**分的：撤了 A 不影响 B（那是「逐项」的语义）', () => {
    const { granted: ledger } = setMemoryGrant({}, 项目('/a'), false, { at: 't' })
    expect(memoryAccess(ledger, 项目('/a')).allowed).toBe(false)
    expect(memoryAccess(ledger, 项目('/b')).allowed, '别的项目不受影响').toBe(true)
    expect(memoryAccess(ledger, { scope: 'global' }).allowed, 'global 是另一个对象').toBe(true)
  })

  it('★ 撤销可**再授权**（撤销不是单向门），且留痕（谁在什么时候改的、为什么）', () => {
    const 撤 = setMemoryGrant({}, 项目('/w'), false, { at: '2026-09-22T01:00:00.000Z', reason: '临时借机器' })
    const 再 = setMemoryGrant(撤.granted, 项目('/w'), true, { at: '2026-09-22T02:00:00.000Z' })
    expect(memoryAccess(再.granted, 项目('/w')).allowed).toBe(true)
    expect(再.granted[memoryGrantTargetFor(项目('/w'))]!.history).toEqual([
      { granted: false, at: '2026-09-22T01:00:00.000Z', reason: '临时借机器' },
      { granted: true, at: '2026-09-22T02:00:00.000Z', reason: undefined },
    ])
  })

  it('★ 幂等：同一个决定重复写 ⇒ 不重复留痕（账本不该被同一件事灌满）', () => {
    const 一 = setMemoryGrant({}, 项目('/w'), false, { at: '2026-09-22T01:00:00.000Z' })
    const 二 = setMemoryGrant(一.granted, 项目('/w'), false, { at: '2026-09-22T03:00:00.000Z' })
    expect(二.granted[memoryGrantTargetFor(项目('/w'))]!.history).toHaveLength(1)
    expect(二.granted, '状态没变 ⇒ 账本等价').toEqual(一.granted)
  })

  it('★ 账本从设置里读回来：脏条目丢掉、好条目照收（坏值不静默当成有效）', () => {
    const ledger = normalizeMemoryGrants({
      'project:/w': { granted: false, at: 'now', history: [{ granted: false, at: 'now' }] },
      'project:/x': { granted: 'yes' },
      不是什么对象: 3,
    })
    expect(Object.keys(ledger)).toEqual(['project:/w'])
    expect(memoryAccess(ledger, 项目('/w')).allowed).toBe(false)
  })

  it('设置键名是常量（设置文件里认这一个）', () => {
    expect(MEMORY_GRANTS_SETTING_KEY).toBe('memoryGrants')
  })
})

describe('工具面强制（撤销后三个工具一律拒，且不碰 store）', () => {
  const 撤 = { authorization: (scope: 'projects' | 'global') => (scope === 'projects' ? { allowed: false, reason: '已拒绝：项目 /w 的记忆已被撤销授权（恢复：设置里重新授权）' } : { allowed: true }) }

  it('★ remember / recall / forget 都被拒，且原因原样回灌给模型', async () => {
    const { rememberTool, recallTool, forgetTool } = await import('../../src/agent/tools/memory.ts')
    const { MemoryLog } = await import('../../src/memory/memory.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-auth-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const stores = { projects: store, ...撤 }

    for (const tool of [rememberTool(stores), recallTool(stores), forgetTool(stores)]) {
      const input = tool.name === 'recall' ? { query: 'x' } : tool.name === 'forget' ? { key: 'k' } : { key: 'k', content: 'c' }
      const out = await tool.run(input)
      expect(out.kind, tool.name).toBe('error')
      expect(String(out.kind === 'error' ? out.message : ''), tool.name).toContain('撤销授权')
    }
    expect(store.snapshot(), '被拒 ⇒ 事件一条都不落').toHaveLength(0)
  })

  it('★ 撤销是**按对象**的：projects 被撤、global 不受影响', async () => {
    const { rememberTool } = await import('../../src/agent/tools/memory.ts')
    const { MemoryLog } = await import('../../src/memory/memory.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-auth2-'))
    dirs.push(dir)
    const globalStore = await MemoryLog.restore(join(dir, 'global.jsonl'))
    const stores = { projects: await MemoryLog.restore(join(dir, 'p.jsonl')), global: globalStore, ...撤 }
    const out = await rememberTool(stores).run({ key: 'g', content: '全局规则', scope: 'global' })
    expect(out.kind).toBe('success')
    expect(globalStore.state.facts.get('g')?.content).toBe('全局规则')
  })

  it('不注 authorization（库内既有调用方）⇒ 不设闸，行为与从前一致', async () => {
    const { rememberTool } = await import('../../src/agent/tools/memory.ts')
    const { MemoryLog } = await import('../../src/memory/memory.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-auth3-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    expect((await rememberTool({ projects: store }).run({ key: 'k', content: 'c' })).kind).toBe('success')
  })
})

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('装配点接线（restoreMemoryStores 读用户设置里的授权账本）', () => {
  it('★ 撤销写在设置里 ⇒ 装配出来的记忆工具直接拒（撤销在下一次运行生效）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-grant-'))
    dirs.push(dir)
    // **必须用 XDG_CONFIG_HOME**（`userConfigDir` 认的是它）——用错名字会把设置写到**用户真实的**
    // `~/.config/daluo/settings.json`（本笔第一次就是这么写坏了一次，见提交信息里的「事故与修复」）。
    const 旧 = process.env.XDG_CONFIG_HOME
    process.env.XDG_CONFIG_HOME = join(dir, 'config')
    try {
      const { writeFile, mkdir } = await import('node:fs/promises')
      const { globalSettingsFile, restoreMemoryStores } = await import('../../src/session/project-paths.ts')
      const { rememberTool } = await import('../../src/agent/tools/memory.ts')
      const settingsFile = globalSettingsFile()
      // **守卫**：写到临时目录之外就当场炸（这条判据防的正是上面那类事故复发）
      expect(settingsFile.startsWith(dir), `设置文件必须落在临时目录里，实际：${settingsFile}`).toBe(true)
      await mkdir(join(dir, 'config'), { recursive: true })
      await writeFile(settingsFile, JSON.stringify({
        version: 1,
        values: { memoryGrants: { [`project:${dir}`]: { granted: false, at: '2026-09-22T00:00:00.000Z', reason: '临时借机器' } } },
      }))

      const stores = await restoreMemoryStores(dir)
      const out = await rememberTool(stores).run({ key: 'k', content: 'c' })
      expect(out.kind).toBe('error')
      expect(String(out.kind === 'error' ? out.message : '')).toContain('临时借机器')
      // global 没被撤 ⇒ 照常可用（逐项授权）
      const 全局 = await rememberTool(stores).run({ key: 'g', content: '全局', scope: 'global' })
      expect(全局.kind).toBe('success')
    } finally {
      if (旧 === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = 旧
    }
  })
})
