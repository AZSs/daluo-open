/**
 * 轨迹页的**取数与状态机**（无 DOM）：`GET /trajectory?session=<名字>`（`packages/server/src/server.ts:1511-1548`）。
 *
 * 契约（源码核实）：200 = `buildTrajectory(log.snapshot())`（`{preamble: Cell[], turns: Turn[]}`）；
 * 400 = 会话名不合法（`resolveSessionFile` 抛错）；404 = 文件不存在/不可读；
 * 错误体 `{error}` 由 `getJson` 抛成 `ApiError`（`packages/web/src/lib/api.ts:22-35`），这里**原话转出**。
 *
 * 状态与文案（「不假装有数据」）：
 *   · 未选会话 → 说明先选会话；· 取数中 → 说在取；· 空投影 → 说没有可显示的轨迹；
 *   · 取不到/形状不认 → 带服务端原话的失败，不画空表。
 *
 * 投影是**服务端重算的可丢弃派生**（`spec/trajectory.md` 决策 2）：本层不缓存、不持久化，每次打开重取。
 */
import { getJson } from '../lib/api.ts'

import { buildTable, countsText, parseTrajectory, type TrajTable } from './model.ts'

/** 错误 → 人话（与 `state/store.ts`、`settings/api.ts` 同款三行；本页只此一处用）。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 可注入的取数面（判据用假实现覆盖失败路径；真实实现只碰 `/trajectory`）。 */
export interface TrajectoryApi {
  loadTrajectory(session: string): Promise<unknown>
}

export const trajApi: TrajectoryApi = {
  loadTrajectory: async (session) => getJson<unknown>(`/trajectory?session=${encodeURIComponent(session)}`),
}

export const TRAJ_NO_SESSION_MESSAGE = '还没有选会话：先从左栏选一条，或发一条消息。'
export const TRAJ_LOADING_MESSAGE = '读取轨迹…'
export const TRAJ_EMPTY_MESSAGE = '这个会话还没有可显示的轨迹。'

export type TrajectoryState =
  | { kind: 'no-session' }
  | { kind: 'loading'; session: string }
  | { kind: 'ready'; session: string; table: TrajTable }
  | { kind: 'empty'; session: string }
  | { kind: 'error'; session: string; message: string }

/** 首帧状态：没选会话就直说；选了就先进「读取中」（effect 里再问服务端）。 */
export function initialState(session: { root: string; name: string } | null): TrajectoryState {
  return session === null ? { kind: 'no-session' } : { kind: 'loading', session: session.name }
}

/**
 * 取一次投影。**失败不静默**：抛出的 `ApiError.message` 就是服务端 `{error}` 原话。
 * 形状不认（不是 `{preamble, turns}`）与空投影分开报——「不认」是故障，「空」是这个会话真没有。
 */
export async function loadTrajectoryState(api: TrajectoryApi, session: string): Promise<TrajectoryState> {
  try {
    const parsed = parseTrajectory(await api.loadTrajectory(session))
    if (parsed === null) {
      return { kind: 'error', session, message: '轨迹取不到：回执形状不认（不是 { preamble, turns }）' }
    }
    const table = buildTable(parsed)
    if (table.rows.length === 0) return { kind: 'empty', session }
    return { kind: 'ready', session, table }
  } catch (error) {
    return { kind: 'error', session, message: `轨迹取不到：${messageOf(error)}` }
  }
}

/** 非 ready 状态的人话（ready 由表自己说话）。返回 null 表示「这一状态没有提示可画」。 */
export function stateMessage(state: TrajectoryState): string | null {
  switch (state.kind) {
    case 'no-session':
      return TRAJ_NO_SESSION_MESSAGE
    case 'loading':
      return TRAJ_LOADING_MESSAGE
    case 'empty':
      return TRAJ_EMPTY_MESSAGE
    case 'error':
      return state.message
    case 'ready':
      return null
  }
}

/** 工具栏左侧那行短状态（旧页工具栏恒在；非 ready 时用它说「为什么没有表」）。 */
export function stateLabel(state: TrajectoryState): string {
  switch (state.kind) {
    case 'no-session':
      return '轨迹'
    case 'loading':
      return TRAJ_LOADING_MESSAGE
    case 'empty':
      return '没有可显示的轨迹'
    case 'error':
      return '轨迹取不到'
    case 'ready':
      return countsText(state.table.counts)
  }
}
