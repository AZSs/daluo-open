/**
 * `@daluo/protocol`（`spec/framed-transport.md`，`G9-15`）：分帧双向字节流 + 传输中立客户端。
 *
 * 五个面：分帧（`framing`）/ 传输 seam（`transport`）/ 消息（`messages`）/
 * 客户端（`client`）/ 载体适配器（`carrier`）。**零依赖**——它不认识 daluo 的任何领域概念。
 */
export { DEFAULT_MAX_FRAME_LENGTH, FRAME_HEADER_LENGTH, FrameDecoder, FrameError, encodeFrame } from './framing.ts'
export type { FrameDecoderOptions } from './framing.ts'
export type { ByteTransport, ByteTransportFactory, ByteTransportHandlers } from './transport.ts'
export {
  MessageError,
  PROTOCOL_VERSION,
  decodeMessage,
  encodeFramedMessage,
  encodeMessage,
  fromBase64,
  toBase64,
} from './messages.ts'
export type {
  ClientCancel,
  ClientHello,
  ClientMessage,
  ClientRequest,
  ProtocolError,
  ProtocolMessage,
  ServerChunk,
  ServerEnd,
  ServerFail,
  ServerHello,
  ServerHelloError,
  ServerMessage,
  ServerResponseStart,
} from './messages.ts'
export { createClient } from './client.ts'
export type { ClientOptions, FramedClient, FramedResponse, FramedStream, RequestOptions } from './client.ts'
export { attachFramedCarrier } from './carrier.ts'
export type { FramedCarrier, FramedCarrierOptions } from './carrier.ts'
