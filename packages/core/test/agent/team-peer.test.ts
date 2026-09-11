import { describe, expect, it } from 'vitest'

import { canSpawnTeam, createRunPeer, peerLogFile, TEAM_MAX_DEPTH } from '../../src/agent/team/peer.ts'
import type { TeamServiceOptions } from '../../src/agent/team/service.ts'

/**
 * peer 执行器（spec/agent-team.md 决策 7）：对等成员的会话执行 + teamDepth 防递归。
 *
 * 与 subagent 的关键差异：peer 保留**团队工具面**（否则退化成 subagent）——故
 * 「子 run 不 enable」的硬编码单层防线失效，须换成显式深度控制。
 */

describe('canSpawnTeam（深度判据）', () => {
  it('深度 0（Root/Lead）可组队', () => {
    expect(canSpawnTeam(0)).toBe(true)
  })

  it('深度 1（peer）不可再组队——扁平花名册的深度表达', () => {
    expect(canSpawnTeam(1)).toBe(false)
  })

  it('缺省 teamDepth = 1（对齐 spec 约束表）', () => {
    expect(TEAM_MAX_DEPTH).toBe(1)
  })
})

describe('peerLogFile（按名寻址）', () => {
  it('由成员名派生（非随机）——同名必得同路径，跨 run 续跑回到同一会话', () => {
    expect(peerLogFile('reviewer')).toBe(peerLogFile('reviewer'))
    expect(peerLogFile('reviewer')).toContain('reviewer')
    expect(peerLogFile('reviewer')).toMatch(/\.jsonl$/)
  })

  it('不同成员名 → 不同路径（不互相覆盖）', () => {
    expect(peerLogFile('a')).not.toBe(peerLogFile('b'))
  })

  it('名字含路径分隔符 → 归一化（不逃逸出 peer 目录）', () => {
    const p = peerLogFile('../evil')
    expect(p).not.toContain('..')
    expect(p.split('/').length).toBe(peerLogFile('x').split('/').length)
  })
})

describe('createRunPeer（下传深度 + 保留团队能力）', () => {
  /** 记录注入 run 的调用参数。 */
  function stubRun() {
    const calls: { name: string; prompt: string; provider: 'fresh' | 'fork'; depth: number; logFile: string; teamTools: boolean }[] = []
    const run = async (input: {
      name: string
      prompt: string
      provider: 'fresh' | 'fork'
      depth: number
      logFile: string
      teamTools: boolean
    }): Promise<string> => {
      calls.push(input)
      return `${input.name} 回复`
    }
    return { calls, run }
  }

  it('peer 下传 teamDepth + 1（Root 0 → peer 1）', async () => {
    const { calls, run } = stubRun()
    const runPeer = createRunPeer({ run, depth: 0 })
    await runPeer('reviewer', '审一下', 'fresh')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.depth).toBe(1)
  })

  it('peer 保留团队工具面（否则退化成 subagent）', async () => {
    const { calls, run } = stubRun()
    const runPeer = createRunPeer({ run, depth: 0 })
    await runPeer('reviewer', '审一下', 'fresh')
    expect(calls[0]?.teamTools).toBe(true)
  })

  it('成员名 → 可寻址 logFile（续跑回到同一会话）', async () => {
    const { calls, run } = stubRun()
    const runPeer = createRunPeer({ run, depth: 0 })
    await runPeer('reviewer', '第一次', 'fresh')
    await runPeer('reviewer', '第二次', 'fresh')
    expect(calls[0]?.logFile).toBe(calls[1]?.logFile)
    expect(calls[0]?.logFile).toBe(peerLogFile('reviewer'))
  })

  it('prompt / provider 原样透传（provider 影响 fork 与否）', async () => {
    const { calls, run } = stubRun()
    const runPeer = createRunPeer({ run, depth: 0 })
    await runPeer('reviewer', '读 spec 再评审', 'fork')
    expect(calls[0]).toMatchObject({ name: 'reviewer', prompt: '读 spec 再评审' })
  })

  it('深度已在上一级的 peer 再执行 → 深度继续累加（不因「已是 peer」而重置）', async () => {
    const { calls, run } = stubRun()
    const runPeer = createRunPeer({ run, depth: 1 })
    await runPeer('nested', 'x', 'fresh')
    expect(calls[0]?.depth).toBe(2)
  })

  it('输出直接作 T2 TeamService 的 spawnPeer 缝（类型层证明接得上，非悬空模块）', () => {
    const runPeer: TeamServiceOptions['spawnPeer'] = createRunPeer({ run: async () => 'ok', depth: 0 })
    expect(typeof runPeer).toBe('function')
  })
})
