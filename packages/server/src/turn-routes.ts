/**
 * 回合与轨迹四条（拆 `server.ts`，第 17 刀）：`GET /trajectory`（轨迹快照）、`GET /thread`
 * （线程视图）、`GET /turn-changes`（本回合改了哪些文件）、`POST /turn-undo`（撤销上一回合）。
 *
 * **搬运动机**：四条都是**读侧派生 + 一次性写**（undo 往日志追加事件），派生逻辑在 core
 * （`buildTrajectory` / `buildThread`）与本包 `turn-changes.ts`；载体只提供「当前根 + 跑着的那份活日志」
 * ——跑到一半的会话必须拿**同一个 `EventLog` 实例**（单写者），另开一份会读到旧快照。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { makeNewSessionLogFile } from '@daluo/core'
import { EventLog, buildThread, buildTrajectory, planRevert, planRevertAnchors, revertToMessage } from '@daluo/core/internal'

import { threadImagesRelative } from './chat-images.ts'
import { resolveSessionFile } from './events.ts'
import { NOSNIFF, json, readJsonObject } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf, type SessionRunningOf } from './session-summaries.ts'
import { computeTurnChanges, undoLastTurn } from './turn-changes.ts'

export interface TurnRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 本进程正在写的会话日志（单写者：读侧与 undo 都要拿同一个实例）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
  /** 本进程的运行态探针（`/turn-undo` 要拒在跑的会话：日志归那一轮写）。 */
  readonly runningOf: SessionRunningOf
}

export function turnRoutes(deps: TurnRoutesDeps): RouteDef[] {
  const root = deps.root
  const { runningLogs, runningOf } = deps
  return [
    {
      method: 'GET',
      path: '/trajectory',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 快照读（与 `/sessions/export` 同口径）：文件不存在即 404——**不**照搬 `/events` 的「允许订阅尚未
        // 创建的会话」（那是流，UI 会在会话创建前订阅；快照读拿一个空轨迹只会掩盖拼错的会话名）。
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          // 容忍末行撕裂（会话可能正在写）：轨迹是读侧派生，不该因为半行而整条不可用
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        return json(200, buildTrajectory(log.snapshot()))
      },
    },
    {
      method: 'GET',
      path: '/thread',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 快照读（与 `/trajectory` 同口径）：文件不存在即 404——不把「拼错的会话名」渲染成空会话。
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        // 呈现投影在 core（`buildThread`）：页面**不重算 fold**，只做「回合 → 组件」的映射。
        return json(200, { session: basename(file), ...threadImagesRelative(buildThread(log.snapshot()), root()) })
      },
    },
    {
      method: 'GET',
      path: '/turn-changes',
      // 回合文件改动卡（spec/web-turn-changes.md）：按影子快照算每一轮的真 diff（不是输入行数相加）。
      auth: 'any',
      run: async (request, ctx) => {
        const name = ctx.url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        try {
          // `session`：轮键在多条会话之间撞号（每条会话的用户消息 seq 都从 2 起），所以快照必须按会话认领
          // （决策 102）。id 取日志自己的 `session/created`，不从文件名猜。
          return json(200, await computeTurnChanges({
            cwd: root(),
            view: buildThread(log.snapshot()),
            ...(log.state.sessionId === undefined ? {} : { session: log.state.sessionId }),
          }), NOSNIFF)
        } catch (error) {
          return json(500, { error: `算回合文件改动失败：${error instanceof Error ? error.message : String(error)}` })
        }
      },
    },
    {
      method: 'POST',
      path: '/turn-undo',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; key?: unknown }
        const name = typeof req.session === 'string' ? req.session : ''
        const key = typeof req.key === 'number' ? req.key : Number(req.key)
        if (name === '' || !Number.isInteger(key)) return json(400, { error: '需要 session（文件名）与 key（用户消息 seq）', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        if (runningOf(file)) return json(409, { error: '会话还在跑：等这一轮结束再撤销（撤销会覆盖正在写的文件）', code: 'busy' })
        let log: EventLog
        try {
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        const 结果 = await undoLastTurn({ cwd: root(), view: buildThread(log.snapshot()), key })
        // 错误码走封闭词表（spec/web-errors.md）：撤销失败统一 409，只有「会话还在跑」用 busy。
        if (!结果.ok) return json(409, { error: 结果.reason ?? '撤销失败', code: 结果.原因码 === 'running' ? 'busy' : 'conflict', restored: 结果.restored, removed: 结果.removed })
        return json(200, { ok: true, restored: 结果.restored, removed: 结果.removed }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/revert',
      auth: 'any',
      run: async (request, ctx) => {
        const name = ctx.url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}`, code: 'not-found' })
        // 只读：给页面「哪些 seq 能当锚点、文件侧会怎样」。
        const plans = await planRevertAnchors({ sourceFile: file, cwd: root() })
        return json(200, {
          session: basename(file),
          plans: plans
            .filter((plan) => plan.status === 'boundary')
            .map((plan) => ({
              toSeq: plan.toSeq,
              strategy: plan.strategy,
              detail: plan.detail,
              ...(plan.checkpoint === undefined ? {} : { checkpoint: plan.checkpoint }),
            })),
          total: plans.length,
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/revert',
      auth: 'any',
      run: async (request) => {
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const name = typeof body.session === 'string' ? body.session : ''
        const toRaw = body.to
        const toSeq = typeof toRaw === 'number' && Number.isInteger(toRaw) && toRaw >= 1
          ? toRaw
          : typeof toRaw === 'string' && /^\d+$/.test(toRaw) && Number(toRaw) >= 1 ? Number(toRaw) : undefined
        if (name === '') return json(400, { error: '缺 session（要回退的会话文件名）', code: 'bad-request' })
        if (toSeq === undefined) return json(400, { error: 'to 须为 ≥1 的整数序号（要回退到哪条消息）', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}`, code: 'not-found' })
        if (runningLogs.has(file) || runningOf(file)) {
          return json(409, { error: '会话正在跑：回退会读一份正在写的日志，等它结束再回退', code: 'busy' })
        }
        if (body.plan === true) {
          const plan = await planRevert({ sourceFile: file, toSeq, cwd: root() })
          return json(200, { plan, applied: false }, NOSNIFF)
        }
        // 真回退：新会话文件（同毫秒撞名递增避让），源会话不动。
        let ts = Date.now()
        let newFile = makeNewSessionLogFile(root(), ts)
        while (existsSync(newFile)) newFile = makeNewSessionLogFile(root(), (ts += 1))
        try {
          const result = await revertToMessage({ sourceFile: file, toSeq, newFile, cwd: root() })
          return json(200, {
            applied: true,
            logFile: basename(newFile),
            toSeq: result.toSeq,
            ...(result.fileRestore === undefined ? {} : { fileRestore: result.fileRestore }),
            ...(result.fileRestoreSkipped === undefined ? {} : { fileRestoreSkipped: result.fileRestoreSkipped }),
          }, NOSNIFF)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
      },
    },
  ]
}
