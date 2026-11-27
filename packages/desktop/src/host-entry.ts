/**
 * 桌面宿主的 ESM 入口：由 `scripts/build-desktop.ts` bundle 成 `dist/host.mjs`，
 * Electron 主进程（CJS）用动态 `import()` 加载它——宿主里大量 ESM 模块，不能塞进 CJS。
 */
export { createDesktopHost } from './host.ts'
export type { DesktopHost, DesktopHostInput } from './host.ts'
// 供无 GUI 的端到端探针（scripts 里的 smoke）走**同一条重写链路**，不绕过载体。
export { 桌面请求 } from './carrier.ts'
