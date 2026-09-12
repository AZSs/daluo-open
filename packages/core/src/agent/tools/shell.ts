/**
 * shell 可执行文件解析（bash 工具 + 后台任务 registry 共用）。
 *
 * **为什么单独一个模块**：`tools/bash.ts` 与 `agent/background.ts` 都要用同一个默认 shell。
 * 若 `background.ts` 从 `bash.ts` 导入会成环（bash → backgroundRegistry → bash），故抽成
 * 零依赖的叶子模块。
 *
 * **平台差异**：POSIX（macOS/Linux）用 `/bin/bash`；Windows 用 PATH 里的 `bash.exe`
 * （Git for Windows / MSYS 提供）。**不降级到 `cmd.exe`**——本项目工具与提示词全按 POSIX
 * 命令语义（`sleep`/`echo`/管道/`/dev/zero`），静默换成 cmd 会让语义悄悄漂移；找不到
 * `bash.exe` 时如实报 ENOENT，好过假装能跑。
 */
export function defaultShell(): string {
  return process.platform === 'win32' ? 'bash.exe' : '/bin/bash'
}
