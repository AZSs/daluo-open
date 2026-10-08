/**
 * 分帧（`spec/framed-transport.md` §1）：4 字节大端长度前缀 + 载荷。
 *
 * 为什么划界必须**显式声明长度**，而不是像 NDJSON / SSE 那样靠「一行一 JSON」：
 * 「行」这个边界要求载荷里不许出现裸 `\n`（二进制只能 base64 或转义），
 * 而且它没有「我现在要发多长」这句话。长度前缀把划界与载荷内容**彻底解耦**——
 * 载荷里出现什么字节都不影响分帧（对照 `packages/server/src/events.ts:9` 那条「靠转义」的老路）。
 *
 * 上游同款：`pi/packages/protocol/src/framing.ts`（同样是 4 字节大端 + 增量解码 + 上限 + 三终态）。
 */

export const FRAME_HEADER_LENGTH = 4

/** 单帧载荷上限（与上游同值）。 */
export const DEFAULT_MAX_FRAME_LENGTH = 16 * 1024 * 1024

const MAX_UINT32 = 0xffff_ffff

export class FrameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FrameError'
  }
}

export interface FrameDecoderOptions {
  maxFrameLength?: number
}

function 解析上限(options: FrameDecoderOptions | undefined): number {
  const 值 = options?.maxFrameLength ?? DEFAULT_MAX_FRAME_LENGTH
  if (!Number.isSafeInteger(值) || 值 < 0 || 值 > MAX_UINT32) {
    throw new RangeError(`maxFrameLength 必须是 0..${MAX_UINT32} 之间的整数，收到 ${String(值)}`)
  }
  return 值
}

/** 给载荷加上 4 字节**大端**长度前缀。 */
export function encodeFrame(payload: Uint8Array): Uint8Array {
  const 长度 = payload.byteLength
  if (长度 > MAX_UINT32) throw new RangeError(`帧载荷超过 4 字节长度上限：${长度}`)
  const 帧 = new Uint8Array(FRAME_HEADER_LENGTH + 长度)
  帧[0] = (长度 >>> 24) & 0xff
  帧[1] = (长度 >>> 16) & 0xff
  帧[2] = (长度 >>> 8) & 0xff
  帧[3] = 长度 & 0xff
  帧.set(payload, FRAME_HEADER_LENGTH)
  return 帧
}

type 解码状态 = 'open' | 'ended' | 'failed'

/**
 * **增量**解码器：吃任意长度的 chunk，吐出**完整**的载荷。
 *
 * 三条定死的口径：
 * ① 一帧可以跨多次 `push`（header 自己也跨），一次 `push` 也可以吐多帧 ⇒ 调用方永远不需要
 *    自己拼缓冲（那是传输层的事，不该漏到协议层）；
 * ② 声明长度超上限 ⇒ **读到载荷之前**就拒（否则「恶意长度」会先把内存吃满）；
 * ③ 失败**粘住**：`failed` 之后一切调用抛错 —— 否则「解码器坏了」会被读成「对端没发东西」，
 *    那是把「错」伪装成「空」。
 */
export class FrameDecoder {
  private readonly 上限: number
  private 状态: 解码状态 = 'open'
  private readonly header = new Uint8Array(FRAME_HEADER_LENGTH)
  private headerLength = 0
  private 载荷: Uint8Array | undefined
  private 载荷长度 = 0

  constructor(options?: FrameDecoderOptions) {
    this.上限 = 解析上限(options)
  }

  push(chunk: Uint8Array): Uint8Array[] {
    this.断言可读()
    const 帧s: Uint8Array[] = []
    let 偏移 = 0
    while (偏移 < chunk.byteLength) {
      let 载荷 = this.载荷
      if (载荷 === undefined) {
        const 取 = Math.min(FRAME_HEADER_LENGTH - this.headerLength, chunk.byteLength - 偏移)
        this.header.set(chunk.subarray(偏移, 偏移 + 取), this.headerLength)
        this.headerLength += 取
        偏移 += 取
        if (this.headerLength < FRAME_HEADER_LENGTH) continue // header 还没齐
        const 长度 =
          ((this.header[0]! << 24) | (this.header[1]! << 16) | (this.header[2]! << 8) | this.header[3]!) >>> 0
        this.headerLength = 0
        if (长度 > this.上限) this.失败(`帧长度 ${长度} 超过上限 ${this.上限}`)
        this.载荷 = new Uint8Array(长度)
        this.载荷长度 = 0
        载荷 = this.载荷
      }
      const 取 = Math.min(载荷.byteLength - this.载荷长度, chunk.byteLength - 偏移)
      载荷.set(chunk.subarray(偏移, 偏移 + 取), this.载荷长度)
      this.载荷长度 += 取
      偏移 += 取
      if (this.载荷长度 === 载荷.byteLength) {
        帧s.push(载荷)
        this.载荷 = undefined
        this.载荷长度 = 0
      }
    }
    return 帧s
  }

  /** 流结束：留下半个帧 ⇒ 抛（「写方写到一半就没了」必须与「正常结束」可分）。 */
  end(): void {
    this.断言可读()
    if (this.headerLength !== 0 || this.载荷 !== undefined) this.失败('流结束时留下半个帧（截断）')
    this.状态 = 'ended'
  }

  private 断言可读(): void {
    if (this.状态 === 'ended') throw new FrameError('分帧解码器已结束')
    if (this.状态 === 'failed') throw new FrameError('分帧解码器已失败')
  }

  private 失败(原因: string): never {
    this.状态 = 'failed'
    this.headerLength = 0
    this.载荷 = undefined
    this.载荷长度 = 0
    throw new FrameError(原因)
  }
}
