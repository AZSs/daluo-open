/**
 * 工具行的**结构化摘要文案**（`X-01`，`spec/tool-result-data.md`）。
 *
 * 摘要在**服务端**按 `data` 算好（内核 `数据摘要` 单点）随 thread 下来；页面只做「有就显示」。
 * 为什么不在页面算：形状判定必须与 TUI 共用同一份实现，否则两边迟早各说各话。
 *
 * 空串/非字符串一律当作没有——**不**回落去猜 `data` 的形状（猜错的摘要比没有更坏）。
 */
export const 摘要文案 = (调用: { readonly 摘要?: string }): string | undefined => {
  const 值 = 调用.摘要
  if (typeof 值 !== 'string') return undefined
  const 修 = 值.trim()
  return 修 === '' ? undefined : 修
}
