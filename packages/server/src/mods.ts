/**
 * **桌面端的 mods 接线**（`X-03` 演进，spec/mods.md 决策 5′）。
 *
 * 为什么单独一个文件：`server.ts` 有源码预算 ceiling（只降不升），而这段接线只有一件事——
 * 按 `<configHome>/mods` **惰性**建一个 core 的 `ModManager`。把它放在这里，载体文件只留
 * 「一行创建 + 一个 getter」，以后 `web-rpc` 的渲染路由也从本文件接出去。
 *
 * **惰性**：没访问就不读盘。于是没装 mod、也没访问的 server，行为与加这个功能之前逐字相同；
 * 测试不注入 `configHome` 时也不会去碰用户真实目录（同 `configHome` 那条先例）。
 */
import { join } from 'node:path'

import { createModManager, type ModManager } from '@daluo/core/internal'

/**
 * 返回一个惰性 getter：首次调用才建 manager，之后复用同一个实例。
 *
 * `configDir` 传函数而不是字符串：载体切根 / 配置目录变化时，getter 拿到的永远是最新值
 * （`server.ts` 的 `configDir()` 是闭包，不是启动期快照）。
 */
export function createLazyModManager(configDir: () => string): () => ModManager {
  let manager: ModManager | undefined
  return () => (manager ??= createModManager({ dir: join(configDir(), 'mods') }))
}
