/**
 * 宿主侧四条（拆 `server.ts`，第 14 刀）：`GET /apps`（可打开的应用清单）、`POST /open-external`、
 * `POST /session-profile`（会话内切权限档）、`GET /refs`（`@` 引用的候选清单）。
 *
 * **搬运动机**：这一族只认「当前根」——清单按平台现取（`applicationRoots`），打开动作是注入点
 * （`openExternal`，判据要能拦下别真起进程），`/session-profile` 写的是会话日志里的档位事件。
 * 载体里没有一处运行时状态被它碰到。
 *
 * **一条纪律**：平台可注入（`hostPlatform`）——判据要能验到别的平台分支，不能只在 macOS 上跑绿。
 * 同款先例在上游 `OpenInAppInternals.platform`。
 */
import { existsSync } from 'node:fs'

import { EventLog } from '@daluo/core'

import { applicationRoots, launchDetached, launchSpecFor, listApplications } from './open-external.ts'
import { resolveSessionFile } from './events.ts'
import { fileErrorStatus, resolveWorkspacePath } from './files.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import { REFERENCE_PROMPT, listCandidates } from './refs.ts'
import type { RouteDef } from './routes.ts'
import { withSessionLog } from './session-log.ts'
import { sessionsDirOf } from './session-summaries.ts'

export interface ExternalRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 启动档位（`/session-profile` 的缺省档；`null` = 没给）。 */
  readonly profile: string | null
  /** 宿主平台（可注入：判据要能验到别的平台分支）。 */
  readonly hostPlatform: () => NodeJS.Platform
  /** 应用清单的根（缺省按平台取 `applicationRoots(hostPlatform())`）。 */
  readonly appRoots?: readonly string[]
  /** 打开外部应用的注入点（缺省 `launchDetached`；判据注入假实现，别真起进程）。 */
  readonly openExternal?: (spec: { command: string; args: string[] }) => Promise<void>
  /** 本进程正在写的会话日志（`/session-profile` 要写**活日志**——跑到一半的会话也切得了档）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
  /**
   * 当前生效的会话档（载体里的 `let`：每次 `/chat` 开头按日志刷新）。
   * `set` 是**即时生效**那一半——日志已落事件，这里只是让"当前这轮之后"立刻跟上。
   */
  readonly effectiveProfile: { set(value: string): void }
}

export function externalRoutes(deps: ExternalRoutesDeps): RouteDef[] {
  const root = deps.root
  const { runningLogs } = deps
  return [
    {
      method: 'GET',
      path: '/apps',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const roots = deps.appRoots ?? applicationRoots(deps.hostPlatform())
        const apps = roots.length === 0 ? [] : await listApplications(roots)
        return json(200, { platform: deps.hostPlatform(), supported: roots.length > 0, roots, apps }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/open-external',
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
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as {
          target?: unknown; app?: unknown; path?: unknown; reveal?: unknown
        }
        if (wanted.target !== 'finder' && wanted.target !== 'app') {
          return json(400, { error: "target 只能是 'finder' 或 'app'", code: 'bad-request' })
        }
        // path = **工作区相对**（缺省 '' = 活动根）；reveal = 在文件管理器里选中它（缺省 false）。
        // 类型在进路径门之前就判：`path: 42` 不该先被当成路径再报一个含糊的错。
        if (wanted.path !== undefined && typeof wanted.path !== 'string') {
          return json(400, { error: 'path 必须是字符串（相对工作区根的路径）', code: 'bad-request' })
        }
        if (wanted.reveal !== undefined && typeof wanted.reveal !== 'boolean') {
          return json(400, { error: 'reveal 必须是 boolean', code: 'bad-request' })
        }
        const 相对路径 = typeof wanted.path === 'string' ? wanted.path : ''
        const reveal = wanted.reveal === true
        let target: { kind: 'finder' } | { kind: 'app'; app: string }
        if (wanted.target === 'finder') {
          target = { kind: 'finder' }
        } else {
          if (typeof wanted.app !== 'string' || wanted.app.trim() === '') {
            return json(400, { error: 'target=app 时缺 app（应用名，取自 GET /apps）', code: 'bad-request' })
          }
          const roots = deps.appRoots ?? applicationRoots(deps.hostPlatform())
          const known = roots.length === 0 ? [] : await listApplications(roots)
          // **只认清单里的名字**：`open -a` 的参数不来自用户字符串（这条是安全边界，不是体验问题）
          if (!known.includes(wanted.app)) {
            return json(400, { error: `不认识这个应用：${wanted.app}（GET /apps 看清单）`, code: 'unknown-app' })
          }
          target = { kind: 'app', app: wanted.app }
        }
        // 路径门与 /file 一族同源：绝对路径 / `..` / 软链越界 ⇒ 400（`fileErrorStatus` 带稳定 code）。
        // 这一道是必须的：`open`/`explorer` 的 argv 直接来自它，路径若能从请求体逃出工作区，
        // 一个 cookie 就能把宿主机任意文件交给 GUI 打开。
        let 绝对路径: string
        try {
          绝对路径 = await resolveWorkspacePath(root(), 相对路径)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
        const spec = launchSpecFor(deps.hostPlatform(), target, 绝对路径, { reveal })
        if (spec === null) {
          const 动作 = reveal ? '在文件管理器里选中' : '打开工作区'
          return json(501, { error: `这个平台（${deps.hostPlatform()}）上做不到「${动作}」`, code: 'unsupported' })
        }
        try {
          await (deps.openExternal ?? ((s2) => launchDetached(s2)))(spec)
        } catch (error) {
          return json(500, { error: error instanceof Error ? error.message : String(error), code: 'launch-failed' })
        }
        return json(200, { ok: true, command: spec.command, args: spec.args }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/session-profile',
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
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; profile?: unknown }
        if (wanted.profile !== 'read-only' && wanted.profile !== 'workspace' && wanted.profile !== 'danger-full') {
          return json(400, { error: "profile 只能是 read-only / workspace / danger-full", code: 'bad-request' })
        }
        // 收进 const：属性窄化活不过回调（TS 不保证闭包执行时它还是那个联合类型）
        const profile = wanted.profile
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), typeof wanted.session === 'string' ? wanted.session : '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        if (!existsSync(file)) return json(404, { error: '这个会话还没有日志（先发一条消息再切档）', code: 'not-found' })
        // 整段进写入闸（issue #27）：读身份 → 取号 → append 是读改写，两条并发切档不能各写一条。
        return await withSessionLog(
          file,
          async (log) => {
            const sessionId = log.state.sessionId
            if (sessionId === undefined) return json(409, { error: '会话还没有身份（缺 session/created）', code: 'conflict' })
            await log.append({
              sessionId, seq: log.nextSeq(), ts: new Date().toISOString(),
              type: 'policy/profile', profile, by: 'user',
            })
            // 生效档跟着更新（下一次 /chat 会再按日志确认一次——这里只是让"当前这轮之后"立刻对）。
            // 放在 append 之后：日志是真相，没落盘就不改生效档。
            deps.effectiveProfile.set(profile)
            return json(200, { ok: true, profile, appliesTo: 'next-request' }, NOSNIFF)
          },
          runningLogs,
        )
      },
    },
    {
      method: 'GET',
      path: '/refs',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        try {
          return json(200, await listCandidates(root(), url.searchParams.get('query') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
  ]
}
