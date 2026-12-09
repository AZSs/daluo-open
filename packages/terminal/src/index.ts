/**
 * 终端能力包（2026-11-05 拆出 core —— 内核边界收敛第 3 刀，TODO.md）。
 *
 * 判据：「删掉它，agent 还能不能跑完一轮」——terminal 删了照跑（`bash` 记不住 `cd`，
 * 但一轮 agent 照样能完）；终端是**偏好**不是正确性。拆成能力包而不是 plugin：
 * server 的网页面板直接消费 `TerminalRegistry`（HTTP 载体，不走 plugin 机制），
 * 模型侧工具与面板侧会话共用同一份会话机制 ⇒ 形态是 core 之上的**能力包**
 * （层序 core → terminal → server/cli，`scripts/architecture-policy.json`）。
 *
 * **契约跟着搬**（用户拍板，2026-11-05）：原 `@daluo/core` 公开面的终端导出
 * （TerminalRegistry 等）整体迁到本面，core 不留垫片——SDK 消费者（server 的
 * 网页面板路由）同 commit 改 import。`@daluo/core/internal` 也不再 re-export
 * 本包符号（core 内部对 terminal 零引用，审计时逐项核实）。
 *
 * node-pty 的 optional 声明跟包走（`spec/tech-stack.md` 可选依赖节）：装不上也能
 * 起（缺 PTY 时 `loadPty()` 返回 null，工具 open 如实报错指路 bash——不静默换档）。
 */
export { TerminalRegistry } from './registry.ts'
export { TERMINAL_DEFAULTS, TerminalSendBusyError, TerminalSession, controlledTerminalEnv, terminalLaunchSpec } from './session.ts'
export { ansiLines, hasSgr } from './ansi.ts'
export { cleanupShellLaunch, markerSnippet, prepareShellLaunch, rcContent } from './rc.ts'
export type { TerminalLaunchSpec, TerminalReadResult, TerminalSendOperation, TerminalSendResult, TerminalSessionOptions, TerminalSessionStatus, TerminalSignal, TerminalWaitReason } from './session.ts'
export type { TerminalOpenOptions, TerminalSnapshot } from './registry.ts'
export type { AnsiLine, AnsiSpan, AnsiStyle } from './ansi.ts'
export type { ShellDialect, ShellLaunch } from './rc.ts'

// 模型侧工具（原 `core/src/agent/tools/terminal.ts`）：与面板共用会话机制但持**私有 registry**
// （归属是构造性的——模型够不到用户在网页面板里开的会话）。policy 经标准注入缝
// （`input.sandbox` / `input.shellTier`）生效，本包不做任何自己的权限判断。
export { createTerminalTool, TERMINAL_TOOL_MAX_RESULT_CHARS, SHELL_TIER_WIDTH, clipTerminalOutput } from './tool.ts'
