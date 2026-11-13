/**
 * 主模型 chain 的**唯一构造点**（从 `client.ts` 迁出，2026-11-12 —— 源码预算棘轮）。
 *
 * 两处用同一份：① `withModelFallback` 真的按它逐模型重发；② `LlmClient.modelChain` 让装配期
 * 知道「这份 client 可能用哪些模型」。各写一份就会漂 —— 装配期校验链、运行期却走另一条链时，
 * 校验看着绿、账照样错。
 */
export function modelChainOf(primary: string, fallbackModels: readonly string[]): readonly string[] {
  return [primary, ...fallbackModels].filter((m, i, arr) => arr.indexOf(m) === i)
}
