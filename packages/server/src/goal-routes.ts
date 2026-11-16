/**
 * 目标 / 计划模式的**用户写入口**（spec/web-ui.md 模块 18；spec/goal-ops.md、spec/plan-mode.md）。
 *
 * 两个端点都只做「校验 → append 事件 → 回投影」，不另存真相：
 * - `POST /goal { session, op: 'set'|'pause'|'resume'|'clear', objective? }`：
 *   set = 建/改目标（objective 即用户那句话，**不设 criteria**，再 set 覆盖并回 active）；
 *   pause/resume 写 `goal/set status=paused/active`（同一 goalId）；clear 写 `goal/cleared` 墓碑。
 * - `POST /plan-mode { session, active }`：写 `plan/mode`（与模型工具 enter/exit_plan_mode 同一事件）。
 *
 * **跑中一律 409**：这两个写入口只由用户显式操作触发，而同一个日志不能有两个写者；
 * 也避免「一轮跑到一半切计划模式」导致同一 run 前后判据不一致（`plan/mode` 每次请求装配时读一次）。
 */
import { existsSync } from 'node:fs'

import {
  LifecycleUserError,
  clearGoal,
  createGoal,
  editGoal,
  getGoal,
  pauseGoal,
  resumeGoal,
  setGoalStatus,
  setPlanMode,
  type Goal,
} from '@daluo/core/internal'

import { classifiedErrorResponse } from './error-classify.ts'
import type { RouteDef } from './routes.ts'
import { withSessionLog } from './session-log.ts'

export interface GoalRoutesDeps {
  /** 会话文件名 → 绝对路径（载体给；路径门与其它会话路由同源）。 */
  readonly resolveSession: (name: string) => string
  /** 会话在跑 / 有别的写者时返回人话原因（载体给：本进程注册表 + 跨进程写者锁）。 */
  readonly busyReason: (file: string) => string | undefined
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

async function 读请求(request: Request, maxBodyBytes: number): Promise<{ session: string; body: Record<string, unknown> } | Response> {
  const raw = await request.text()
  if (Buffer.byteLength(raw, 'utf8') > maxBodyBytes) return json(413, { error: `请求体超过上限 ${String(maxBodyBytes)} 字节`, code: 'payload-too-large' })
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return json(400, { error: 'body 非 JSON', code: 'bad-request' })
  }
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  if (typeof record.session !== 'string' || record.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
  return { session: record.session, body: record }
}

/**
 * 会话文件（路径门 + 存在性）；任何一步失败都返回现成响应（不把「不知道」当「可以写」）。
 *
 * **忙碌闸不在这里**（issue #27）：它要和「拿实例 → 写事件」一起进写入闸，否则「判完不忙 → 那一轮
 * 恰好起来了 → 我照写」还是 TOCTOU。调用点用 `withSessionLog` 把两者包在同一段临界区里。
 */
function 定位会话(deps: GoalRoutesDeps, session: string): { file: string } | Response {
  let file: string
  try {
    file = deps.resolveSession(session)
  } catch (error) {
    return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
  }
  if (!existsSync(file)) return json(404, { error: `会话文件不存在：${session}`, code: 'not-found' })
  return { file }
}

/** 忙碌闸的响应（跑着 / 外部写者）：两条端点共用同一句话。 */
function 忙么(deps: GoalRoutesDeps, file: string): Response | undefined {
  const busy = deps.busyReason(file)
  return busy === undefined ? undefined : json(409, { error: `${busy}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
}

const 回目标 = (goal: Goal | undefined): Response => json(200, { goal: goal ?? null })

export function goalRoutes(deps: GoalRoutesDeps): readonly RouteDef[] {
  return [
    {
      method: 'POST',
      path: '/goal',
      auth: 'any',
      run: async (request, ctx) => {
        const parsed = await 读请求(request, ctx.maxBodyBytes)
        if (parsed instanceof Response) return parsed
        const opened = 定位会话(deps, parsed.session)
        if (opened instanceof Response) return opened
        const op = parsed.body.op
        const objective = typeof parsed.body.objective === 'string' ? parsed.body.objective.trim() : ''
        try {
          // 忙碌闸 + 读改写整段进写入闸（issue #27）：goal 是「读当前目标 → 决定 set/edit/pause → append」
          return await withSessionLog(opened.file, async (log) => {
            const 忙 = 忙么(deps, opened.file)
            if (忙 !== undefined) return 忙
            if (op === 'set') {
              if (objective === '') return json(400, { error: 'op=set 需要非空 objective（就是你要做的那句话）', code: 'bad-request' })
              if (getGoal(log) === undefined) {
                await createGoal(log, { objective })
              } else {
                await editGoal(log, { objective })
                if (getGoal(log)?.status !== 'active') await setGoalStatus(log, 'active')
              }
              return 回目标(getGoal(log))
            }
            if (op === 'pause') {
              await pauseGoal(log)
              return 回目标(getGoal(log))
            }
            if (op === 'resume') {
              await resumeGoal(log)
              return 回目标(getGoal(log))
            }
            if (op === 'clear') {
              await clearGoal(log)
              return 回目标(getGoal(log))
            }
            return json(400, { error: `op 只能是 set/pause/resume/clear（收到 ${String(op)}）`, code: 'bad-request' })
          })
        } catch (error) {
          if (error instanceof LifecycleUserError) return json(400, { error: error.message, code: 'bad-request' })
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
    {
      method: 'POST',
      path: '/plan-mode',
      auth: 'any',
      run: async (request, ctx) => {
        const parsed = await 读请求(request, ctx.maxBodyBytes)
        if (parsed instanceof Response) return parsed
        if (typeof parsed.body.active !== 'boolean') return json(400, { error: 'active 要是布尔值', code: 'bad-request' })
        // 收进 const：属性窄化活不过回调（TS 不保证闭包执行时它还是那个类型）
        const active = parsed.body.active
        const opened = 定位会话(deps, parsed.session)
        if (opened instanceof Response) return opened
        try {
          return await withSessionLog(opened.file, async (log) => {
            const 忙 = 忙么(deps, opened.file)
            if (忙 !== undefined) return 忙
            await setPlanMode(log, active)
            return json(200, { planMode: log.state.planMode })
          })
        } catch (error) {
          if (error instanceof LifecycleUserError) return json(400, { error: error.message, code: 'bad-request' })
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
  ]
}
