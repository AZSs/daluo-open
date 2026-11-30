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
import type { ModManager } from '@daluo/core/internal'

import type { RouteDef } from './routes.ts'

export interface ModsRoutesDeps {
  /** 惰性拿 manager（`server/src/mods.ts` 的 getter；没访问不读盘）。 */
  readonly mods: () => ModManager
}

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
      run: () => {
        const m = deps.mods()
        const items = [...m.树s().entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, tree]) => ({ id, tree }))
        return json(200, {
          revision: m.版本(),
          items,
          failed: m.坏掉.map((b) => ({ id: b.文件, reason: b.原因 })),
        })
      },
    },
  ]
}
