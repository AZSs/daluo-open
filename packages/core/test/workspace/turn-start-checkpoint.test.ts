import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  checkpointLabelOf,
  checkpointLabelWithTurn,
  checkpointSeqOf,
  checkpointTurnOf,
  createCheckpoint,
  listCheckpoints,
} from '../../src/workspace/snapshot.ts'
import { checkpointTurnStart, 重置回合起点记录 } from '../../src/workspace/mutation-checkpoint.ts'

/**
 * **轮起点快照**（`spec/web-turn-changes.md` 演进节）。
 *
 * 为什么要多这一种点：回合改动卡此前只认父会话的 `write`/`edit`/`multiedit` 路径，于是
 * ① bash 重定向/heredoc 写的文件、② 子代理写的文件，都不进卡——用户跑完一轮看见「没有任何文件改动」，
 * 而磁盘上明明多了文件（实测：一次审计会话 74 次工具调用、零次写工具，报告全是子代理/bash 写的）。
 *
 * 两种后缀分工不同，**不合并**：
 * - `#seq=<n>`：承载这条 tool-call 的 assistant 消息 seq（文件类工具才打）⇒ 消息级回退按它对齐；
 * - `#turn=<n>`：这一轮**从哪一刻开始**（任何工具批的第一次都打）+ n = 发起该轮的用户消息 seq
 *   （会话开头没有用户消息 = 0）⇒ 回合改动卡按轮对齐，bash/子代理的改动都落在这一轮的窗口里。
 */
describe('轮起点标签（#turn=）', () => {
  it('拼与解是同一个锚：`#turn=<n>` 结尾才算位置', () => {
    expect(checkpointLabelWithTurn('回合开始', 7)).toBe('回合开始  #turn=7')
    expect(checkpointTurnOf(checkpointLabelWithTurn('回合开始', 7))).toBe(7)
    expect(checkpointTurnOf('回合开始')).toBeUndefined()
    expect(checkpointTurnOf('x#turn=3')).toBeUndefined() // 没有空白前缀不算后缀（与 `#seq=` 同边界）
    expect(checkpointSeqOf('回合开始  #turn=7')).toBeUndefined() // `#turn=` 不会被当成 `#seq=`
  })

  it('展示形态把两种后缀都剥干净', () => {
    expect(checkpointLabelOf('回合开始  #turn=7')).toBe('回合开始')
    expect(checkpointLabelOf('before: edit a.txt  #seq=42')).toBe('before: edit a.txt')
    expect(checkpointLabelOf('fix #42 的回归')).toBe('fix #42 的回归')
  })

  it('带 turn 打点 ⇒ listCheckpoints 带出 turn（服务端按轮对齐靠它）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const 成 = await createCheckpoint({ cwd, label: '回合开始', turn: 7, 库: 'turn' })
    expect(成.ok).toBe(true)
    const 列 = await listCheckpoints({ cwd, limit: 10, 库: 'turn' })
    expect(列.ok).toBe(true)
    expect(列.checkpoints).toHaveLength(1)
    expect(列.checkpoints[0]?.turn).toBe(7)
    expect(列.checkpoints[0]?.seq).toBeUndefined() // 轮起点不冒充消息位置（revert 的 seq 过滤不受影响）
  })
})

/**
 * `checkpointTurnStart`：**每轮第一个工具批之前**打一次**全树**点。
 *
 * 全树是关键——bash/子代理改的路径不在任何文件类工具的入参里，只打那些 paths 等于没打。
 */
describe('回合起点打点（全树、每轮一次）', () => {
  beforeEach(() => {
    重置回合起点记录()
  })

  it('★ 全树入树：不在任何工具入参里的文件也进快照', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await mkdir(join(cwd, 'sub'), { recursive: true })
    await writeFile(join(cwd, 'sub/b.md'), '# b\n')
    const 成 = await checkpointTurnStart({ cwd, env: {}, sessionId: 's1', turn: 1 })
    expect(成?.ok).toBe(true)
    expect(成?.files).toBe(2) // ★ 两份都在（不是只打 a.txt）
    const 列 = await listCheckpoints({ cwd, limit: 10, 库: 'turn' })
    expect(列.checkpoints[0]?.turn).toBe(1)
    expect(checkpointLabelOf(列.checkpoints[0]?.label ?? '')).toBe('回合开始')
  })

  it('★ 同一轮只打一次：第二个工具批不再重复（换轮/换会话才再打）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    expect(await checkpointTurnStart({ cwd, env: {}, sessionId: 's1', turn: 1 })).toBeDefined()
    expect(await checkpointTurnStart({ cwd, env: {}, sessionId: 's1', turn: 1 })).toBeUndefined() // 同一轮
    expect((await listCheckpoints({ cwd, limit: 10, 库: 'turn' })).checkpoints).toHaveLength(1)

    expect(await checkpointTurnStart({ cwd, env: {}, sessionId: 's1', turn: 20 })).toBeDefined() // 下一轮
    expect(await checkpointTurnStart({ cwd, env: {}, sessionId: 's2', turn: 1 })).toBeDefined() // 另一个会话
    expect((await listCheckpoints({ cwd, limit: 10, 库: 'turn' })).checkpoints).toHaveLength(3)
  })

  it('关掉 / 没有 cwd / 说不清是哪一轮 → 静默 no-op（不猜）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    expect(await checkpointTurnStart({ cwd, env: { DALUO_SNAPSHOT: 'off' }, sessionId: 's1', turn: 1 })).toBeUndefined()
    expect(await checkpointTurnStart({ cwd: undefined, env: {}, sessionId: 's1', turn: 1 })).toBeUndefined()
    // ★ turn 缺省：宁可少一条点，也不猜「这算第几轮」（猜错就是把别人的改动算进这一轮）
    expect(await checkpointTurnStart({ cwd, env: {}, sessionId: 's1' })).toBeUndefined()
    expect((await listCheckpoints({ cwd, limit: 10, 库: 'turn' })).checkpoints).toEqual([])
  })
})

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-turn-start-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})
