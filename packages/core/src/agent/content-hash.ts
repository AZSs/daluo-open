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

/**
 * **字节指纹**（不做编码假设）：sha256 前 16 位。
 *
 * 与 `fileHash` 同源、不同输入：外部文件改动提醒（issue #90）要判「磁盘上的字节变了没有」——
 * 若先按 utf8 解码再 hash，GBK/UTF-16 文件的非 ASCII 字节会被替换字符吞掉，改了内容也可能同 hash。
 */
export function 字节指纹(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}
