/**
 * 传输 seam（`spec/framed-transport.md` §2）：客户端与载体**只认这三张脸**。
 *
 * 为什么这层要单独存在：`spec/web-transport.md:15` 立项时就把「载体可替换」写成目标
 * （桌面端将来走自定义协议 / 帧管道）。把传输收窄成「收字节 / 发字节 / 断开」三件事之后，
 * 换 unix socket、stdio 或任何自定义协议都**不动上层**——这也是上游 `pi/packages/client/src/transport.ts`
 * 只有 18 行的理由：它是一份**接口**，不是一个实现。
 */

export interface ByteTransport {
  /** 发一段字节。**调用顺序即到达顺序**（实现不得重排）。 */
  send(chunk: Uint8Array): Promise<void>
  /** 关闭传输。**重复调用必须无害**（对端可能已经先关）。 */
  close(): void
}

export interface ByteTransportHandlers {
  /** 交付一段任意长度的入站字节（**不保证落在帧边界上**）。 */
  onData(chunk: Uint8Array): void
  /** 有序结束（对端正常关闭）。 */
  onClose(): void
  /** 终态故障。此后不会再有任何回调。 */
  onError(error: Error): void
}

/** 建一条已连接（若需要，也已鉴权）的传输。**恰好一个**终态回调会被触发。 */
export type ByteTransportFactory = (handlers: ByteTransportHandlers) => ByteTransport | Promise<ByteTransport>
