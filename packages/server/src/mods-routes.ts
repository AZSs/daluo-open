/**
 * **桌面端的 mods 渲染面**（`X-03` 演进，spec/mods.md）：`GET /mods`。
 *
 * 拉取式协议的第一层：surface（桌面窗口的渲染层）主动来要，宿主不主动推树。
 * 响应只带**当前帧**：`revision` + 每棵树的纯数据 + 坏掉的 mod。surface 用 revision
 * 丢弃比已显示版本更旧的回复（与 wave 的 `revision` 同思路）。
 *
 * 为什么树不进事件流：mod 的面是**进程内运行态**（原则 1 豁免），不是会话真相；
 * 把它写进 append-only 日志等于给「画什么」造第二份真相。
 */
import type { ModsActionManager } from '@daluo/core/internal'

import type { RouteDef } from './routes.ts'

export interface ModsRoutesDeps {
  /** 惰性拿 manager（`server/src/mods.ts` 的 getter；没访问不读盘）。 */
  readonly mods: () => ModsActionManager
}

const 最大事件体 = 64 * 1024

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

export function modsRoutes(deps: ModsRoutesDeps): readonly RouteDef[] {
  return [
    {
      method: 'GET',
      path: '/mods',
      auth: 'cookie',
      run: async (request) => {
        const m = deps.mods()
        // 隔离宿主是异步加载的：等第一帧镜像到位再读，否则首屏拿到空树/空命令（AC-7 真机发现）
        await Promise.resolve(m.就绪)
        /** `?prompt=1` 才消费 `$.prompt.*` 请求：状态带与 Dock 各拉一次，不能让 Dock 抢走。 */
        const 要prompt = new URL(request.url).searchParams.get('prompt') === '1'
        // 先消费再取 revision：`取走prompt请求` 自己会涨版本，否则这一帧带的是消费前的 revision
        // 隔离宿主是异步的：不 await 会把这个 Promise 序列化成 `{}`，渲染层按数组迭代就崩
        const prompt = 要prompt ? await Promise.resolve(m.取走prompt请求()) : undefined
        const items = [...m.树s().entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, tree]) => ({ id, tree }))
        const panes = [...m.面板s().entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, tree]) => ({ id, tree }))
        return json(200, {
          revision: m.版本(),
          items,
          panes,
          status: m.状态行s(),
          toasts: m.提示s(),
          open: m.打开s(),
          commands: m.命令s(),
          // `$.prompt.*`（AC-33）：一次性请求，`?prompt=1` 读到即消费（桌面输入框由 web 侧应用）
          ...(prompt === undefined ? {} : { prompt }),
          toastExpiresAt: m.提示详情s().map((t) => t.expiresAt),
          failed: m.坏掉.map((b) => ({ id: b.文件, reason: b.原因 })),
        })
      },
    },
    {
      method: 'POST',
      path: '/mods/event',
      auth: 'cookie',
      run: async (request) => {
        // 先看声明长度，再读 body（读完再判等于先吃了 1MB 内存）
        const 声明长度 = Number(request.headers.get('content-length') ?? '')
        if (Number.isFinite(声明长度) && 声明长度 > 最大事件体) {
          return json(413, { error: `请求体超过 ${String(最大事件体)} 字节` })
        }
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > 最大事件体) {
          return json(413, { error: `请求体超过 ${String(最大事件体)} 字节` })
        }
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON' })
        }
        const 记录 = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        if (typeof 记录.id !== 'string' || 记录.id === '') return json(400, { error: '缺 id' })
        if (记录.id.length > 256) return json(400, { error: 'id 超过 256 字符' })
        const 种类 = 记录.kind
        if (种类 !== 'press' && 种类 !== 'submit' && 种类 !== 'select' && 种类 !== 'command') {
          return json(400, { error: 'kind 只认 press / submit / select / command' })
        }
        if (typeof 记录.key !== 'string' || 记录.key === '') return json(400, { error: '缺 key' })
        if (记录.key.length > 128) return json(400, { error: 'key 超过 128 字符' })
        // `command` 的 value 是命令参数（可省）；其余两种必须给字符串
        if (种类 !== 'press' && 种类 !== 'command' && typeof 记录.value !== 'string') {
          return json(400, { error: `${String(种类)} 需要字符串 value` })
        }
        if (种类 === 'command' && 记录.value !== undefined && 记录.value !== null && typeof 记录.value !== 'string') {
          return json(400, { error: 'command 的 value 必须是字符串（命令参数）' })
        }
        const m = deps.mods()
        const 结果 = await (种类 === 'command'
          ? m.运行命令(记录.id, 记录.key, typeof 记录.value === 'string' ? 记录.value : undefined)
          : m.事件(记录.id, 种类, 记录.key, 记录.value))
        return json(200, {
          ok: 结果.错误 === undefined,
          ...(结果.错误 === undefined ? {} : { error: 结果.错误 }),
          revision: m.版本(),
        })
      },
    },
  ]
}
