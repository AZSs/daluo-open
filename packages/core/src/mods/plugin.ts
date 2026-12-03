/**
 * **mods 子系统 = 一个 cordis 插件**（`spec/mods.md` 决策 5″，2026-12-01 用户定稿）。
 *
 * 插件负责**提供 `ctx.mods` 服务**；具体的 mod 是服务加载的**子集**（沙箱模块），不是一个个
 * cordis 插件——mod 需要 vm 超时与声明式树，和进程内受信任的 cordis 插件不是同一层。
 *
 * **破坏性**：载体不再 `createModManager`，也不再往 decision ctx 塞裸 manager；只消费服务。
 */
import type { Context } from '@daluo/cordis'

import type { CcFacts } from './cc/runtime.ts'
import { createModManager, type ModManager } from './manager.ts'
import { MODS_SERVICE } from './service.ts'
import { 诊断单行 } from './diagnostics.ts'

export { MODS_SERVICE }

/** 同步结果或异步结果（隔离宿主是异步的；进程内是同步的）。 */
export type 可能异步<T> = T | Promise<T>

/**
 * **服务层可见的 manager 面**（P2-2 阶段 2）：读操作同步（渲染态镜像），
 * 动作（事件/命令/钩子/关闭）允许异步——隔离宿主与进程内实现共用这个类型。
 */
export type ModsActionManager = Omit<ModManager, '事件' | '运行命令' | '钩子' | '取走prompt请求' | '关闭' | '重载'> & {
  事件: (...args: Parameters<ModManager['事件']>) => 可能异步<ReturnType<ModManager['事件']>>
  运行命令: (...args: Parameters<ModManager['运行命令']>) => 可能异步<ReturnType<ModManager['运行命令']>>
  钩子: (...args: Parameters<ModManager['钩子']>) => 可能异步<ReturnType<ModManager['钩子']>>
  取走prompt请求: (...args: Parameters<ModManager['取走prompt请求']>) => 可能异步<ReturnType<ModManager['取走prompt请求']>>
  重载?: () => void
  关闭: () => 可能异步<void>
  /** 隔离子进程第一次加载完成（进程内实现可缺省）。 */
  就绪?: Promise<void>
}

export interface ModsService {
  readonly manager: ModsActionManager
  /** 目录（由载体算好传进来；core 不猜 `<configHome>` 约定）。 */
  readonly dir: string
  /** 装配时的实际配置（幂等冲突时用来比对，AC-41）。 */
  readonly workspace?: string
  readonly fsWrite?: 'workspace' | 'deny'
  readonly watch?: boolean
  /** `tool-dispatch` 通过 ctx 调它派发 `tool.call`。 */
  钩子: ModsActionManager['钩子']
  dispose(): void
}

export interface ModsPluginConfig {
  /** mods 目录；由载体算好（core 不猜用户目录）。 */
  readonly dir: string
  /** `$.fs` 的工作区根；缺省 = 没有工作区（fs 不可用）。 */
  readonly workspace?: string
  readonly 日志?: (level: 'log' | 'warn' | 'error', 文本: string) => void
  /** `$.turn.abort` 的默认目标（TUI 传 interrupt.abort；server 靠钩子覆盖）。 */
  readonly 收当前轮?: (reason: string) => void
  /** `$.fs` 写权限档（AC-41）：缺省可写；`deny` = 只读。 */
  readonly fsWrite?: 'workspace' | 'deny'
  /** CC 桥事实（session/usage）；headless run 也要传。 */
  readonly ccFacts?: CcFacts
  /** CC 渲染视口（TUI 传终端尺寸）。 */
  readonly ccViewport?: () => { columns?: number; rows?: number }
  /** 热重载（AC-42）：watch 插件目录。 */
  readonly watch?: boolean
  /** 注入替代实现（P2-2：隔离宿主）。缺省 = 进程内 manager。 */
  readonly manager?: ModsActionManager
}

/**
 * **同步装配版**：cordis 的 `ctx.plugin` 是异步生效的（探测：同步 `get` 不到、下一 tick 才有），
 * 而 server 的 `handle.mods` 是同步 API。这里把 apply 体抽出来，载体可在启动时直接同步装配；
 * `modsPlugin` 只是它的 cordis 包装（CLI 走异步插件路径）。
 */
export function applyMods(ctx: Context, config: ModsPluginConfig): ModsService {
  // 幂等：同一 ctx 重复 apply 不应创建第二个 manager（否则第二个无人持有）
  const 已有 = ctx.get(MODS_SERVICE) as ModsService | undefined
  if (已有 !== undefined) {
    /**
     * 幂等只认第一次的装配：`dir/workspace/fsWrite` 任一不一致都要出声——
     * 静默忽略会让「我改了只读档」看起来生效了（AC-41 验收 P1）。
     */
    const 差异: string[] = []
    if (已有.dir !== config.dir) 差异.push(`dir=${config.dir}`)
    if (已有.workspace !== config.workspace) 差异.push(`workspace=${String(config.workspace)}`)
    if (已有.fsWrite !== config.fsWrite) 差异.push(`fsWrite=${String(config.fsWrite)}`)
    if (已有.watch !== config.watch) 差异.push(`watch=${String(config.watch)}`)
    if (差异.length > 0) {
      try { config.日志?.('warn', 诊断单行(`applyMods 已装配（${已有.dir}），忽略新配置：${差异.join('、')}`)) } catch { /* 诊断面自己抛也不能冒出去 */ }
    }
    return 已有
  }
  const manager: ModsActionManager = config.manager ?? createModManager({
    dir: config.dir,
    ...(config.workspace === undefined ? {} : { workspace: config.workspace }),
    ...(config.日志 === undefined ? {} : { 日志: config.日志 }),
    ...(config.收当前轮 === undefined ? {} : { 收当前轮: config.收当前轮 }),
    ...(config.fsWrite === undefined ? {} : { fsWrite: config.fsWrite }),
    ...(config.watch === undefined ? {} : { watch: config.watch }),
    ...(config.ccViewport === undefined ? {} : { ccViewport: config.ccViewport }),
    ...(config.ccFacts === undefined ? {} : { ccFacts: config.ccFacts }),
  })
  let 已关 = false
  const 服务: ModsService = {
    manager,
    dir: config.dir,
    workspace: config.workspace,
    fsWrite: config.fsWrite,
    watch: config.watch,
    钩子: (名, payload, opts) => manager.钩子(名, payload, opts),
    dispose: () => {
      if (已关) return
      已关 = true
      manager.关闭()
    },
  }
  ctx.provide(MODS_SERVICE, 服务)
  ctx.effect(() => () => { 服务.dispose() })
  return 服务
}

/** cordis 插件：`ctx.plugin(modsPlugin({ dir }))` → 下一 tick `ctx.get(MODS_SERVICE)`。 */
export function modsPlugin(config: ModsPluginConfig): { name: string; apply(ctx: Context): void } {
  return {
    name: 'mods',
    apply(ctx: Context) { applyMods(ctx, config) },
  }
}
