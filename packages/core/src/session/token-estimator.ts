/**
 * 自适应 token 估算器（spec/compaction.md 演进）：用每轮真实 LLM 响应 usage.promptTokens ÷ 本轮发送字符数，
 * 平滑出该模型实测 tokens/字符比，供下一轮压缩阈值预判——替代固定 4 字符/token 的粗估。
 * 注意：不是词表级精确（provider 不给 BPE），是「自校准的近似」。纯内存、可共享跨 run（chat 装配单例）。
 */
export class TokenEstimator {
  private ratio: number
  /** EMA 平滑系数（新观测权重）。 */
  private readonly alpha = 0.3
  /** 比值夹取范围（防单次异常用量把估算带偏）。 */
  private static readonly MIN = 0.05
  private static readonly MAX = 1.0

  /** ratio = tokens/char；初始 0.25 = 4 字符/token（既有近似）。 */
  constructor(initialRatio = 0.25) {
    this.ratio = initialRatio
  }

  /** 按当前比估算 tokens。 */
  estimateChars(chars: number): number {
    return Math.ceil(chars * this.ratio)
  }

  /** 观测一次真实（chars 发送字符数, tokens=usage.promptTokens），EMA 平滑更新。 */
  observe(chars: number, tokens: number): void {
    if (!(chars > 0) || !(tokens > 0)) return
    const measured = Math.min(tokens / chars, TokenEstimator.MAX)
    this.ratio = Math.min(
      Math.max(this.ratio * (1 - this.alpha) + measured * this.alpha, TokenEstimator.MIN),
      TokenEstimator.MAX,
    )
  }

  /** 当前 tokens/字符比（测试/日志）。 */
  get tokensPerChar(): number {
    return this.ratio
  }
}
