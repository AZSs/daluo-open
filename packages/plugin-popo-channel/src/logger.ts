/**
 * 插件日志面（结构类型）：宿主给的是 cordis logger；判据里可能只有 `warn`/`debug` 甚至可以不带。
 * 单独成文件是为了各模块共用同一份最小契约（不各自声明一遍）。
 */
export interface PopoLogger {
  debug?(...args: unknown[]): void
  info?(...args: unknown[]): void
  warn?(...args: unknown[]): void
}

/** 安全调用：日志坏了不能拖垮通道（同 boot-animation 的底线）。 */
export function 安全日志(logger: PopoLogger | undefined, level: 'debug' | 'info' | 'warn', message: string): void {
  try {
    logger?.[level]?.(message)
  } catch {
    // 日志本身失败：不影响通道
  }
}
