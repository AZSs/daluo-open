import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  canSpawnTeam,
  createRunPeer,
  peerLogFile,
  peerLogFileIn,
  projectKeyOf,
  seatLogFileIn,
  setPeersDir,
  TEAM_MAX_DEPTH,
  tempPeersDirIn,
} from '../../src/agent/team/peer.ts'
import type { TeamServiceOptions } from '../../src/agent/team/service.ts'

/** 本文件专属的 peer 基目录——createRunPeer 会 mkdirSync，隔离到临时目录才不碰全局 PEERS_DIR。 */
const base = join(tmpdir(), 'daluo-team-peer-test')

beforeEach(() => { setPeersDir(base) })
afterEach(async () => {
  setPeersDir(undefined)
  await rm(base, { recursive: true, force: true })
})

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
    const calls: { name: string; prompt: string; context: 'fresh' | 'fork'; depth: number; logFile: string; teamTools: boolean }[] = []
    const run = async (input: {
      name: string
      prompt: string
      context: 'fresh' | 'fork'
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

  it('prompt / context 原样透传（context 决定会话上下文来源）', async () => {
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

describe('临时成员会话按项目分桶（决策 29：跨项目不泄漏）', () => {
  it('同项目 + 同名 → 同路径（唤醒续跑仍可寻址）', () => {
    expect(peerLogFileIn('/proj/a', 'reviewer')).toBe(peerLogFileIn('/proj/a', 'reviewer'))
    expect(peerLogFileIn('/proj/a', 'reviewer')).toMatch(/reviewer\.jsonl$/)
  })

  it('★ 不同项目 + 同名 → 不同路径（否则两项目的 reviewer 共用一份会话）', () => {
    expect(peerLogFileIn('/proj/a', 'reviewer')).not.toBe(peerLogFileIn('/proj/b', 'reviewer'))
  })

  it('同名不同目录的项目不互撞（按绝对路径，不是 basename）', () => {
    expect(peerLogFileIn('/work/api', 'x')).not.toBe(peerLogFileIn('/home/me/api', 'x'))
  })

  it('相对路径与绝对路径指同一目录 → 同路径（哈希前 resolve）', () => {
    expect(projectKeyOf('.')).toBe(projectKeyOf(process.cwd()))
    expect(peerLogFileIn('.', 'x')).toBe(peerLogFileIn(process.cwd(), 'x'))
  })

  it('项目键是 12 位 hex（可安全作目录名）；会话落在该桶内', () => {
    expect(projectKeyOf('/a/b')).toMatch(/^[0-9a-f]{12}$/)
    expect(dirname(peerLogFileIn('/proj', 'x'))).toBe(tempPeersDirIn('/proj'))
  })

  it('名字含分隔符/`..` → 归一化（不逃逸出项目桶）', () => {
    expect(dirname(peerLogFileIn('/proj', '../evil'))).toBe(tempPeersDirIn('/proj'))
    expect(peerLogFileIn('/proj', 'a/b')).toBe(join(tempPeersDirIn('/proj'), 'a_b.jsonl'))
  })

  it('setPeersDir 覆盖的是**基目录**——项目分桶仍在其下（测试隔离不丢隔离性）', () => {
    setPeersDir(join('/tmp', 'iso'))
    try {
      expect(peerLogFileIn('/proj', 'x')).toBe(join('/tmp', 'iso', projectKeyOf('/proj'), 'x.jsonl'))
    } finally {
      setPeersDir(undefined)
    }
  })

  it('createRunPeer：注入 tempLogFile → 临时成员走它；席位仍走 seatLogFile', async () => {
    const seen: { kind: string; logFile: string }[] = []
    const runPeer = createRunPeer({
      depth: 0,
      seatLogFile: (a) => join(base, 'seats', a),
      tempLogFile: (n) => peerLogFileIn('/proj', n),
      run: async (i) => {
        seen.push({ kind: i.kind, logFile: i.logFile })
        return 'ok'
      },
    })
    await runPeer('借用工', 'p', 'fresh', undefined, undefined, 'temp')
    await runPeer('元始天尊', 'p', 'fresh', undefined, undefined, 'seat')
    expect(seen[0]).toEqual({ kind: 'temp', logFile: peerLogFileIn('/proj', '借用工') })
    expect(seen[1]).toEqual({ kind: 'seat', logFile: join(base, 'seats', '元始天尊') })
  })
})

describe('席位会话落点（决策 28：跨进程持久）', () => {
  it('seatLogFileIn：项目级 `.daluo/seats/<authority>.jsonl`', () => {
    expect(seatLogFileIn('/proj', 'exp')).toBe(join('/proj', '.daluo', 'seats', 'exp.jsonl'))
  })

  it('席位名含分隔符/`..` → 归一化（不逃逸出 seats 目录）', () => {
    expect(seatLogFileIn('/proj', 'a/b')).toBe(join('/proj', '.daluo', 'seats', 'a_b.jsonl'))
    expect(seatLogFileIn('/proj', '../evil')).not.toContain('..')
  })

  it('createRunPeer：kind=seat → 装配方注入的席位路径；temp/未传 → 基目录（tmpdir）', async () => {
    const seen: { kind: string; logFile: string }[] = []
    const runPeer = createRunPeer({
      depth: 0,
      seatLogFile: (a) => join(base, 'seats', a),
      run: async (i) => {
        seen.push({ kind: i.kind, logFile: i.logFile })
        return 'ok'
      },
    })
    await runPeer('元始天尊', 'p', 'fresh', undefined, undefined, 'seat')
    await runPeer('borrow-1', 'p', 'fresh', undefined, undefined, 'temp')
    await runPeer('legacy', 'p', 'fresh') // 未传 kind（既有调用方）→ 按临时处理
    expect(seen[0]).toEqual({ kind: 'seat', logFile: join(base, 'seats', '元始天尊') })
    expect(seen[1]!.logFile).toBe(peerLogFile('borrow-1'))
    expect(seen[2]!.logFile).toBe(peerLogFile('legacy'))
  })

  it('未注入 seatLogFile → 席位也回落到基目录（既有调用方行为不变）', async () => {
    const seen: string[] = []
    const runPeer = createRunPeer({
      depth: 0,
      run: async (i) => {
        seen.push(i.logFile)
        return 'ok'
      },
    })
    await runPeer('exp', 'p', 'fresh', undefined, undefined, 'seat')
    expect(seen[0]).toBe(peerLogFile('exp'))
  })
})
