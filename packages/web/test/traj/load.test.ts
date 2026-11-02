/**
 * 轨迹取数判据（`src/traj/load.ts`）：成功 / 空投影 / 形状不认 / 服务端失败 / 未选会话。
 *
 * 编排只依赖可注入的 `TrajectoryApi` ⇒ 失败路径用假 api 直接覆盖，不触网、不需要 jsdom。
 * 判据钉住两件事：①服务端原话不被吞；②「空」与「坏」分开（不拿空表冒充空会话）。
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import {
  TRAJ_EMPTY_MESSAGE,
  TRAJ_LOADING_MESSAGE,
  TRAJ_NO_SESSION_MESSAGE,
  initialState,
  loadTrajectoryState,
  stateLabel,
  stateMessage,
  type TrajectoryApi,
} from '../../src/traj/load.ts'
import { 示例轨迹, 空轨迹 } from './fixture.ts'

function fakeApi(loadTrajectory: TrajectoryApi['loadTrajectory']): TrajectoryApi {
  return { loadTrajectory }
}

describe('首帧状态：未选会话如实说，选了先进「读取中」', () => {
  it('session null → no-session；有 session → loading（effect 里才取数）', () => {
    expect(initialState(null)).toEqual({ kind: 'no-session' })
    expect(initialState({ root: '/w', name: 's1.jsonl' })).toEqual({ kind: 'loading', session: 's1.jsonl' })
  })

  it('文案：三种非 ready 状态各自一句人话', () => {
    expect(stateMessage({ kind: 'no-session' })).toBe(TRAJ_NO_SESSION_MESSAGE)
    expect(stateMessage({ kind: 'loading', session: 's1.jsonl' })).toBe(TRAJ_LOADING_MESSAGE)
    expect(stateMessage({ kind: 'empty', session: 's1.jsonl' })).toBe(TRAJ_EMPTY_MESSAGE)
    expect(stateMessage({ kind: 'ready', session: 's1.jsonl', table: { rows: [], columns: [], counts: { turns: 0, rows: 0, calls: 0 } } })).toBeNull()
    const 失败 = stateMessage({ kind: 'error', session: 's1.jsonl', message: '轨迹取不到：boom' })
    expect(失败).toBe('轨迹取不到：boom')
    expect(TRAJ_EMPTY_MESSAGE).toContain('没有可显示的轨迹')
    expect(TRAJ_NO_SESSION_MESSAGE).toContain('还没有选会话')
  })
})

describe('loadTrajectoryState：以服务端回包为唯一真相', () => {
  it('成功：ready + 表（行来自回包，不是客户端拼的）', async () => {
    const state = await loadTrajectoryState(fakeApi(async () => 示例轨迹()), 's1.jsonl')
    expect(state.kind).toBe('ready')
    if (state.kind !== 'ready') return
    expect(state.session).toBe('s1.jsonl')
    expect(state.table.rows).toHaveLength(7)
    expect(state.table.counts).toEqual({ turns: 1, rows: 7, calls: 1 })
  })

  it('空投影：empty（这个会话真没有轨迹，不是取数失败）', async () => {
    const state = await loadTrajectoryState(fakeApi(async () => 空轨迹()), 's1.jsonl')
    expect(state).toEqual({ kind: 'empty', session: 's1.jsonl' })
  })

  it('形状不认：error，且文案与「空」分开', async () => {
    const state = await loadTrajectoryState(fakeApi(async () => ({ nope: true })), 's1.jsonl')
    expect(state.kind).toBe('error')
    if (state.kind !== 'error') return
    expect(state.message).toContain('回执形状不认')
    expect(state.message).not.toBe(TRAJ_EMPTY_MESSAGE)
  })

  it('非 2xx：服务端原话转出（404 会话文件不存在 / 400 名字不合法都不静默）', async () => {
    const 缺文件 = await loadTrajectoryState(
      fakeApi(async () => {
        throw new ApiError('会话文件不存在：s1.jsonl', 404)
      }),
      's1.jsonl',
    )
    expect(缺文件.kind).toBe('error')
    if (缺文件.kind !== 'error') return
    expect(缺文件.message).toBe('轨迹取不到：会话文件不存在：s1.jsonl')

    const 坏名字 = await loadTrajectoryState(
      fakeApi(async () => {
        throw new ApiError('会话名不合法（不能带路径分隔符）', 400)
      }),
      '../etc/passwd',
    )
    expect(坏名字.kind).toBe('error')
    if (坏名字.kind !== 'error') return
    expect(坏名字.message).toContain('会话名不合法')
  })

  it('非 Error 抛出也如实转成字符串（不吞成空）', async () => {
    const state = await loadTrajectoryState(
      fakeApi(async () => {
        throw '断网了'
      }),
      's1.jsonl',
    )
    expect(state.kind).toBe('error')
    if (state.kind !== 'error') return
    expect(state.message).toBe('轨迹取不到：断网了')
  })
})

describe('stateLabel：工具栏那行短状态', () => {
  it('ready 用计数（与旧 trajCounts 同口径）；非 ready 说原因', () => {
    expect(stateLabel({ kind: 'no-session' })).toBe('轨迹')
    expect(stateLabel({ kind: 'loading', session: 's1.jsonl' })).toBe(TRAJ_LOADING_MESSAGE)
    expect(stateLabel({ kind: 'empty', session: 's1.jsonl' })).toBe('没有可显示的轨迹')
    expect(stateLabel({ kind: 'error', session: 's1.jsonl', message: '轨迹取不到：x' })).toBe('轨迹取不到')
    expect(
      stateLabel({
        kind: 'ready',
        session: 's1.jsonl',
        table: { rows: [], columns: [], counts: { turns: 1, rows: 7, calls: 1 } },
      }),
    ).toBe('1 回合 · 7 行 · 1 次工具调用')
  })
})
