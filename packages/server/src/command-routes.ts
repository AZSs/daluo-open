/**
 * 内建命令两条（拆 `server.ts`，第 15 刀）：`GET /commands`（命令清单）与 `POST /command`
 * （对已有会话执行一条 `/title` 之类的命令）。
 *
 * **搬运动机**：命令表与执行都在 core（`createBuiltinCommandRegistry`）；载体只提供「当前根 +
 * 跑着的那份活日志」——跑到一半的会话要把命令**写进同一个 `EventLog` 实例**（单写者，同 `/answer`
 * 的口径），另开一份会让正在跑的那轮看不见这次改名/归档。
 *
 * **一条纪律**：**不预建空日志**（本仓红线：没有事件的会话文件会污染列表/搜索/导出）——
 * 命令是「对已有会话做的事」，会话还不存在就该先在输入框里说话。
 */
import { existsSync } from 'node:fs'

import { EventLog, createBuiltinCommandRegistry } from '@daluo/core'

import { resolveSessionFile } from './events.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { withSessionLog } from './session-log.ts'
import { sessionsDirOf } from './session-summaries.ts'

export interface CommandRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 本进程正在写的会话日志（命令要写进**同一个**实例，单写者）。 */
  readonly runningLogs: ReadonlyMap<string, EventLog>
}

export function commandRoutes(deps: CommandRoutesDeps): RouteDef[] {
  const root = deps.root
  const { runningLogs } = deps
  return [
    {
      method: 'GET',
      path: '/commands',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        return json(200, { commands: createBuiltinCommandRegistry().list().map((c) => ({ name: c.name, description: c.description })) }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/command',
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
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { logFile?: unknown; line?: unknown }
        if (typeof wanted.line !== 'string' || wanted.line.trim() === '') {
          return json(400, { error: '缺 line（要执行的命令行，形如 /title 新名）', code: 'bad-request' })
        }
        // 收进 const：属性窄化活不过回调（TS 不保证闭包执行时它还是那个类型）
        const line = wanted.line
        let file: string
        try {
          file = resolveSessionFile(sessionsDirOf(root()), typeof wanted.logFile === 'string' ? wanted.logFile : '')
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
        // **不预建空日志**（本仓红线：没有事件的会话文件会污染列表/搜索/导出）——
        // 命令是「对已有会话做的事」，会话还不存在就该先在输入框里说话。
        if (!existsSync(file)) return json(404, { error: '这个会话还没有日志（先发一条消息再敲命令）', code: 'not-found' })
        // 跑着的会话：**写进同一个 EventLog 实例**（单写者，同 /answer 的口径）——
        // 另开一份会让正在跑的那轮看不见这次改名/归档。整段（拿实例 → 执行命令 → 落事件）进写入闸：
        // 命令是读改写（`/title` 看当前标题再追加），两条并发命令各读一次旧态就会各写一条（issue #27）。
        return await withSessionLog(
          file,
          async (log) => {
            const message = await createBuiltinCommandRegistry().execute(log, line)
            if (message === undefined) {
              // admission miss（名字没注册/形态不对）：core **不落任何事件**，这里如实回 400
              return json(400, { error: `未知命令：${line.split(/\s+/)[0]}（GET /commands 看可用命令）`, code: 'unknown-command' })
            }
            return json(200, { ok: true, message }, NOSNIFF)
          },
          runningLogs,
        )
      },
    },
  ]
}
