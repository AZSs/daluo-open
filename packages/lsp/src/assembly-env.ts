/**
 * 按 env 产出 LSP 装配（原 core `assembleTools` 的 LSP 段，2026-11-05 第 6 刀整体搬来）。
 *
 * 逻辑逐字保留：显式配置（`DALUO_LSP_SERVERS`）是主角（用户说出口的意图优先），坏 JSON 打
 * 同一句 warn 并关闭；自动探测（`G2-59`）只补显式没覆盖的扩展名，`DALUO_LSP_DETECT=0` 关掉；
 * 探测**不 spawn** 任何东西——登记的是配置，真正的进程还是懒起（`LspServer.ensure`）。
 */
import type { LspAssembly } from './manager.ts'
import { createLspAssembly } from './manager.ts'
import { parseLspServersEnv, lspDetectEnabled } from './env.ts'
import { 合并lsp配置, 探测lsp服务 } from './detect.ts'

export function createLspAssemblyForEnv(
  cwd: string,
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): LspAssembly | undefined {
  const 显式lsp = parseLspServersEnv(env)
  if (!显式lsp && env.DALUO_LSP_SERVERS) {
    console.warn('DALUO_LSP_SERVERS 无效，LSP 工具与后置诊断关闭')
  }
  const lspConfigs = 合并lsp配置(显式lsp ?? [], lspDetectEnabled(env) ? 探测lsp服务({ cwd, env }) : [])
  return lspConfigs.length > 0 ? createLspAssembly(lspConfigs) : undefined
}
