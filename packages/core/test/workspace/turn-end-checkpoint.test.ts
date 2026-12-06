import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  checkpointLabelOf,
  checkpointLabelWithTurn,
  checkpointLabelWithSession,
  checkpointLabelWithTurnEnd,
  checkpointSessionOf,
  checkpointTurnEndOf,
  checkpointTurnOf,
  createCheckpoint,
  listCheckpoints,
} from '../../src/workspace/snapshot.ts'
import { checkpointTurnEnd } from '../../src/workspace/mutation-checkpoint.ts'

/**
 * **回合终点快照**（`spec/web-turn-changes.md` 决策 100）。
 *
 * 为什么要有它：轮起点只给了窗口的左边界，右边界一直是「**查询时刻的工作区**」。于是**最后一轮**
 * ——正是用户刚看完、卡片就在眼前的那一轮——的窗口朝未来敞开：回合结束后别的会话写进工作区的
 * 文件全被算成「这一轮编辑的」（2026-12-06 真机：一轮 20:31 结束，卡片里列着 20:53 之后别的会话
 * 提交的 spec 文件）。终点快照让那一轮只算到 20:31。
 *
 * 后缀与起点分开（`#turnend=` vs `#turn=`）：起点是 diff 的 `from`、终点是 `to`，混用一个后缀就
 * 分不出哪条是哪头，而「猜错方向」的 diff 是一张净反的卡。
 */
describe('回合终点标签（#turnend=）', () => {
  it('拼与解是同一个锚，且与 #turn= 互不串味', () => {
    expect(checkpointLabelWithTurnEnd('回合结束', 7)).toBe('回合结束  #turnend=7')
    expect(checkpointTurnEndOf(checkpointLabelWithTurnEnd('回合结束', 7))).toBe(7)
    expect(checkpointTurnEndOf('回合结束')).toBeUndefined()
    expect(checkpointTurnEndOf('x#turnend=3')).toBeUndefined() // 没有空白前缀不算后缀（与 #seq= 同边界）
    expect(checkpointTurnOf('回合结束  #turnend=7')).toBeUndefined() // ★ 起点后缀认不出终点
    expect(checkpointTurnEndOf(checkpointLabelWithTurn('回合开始', 7))).toBeUndefined() // ★ 反向也不串
  })

  it("★ 会话归属（决策 102）：#sess= 与轮键并存时，两个都能解出来、也能一起剥掉", () => {
    expect(checkpointLabelWithSession('回合结束  #turnend=2', 's-1')).toBe('回合结束  #turnend=2  #sess=s-1')
    expect(checkpointSessionOf('回合结束  #turnend=2  #sess=s-1')).toBe('s-1')
    expect(checkpointSessionOf('回合结束  #turnend=2')).toBeUndefined() // 旧点：不知道属于哪条会话
    expect(checkpointTurnEndOf('回合结束  #turnend=2  #sess=s-1')).toBe(2) // ★ 会话后缀不吃掉轮键
    expect(checkpointTurnOf('回合开始  #turn=2  #sess=s-1')).toBe(2)
    expect(checkpointLabelOf('回合结束  #turnend=2  #sess=s-1')).toBe('回合结束')
    expect(checkpointLabelOf('回合开始  #turn=2  #sess=s-1')).toBe('回合开始')
  })

  it('展示形态把终点后缀也剥干净（两个后缀同时存在时剥到不动为止）', () => {
    expect(checkpointLabelOf('回合结束  #turnend=7')).toBe('回合结束')
    expect(checkpointLabelOf('回合开始  #turn=7  #turnend=7')).toBe('回合开始')
  })

  it('带 turnEnd 打点 ⇒ listCheckpoints 带出 turnEnd，且不冒充 turn / seq', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const 成 = await createCheckpoint({ cwd, label: '回合结束', turnEnd: 7, 库: 'turn' })
    expect(成.ok).toBe(true)
    const 列 = await listCheckpoints({ cwd, limit: 10, 库: 'turn' })
    expect(列.ok).toBe(true)
    expect(列.checkpoints).toHaveLength(1)
    expect(列.checkpoints[0]?.turnEnd).toBe(7)
    expect(列.checkpoints[0]?.turn).toBeUndefined() // ★ 服务端靠这个区分「右边界」与「左边界」
    expect(列.checkpoints[0]?.seq).toBeUndefined()
  })
})

/**
 * `checkpointTurnEnd`：**这一轮结束的那一刻**打一格**全树**点。
 *
 * 与 `checkpointTurnStart` 的两处关键不同：
 * - **不按轮去重**：一轮可以结束不止一次（`task_wait` 让出等待后续跑，没有新的用户消息 ⇒ 轮键不变），
 *   那时要用**最后一次**终点，所以每次都落一格、服务端取最新；
 * - **允许空提交**：一轮没改文件是常态，但「这一轮在这儿结束」必须在时间线上占一格。
 */
describe('回合终点打点（全树、可重复、允许空树）', () => {
  it('★ 全树入树：不在任何工具入参里的文件也进快照', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await mkdir(join(cwd, 'sub'), { recursive: true })
    await writeFile(join(cwd, 'sub/b.md'), '# b\n')
    const 成 = await checkpointTurnEnd({ cwd, env: {}, turn: 1 })
    expect(成?.ok).toBe(true)
    expect(成?.files).toBe(2) // ★ 两份都在（不是只打某一类路径）
    const 列 = await listCheckpoints({ cwd, limit: 10, 库: 'turn' })
    expect(列.checkpoints[0]?.turnEnd).toBe(1)
    expect(checkpointLabelOf(列.checkpoints[0]?.label ?? '')).toBe('回合结束')
  })

  it('★ 树没变也落一格（否则右边界退化成「查询时刻的工作区」）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    expect((await checkpointTurnEnd({ cwd, env: {}, turn: 1 }))?.ok).toBe(true)
    expect((await checkpointTurnEnd({ cwd, env: {}, turn: 2 }))?.ok).toBe(true) // 中间没改任何文件
    expect((await listCheckpoints({ cwd, limit: 10, 库: 'turn' })).checkpoints.map((cp) => cp.turnEnd)).toEqual([2, 1])
  })

  it('★ 同一轮结束两次（让出等待后续跑）⇒ 两条点，新到旧都在，由服务端取最新', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    expect((await checkpointTurnEnd({ cwd, env: {}, turn: 5 }))?.ok).toBe(true)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    expect((await checkpointTurnEnd({ cwd, env: {}, turn: 5 }))?.ok).toBe(true)
    const 列 = await listCheckpoints({ cwd, limit: 10, 库: 'turn' })
    expect(列.checkpoints.filter((cp) => cp.turnEnd === 5)).toHaveLength(2)
  })

  it('关掉 / 没有 cwd / 说不清是哪一轮 → 静默 no-op（不猜）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    expect(await checkpointTurnEnd({ cwd, env: { DALUO_SNAPSHOT: 'off' }, turn: 1 })).toBeUndefined()
    expect(await checkpointTurnEnd({ cwd: undefined, env: {}, turn: 1 })).toBeUndefined()
    // ★ turn 缺省：宁可少一个右边界，也不猜「这算第几轮」（猜错就是把别人的改动算进这一轮）
    expect(await checkpointTurnEnd({ cwd, env: {} })).toBeUndefined()
    expect((await listCheckpoints({ cwd, limit: 10, 库: 'turn' })).checkpoints).toEqual([])
  })
})

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-turn-end-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})
