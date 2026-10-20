/**
 * `/allow-dir` 的**删**那一半（刀71，`spec/permission-response.md` 演进「刀71」）。
 *
 * 刀64 只能加：加错一个目录（或加了整棵 `~`）之后，除了重启改设置/改 env 没有出路。
 * 这一层判的是**壳 + 文案**：清单怎么标来源、序号怎么换算、回执怎么说后果。
 * 真正动内存数组与设置文件的是装配层（`cli-shared.ts` 的 `removeReadRoot`，判据在
 * `session-setup.test.ts`）；真帧流程在 `tui-interactive-e2e.test.ts`。
 *
 * **为什么「来源」值得单独钉**：同一个目录可能来自三处，删掉的后果各不相同——
 * 技能根（env）那份**内存删了、下次启动还回来**。回执不点明就等于让用户以为问题解决了，
 * 而下一次启动同一个问题原样复现（且那时已经没有任何提示）。
 */
import { describe, expect, it } from 'vitest'

import { panelActions, type PanelActionDeps } from '../src/tui/panels.ts'
import { 可读根总览, 可读根删除回执, type ReadRootEntry, type RemoveReadRootResult } from '../src/read-roots.ts'

const 设置文件 = '/home/me/.config/daluo/settings.json'

/** 三种来源各一条 + 一条两来源重叠的（真实情况里最常见的就是「技能根与设置写同一个目录」）。 */
const 清单 = (): ReadRootEntry[] => [
  { dir: '/Users/me/skills', from: ['env'] },
  { dir: '/Users/me/src/other', from: ['setting', 'session'] },
  { dir: '/tmp/scratch', from: ['session'] },
]

/** 删一条的结果（`removeReadRoot` 的返回形状）。 */
const 删果 = (over: Partial<RemoveReadRootResult> = {}): RemoveReadRootResult => ({
  dir: '/Users/me/src/other', from: ['setting', 'session'], 设置已删: true, 文件: 设置文件, ...over,
})

/**
 * 只喂 `/allow-dir` 用得到的那几个依赖，其余给空壳（`panelActions` 只定义闭包，不立即调用它们）。
 */
function 造面板(输入: {
  清单?: ReadRootEntry[]
  删?: (序号: number) => Promise<RemoveReadRootResult>
  加?: (dir: string, opts?: { 保存?: boolean }) => Promise<{ dir: string; 已在列: boolean; 保存: boolean; 文件?: string }>
} = {}) {
  const 吐字: string[] = []
  const 删过: number[] = []
  const 加过: { dir: string; 保存?: boolean }[] = []
  const 表 = 输入.清单 ?? 清单()
  const 面板 = panelActions({
    pour: (text: string) => 吐字.push(text),
    readRoots: () => 表.map((e) => e.dir),
    readRootsWithSource: () => 表,
    removeReadRoot: 输入.删 ?? (async (序号: number) => {
      删过.push(序号)
      const e = 表[序号]!
      return { dir: e.dir, from: e.from, 设置已删: e.from.includes('setting'), 文件: 设置文件 }
    }),
    allowReadRoot: 输入.加 ?? (async (dir: string, opts?: { 保存?: boolean }) => {
      加过.push({ dir, ...(opts?.保存 === true ? { 保存: true } : {}) })
      return { dir, 已在列: false, 保存: opts?.保存 === true, ...(opts?.保存 === true ? { 文件: 设置文件 } : {}) }
    }),
  } as unknown as PanelActionDeps<{ logFile: string; title: string }>)
  return { 面板, 吐字, 删过, 加过, 文字: () => 吐字.join('\n') }
}

describe('可读根总览（刀71）：每条标来源，序号是删的入口', () => {
  it('★ 逐条编号 + 来源标签（env / 设置 / 本会话各自说得出）', () => {
    const 屏 = 可读根总览(清单())
    expect(屏, '1-based 序号').toContain('1. /Users/me/skills · 技能根（env）')
    expect(屏, '两个来源要合并着写').toContain('2. /Users/me/src/other · 设置 · 本会话')
    expect(屏, '只在本会话里').toContain('3. /tmp/scratch · 本会话')
    expect(屏, '★ 三种来源的寿命不同，必须单列一句').toContain('删掉了下次启动还会回来')
    expect(屏, '★ 加与删两条路都在这张表上（不必去查帮助）').toContain('/allow-dir rm <序号>')
  })

  it('空态说清「只认工作目录」并给出下一步（一片空白像没查到）', () => {
    const 屏 = 可读根总览([])
    expect(屏).toContain('只认工作目录')
    expect(屏).toContain('没有额外的可读根')
    expect(屏).toContain('/allow-dir <绝对路径> [--save]')
  })
})

describe('可读根删除回执（刀71）：三种来源，三句后果', () => {
  it('★ 来自设置的：说清盘上也删了、重启后不再出现', () => {
    const 屏 = 可读根删除回执(2, 删果())
    expect(屏).toContain('已删掉第 2 个可读根：/Users/me/src/other')
    expect(屏).toContain('permission.readRoots')
    expect(屏).toContain(设置文件)
    expect(屏).toContain('重启后不再出现')
    expect(屏, '删了读根 = 读那里重新走确认（方向要说清）').toContain('重新走确认')
  })

  it('★ 来自技能根的：必须说「env 不改，下次启动还会回来」（不说清就是骗人）', () => {
    const 屏 = 可读根删除回执(1, 删果({ dir: '/Users/me/skills', from: ['env'], 设置已删: false }))
    expect(屏).toContain('⚠')
    expect(屏).toContain('DALUO_SKILL_ROOTS')
    expect(屏).toContain('下次启动它还会回来')
    expect(屏, '要给出真正的解法').toContain('改那一处')
    expect(屏, '没动过设置就别提设置').not.toContain('permission.readRoots')
  })

  it('★ 来自本会话的：说清「重启后本来也不会出现」（不必去改任何文件）', () => {
    const 屏 = 可读根删除回执(3, 删果({ dir: '/tmp/scratch', from: ['session'], 设置已删: false }))
    expect(屏).toContain('已删掉第 3 个可读根：/tmp/scratch')
    expect(屏).toContain('重启后本来也不会出现')
    expect(屏, '它不属于设置，别提 permission.readRoots').not.toContain('permission.readRoots')
  })

  it('标着 setting 但盘上没找到 ⇒ 如实说「未改动」，不假装删了盘', () => {
    const 屏 = 可读根删除回执(2, 删果({ 设置已删: false }))
    expect(屏).toContain('没找到它')
    expect(屏).toContain('未改动')
    expect(屏, '★ 不许说成「已从设置里删掉」').not.toContain('那条也删了')
  })

  it('env 与设置重叠 ⇒ 两句都要（盘删了 + env 还会回来）', () => {
    const 屏 = 可读根删除回执(1, 删果({ dir: '/Users/me/skills', from: ['env', 'setting'], 设置已删: true }))
    expect(屏).toContain('那条也删了')
    expect(屏).toContain('下次启动它还会回来')
  })
})

describe('/allow-dir rm（刀71）：壳只换算序号与说话', () => {
  it('★ `rm 2` ⇒ 换算成下标 1 交给装配层，回执照实说', async () => {
    const { 面板, 文字, 删过 } = 造面板()
    面板.allowDir('rm 2')
    expect(删过, '用户看到 1-based，装配层收下标').toEqual([1])
    await new Promise((r) => setTimeout(r, 0))
    expect(文字()).toContain('已删掉第 2 个可读根：/Users/me/src/other')
  })

  it('`rm` 不带序号 / 不是数字 / 0 ⇒ 回用法且**不动装配层**（序号从 1 起）', () => {
    for (const 参 of ['rm', 'rm abc', 'rm 0', 'rm -1']) {
      const { 面板, 删过, 文字 } = 造面板()
      面板.allowDir(参)
      expect(删过, `${参} 不许动装配层`).toEqual([])
      expect(文字()).toContain('用法：/allow-dir rm <序号>')
    }
  })

  it('★ 删失败：错误原文转述 + 明说「可读根没动」（不静默当成功）', async () => {
    const { 面板, 吐字 } = 造面板({ 删: async () => { throw new Error('没有第 9 个可读根（现在共 3 个）') } })
    面板.allowDir('rm 9')
    await new Promise((r) => setTimeout(r, 0))
    const 屏 = 吐字.join('\n')
    expect(屏).toContain('没删成')
    expect(屏, '★ 用户必须知道列表没动').toContain('可读根没动')
    expect(屏).toContain('现在共 3 个')
  })

  it('不带参数 ⇒ 打的是带来源的那张清单（与加/删两条用法一起）', () => {
    const { 面板, 文字 } = 造面板()
    面板.allowDir('')
    expect(文字()).toContain('技能根（env）')
    expect(文字()).toContain('/allow-dir rm <序号>')
  })

  it('加目录这条路没被 rm 抢走（`rm` 只在**第一个词、且整词**时才是子命令）', async () => {
    const { 面板, 加过, 文字 } = 造面板()
    面板.allowDir('/tmp/rm')
    await new Promise((r) => setTimeout(r, 0))
    expect(加过, '★ 目录名恰好叫 rm 也照常是「加」').toEqual([{ dir: '/tmp/rm' }])
    expect(文字()).toContain('已加可读根')
  })
})
