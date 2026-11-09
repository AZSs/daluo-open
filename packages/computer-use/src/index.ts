/**
 * `@daluo/computer-use` —— computer use 的**能力包**（2026-11-05 从 `packages/core/src/computer-use/`
 * 拆出，内核边界收敛第 2 刀）。
 *
 * **为什么是独立包而不是 core 里的模块**（判据「删掉它，agent 还能不能跑完一轮」——CUA 删了照跑）：
 * 它是对外部原生 SDK（`@trycua/cua-driver`，ESM-only、动态 import、平台二进制）的适配器，
 * 缺省 off（`DALUO_COMPUTER_USE=cua-driver` 才挂）。core 的 `assembleTools` 曾静态引它——这让
 * 「可选能力」长进了内核的依赖面。拆出后 core 不再引 CUA，**载体（CLI / server / MCP）各自装配**
 * （与 lsp / mcp / memory 那些能力装配同型的显式接线）。
 *
 * **层序**（`scripts/architecture-policy.json`）：`core < computer-use < server < cli`。
 * 本包**运行时依赖 core**（Tool 类型 + 原子写/工具名常量——经 `@daluo/core` 与 `@daluo/core/internal`），
 * server / cli 依赖本包（下行合法）。
 *
 * **暴露面**：载体只需要装配入口与同意对象——`createComputerUseAssembly`（env 门 + 目录约定在
 * 调用方）与 `createComputerUseForWorkspace`（工作区路径约定收口在此，防三处载体各算一份漂移）。
 */
import { join } from 'node:path'

import { toolResultsDirOf } from '@daluo/core'

export {
  createComputerUseAssembly,
  CuaConsent,
  CUA_APPS_FILE,
  COMPUTER_USE_ENV,
  COMPUTER_USE_ALLOWED_APPS_ENV,
  type ComputerUseAssembly,
} from './cua-driver.ts'
import { createComputerUseAssembly, CUA_APPS_FILE, type ComputerUseAssembly } from './cua-driver.ts'

/**
 * 工作区级装配（三载体共用）：截图落 `<cwd>/.daluo/tool-results/cua-images`，
 * 授权账本 `<cwd>/.daluo/cua-apps.json`（与此前 `core/agent/assembly.ts` 的约定逐字一致——
 * 搬家不改行为，已授权用户的 `cua-apps.json` 继续生效）。
 */
export async function createComputerUseForWorkspace(input: {
  cwd: string
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  /** 问答通道（CLI chat/TUI 有；server/MCP 无交互入口缺省没有 ⇒ 只剩允许列表）。 */
  ask?: import('@daluo/core').AskQuestion
}): Promise<ComputerUseAssembly | undefined> {
  return createComputerUseAssembly({
    env: input.env,
    artifactDir: join(toolResultsDirOf(input.cwd), 'cua-images'),
    allowedAppsFile: join(input.cwd, '.daluo', CUA_APPS_FILE),
    ...(input.ask === undefined ? {} : { ask: input.ask }),
  })
}
