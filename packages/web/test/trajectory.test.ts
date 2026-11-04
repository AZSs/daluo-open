import { describe, expect, it } from 'vitest'

import {
  类型名,
  格式化用量,
  总览,
  筛选格,
  筛选前导,
  导轨,
  时长文本,
  轨迹窗口,
  类型名表,
  type 导轨格,
} from '../src/trajectory.ts'
import type { TrajectoryCellData, TrajectoryStepData, TrajectoryTurnData } from '../src/api.ts'

const 格 = (over: Partial<TrajectoryCellData>): 格 & TrajectoryCellData => ({
  kind: 'assistant-text', fromSeq: 1, toSeq: 1, ...over,
}) as TrajectoryCellData

const 步 = (over: Partial<TrajectoryStepData> & { cells: readonly TrajectoryCellData[] }): TrajectoryStepData => ({
  fromSeq: 1, toSeq: 1, ...over,
})

const 轮 = (over: Partial<TrajectoryTurnData> & { cells?: readonly TrajectoryCellData[]; steps?: readonly TrajectoryStepData[] }): TrajectoryTurnData => ({
  fromSeq: 1, toSeq: 1, cells: [], steps: [], ...over,
})

describe('轨迹：导轨四态（纯函数）', () => {
  const 三格: 导轨格[] = [
    { kind: 'user', fromSeq: 1, toSeq: 1, ts: '2026-09-16T04:38:10.000Z' },
    { kind: 'tool-call', fromSeq: 2, toSeq: 3, ts: '2026-09-16T04:38:11.000Z', durationMs: 1000 },
    { kind: 'assistant-text', fromSeq: 4, toSeq: 4, ts: '2026-09-16T04:38:15.000Z', durationMs: 2000 },
  ]

  it('★ 序：每格等宽铺满（不压缩、不丢没时间戳的格）', () => {
    expect(导轨(三格, 'sequence')).toEqual([
      { left: 0, width: 100 },
      { left: 0, width: 100 },
      { left: 0, width: 100 },
    ])
    // 没有 ts 的格也照样有等宽条（序投影不漏格）
    const noTs = 导轨([{ kind: 'event', fromSeq: 1, toSeq: 1 }], 'sequence')
    expect(noTs[0]).toEqual({ left: 0, width: 100 })
  })

  it('★ 时长：条宽按实测时长，空档压缩（合计 100%）', () => {
    const spans = 导轨(三格, 'duration')
    expect(spans[0]).toBeNull() // 没测到时长：不给（不编 0 宽条）
    expect(spans[1]!.width).toBeCloseTo(1000 / 3000 * 100, 5)
    expect(spans[2]!.width).toBeCloseTo(2000 / 3000 * 100, 5)
    expect(spans[1]!.left).toBe(0)
    expect(spans[2]!.left).toBeCloseTo(1000 / 3000 * 100, 5)
  })

  it('★ 时间：归零成最小标记，空档留在真实位置', () => {
    const spans = 导轨(三格, 'time')
    expect(spans[0]).toEqual({ left: 0, width: 0.6 })
    expect(spans[1]!.left).toBeCloseTo(1 / 5 * 100, 5)
    expect(spans[2]!.left).toBeCloseTo(5 / 5 * 100, 5)
    // 没 ts 的格不进时间轴：null（不画假标记）
    expect(导轨([{ kind: 'event', fromSeq: 1, toSeq: 1 }], 'time')[0]).toBeNull()
  })

  it('★ 实际：位置 + 宽度都要（真实时间轴上按实测时长画）', () => {
    const spans = 导轨(三格, 'actual')
    expect(spans[1]!.left).toBeCloseTo(1 / 5 * 100, 5)
    expect(spans[1]!.width).toBeCloseTo(1000 / 5000 * 100, 5)
    expect(spans[2]!.left).toBeCloseTo(5 / 5 * 100, 5)
    expect(spans[2]!.width).toBeCloseTo(2000 / 5000 * 100, 5)
  })

  it('全部没有时间/时长时：三种时间投影都给 null（不画空轴）', () => {
    const 空: 导轨格[] = [{ kind: 'event', fromSeq: 1, toSeq: 1 }]
    for (const mode of ['duration', 'time', 'actual'] as const) {
      expect(导轨(空, mode)[0], mode).toBeNull()
    }
  })
})

describe('轨迹：用量与总览（原样搬、只加不猜）', () => {
  const 数据: TrajectoryTurnData[] = [
    轮({
      fromSeq: 1,
      toSeq: 10,
      cells: [格({ kind: 'user', fromSeq: 1, toSeq: 1, label: '跑一下' })],
      steps: [
        步({
          fromSeq: 2, toSeq: 10,
          cells: [格({ kind: 'assistant-text', fromSeq: 2, toSeq: 2, label: '好' }), 格({ kind: 'tool-call', fromSeq: 3, toSeq: 10, ref: 'c1', label: 'bash {"command":"echo 1"}' })],
          usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 60, reasoningTokens: 5 },
          model: 'deepseek-flash',
          durationMs: 1234,
        }),
      ],
    }),
    轮({
      fromSeq: 11,
      toSeq: 12,
      cells: [],
      steps: [步({ fromSeq: 11, toSeq: 12, cells: [格({ kind: 'assistant-text', fromSeq: 11, toSeq: 11, label: '再来' })], usage: { promptTokens: 130, completionTokens: 8 }, durationMs: 900 })],
    }),
  ]

  it('★ 总览：轮/步/格/工具计数 + 用量合计（缺的字段当没记，不补 0）', () => {
    const o = 总览(数据)
    expect(o.轮数).toBe(2)
    expect(o.步数).toBe(2)
    expect(o.格数).toBe(4) // 1 用户格 + 2 格的第一步 + 1 格的第二步
    expect(o.工具数).toBe(1)
    expect(o.时长Ms).toBe(1234 + 900)
    expect(o.用量).toEqual({ promptTokens: 230, completionTokens: 28, cachedTokens: 60, reasoningTokens: 5 })
  })

  it('格式化用量：提示/输出带千分位；缓存与推理只在有记录时出现', () => {
    expect(格式化用量({ promptTokens: 12941, completionTokens: 1026, cachedTokens: 12544 })).toBe('提示 12,941 · 输出 1,026 · 缓存 12,544')
    expect(格式化用量({ promptTokens: 100, completionTokens: 20 })).toBe('提示 100 · 输出 20')
    expect(格式化用量(undefined)).toBe('未记录用量')
  })

  it('时长文本：<1s 毫秒、<60s 秒、再往上分秒', () => {
    expect(时长文本(212)).toBe('212 ms')
    expect(时长文本(1234)).toBe('1.2 s')
    expect(时长文本(93_000)).toBe('1 分 33 秒')
    expect(时长文本(undefined)).toBeNull()
  })
})

describe('轨迹：类型名与搜索（不含正文、只搜摘录/标识/类型名）', () => {
  it('类型名表覆盖投影里全部 kind（漏一个就是页面上出现英文类型名）', () => {
    const kinds = ['user', 'assistant-text', 'tool-call', 'compaction', 'ask', 'inbox', 'feedback', 'goal', 'todo', 'subagent', 'workflow', 'team', 'system', 'context', 'event'] as const
    for (const kind of kinds) expect(类型名(kind), kind).not.toBe(kind)
    expect(类型名表.length).toBe(kinds.length)
  })

  it('搜索：命中摘录/类型名/标识；空查询全命中；大小写不敏感', () => {
    expect(筛选格(格({ label: '读 README.md' }), 'readme')).toBe(true)
    expect(筛选格(格({ kind: 'tool-call', label: 'bash echo' }), '工具')).toBe(true)
    expect(筛选格(格({ ref: 'call_abc' }), 'CALL_ABC')).toBe(true)
    expect(筛选格(格({ label: '别的内容' }), '')).toBe(true)
    expect(筛选格(格({ label: '别的内容' }), '不存在')).toBe(false)
  })
})

describe('轨迹：搜索范围 = 整会话（窗口只在搜索空时生效）+ 启动前（preamble）', () => {
  const 造轮 = (n: number, label: string): TrajectoryTurnData =>
    轮({ fromSeq: n * 10, toSeq: n * 10, cells: [格({ kind: 'user', fromSeq: n * 10, toSeq: n * 10, label })] })

  // 13 轮：第 3 轮命中 markdown，其余轮各带自己的标签；窗口 = 8 轮 ⇒ 第 1–5 轮在窗口外
  const 十三轮 = Array.from({ length: 13 }, (_, i) => 造轮(i + 1, i + 1 === 3 ? '用一句话回答，并用 markdown 列表' : `第 ${i + 1} 句话`))

  it('★ 搜索空：窗口只给最后 N 轮，隐藏轮数如实算', () => {
    const { 视图, 隐藏轮数 } = 轨迹窗口(十三轮, 8, '')
    expect(视图.map((t) => t.cells[0]!.fromSeq)).toEqual([60, 70, 80, 90, 100, 110, 120, 130])
    expect(隐藏轮数).toBe(5)
  })

  it('★ 搜索非空：整会话（窗口外的旧轮也能命中），隐藏轮数为 0', () => {
    const { 视图, 隐藏轮数 } = 轨迹窗口(十三轮, 8, 'MARKDOWN')
    expect(视图).toBe(十三轮) // 不过滤轮本身（命中的格由行构建器筛），但不限窗口
    expect(隐藏轮数).toBe(0)
  })

  it('少于窗口的会话：全部显示、不出现「载入更早」', () => {
    const { 视图, 隐藏轮数 } = 轨迹窗口(十三轮.slice(0, 3), 8, '')
    expect(视图).toHaveLength(3)
    expect(隐藏轮数).toBe(0)
  })

  it('启动前（preamble）：空查询全留；非空按同一套筛选（摘录/类型名/标识）筛', () => {
    const 前导 = [格({ kind: 'goal', fromSeq: 2, toSeq: 2, label: 'goal/set 完成 A' }), 格({ kind: 'event', fromSeq: 4, toSeq: 4, label: 'plan/mode' })]
    expect(筛选前导(前导, '')).toEqual(前导)
    expect(筛选前导(前导, 'plan').map((c) => c.label)).toEqual(['plan/mode'])
    expect(筛选前导(前导, '目标').map((c) => c.kind)).toEqual(['goal'])
    expect(筛选前导(前导, '不存在')).toEqual([])
    expect(筛选前导([], 'plan')).toEqual([])
  })
})
