/**
 * 运行态四条（拆 `server.ts`，第 9 刀）：`GET /running`（**按会话**的一个布尔）+
 * `GET /runs` / `GET /runs/:id` / `POST /runs/:id/cancel`（**按 run** 的全量视图，R10
 * `spec/run-registry.md`）。
 *
 * **搬运动机**：注册表（`RunRegistry`）由载体持有并随 run 写入，这四条只**读**它——
 * 身份与状态在注册表里，进度与正文仍在会话日志里（注册表不复制正文）。收的是注册表引用 + 一个
 * `runningOf` 探针，没有任何装配知识。
 *
 * **一条纪律**：`?session=`（会话 **id**）与 `?file=`（日志文件名）是**两个参数**，不做宽容匹配——
 * 仓里这两样东西在别处同名不同义（`/running?session=` 要的是文件名），混着认会静默查错。
 */
import { RunRegistry, SessionLabelError, assertLabelsOk, type EventLog } from '@daluo/core'

import { resolveSessionFile } from './events.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf, type SessionRunningOf } from './session-summaries.ts'
import { 运行阶段, type ToolActivity } from './tool-activity.ts'

export interface RunRoutesDeps {
  /** 并发闸上限（`0` = 不限；`spec/web-concurrency.md`）：`/runs` 的 `limit` 字段用。 */
  readonly maxConcurrentRuns: number
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** run 注册表（载体持有：每次 `/chat` 起 run 时写入）。 */
  readonly runs: RunRegistry
  /** 本进程的运行态探针（按**解析后的日志文件**判，不是按会话名）。 */
  readonly runningOf: SessionRunningOf
  /** 运行中的活日志（取 seq 水位用；不在表里 = 这个会话此刻没有活日志）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
  /** 每调用的在跑集合（`D-29` 修正：页面按 `toolCallId` 逐条判定，不再用会话级布尔顶替）。 */
  readonly toolActivity: ToolActivity
}

export function runRoutes(deps: RunRoutesDeps): RouteDef[] {
  const root = deps.root
  const { runs, runningOf, runningLogs, toolActivity } = deps
  return [
    {
      method: 'GET',
      path: '/running',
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
        // 与改动前同口径：按**解析后的日志文件**判（`runningOf` 就是干这个的），而不是按会话名
        //
        // `toolCallIds` + `seq`（`D-29` 修正）：页面**逐条**判定「进行中 / 中断」。集合是进程内登记
        // （进程死即灭，原则 1 的豁免）；`seq` 是这份快照对应的日志水位——页面拿它区分
        // ①快照**之后**才起的调用（当前这一轮刚起，乐观按在跑）与 ②快照之前的悬挂调用（旧轮遗留，中断）。
        // 没有活日志就不给 `seq`：页面只认集合，不猜。
        const log = runningLogs.get(file)
        const 在跑 = runningOf(file)
        return json(200, {
          running: 在跑,
          toolCallIds: toolActivity.running(file),
          // 阶段（`D-24` 第十五刀）：post = 主循环已结束、只剩记忆提取/上下文上报。
          // 没有在跑就不发阶段（页面不把上一次的值当现在）。
          ...(() => {
            const phase = 运行阶段(在跑, toolActivity.running(file).length, toolActivity.post(file))
            return phase === undefined ? {} : { phase }
          })(),
          ...(log === undefined ? {} : { seq: log.nextSeq() - 1 }),
        })
      },
    },
    /**
     * **run 注册表**（R10；spec/run-registry.md）：三条端点把"哪个 run 在跑、谁启的、什么时候起的、
     * 结果怎样、能不能取消"从**只有服务端内部知道**变成可查询的基座能力。
     *
     * 与 `/running` 的分工：`/running` 是**按会话**的一个布尔（页面用它画"进行中"），
     * 这三条是**按 run** 的全量视图（产品用它做"这条记录的任务在跑吗/进度/结果"）。
     * 进度与结果**仍从会话日志读**（日志是唯一真相）——注册表只提供身份与状态，不复制正文。
     */
    {
      method: 'GET',
      path: '/runs',
      auth: 'any',
      run: async (request, ctx) => {
        const { url } = ctx
        const session = url.searchParams.get('session')
        // `?file=`：**日志文件名**（`s-123.jsonl`）。与 `?session=`（会话 **id**）分开两个参数是**有意**的——
        // 仓里这两样东西在别处都叫 `session`（`/running?session=` 要的是文件名！），同名不同义最容易咬人。
        // 不做"两个都试试"的宽容匹配。
        const file = url.searchParams.get('file')
        const status = url.searchParams.get('status')
        // `?mine=1`：**只回我启的**（R5 principal 的落点——本机那条路恒为 'local'，
        // 产品接了自己的 verifier 之后"我启的 run"才真的有区分度）
        const mine = url.searchParams.get('mine') === '1'
        // R14：**按标签查 run**（`?meta=k=v`，可重复，**全部满足**）。`k=v` 按**第一个** `=` 切分——
        // 值里允许 `=`（URL / base64 填充常带），键里不允许（键是产品自己起的短名字，限制它不痛）。
        // **不做宽容匹配**：没有 `=` / 键为空 / **同一个键给两个值**一律 400。最后一条尤其要紧——
        // 若按"后一个赢"，`?meta=record=42&meta=record=43` 这种拼错会**静默**变成另一个查询（不报错）。
        const metaQuery: Record<string, string> = {}
        for (const pair of url.searchParams.getAll('meta')) {
          const i = pair.indexOf('=')
          if (i <= 0) return json(400, { error: `meta 要写成 k=v（收到 ${JSON.stringify(pair)}）`, code: 'bad-request' })
          const k = pair.slice(0, i)
          if (Object.prototype.hasOwnProperty.call(metaQuery, k)) {
            return json(400, { error: `meta 的同一个键给了两个值：${k}`, code: 'bad-request' })
          }
          metaQuery[k] = pair.slice(i + 1)
        }
        // 查询也走同一套上限（决策 5）：33 对标签的查询与 33 条标签的写入是同一个越界，都该 fail loud。
        if (Object.keys(metaQuery).length > 0) {
          try {
            assertLabelsOk(metaQuery)
          } catch (error) {
            if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
            throw error
          }
        }
        const 合法状态 = ['running', 'done', 'failed', 'cancelled'] as const
        if (status !== null && !(合法状态 as readonly string[]).includes(status)) {
          return json(400, { error: `status 只能是 ${合法状态.join(' / ')}`, code: 'bad-request' })
        }
        const list = runs.list({
          ...(session !== null && session !== '' ? { sessionId: session } : {}),
          ...(file !== null && file !== '' ? { logFile: file } : {}),
          ...(status !== null ? { status: status as (typeof 合法状态)[number] } : {}),
          ...(mine ? { principalId: ctx.principal?.id ?? 'local' } : {}),
          ...(Object.keys(metaQuery).length > 0 ? { meta: metaQuery } : {}),
        })
        const 活跃 = list.filter((r) => r.status === 'running').length
        // `limit`（`spec/web-concurrency.md`）：把「上限」和「此刻在跑」放在同一处——否则调用方只能自己猜为什么 429。
        return json(200, { runs: list, running: 活跃, limit: { maxConcurrent: deps.maxConcurrentRuns, active: 活跃 } }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/runs/:id',
      auth: 'any',
      run: async (request, ctx) => {
        const { params, method, url } = ctx
        const run = runs.get(params.id ?? '')
        if (run === undefined) return json(404, { error: `没有这个 run：${params.id}`, code: 'not-found' })
        return json(200, { run }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/runs/:id/cancel',
      auth: 'any',
      run: async (request, ctx) => {
        const { params, method, url } = ctx
        const run = runs.get(params.id ?? '')
        if (run === undefined) return json(404, { error: `没有这个 run：${params.id}`, code: 'not-found' })
        // **幂等**：没在跑就回 `cancelled:false` + 当前状态（"取消失败"与"本来就没跑"是两件事，
        // 但对调用方的含义相同：现在没有在跑的东西了）——不报错，也不假装成功
        const 结果 = runs.cancel(params.id ?? '')
        return json(200, { cancelled: 结果.cancelled, run: runs.get(params.id ?? '') }, NOSNIFF)
      },
    },
  ]
}
