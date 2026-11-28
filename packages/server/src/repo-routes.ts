/**
 * 三条**读侧**线（拆 `server.ts`，第 13 刀）：`GET /tasks` / `POST /task-stop`（后台任务）、
 * `GET /git` / `GET /git/diff`（仓库事实）、`GET/POST /feedback`（消息反馈）。
 *
 * **搬运动机**：三族都只认「当前根」——后台任务是**进程级**登记（`backgroundRegistry()`），
 * git 事实从盘面现读，反馈写在会话日志里（`feedbackEntries` / `recordFeedback` 是 core 的口）。
 * 载体里没有一处运行时状态被它们碰到，所以这一刀之后 `server.ts` 与它们完全无关。
 *
 * **一条纪律**：`/feedback` 的不合规一律 **400 + core 的原话**（`LifecycleUserError` 是用户错误，
 * 不是 500）——把用户输入错误报成 500 会让页面显示"服务器崩了"，而其实只该改一下输入。
 */
import { existsSync } from 'node:fs'

import { EventLog, checkoutGitBranch, commitGitPaths, listGitBranches, readGitDiff, readGitFacts } from '@daluo/core'
import { backgroundRegistry, feedbackEntries, recordFeedback, retractFeedback } from '@daluo/core/internal'

import { resolveSessionFile } from './events.ts'
import { NOSNIFF, json, readJsonObject } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { withSessionLog } from './session-log.ts'
import { sessionsDirOf } from './session-summaries.ts'
import { mapBackgroundTask } from './team-panel.ts'

export interface RepoRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 启动档位（`GET /tasks` 的响应里如实带出去；`null` = 没给）。 */
  readonly profile: string | null
  /** 本进程正在写的会话日志：`/feedback` 要拿到**活日志**，别另开一份读（跑着的那一轮读的是内存 fold 态）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
  /** 本 host 的归属 id（`D-18`）：`/tasks` 只列自己起的后台任务。 */
  readonly hostOwner: string
}

export function repoRoutes(deps: RepoRoutesDeps): RouteDef[] {
  const root = deps.root
  const { runningLogs } = deps
  return [
    {
      method: 'GET',
      path: '/tasks',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        // 统一执行态在 core 一处映射（`agent/task-status.ts`）：机器枚举 + 屏上文案都给，页面不再各写词表。
        // **只列本 host 的**（`D-18` 多窗口）：每窗口只看自己起的后台任务。
        const tasks = backgroundRegistry().list({ owner: deps.hostOwner }).map((task) => mapBackgroundTask(task))
        return json(200, { tasks }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/task-stop',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const taskId = typeof body.taskId === 'string' ? body.taskId : ''
        if (taskId === '') return json(400, { error: '缺 taskId', code: 'bad-request' })
        /**
         * **只能停自己的**（`D-18`）：多窗口下 A 窗口不该停掉 B 窗口起的任务
         * （同一条纪律：可见面按归属收窄，动作用同一个口径校验）。
         */
        const 目标 = backgroundRegistry().get(taskId)
        // 口径与 `list` 一致：自己的 + **无归属的**（谁也都能看见 ⇒ 谁也都能停）。
        if (目标 !== undefined && 目标.owner !== deps.hostOwner && 目标.owner !== undefined) {
          return json(404, { error: '没有这条任务（它可能属于另一个窗口）', code: 'not-found' })
        }
        return json(200, backgroundRegistry().stop(taskId))
      },
    },
    {
      method: 'GET',
      path: '/git',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        return json(200, await readGitFacts(root()), NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/git/diff',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const rel = url.searchParams.get('path') ?? ''
        if (rel === '') return json(400, { error: '缺 path', code: 'bad-request' })
        const result = await readGitDiff(root(), rel)
        return json(200, { path: rel, ...result }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/git/branches',
      auth: 'any',
      run: async () => {
        return json(200, await listGitBranches(root()), NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/git/branch',
      auth: 'any',
      run: async (request) => {
        // 切分支会改整棵工作树：有会话在跑就明拒（与切项目 409 同一条理由，不把它正在用的文件换掉）。
        if (runningLogs.size > 0) {
          return json(409, { error: '有会话在跑：切分支会改工作树，等它结束再切', code: 'busy' })
        }
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        const name = typeof body.name === 'string' ? body.name : ''
        const 结果 = await checkoutGitBranch(root(), name)
        if (!结果.ok) return json(400, { error: 结果.error ?? '切分支失败', code: 'bad-request' })
        return json(200, { branch: 结果.branch }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/git/commit',
      // `D-24` 第十四刀：只提交**显式列出的路径**（不 `git add -A`）、信息由用户填、**不 push**。
      // 有会话在跑就 409：提交会动索引/工作树，而那一轮可能正在改同一批文件。
      auth: 'any',
      run: async (request) => {
        if (runningLogs.size > 0) {
          return json(409, { error: '有会话在跑：提交会动工作区/索引，等它结束再提交', code: 'busy' })
        }
        const body = await readJsonObject(request)
        if (body === null) return json(400, { error: 'body 非 JSON' })
        const 原始 = body.paths
        if (!Array.isArray(原始) || 原始.some((p) => typeof p !== 'string')) {
          return json(400, { error: 'paths 必须是字符串数组' })
        }
        const message = typeof body.message === 'string' ? body.message : ''
        const 结果 = await commitGitPaths(root(), 原始 as string[], message)
        if (!结果.ok) {
          // 错误码走词表缺省：400 bad-request / 409 conflict / 500 internal（不新造码）
          const 状态 = 结果.code === 'nothing' ? 409 : 结果.code === 'failed' ? 500 : 400
          return json(状态, { error: 结果.error ?? '提交失败' })
        }
        return json(200, { commit: 结果.commit ?? '' }, NOSNIFF)
      },
    },
    {
      method: 'ANY',
      path: '/feedback',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = method === 'GET' ? (url.searchParams.get('session') ?? '') : ''
        let body: unknown = {}
        let sessionName = name
        if (method === 'POST') {
          const raw = await request.text()
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
          sessionName = String((body as { session?: unknown }).session ?? '')
        }
        if (sessionName === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), sessionName)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${sessionName}`, code: 'not-found' })
        if (method === 'GET') {
          // 只读：跑着的那一轮读的是活日志的内存 fold 态（同 /queue 的口径），不进闸
          const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
          return json(200, { entries: feedbackEntries(log) }, NOSNIFF)
        }
        const req = body as { op?: unknown; kind?: unknown; rating?: unknown; messageSeq?: unknown; category?: unknown; note?: unknown; id?: unknown }
        try {
          // 读改写（读条目 → 算事件 → append → 回投影）整段进写入闸（issue #27）
          return await withSessionLog(file, async (log) => {
            if (req.op === 'retract') {
              await retractFeedback(log, String(req.id ?? ''))
              return json(200, { op: 'retract', entries: feedbackEntries(log) }, NOSNIFF)
            }
            const id = await recordFeedback(log, {
              kind: req.kind === 'session' ? 'session' : 'message',
              ...(req.rating === 'positive' || req.rating === 'negative' ? { rating: req.rating } : {}),
              ...(typeof req.messageSeq === 'number' ? { messageSeq: req.messageSeq } : {}),
              ...(typeof req.category === 'string' ? { category: req.category } : {}),
              ...(typeof req.note === 'string' ? { note: req.note } : {}),
            })
            return json(200, { op: 'record', id, entries: feedbackEntries(log) }, NOSNIFF)
          }, runningLogs)
        } catch (error) {
          // 不合规一律 400 + core 的原话（LifecycleUserError 是用户错误，不是 500）
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
      },
    },
  ]
}
