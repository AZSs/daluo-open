/**
 * 内容指纹（单一来源）。两处消费方语义不同但同源：
 * - 代码图索引的**增量失效**依据（`code-graph.ts`：hash 变 → 重解析该文件）；
 * - 验证主体的**版本标识**（`verify_work`：同主张 + 同指纹 ⇒ 旧结论仍成立，可复用，见 A2b-6）。
 *
 * 16 位十六进制：够用（碰撞概率在「同仓库同会话」尺度可忽略）且短（索引体积 / 事件载荷敏感）。
 */
import { createHash } from 'node:crypto'

/** sha256 前 16 位十六进制。 */
export function fileHash(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16)
}
