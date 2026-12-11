/**
 * 输入面六条（拆 `server.ts`，第 19 刀）：`GET /search`（会话检索）、`POST|GET /upload`
 * （附件收件箱）、`POST/GET /queue`（待发队列：增/改/删/改道）、`POST /interrupt`、
 * `POST /command/stop`（停掉一条在跑的命令）。
 *
 * **搬运动机**：这一族全是「往会话里塞东西」或「读会话附近的东西」——写入口都走 core 的队列原语
 * （`enqueueInput` / `editInput` / `removeInput` / `requeueInput`），读的是本进程的活日志与通道。
 * 载体只提供「当前根 + 跑着的那份活日志 + 通道表 + run 注册表」。
 *
 * **两条纪律**：
 * 1. **队列的写必须落在活日志实例上**（单写者）：跑到一半的会话另开一份 `EventLog`，正在跑的那轮
 *    就看不见这次入队/改道（`onAppend` 订阅挂在那份活实例上）。issue #27 之后「另开一份会不会写坏文件」
 *    已由按路径分键的写入闸挡住，但**看得见**这件事仍然只有活实例能给。
 * 2. **core 的用户错误如实转 400**（`LifecycleUserError`：空内容 / 待发项不在队列里），不吞成 500。
 */
import { existsSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { EventLog, RunRegistry, type SessionIndex } from '@daluo/core'
import { LifecycleUserError, daluoDirOf, editInput, enqueueInput, isWithinDir, liveWriterPid, 命令流, pendingInputs, removeInput, requeueInput, withFileLock, writerBusyMessage, 锁占用错误 } from '@daluo/core/internal'

import { classifiedErrorResponse } from './error-classify.ts'
import { resolveSessionFile } from './events.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import { MAX_UPLOAD_SUFFIX, UPLOADS_SUBDIR, looksLikeText, readCappedBytes, safeUploadName } from './request-body.ts'
import type { RouteDef } from './routes.ts'
import { withSessionLog } from './session-log.ts'
import { 搜索响应 } from './search-route.ts'
import { sessionsDirOf, type SessionRunningOf } from './session-summaries.ts'
import type { AskChannel } from '@daluo/core/internal'

export interface InputRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 本进程正在写的会话日志（队列写入必须落在**同一个实例**上）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
  /** run 注册表（`/interrupt` 要按 logFile 取消正在跑的那一条）。 */
  readonly runs: RunRegistry
  /** ask 通道表（`/queue` 判「在跑」的口径之一）。 */
  readonly channels: ReadonlyMap<string, AskChannel>
  /** 运行态探针。 */
  readonly runningOf: SessionRunningOf
  /** 用户级配置目录（`/search` 的意图检索要它）。 */
  readonly configDir: () => string
  /**
   * 工具装配（`/search` 只用它的诊断 probe：probe 决定装配里有没有那一条）。
   * 装配本身按根缓存、由载体持有 —— 这里只要一个"用时才建"的入口。
   */
  readonly buildTools: () => Promise<{ readonly sessionIndex?: SessionIndex }>
}

export function inputRoutes(deps: InputRoutesDeps): RouteDef[] {
  const root = deps.root
  const { runningLogs, runs, channels, runningOf, configDir, buildTools } = deps
  return [
    {
      method: 'GET',
      path: '/search',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => 搜索响应({ url: ctx.url, activeRoot: root(), configDir: configDir(), buildTools }),
    },
    {
      method: 'POST',
      path: '/upload',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        let uploadName: string
        try {
          uploadName = safeUploadName(url.searchParams.get('name') ?? '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' }, NOSNIFF)
        }
        // Web Request 的 arrayBuffer：载体无关（自定义载体照样能用），且**二进制安全**——
        // 不走 request.text()（那会把非 UTF-8 的字节改掉，而"原样存"是这条能力的判据之一）
        const bytes = Buffer.from(await request.arrayBuffer())
        if (bytes.length === 0) return json(400, { error: '空文件（0 字节）不上传', code: 'bad-request' }, NOSNIFF)
        if (bytes.length > ctx.maxBodyBytes) {
          return json(413, {
            error: `超过 ${ctx.maxBodyBytes} 字节上限（与请求体上限同源，不另开特例）：大文件请直接放进工作区再用 @ 引用`,
            code: 'payload-too-large',
          }, NOSNIFF)
        }
        const dir = join(daluoDirOf(root()), UPLOADS_SUBDIR)
        mkdirSync(dir, { recursive: true })
        // 永不覆盖：撞名就加后缀（做了两次防线：basename 已排除分隔符 + 这里的包含判定兜底）
        let target = join(dir, uploadName)
        let suffix = 0
        while (existsSync(target)) {
          if (suffix >= MAX_UPLOAD_SUFFIX) {
            return json(409, { error: `同名文件太多（已到 ${MAX_UPLOAD_SUFFIX} 个后缀），换个名字再传`, code: 'busy' }, NOSNIFF)
          }
          suffix += 1
          const dot = uploadName.lastIndexOf('.')
          const stem = dot > 0 ? uploadName.slice(0, dot) : uploadName
          const ext = dot > 0 ? uploadName.slice(dot) : ''
          target = join(dir, `${stem}-${suffix}${ext}`)
        }
        const relative = `.daluo/${UPLOADS_SUBDIR}/${basename(target)}`
        if (!isWithinDir(root(), target)) {
          return json(400, { error: '上传目标越界', code: 'outside-workspace' }, NOSNIFF)
        }
        // **原样落字节**（不是「读成字符串再写回去」——那会改掉非 UTF-8 的字节）
        await writeFile(target, bytes)
        const textLike = looksLikeText(bytes)
        return json(200, {
          name: basename(target),
          path: relative,
          bytes: bytes.length,
          textLike,
          // 如实说清两种结局：非文本落盘了但**模型拿不到内容**（读面只回文本）
          ...(textLike ? {} : { note: '非文本（含 NUL 或非法 UTF-8）：已落盘，但读面只回文本——模型拿不到内容' }),
        }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/queue',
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
        // 跑着就写/读**那条活日志**（缺省 messageInbox 读的是它的内存态）；否则从文件 restore
        const log = runningLogs.get(file) ?? (await EventLog.restore(file, { onTruncated: () => undefined }))
        // 直接读 fold 态（单一真相，页面不自己维护影子状态）
        return json(200, { pending: pendingInputs(log) }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/interrupt',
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
        const req = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown }
        if (typeof req.session !== 'string' || req.session === '') return json(400, { error: '缺 session' })
        let sessionFile: string
        try {
          sessionFile = resolveSessionFile(sessionsDirOf(root()), req.session) // 同 /events、/answer 的路径门
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        const 取消 = runs.cancelByLogFile(sessionFile)
        if (!取消.cancelled) return json(409, { error: '该会话没在跑（没有可中断的回合）' })
        return json(200, { ok: true }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/command/stop',
      // R6：cookie 或 Bearer **任一**有效（与 /interrupt /terminal/signal 同族）。
      auth: 'any',
      /**
       * **单独停某一条命令**（`G2-44`，spec/command-stream.md）。
       *
       * 与 `/interrupt` 的分工：那条停的是**整个回合**（模型的下一步、后面的计划全没）；这条只收掉
       * **一条正在跑的命令**（进程树一起收，`G2-46` 那套），模型拿到的是「这条被停了」的结果，可以
       * 换条命令继续。以前遇到跑飞的命令只有「停整个回合」这一个选择，代价是整轮白跑。
       *
       * 三档结果各说各的（**不折成一个 false**）：`已停` 200 / `已结束` 409（本来就没在跑）/
       * `没有这条` 404（从来没见过或早清出了保留窗口）。带 `session` 就顺带挡跨会话。
       */
      run: async (request, ctx) => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as { toolCallId?: unknown; session?: unknown }
        if (typeof req.toolCallId !== 'string' || req.toolCallId === '') return json(400, { error: '缺 toolCallId', code: 'bad-request' })
        let 会话: string | undefined
        if (typeof req.session === 'string' && req.session !== '') {
          try {
            会话 = resolveSessionFile(sessionsDirOf(root()), req.session) // 同 /events、/answer 的路径门
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
          }
        }
        const 果 = 命令流().停(req.toolCallId, 会话)
        if (果 === '已停') return json(200, { ok: true, stopped: true, toolCallId: req.toolCallId }, NOSNIFF)
        // 409/404 都用**词表里已有的**码（`error-codes.ts` 是封闭词表：编一个 `already-finished`
        // 会在响应构造处直接抛 ⇒ 500，而 500 把「已经结束了」说成了「服务坏了」）。
        if (果 === '已结束') return json(409, { error: '这条命令已经结束了', code: 'conflict' }, NOSNIFF)
        return json(404, { error: '没有这条在跑的命令', code: 'not-found' }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/queue',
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
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as {
          session?: unknown
          op?: unknown
          id?: unknown
          content?: unknown
          placement?: unknown
        }
        if (typeof req.session !== 'string' || req.session === '') {
          return json(400, { error: '缺 session', code: 'bad-request' })
        }
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), req.session)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        if (!existsSync(file)) return json(404, { error: `会话文件不存在：${req.session}`, code: 'not-found' })
        const content = typeof req.content === 'string' ? req.content : ''
        const id = typeof req.id === 'string' ? req.id : ''
        const placement = req.placement === 'steering' ? 'steering' : req.placement === 'queued' ? 'queued' : undefined
        // issue #27：四个 op 都是**读改写**（读 pending → 算事件 → append → 回投影）。整段进写入闸，
        // 否则两条并发请求各读一次旧态、各自算 seq ⇒ 会话被写成 `[1,2,3,3]` 后 `[corrupt]`。
        try {
          return await withFileLock(file, async () => {
            // 与 CLI queue / Runner 启动共用短临界区；锁内只查 live writer，不自己再抢长时写者锁。
            // 其他进程的 Runner 活着 ⇒ 409；本进程 Runner 活着 ⇒ 允许写 live 实例（同一进程由写者锁保护）。
            const 写者pid = liveWriterPid(file)
            if (写者pid !== undefined && (写者pid !== process.pid || !runningLogs.has(file))) {
              return json(409, { error: writerBusyMessage(写者pid), code: 'busy' }, NOSNIFF)
            }
            return await withSessionLog(
              file,
              async (log) => {
              if (req.op === 'add') {
                const newId = await enqueueInput(log, { content, ...(placement === undefined ? {} : { placement }) })
                return json(200, { id: newId, op: 'add', pending: pendingInputs(log) }, NOSNIFF)
              }
              if (req.op === 'edit') {
                await editInput(log, id, content)
                return json(200, { id, op: 'edit', pending: pendingInputs(log) }, NOSNIFF)
              }
              if (req.op === 'remove') {
                await removeInput(log, id)
                return json(200, { id, op: 'remove', pending: pendingInputs(log) }, NOSNIFF)
              }
              if (req.op === 'steer') {
                await requeueInput(log, id, placement ?? 'steering')
                return json(200, { id, op: 'steer', pending: pendingInputs(log) }, NOSNIFF)
              }
                return json(400, { error: `未知 op：${String(req.op)}（add / edit / remove / steer）`, code: 'bad-request' })
              },
              runningLogs,
            )
          })
        } catch (error) {
          // core 的用户级错误（空内容 / 待发项不在队列里）如实转成 400——**不吞**
          if (error instanceof LifecycleUserError) {
            return json(400, { error: error.message, code: 'bad-request' })
          }
          if (error instanceof 锁占用错误) {
            return json(409, { error: error.message, code: 'busy' }, NOSNIFF)
          }
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'internal' })
        }
      },
    },
  ]
}
