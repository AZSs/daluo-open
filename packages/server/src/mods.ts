/**
 * **桌面端的 mods 接线**（`X-03` 演进，spec/mods.md 决策 5″）。
 *
 * **破坏性重构（2026-12-01）**：mods 子系统是 cordis 插件；本文件在私有 Context 上惰性
 * `applyMods`，并把 **service**（不是裸 manager）交给装配面与 tool-dispatch。
 */
import { join } from 'node:path'

import { Context } from '@daluo/cordis'
import { applyMods, type ModsService } from '@daluo/core/internal'

export interface LazyModsService {
  /** 首次调用才读盘；之后复用同一个服务。 */
  get(): ModsService
  /** 关闭时释放服务（清 toast 定时器）并 dispose 私有 Context。幂等。 */
  dispose(): void
}

export function createLazyModsService(configDir: () => string, workspace: () => string): LazyModsService {
  let ctx: Context | undefined
  let service: ModsService | undefined
  let closed = false
  return {
    get: () => {
      if (closed) throw new Error('mods 服务已关闭')
      if (service === undefined) {
        ctx = new Context()
        service = applyMods(ctx, { dir: join(configDir(), 'plugins'), workspace: workspace(), watch: true })
      }
      return service
    },
    dispose: () => {
      if (closed) return
      closed = true
      service?.dispose()
      void ctx?.fiber.dispose()
      service = undefined
      ctx = undefined
    },
  }
}
