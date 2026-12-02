/**
 * **桌面端的 mods 接线**（`X-03` 演进，spec/mods.md 决策 5″）。
 *
 * **破坏性重构（2026-12-01）**：mods 子系统是 cordis 插件；本文件在私有 Context 上惰性
 * `applyMods`，并把 **service**（不是裸 manager）交给装配面与 tool-dispatch。
 */
import { join } from 'node:path'

import { Context } from '@daluo/cordis'
import { applyMods, createIsolatedModManager, type ModsPluginConfig, type ModsService } from '@daluo/core/internal'

export interface LazyModsService {
  /** 首次调用才读盘；之后复用同一个服务。 */
  get(): ModsService
  /** 关闭时释放服务（清 toast 定时器）并 dispose 私有 Context。幂等。 */
  dispose(): void
}

export function createLazyModsService(
  configDir: () => string,
  workspace: () => string,
  env: NodeJS.ProcessEnv,
): LazyModsService {
  let ctx: Context | undefined
  let service: ModsService | undefined
  let closed = false
  return {
    get: () => {
      if (closed) throw new Error('mods 服务已关闭')
      if (service === undefined) {
        ctx = new Context()
        const dir = join(configDir(), 'plugins')
        /**
         * **隔离开关**（spec/mods-isolation.md，过渡期）：`DALUO_MODS_ISOLATE=1` 时执行在常驻子进程，
         * 渲染态由父进程镜像；不设 = 进程内（行为与从前逐字一致）。热重载在隔离模式暂不接。
         */
        const 隔离 = env.DALUO_MODS_ISOLATE === '1'
        const manager = 隔离 ? createIsolatedModManager({ dir, workspace: workspace() }) : undefined
        // 桌面 Dock 是窄栏：视口列数由桌面端用 DALUO_CC_COLUMNS 给（缺省仍由 manager 用 120）
        const 列 = Number(env.DALUO_CC_COLUMNS)
        const 行 = Number(env.DALUO_CC_ROWS)
        const ccViewport = Number.isFinite(列) && 列 > 0
          ? () => ({ columns: 列, ...(Number.isFinite(行) && 行 > 0 ? { rows: 行 } : {}) })
          : undefined
        const 配置: ModsPluginConfig = manager === undefined
          ? { dir, workspace: workspace(), watch: true, ...(ccViewport === undefined ? {} : { ccViewport }) }
          : { dir, workspace: workspace(), manager }
        service = applyMods(ctx, 配置)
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
