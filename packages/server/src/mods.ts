/**
 * **桌面端的 mods 接线**（`X-03` 演进，spec/mods.md 决策 5″）。
 *
 * **破坏性重构（2026-12-01）**：不再手工 `createModManager`；mods 子系统是 cordis 插件，
 * 由 `applyMods` 在私有 Context 上提供 `ctx.mods` 服务，本文件只留惰性 getter。
 *
 * **惰性**：没访问就不读盘；测试不注入 `configHome` 时也不会碰用户真实目录。
 */
import { join } from 'node:path'

import { Context } from '@daluo/cordis'
import { applyMods, type ModsService } from '@daluo/core/internal'

/**
 * 返回惰性 getter：首次调用才装配服务，之后复用。
 * `configDir` 传函数：首次创建时读一次，之后复用同一个服务。
 */
export function createLazyModsService(configDir: () => string): () => ModsService {
  let service: ModsService | undefined
  return () => {
    service ??= applyMods(new Context(), { dir: join(configDir(), 'mods') })
    return service
  }
}
