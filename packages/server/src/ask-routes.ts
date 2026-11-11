/**
 * 授权应答面三条（拆 `server.ts`，第 8 刀）：`POST /answer`（对一条 `ask/requested` 作答）、
 * `GET /grants`（本会话已授予的工具确认，可枚举）、`POST /grants/revoke`（撤销一条授予）。
 *
 * **搬运动机**：这三条只认两张**按会话文件索引的表**——`channels`（每次 run 一个的临时通道）与
 * `grantsBySession`（**会话级**的授予账本）。两张表都由载体持有（通道在 run 里建、账本跨 run 存活），
 * 所以这里收的是**表本身的引用**，不是快照：读写都直接落在同一实例上，`/chat` 那边批的授予
 * 这边立刻查得到（「批了就生效」不需要额外同步）。
 *
 * **一条纪律**（2026-09-22 定，别在后续改动里改成读通道）：**存在性判据是 `grantsBySession`，
 * 不是运行中的通道**。授予活到会话结束、通道活到本 run 收尾——拿通道当判据会让「这一回合刚批的
 * 总是允许，跑完就查不到也撤不掉」，与「本会话内不再询问」的语义直接矛盾。
 */
import type { AskChannel, SessionGrants } from '@daluo/core/internal'

import type { AnswerRequest } from './server-types.ts'
import { resolveSessionFile } from './events.ts'
import { json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf } from './session-summaries.ts'

export interface AskRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 每会话的 ask 通道（run 期间存在；`/answer` 要拿到**跑那个会话的通道**——应答写进同一个 `EventLog`）。 */
  readonly channels: ReadonlyMap<string, AskChannel>
  /** 每会话的授予账本（会话级；`list` / `revoke` 是它的两个口）。 */
  readonly grantsBySession: ReadonlyMap<string, SessionGrants>
}

export function askRoutes(deps: AskRoutesDeps): RouteDef[] {
  const root = deps.root
  const { channels, grantsBySession } = deps
  return [
    {
      method: 'POST',
      path: '/answer',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as Partial<AnswerRequest>
        if (typeof req.session !== 'string' || typeof req.id !== 'string') {
          return json(400, { error: '缺 session / id' })
        }
        // 与 /events 的 `session`、/chat 的 `logFile` **同一条路径门**（用户可控文件名只有这三处）
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const channel = channels.get(sessionFile)
        if (channel === undefined) {
          // 该会话没有在跑的通道（没跑 / 已结束 / 应答来晚了）——**不静默成功**
          return json(409, { error: '该会话当前没有等待应答的通道（没在跑，或已结束）' })
        }
        try {
          await channel.answer(req.id, {
            ...(typeof req.allow === 'boolean' ? { allow: req.allow } : {}),
            ...(typeof req.optionId === 'string' ? { optionId: req.optionId } : {}),
            ...(req.modifiedInput !== undefined ? { modifiedInput: req.modifiedInput } : {}),
            ...(typeof req.answer === 'string' ? { answer: req.answer } : {}),
            ...(Array.isArray(req.selected) ? { selected: req.selected } : {}),
          })
        } catch (error) {
          // 未知/已应答的 id：409（一条决定只用一次——重复沿用必须看得见地失败）
          return json(409, { error: error instanceof Error ? error.message : String(error) })
        }
        return json(200, { ok: true })
      },
    },
    {
      method: 'GET',
      path: '/grants',
      // 本会话已授予的**工具确认**（`spec/permission-response.md` 决策 3）：**可枚举**——
      // 「撤得掉」的前提是「数得出来」（S-01 立下的两条规矩，这里同样成立）。
      //
      // **读的是 `grantsBySession` 而不是运行中的通道**（2026-09-22 定）：授予的寿命是**会话级**
      // （跨回合、跨 run，进程结束才失效），而通道是**每次 /chat 的临时件**（run 收尾就 delete）。
      // 拿通道当存在性判据会让「这一回合刚批的总是允许，跑完就查不到、也撤不掉」——与那一档
      // 「本会话内不再询问」的语义直接矛盾。
      auth: 'any',
      run: async (request, ctx) => {
        const { url } = ctx
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(root()), url.searchParams.get('session') ?? '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 没授予过 ⇒ 空表（**不是错误**）：问一个没批过的会话本该得到「没有」
        const 账 = grantsBySession.get(sessionFile)
        if (账 === undefined) return json(200, { grants: [] })
        return json(200, {
          // 形状：**账本视图**（撤销过的也带着 `allowed:false` 报出来——那是审计事实）。
          // 呈现侧只画 `allowed` 的那几条（面板写的是「本会话**已允许**」）。
          grants: 账.list().map((row) => ({
            // 键 → 工具名（本端点只说这一个类别的事；未来若列出别的类别再改形状）
            toolName: row.key.startsWith('tool:') ? row.key.slice('tool:'.length) : row.key,
            description: row.description,
            allowed: row.allowed,
            ...(row.at !== undefined ? { at: row.at } : {}),
            ...(row.reason !== undefined ? { reason: row.reason } : {}),
          })),
        })
      },
    },
    {
      method: 'POST',
      path: '/grants/revoke',
      // 撤销一个本会话的工具授予（同 `/answer` 的路径门与 cookie 围栏）。
      //
      // **幂等**：没有账本 / 没授予过 ⇒ `changed: false`（不是错误——撤销一个不存在的东西
      // 不该让人处理失败，也与 `SessionGrants.revoke` 的「撤销从未授予过的 = 空操作」同一口径）。
      // 读的是 `grantsBySession`（见 GET /grants 的注释：授予是会话级、通道是每 run 的临时件）。
      auth: 'any',
      run: async (request, ctx) => {
        let body: unknown
        try {
          body = JSON.parse(await request.text())
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; toolName?: unknown }
        if (typeof req.session !== 'string' || typeof req.toolName !== 'string') {
          return json(400, { error: '缺 session / toolName' })
        }
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const 账 = grantsBySession.get(sessionFile)
        if (账 === undefined) return json(200, { ok: true, changed: false })
        return json(200, {
          ok: true,
          changed: 账.revoke(req.toolName, { at: new Date().toISOString(), reason: '用户撤销本会话授予' }),
        })
      },
    },
  ]
}
