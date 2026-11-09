/**
 * LSP 能力包（2026-11-05 拆出 core —— 内核边界收敛第 6 刀，TODO.md / spec/c3-lsp.md 演进节）。
 *
 * **判据**：「删掉它，agent 还能不能跑完一轮」——LSP 删了照跑（没配 env 就是不挂，编辑照常），
 * 诊断/符号是**能力增强**不是正确性。**形态是能力包而非 plugin**（用户拍板，2026-11-05）：
 * ①probe 要透出给宿主面（`ToolAssembly.probe` → `decisionEntries.afterEditDiag`）——plugin 的
 * `ctx.pluginTools` 只有注册工具一条通道，没有反向递东西的口子；②manager close 的生命周期
 * 归 `ToolAssembly.close()`，三个载体拍子不同（run finally / chat 会话级 / server 退出），
 * 塞进 plugin 就绑到 fiber dispose（TUI 的 unmount 已知绕过 dispose）；③doctor 直连
 * 配置解析 + 探测 + PATH 查找。plugin 只适合「纯工具形态、无宿主面消费」的能力（②③⑤后的细化判据）。
 *
 * 参考项目佐证（myproject 9 仓实测）：claudecode LSP 在 `services/lsp/`（宿主内核，插件只供
 * `.lsp.json` 配置）；wave-agent `lspManager` 是 SDK 内核（插件只供 lspConfig）；opencode 把
 * LSP client 整个删了——没有一家把 client 做成 plugin。
 *
 * **留在内核的**：`DiagnosticsProbeFn` / `applyPostExecuteDiag` / `formatDiagnosticsBlock`
 * （`core/src/plugin/post-edit-diag.ts`——决策点接线与 probe 契约随 plugin 面走，与 LSP 无关）；
 * `assembleTools` 注入面 `LspAssemblyInput`（内核管合并与 close 收口）。
 *
 * **契约跟搬**（同③⑤口径）：原 `@daluo/core` 公开面的 4 个 LSP 符号整体迁到本面，core 不留垫片
 * ——快照 diff 见 `packages/core/api-surface.json` 本次提交。
 */
// —— SDK 契约面（原 core 公开面，契约跟搬）——
export type { LspServerConfig } from './client.ts'
export { parseLspServersEnv, lspDetectEnabled } from './env.ts'
export { createLspAssembly, type LspAssembly, LspServerManager, LspServer, languageIdOf } from './manager.ts'

// —— 探测（doctor 与装配共用）——
export { 探测lsp服务, 合并lsp配置, 命令在路径, type 探测规则, type 探测选项 } from './detect.ts'

// —— 诊断 probe 构造（决策点接线件在 core plugin 面；这里只管「用 manager 造 probe」）——
export { createDiagnosticsProbeFromManager, type DiagnosticsProbeOptions } from './diagnostics.ts'
export type { DiagnosticsProbeFn } from '@daluo/core/internal'

// —— 协议客户端（manager 内部用；直连客户端的场景如 debug 工具）——
export { LspStdioClient, type LspDiagnostics, type 诊断等待结果 } from './client.ts'

// —— 装配入口（载体用）——
export {
  /**
   * 按 env 产出 LSP 装配（显式 `DALUO_LSP_SERVERS` + 自动探测合并；原 core assembleTools
   * 的 LSP 段整体搬来，行为逐字一致——坏 env 打同一句 warn、探测不 spawn、探测开关
   * `DALUO_LSP_DETECT=0`）。返回 undefined = 没配（载体不注入，内核零动作）。
   * 产出直接喂 `assembleTools({ lsp })`（内核注入面）。
   */
  createLspAssemblyForEnv,
} from './assembly-env.ts'
