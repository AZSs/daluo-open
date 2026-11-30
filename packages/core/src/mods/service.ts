/**
 * decisions ctx 上的 mods 服务名（`tool.call` 钩子用）。
 *
 * **单独一个零依赖文件**：`tool-dispatch` 属于策展面闭包，若从 `manager.ts` 引这个常量会把
 * `loader → compile → esbuild` 一起拉进闭包（`check:sdk-surface` 会红：宿主被迫多装 esbuild）。
 */
export const MODS_SERVICE = 'daluo.mods'
