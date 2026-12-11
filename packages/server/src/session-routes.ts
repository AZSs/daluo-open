/**
 * 会话面路由（拆 `server.ts`，第 6 刀）：`/sessions` 十条（列表 / 顺序 / 锚点 / 分叉 / 改名 /
 * 归档 / 标签 / 删除 / 导出）+ `/tokens` 一条。
 *
 * **搬运动机**：这一族只依赖「当前根 + 配置目录 + 本进程运行态」三件事，与 `/chat`、SSE、工具装配
 * 都不相干。搬的是**声明**：`root` 在载体里是 `let`（切根会变）⇒ 只收 getter，每个处理器用时才读。
 *
 * **三条纪律**（与搬出前逐字一致，别在后续改动里松掉）：
 * 1. **凡写日志的端点都有三道闸**：400 形状不对 / 404 没这个会话 / 409 正在跑（日志归那一轮写）；
 *    "在跑"= 本进程注册表 ∪ 本进程 `runningLogs` ∪ 本进程通道 ∪ **跨进程写者锁**（判定单一来源：
 *    `writer-guard.ts` 的 `writerBusyReason`）。**读改写必须在写入门内**（`withSessionLog`，issue #27）：
 *    409 只是「提前告知」，真正防并发的是按文件路径分键的那道闸 —— 判完到写之间那一轮可能刚好起来，
 *    所以闸内还要再判一次。
 * 2. **路径门只有一道**：`resolveSessionFile`（basename + `isWithinDir` + realpath 包含）——
 *    用户输入决定文件路径的地方一个都别绕开它。
 * 3. **`/sessions/export` 先 stat 再读流**（`G2-41`）：几百 MB 的会话不能一次拉进内存，
 *    超限直接 413 + 原始体积写进 `x-daluo-bytes`。
 */
import { createReadStream, existsSync } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { basename } from 'node:path'

import { EventLog, SETTING_UI_SESSION_ORDER, normalizeSessionOrder, withEventLogWriteLock, 取读位, 写读位, 读位文件, 读读位, 记读位, 加提醒, 删提醒, 写提醒, 提醒文件, 读提醒, 确认提醒, 该提醒 } from '@daluo/core'
import { ensureSession, withFileLock } from '@daluo/core/internal'
import {
  LifecycleUserError,
  SessionLabelError,
  WorkspaceLog,
  fileHash,
  forkSession,
  loadSettings,
  globalSettingsFile,
  globalWorkspaceRegistryFile,
  makeNewSessionLogFile,
  measureSessionTokens,
  estimateTokens,
  renameSession,
  selfContainedBoundaries,
  setSetting,
  setArchived,
  setLabels,
  updateSettings,
  type AskChannel,
} from '@daluo/core/internal'

import { classifiedErrorResponse } from './error-classify.ts'
import { resolveSessionFile } from './events.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import { 释放Repl会话 } from '@daluo/core/internal'
import { projectNameOf, realpathOrUndefined } from './project.ts'
import type { RouteDef } from './routes.ts'
import { orderOfRoot, sessionSummaries, sessionsDirOf, type SessionRunningOf } from './session-summaries.ts'
import { withSessionLog } from './session-log.ts'
import { writerBusyReason } from './writer-guard.ts'

export interface SessionRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 用户级配置目录（凭证/设置/工作区注册表都从它派生）。 */
  readonly configDir: () => string
  /** 本进程的运行态：这个会话文件此刻在跑吗（只有活动根问得出答案）。 */
  readonly runningOf: SessionRunningOf
  /** 本进程正在写的会话日志（`/chat` 期间持有；按 logFile 索引）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
  /**
   * 建一个新会话文件名（`D-27`：`POST /sessions` 用）。
   * 与 `/chat` 用**同一个**函数（`server.ts:newLogFile`）——两处各造一套编号会撞名。
   */
  readonly newLogFile: (root: string, ts: number) => string
  /** 本进程的 ask 通道（有通道 = 这个会话正在跑）。 */
  readonly channels: ReadonlyMap<string, AskChannel>
  /** 把活动根补进工作区登记表（幂等；分组视图要先调它，才看得见"我正在这个项目里"）。 */
  readonly ensureActiveRootRegistered: () => Promise<void>
  /** 单会话导出上限（`DaluoServerOptions.maxExportBytes` 已解析好）。 */
  readonly maxExportBytes: number
}

export function sessionRoutes(deps: SessionRoutesDeps): RouteDef[] {
  const root = deps.root
  const { configDir, runningOf, runningLogs, channels } = deps
  /** 提醒表就在配置目录旁边（与读位同档：服务端小文件，不进事件日志）。 */
  const 提醒路径 = (): string => 提醒文件(configDir())
  /** 提醒的每个写动作都是「读整表 → 改 → 原子写整表」：整段必须在文件锁内。 */
  const 改提醒 = (改: (表: ReturnType<typeof 读提醒>) => ReturnType<typeof 读提醒>): Promise<ReturnType<typeof 读提醒>> =>
    withFileLock(提醒路径(), async () => {
      const 新表 = 改(读提醒(提醒路径()))
      await 写提醒(提醒路径(), 新表)
      return 新表
    })
  /** 读位同理：并发记不同会话不能互相覆盖。 */
  const 改读位 = (改: (表: ReturnType<typeof 读读位>) => ReturnType<typeof 读读位>): Promise<ReturnType<typeof 读读位>> =>
    withFileLock(读位文件(configDir()), async () => {
      const 路径 = 读位文件(configDir())
      const 新表 = 改(读读位(路径))
      await 写读位(路径, 新表)
      return 新表
    })
  return [
    {
      /**
       * **定时提醒**（`D-16`）：到点**只提醒、不自动跑**。
       *
       * **刻意不做成 `inbox/queued`**：那是「排给会话的用户输入」，投递后模型会开跑一轮 ——
       * 正是用户否掉的行为。提醒要的是让人看见，不是让模型开工。
       * 所以这里只有「列 / 加 / 删 / 确认」四个动作，**没有任何「执行」端点**（判据钉着 404）。
       */
      method: 'GET',
      path: '/reminders',
      auth: 'any',
      run: async () => {
        const 表 = 读提醒(提醒路径())
        return json(200, { reminders: 表.reminders, due: 该提醒(表, new Date()) }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/reminders',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const 入 = (typeof body === 'object' && body !== null ? body : {}) as { id?: unknown; at?: unknown; text?: unknown; session?: unknown }
        if (typeof 入.id !== 'string' || 入.id.trim() === '') return json(400, { error: '缺 id（这条提醒的稳定标识）', code: 'bad-request' })
        if (typeof 入.at !== 'string' || Number.isNaN(Date.parse(入.at))) return json(400, { error: 'at 必须是可解析的 ISO 时间', code: 'bad-request' })
        if (typeof 入.text !== 'string' || 入.text.trim() === '') return json(400, { error: '缺 text（提醒什么）', code: 'bad-request' })
        const id = 入.id
        const at = 入.at
        const text = 入.text
        const session = typeof 入.session === 'string' && 入.session !== '' ? 入.session : undefined
        const 新表 = await 改提醒((表) => 加提醒(表, {
          id,
          at,
          text,
          ...(session === undefined ? {} : { session }),
        }))
        return json(200, { ok: true, reminders: 新表.reminders }, NOSNIFF)
      },
    },
    {
      method: 'DELETE',
      path: '/reminders',
      auth: 'any',
      run: async (request) => {
        const id = new URL(request.url).searchParams.get('id') ?? ''
        if (id === '') return json(400, { error: '缺 id（要删哪条）', code: 'bad-request' })
        const 新表 = await 改提醒((表) => 删提醒(表, id))
        return json(200, { ok: true, reminders: 新表.reminders }, NOSNIFF)
      },
    },
    {
      /** **确认看到**：写 `firedAt`，之后不再提醒（这就是「只提醒」的收口动作）。 */
      method: 'POST',
      path: '/reminders/ack',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const 入 = (typeof body === 'object' && body !== null ? body : {}) as { id?: unknown }
        if (typeof 入.id !== 'string' || 入.id === '') return json(400, { error: '缺 id（确认哪条）', code: 'bad-request' })
        const id = 入.id
        const 新表 = await 改提醒((表) => 确认提醒(表, id, new Date()))
        return json(200, { ok: true, reminders: 新表.reminders }, NOSNIFF)
      },
    },
    {
      /**
       * **会话读位**（`D-17`）：记住「这条会话读到哪儿」，换机器/换载体跟着走。
       *
       * 它**不是会话真相**（不进事件日志、不参与 fold），存在服务端的小文件
       * `read-positions.json` 里 —— 理由是它会随滚动一直变，写进日志只会让日志塞满 UI 噪声。
       */
      method: 'GET',
      path: '/read-position',
      auth: 'any',
      run: async (request) => {
        const name = new URL(request.url).searchParams.get('session') ?? ''
        if (name === '') return json(400, { error: '缺 session（要查哪条会话的读位）', code: 'bad-request' })
        const 表 = 读读位(读位文件(configDir()))
        return json(200, { position: 取读位(表, name) ?? null }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/read-position',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const 入 = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; seq?: unknown; visible?: unknown }
        if (typeof 入.session !== 'string' || 入.session.trim() === '') {
          return json(400, { error: '缺 session（要记哪条会话的读位）', code: 'bad-request' })
        }
        if (typeof 入.seq !== 'number' || !Number.isFinite(入.seq) || 入.seq < 0) {
          return json(400, { error: 'seq 必须是非负数字（视口顶端那条消息的 seq）', code: 'bad-request' })
        }
        if (typeof 入.visible !== 'number' || !Number.isFinite(入.visible) || 入.visible < 1) {
          return json(400, { error: 'visible 必须是 ≥1 的数字（当时露出的回合数）', code: 'bad-request' })
        }
        const session = 入.session
        const seq = 入.seq
        const visible = 入.visible
        const 新表 = await 改读位((表) => 记读位(表, session, { seq, visible }))
        return json(200, { ok: true, position: 取读位(新表, session) ?? null }, NOSNIFF)
      },
    },
    {
      /**
       * **建一个空会话**（`D-27`）：`POST /sessions` ⇒ `{ logFile, sessionId }`。
       *
       * 为什么必须有：`POST /chat` 是**阻塞**的（`chat-routes.ts` 跑完整轮才 `return json`），
       * 而新会话的 `logFile` 只有响应里才有 ⇒ 前端「从空态发一句话」必须**等整轮跑完**才能
       * 建标签页（真实现场：Docker 里在跑、界面停在空态）。有了这个端点，前端可以先建会话、
       * **立刻开标签**，再带着 `logFile` 发消息 —— 顺带 `/live` 增量也能按 logFile 接上。
       */
      method: 'POST',
      path: '/sessions',
      auth: 'any',
      run: async () => {
        const ts = Date.now()
        const sessionId = `s-${ts}`
        const logFile = deps.newLogFile(deps.root(), ts)
        const log = await EventLog.restore(logFile, { onTruncated: () => undefined })
        // 用**同一条**建会话规矩（`ensureSession`，幂等）：空日志只落一条 `session/created`，
        // 不在这里另写一套「建会话」——两套写法迟早分叉。
        await ensureSession(log, sessionId)
        return json(200, { logFile: basename(logFile), sessionId })
      },
    },
    {
      method: 'GET',
      path: '/sessions',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
    if (url.searchParams.get('grouped') === '1') {
        const includeArchived = url.searchParams.get('archived') === '1'
        await deps.ensureActiveRootRegistered()
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const real = await realpathOrUndefined(root())
        // **把活动根并进来**（同 `/workspaces`）：启动时用的根不一定被登记过，
        // 不并的话侧栏里连「我正在这个项目里」那一组都不出现。
        const 已登记 = log.state.workspaces
        const 活动根条目 = { workspaceId: 'active', root: real ?? root(), title: projectNameOf(root()) }
        const 根们 = real !== undefined && 已登记.some((w) => w.root === real)
          ? 已登记
          : [活动根条目, ...已登记]
        const groups = await Promise.all(根们.map(async (w) => {
          const active = real !== undefined && w.root === real
          if (!existsSync(w.root)) return { name: w.title, root: w.root, active, exists: false, sessions: [] }
          try {
            // 只对**活动根**传运行态供给。注：这条守卫今天**不可观测**（runningOf 按完整路径查，
            // 别的根的文件不可能命中），它是防御性的——若将来把键改成 basename，它能挡住
            // 「拿甲根的状态说乙根的事」。**别把它当成有判据覆盖**（变异②就是绿的那条）。
            const 一份 = await sessionSummaries(
              w.root, active ? runningOf : undefined,
              active ? orderOfRoot(await loadSettings(globalSettingsFile(configDir())), w.root) : undefined,
            )
            return {
              name: w.title, root: w.root, active, exists: true,
              // 每个根的派生 revision：**不发给客户端**（内部对账用），只进这次响应的 revision
              revision: 一份.revision,
              sessions: 一份.rows
                .filter((r) => includeArchived || r.archived !== true)
                .map(({ archived, ...rest }) => (includeArchived && archived === true ? { ...rest, archived: true } : rest)),
            }
          } catch (error) {
            return { name: w.title, root: w.root, active, exists: true, sessions: [], error: error instanceof Error ? error.message : String(error) }
          }
        }))
        // 活动工作区排最前（用户在看的是它）
        groups.sort((a, b) => Number(b.active) - Number(a.active))
        /**
         * **响应 revision**（`G10-39`）：把**每个根**的派生 revision + 归档档并起来算。
         *
         * 为什么不只算活动根：这条响应里**还有别的根**（分组视图把全部工作区都画出来）——
         * 只比活动根会在「别处新建/改了会话、换了个工作区」之后错误地回答「没变」，
         * 侧栏就永远看不到那一组。并进来之后，「同一个响应 revision」⟺「同一份响应」。
         */
        const 响应revision = fileHash(JSON.stringify([
          includeArchived, groups.map((g) => [g.root, g.exists, g.revision ?? g.error ?? '']),
        ]))
        if (url.searchParams.get('revision') === 响应revision) {
          return json(200, { unchanged: true, revision: 响应revision }, NOSNIFF)
        }
        return json(200, { groups: groups.map(({ revision: _r, ...g }) => g), active: root(), revision: 响应revision }, NOSNIFF)
    }
        const includeArchived = url.searchParams.get('archived') === '1'
        const 一份 = await sessionSummaries(
          root(), runningOf,
          orderOfRoot(await loadSettings(globalSettingsFile(configDir())), root()),
        )
        // 没变就别再回一份一模一样的大载荷（`G10-39`）：客户端据此跳过重建
        if (url.searchParams.get('revision') === 一份.revision) return json(200, { unchanged: true, revision: 一份.revision }, NOSNIFF)
        return json(200, {
          sessions: 一份.rows
            .filter((r) => includeArchived || r.archived !== true)
            .map(({ archived, ...rest }) => (includeArchived && archived === true ? { ...rest, archived: true } : rest)),
          archivedHidden: includeArchived ? 0 : 一份.rows.filter((r) => r.archived === true).length,
          revision: 一份.revision,
        })
      },
    },
    {
      method: 'ANY',
      path: '/sessions/order',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const settingsFile = globalSettingsFile(configDir())
        const stored = normalizeSessionOrder((await loadSettings(settingsFile)).values[SETTING_UI_SESSION_ORDER])
        if (method === 'GET') return json(200, { order: stored[root()] ?? [] }, NOSNIFF)
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const names = (typeof body === 'object' && body !== null ? (body as { names?: unknown }).names : undefined)
        if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || n === '')) {
          return json(400, { error: '缺 names（非空字符串数组）', code: 'bad-request' })
        }
        await updateSettings(settingsFile, (当前) => {
          const 最新 = normalizeSessionOrder(当前.values[SETTING_UI_SESSION_ORDER])
          return setSetting(当前, SETTING_UI_SESSION_ORDER, { ...最新, [root()]: names as string[] })
        })
        return json(200, { order: names }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/sessions/anchors',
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
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}`, code: 'not-found' })
        try {
          const log = await EventLog.restore(file, { onTruncated: () => undefined })
          return json(200, { anchors: selfContainedBoundaries(log.snapshot()) }, NOSNIFF)
        } catch (error) {
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
    {
      method: 'POST',
      path: '/sessions/fork',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; at?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        // `at` = 从这条消息分叉（源 seq）。**校验留给 core**：它比这里知道得多——越界要报范围、
        // 锚点还得落在回合边界（前缀里每个 tool-call 都要有结果），不合法时它会**列出最近的合法锚点**，
        // 那条消息是可行动的（页面照实转给用户，不吞）。
        if (req.at !== undefined && (!Number.isInteger(req.at) || (req.at as number) < 1)) {
          return json(400, { error: '`at` 须为正整数序号', code: 'bad-request' })
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        const 分支busy = writerBusyReason({ runningOf, runningLogs, channels }, file)
        if (分支busy !== undefined) {
          return json(409, { error: `${分支busy}：分支要读它的完整前缀，等这一轮结束（或先停止）`, code: 'busy' })
        }
        try {
          // 读源文件前缀这件事也要排队（issue #27）：不进闸就可能读到别人正写到一半的前缀。
          // 这里只读源（新文件是新名字、没有竞争者）⇒ 用 `withLogLock`，不需要先 restore 源日志。
          return await withEventLogWriteLock(file, async () => {
            const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
            if (仍忙 !== undefined) {
              return json(409, { error: `${仍忙}：分支要读它的完整前缀，等这一轮结束（或先停止）`, code: 'busy' })
            }
            // 新文件名与 run/chat 同约定（s-<ts>.jsonl），撞名递增避让 ⇒ 不覆盖既有会话、身份也不撞
            const forked = await forkSession({
              sourceFile: file,
              newFile: makeNewSessionLogFile(root(), Date.now()),
              ...(req.at === undefined ? {} : { atSeq: req.at as number }),
            })
            return json(200, { session: basename(forked.file), forkedFrom: req.session, ...(req.at === undefined ? {} : { at: req.at }) }, NOSNIFF)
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
      path: '/sessions/rename',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; title?: unknown; archived?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        // 在跑吗：本进程的注册表 + **跨进程的写者锁**（判定单一来源：`writer-guard.ts`）
        const busy = writerBusyReason({ runningOf, runningLogs, channels }, file)
        if (busy !== undefined) return json(409, { error: `${busy}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
        try {
          if (url.pathname === '/sessions/delete') {
            // 删除**不写日志** ⇒ 不进 `withSessionLog`（它要先 restore，corrupt 的会话就删不掉了）；
            // 但路径闸还是要进：等正在写的那一次 append 落完，别删到半截（issue #27）。
            return await withEventLogWriteLock(file, async () => {
              const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
              if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
              await rm(file) // 删的是**唯一真相**：不可逆，页面必须两步确认
              // **会话级 vm 也要收**（`R-01`，spec 决策 8）：删了会话却留着它的 REPL 变量 = 内存里的幽灵
              释放Repl会话(file) // 键 = 会话日志绝对路径（与 dispatch 注入的 `log.file` 同一个值）
              return json(200, { session: req.session, deleted: true }, NOSNIFF)
            })
          }
          // 「领取 + restore + append」整段在路径闸内跑（issue #27）；忙判定在闸内**再判一次**——
          // 从上面那次判完到我真写之间，那一轮可能刚好起来（TOCTOU）。
          return await withSessionLog(file, async (log) => {
            const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
            if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
            if (url.pathname === '/sessions/rename') {
              if (typeof req.title !== 'string' || req.title.trim() === '') {
                return json(400, { error: '缺 title（非空字符串）', code: 'bad-request' })
              }
              await renameSession(log, req.title.trim()) // 空/超长在 core 拒（单一校验来源）
              return json(200, { session: req.session, title: req.title.trim() }, NOSNIFF)
            }
            const archived = req.archived === true
            await setArchived(log, archived)
            return json(200, { session: req.session, archived }, NOSNIFF)
          }, runningLogs)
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
      path: '/sessions/archive',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; title?: unknown; archived?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        // 在跑吗：本进程的注册表 + **跨进程的写者锁**（判定单一来源：`writer-guard.ts`）
        const busy = writerBusyReason({ runningOf, runningLogs, channels }, file)
        if (busy !== undefined) return json(409, { error: `${busy}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
        try {
          if (url.pathname === '/sessions/delete') {
            // 删除**不写日志** ⇒ 不进 `withSessionLog`（它要先 restore，corrupt 的会话就删不掉了）；
            // 但路径闸还是要进：等正在写的那一次 append 落完，别删到半截（issue #27）。
            return await withEventLogWriteLock(file, async () => {
              const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
              if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
              await rm(file) // 删的是**唯一真相**：不可逆，页面必须两步确认
              // **会话级 vm 也要收**（`R-01`，spec 决策 8）：删了会话却留着它的 REPL 变量 = 内存里的幽灵
              释放Repl会话(file) // 键 = 会话日志绝对路径（与 dispatch 注入的 `log.file` 同一个值）
              return json(200, { session: req.session, deleted: true }, NOSNIFF)
            })
          }
          // 「领取 + restore + append」整段在路径闸内跑（issue #27）；忙判定在闸内**再判一次**——
          // 从上面那次判完到我真写之间，那一轮可能刚好起来（TOCTOU）。
          return await withSessionLog(file, async (log) => {
            const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
            if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
            if (url.pathname === '/sessions/rename') {
              if (typeof req.title !== 'string' || req.title.trim() === '') {
                return json(400, { error: '缺 title（非空字符串）', code: 'bad-request' })
              }
              await renameSession(log, req.title.trim()) // 空/超长在 core 拒（单一校验来源）
              return json(200, { session: req.session, title: req.title.trim() }, NOSNIFF)
            }
            const archived = req.archived === true
            await setArchived(log, archived)
            return json(200, { session: req.session, archived }, NOSNIFF)
          }, runningLogs)
        } catch (error) {
          if (error instanceof LifecycleUserError) return json(400, { error: error.message, code: 'bad-request' })
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
    /**
     * **会话标签**（R25 决策；spec/session-events.md）：给"这次 run 关联哪个业务实体"这类**关联标识**
     * 一个去处，而**不给事件词表开注册口子**。写进日志（`session/labels` 事件，走唯一真相那条路），
     * 但 `fold` 对它显式 no-op ⇒ **不进决策链**；读它走 `/sessions` 返回里的 `labels`（独立投影）。
     *
     * 三道闸与 `/sessions/archive` 同款（凡写日志的端点都该有）：400 形状不对 / 404 没这个会话 /
     * 409 正在跑（日志归那一轮写）。
     */
    {
      method: 'POST',
      path: '/sessions/labels',
      auth: 'any',
      run: async (request) => {
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; labels?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        if (typeof req.labels !== 'object' || req.labels === null || Array.isArray(req.labels)) {
          return json(400, { error: 'labels 要是对象（字符串字典；{} 表示清空）', code: 'bad-request' })
        }
        const labels: Record<string, string> = {}
        for (const [k, v] of Object.entries(req.labels as Record<string, unknown>)) {
          if (typeof v !== 'string') return json(400, { error: `标签值必须是字符串：${k}`, code: 'bad-request' })
          labels[k] = v
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        // 在跑吗：本进程的注册表 + **跨进程的写者锁**（判定单一来源：`writer-guard.ts`）
        const busy = writerBusyReason({ runningOf, runningLogs, channels }, file)
        if (busy !== undefined) return json(409, { error: `${busy}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
        try {
          // 「领取 + restore + append」整段在路径闸内跑（issue #27），忙判定在闸内再判一次
          return await withSessionLog(file, async (log) => {
            const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
            if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
            await setLabels(log, labels)
            return json(200, { session: req.session, labels }, NOSNIFF)
          }, runningLogs)
        } catch (error) {
          if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
    {
      method: 'POST',
      path: '/sessions/delete',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; title?: unknown; archived?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session', code: 'bad-request' })
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        // 在跑吗：本进程的注册表 + **跨进程的写者锁**（判定单一来源：`writer-guard.ts`）
        const busy = writerBusyReason({ runningOf, runningLogs, channels }, file)
        if (busy !== undefined) return json(409, { error: `${busy}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
        try {
          if (url.pathname === '/sessions/delete') {
            // 删除**不写日志** ⇒ 不进 `withSessionLog`（它要先 restore，corrupt 的会话就删不掉了）；
            // 但路径闸还是要进：等正在写的那一次 append 落完，别删到半截（issue #27）。
            return await withEventLogWriteLock(file, async () => {
              const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
              if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
              await rm(file) // 删的是**唯一真相**：不可逆，页面必须两步确认
              return json(200, { session: req.session, deleted: true }, NOSNIFF)
            })
          }
          // 「领取 + restore + append」整段在路径闸内跑（issue #27）；忙判定在闸内**再判一次**——
          // 从上面那次判完到我真写之间，那一轮可能刚好起来（TOCTOU）。
          return await withSessionLog(file, async (log) => {
            const 仍忙 = writerBusyReason({ runningOf, runningLogs, channels }, file)
            if (仍忙 !== undefined) return json(409, { error: `${仍忙}：等这一轮结束再改它（日志归它写）`, code: 'busy' })
            if (url.pathname === '/sessions/rename') {
              if (typeof req.title !== 'string' || req.title.trim() === '') {
                return json(400, { error: '缺 title（非空字符串）', code: 'bad-request' })
              }
              await renameSession(log, req.title.trim()) // 空/超长在 core 拒（单一校验来源）
              return json(200, { session: req.session, title: req.title.trim() }, NOSNIFF)
            }
            const archived = req.archived === true
            await setArchived(log, archived)
            return json(200, { session: req.session, archived }, NOSNIFF)
          }, runningLogs)
        } catch (error) {
          if (error instanceof LifecycleUserError) return json(400, { error: error.message, code: 'bad-request' })
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
    {
      method: 'GET',
      path: '/sessions/export',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let exportFile: string
        try {
          // **用户输入决定文件路径 ⇒ 必须走同一道门**（basename + isWithinDir + realpath 包含）
          exportFile = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        /**
         * **先预扫体积，再决定读还是拒**（`G2-41`，spec/session-export.md 演进节）。
         *
         * 此前是 `readFile(exportFile)` 一把梭：一份几百 MB 的会话会把**整个文件**拉进内存
         * （并且把事件循环按住），而客户端还在傻等 —— 一次导出不该变成一次内存事故。
         * 现在：`stat` 先看体积，超限直接 **413**（一个字节都不读），并把**原始体积**写进响应头
         * （客户端据此知道「要导出的东西到底多大」，而不是只看到一句「太大了」）。
         */
        let 体积: number
        try {
          体积 = (await stat(exportFile)).size
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        const 上限 = deps.maxExportBytes
        if (体积 > 上限) {
          return json(413, {
            error: `会话文件 ${体积} 字节，超过导出上限 ${上限} 字节`,
            // 413 的**词表码**是 `payload-too-large`（`spec/web-errors.md`；自己另造一个会被漏斗拦成 500）
            code: 'payload-too-large',
            bytes: 体积,
            limit: 上限,
          }, {
            ...NOSNIFF,
            // **原始体积**写进响应头：客户端/运维一眼看得出「有多大」（错误体里也有，头是给脚本的）
            'x-daluo-bytes': String(体积),
            // **排除清单**：单会话导出**没有任何排除项** —— 如实写 `none`，别让客户端去猜
            // 「是没有排除，还是这家店不报排除」（`G2-41` 的原话要求「排除清单写进响应头」；
            // 本仓的导出是**单文件**，没有多文件打包那份排除名单，如实标 `none`）
            'x-daluo-excluded': 'none',
          })
        }
        // 读用**流**（不是 `readFile`）：体积已过门，但仍不该为一次下载把整份塞进内存
        const 流 = createReadStream(exportFile) as unknown as ReadableStream<Uint8Array>
        return new Response(流, {
          status: 200,
          headers: {
            'content-type': 'application/x-ndjson; charset=utf-8',
            // 浏览器有了它才会当下载而不是当页面渲染
            'content-disposition': `attachment; filename="${basename(exportFile)}"`,
            'content-length': String(体积),
            // 这两条在**成功**的时候也要有（脚本两端读同一组头，不必分叉）
            'x-daluo-bytes': String(体积),
            'x-daluo-excluded': 'none',
          },
        })
      },
    },
    {
      method: 'GET',
      path: '/tokens',
      // **排在表末尾**：`/tokens` 与 `/trajectory` 是同类（读侧派生），但插在中间会**位移其后全部
      // `file:line` 引用**——本仓 spec 有十来处引用 `server.ts:NNNN`（web-errors / provider-probe /
      // run-registry / agent-parity…）。追加在末尾 = 那些引用一个都不用动（别把它挪回中间）。
      //
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url } = ctx
        const name = url.searchParams.get('session') ?? ''
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), name)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // 快照读（与 `/trajectory` 同口径）：文件不存在即 404——**不**照搬 `/events` 的「允许订阅尚未
        // 创建的会话」（那是流，UI 会在会话创建前订阅；快照读拿一个空账只会掩盖拼错的会话名）。
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${name}` })
        let log: EventLog
        try {
          // 容忍末行撕裂（会话可能正在写）：账是读侧派生，不该因为半行而整条不可用
          log = await EventLog.restore(file, { onTruncated: () => undefined })
        } catch (error) {
          return json(404, { error: `会话文件不存在或不可读：${name}`, cause: error instanceof Error ? error.message : String(error) })
        }
        // token 计量快照（spec/token-meter.md）：平铺返回（与 `/provider` 给分母对称）。
        // 读侧用**仓库缺省密度**估算（`estimateTokens`）——声明的 `charsPerToken` 接的是会话内的
        // `TokenEstimator`（压缩阈值那条路），读侧没有活会话的自校准状态。
        return json(200, measureSessionTokens(log.snapshot(), estimateTokens))
      },
    },
  ]
}
