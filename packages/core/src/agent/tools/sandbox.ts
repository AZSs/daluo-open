/**
 * Sandbox v1（spec/sandbox.md）：macOS sandbox-exec（seatbelt）黑名单——禁写破坏面 + 禁网，
 * workspace 写 allow 前置。policy 是决策层，sandbox 是执行层（OS 强制）。
 */

/** 当前平台是否 macOS（sandbox-exec 可用）。 */
export function isDarwin(): boolean {
  return typeof process !== 'undefined' && process.platform === 'darwin'
}

/**
 * 生成 seatbelt 黑名单 profile：allow workspace 写前置，随后 deny 破坏面写 + deny network。
 * 黑名单而非白名单（seatbelt 白名单需枚举 bash 依赖，脆）。
 * 注意 seatbelt 规则顺序：allow 子路径必须在 deny 父路径之前。
 */
export function buildSandboxProfile(workspace: string): string {
  return `(version 1)
(allow default)
(allow file-write* (subpath "${workspace}"))
(deny file-write* (subpath "/Users"))
(deny file-write* (subpath "/etc"))
(deny file-write* (subpath "/System"))
(deny file-write* (subpath "/var"))
(deny network*)`
}

/** profile 写入临时文件路径（bash sandbox 执行用）。 */
export function sandboxProfilePath(workspace: string): string {
  return `/tmp/daluo-sandbox-${Math.random().toString(36).slice(2)}.sb`
}
