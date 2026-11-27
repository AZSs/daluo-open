/**
 * 桌面宿主（`spec/web-desktop-shell.md` 决策 5）：**不 bind 端口**，只造 `createDaluoFetch` 句柄。
 *
 * 装配与 `daluo web` 同源（`resolveServeRuntime` / `serveServerOptions`）——桌面端不是第二个
 * 服务端实现，只是同一个句柄的另一个载体。
 */
import type { LlmClient, SkillRoot } from '@daluo/core'
import { 收孤儿 } from '@daluo/core/internal'
import { createDaluoFetch, type DaluoFetchHandle, type DaluoServerOptions } from '@daluo/server'
import { resolveServeRuntime, serveServerOptions, type ServeRuntime } from '@daluo/cli/serve'

import { 一次性收尾 } from './lifecycle.ts'

export interface DesktopHostInput {
  /** shell 的 cwd：只用来找 `.env` / 凭证这类「就地取材」的东西。 */
  cwd: string
  /** 显式工作区根；没给由服务端按设置/缺省决定（与 `daluo web --cwd` 同一口径）。 */
  workspaceRoot?: string | undefined
  env?: Record<string, string | undefined>
  /** 前端产物目录（`webUiDir()` 算出来）。 */
  webDir: string
  /** 测试注入：跳过凭据链（不读真实 `~/.config/daluo`）。 */
  llm?: LlmClient
  /** 测试注入：替换句柄工厂（判据不碰真服务端）。 */
  造句柄?: (opts: DaluoServerOptions) => DaluoFetchHandle
  /** 测试关掉孤儿收尸（它会写共享账本）。 */
  收孤儿?: boolean
  /** 告警落点（缺省 stderr；桌面端接应用日志）。 */
  报?: (line: string) => void
}

export interface DesktopHost {
  fetch(request: Request): Promise<Response>
  /** 幂等（AC-6）：退出路径会多次调用，`close()` 只能跑一遍。 */
  dispose(): Promise<void>
}

export async function createDesktopHost(input: DesktopHostInput): Promise<DesktopHost> {
  const 报 = input.报 ?? ((line: string): void => { process.stderr.write(`${line}\n`) })
  if (input.收孤儿 !== false && input.cwd !== '') {
    // 与 `daluo web` 同一个动作、同一本账（spec/orphan-reaper.md）；幂等、失败不拦启动。
    void 收孤儿(input.cwd, { on收: (行) => 报(行) }).catch(() => undefined)
  }

  const env = input.env ?? process.env
  const runtime: ServeRuntime | null = input.llm === undefined
    ? await resolveServeRuntime({
      cwd: input.cwd,
      ...(input.workspaceRoot !== undefined ? { workspaceRoot: input.workspaceRoot } : {}),
      env,
      报,
    })
    : null
  const llm = input.llm ?? runtime?.llm
  if (llm === undefined) throw new Error('桌面宿主缺 LLM：既没注入，也没从凭据链解析出来')

  const compact = runtime?.compact
  const skillRoots: readonly SkillRoot[] = runtime?.skillRoots ?? []
  const options = serveServerOptions({
    llm,
    // 没给显式工作区根就不传：交给服务端按「设置里上次选的项目 → cwd」的既有口径。
    ...(input.workspaceRoot !== undefined ? { cwd: input.workspaceRoot } : {}),
    // 载体不 listen，端口/host 只是 `StartServeInput` 的必填字段；用 0 + loopback 表达「没有端口」。
    port: 0,
    host: '127.0.0.1',
    env: runtime?.merged ?? env,
    ...(compact !== undefined ? { compact } : {}),
    ...(skillRoots.length > 0 ? { skillRoots } : {}),
    // 桌面载体只有本进程可达：走本机操作员身份，不发 token / 不种 cookie（决策 3）。
    localOpen: true,
    webDir: input.webDir,
  })

  const handle = (input.造句柄 ?? createDaluoFetch)(options)
  const dispose = 一次性收尾(async () => { await handle.close() })
  return {
    fetch: (request) => handle.fetch(request),
    dispose,
  }
}
