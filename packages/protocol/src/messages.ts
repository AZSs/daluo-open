/**
 * 协议消息（`spec/framed-transport.md` §3）：帧载荷 = **UTF-8 JSON**。
 *
 * 载荷编码与分帧**正交**（分帧只关心「这段字节有多长」）⇒ 本仓复用 JSON 这份既有习惯，
 * 不另造编码器。二进制（请求体 / 响应体）以 base64 放进 JSON：帧本身是二进制安全的，
 * 这一层做 base64 只是为了让**载荷**保持「一段 JSON」这个便于调试、便于抓包的形状。
 *
 * 解码**一律 fail loud**：坏 JSON / 未知 `type` / 缺必填字段都要抛。静默丢一帧 = 客户端与载体
 * 对「发到第几条」的理解分叉，是这一类协议里最难查的错（`spec/framed-transport.md` 的 Testing Decisions）。
 */
import { encodeFrame } from './framing.ts'

export const PROTOCOL_VERSION = 1

export interface ProtocolError {
  code: string
  message: string
}

/** 必须是由客户端发出的**第一帧**。 */
export interface ClientHello {
  type: 'hello'
  version: number
}

export interface ClientRequest {
  type: 'request'
  id: string
  method: string
  path: string
  headers?: Record<string, string>
  /** 请求体的 base64（无体则缺省）。 */
  body?: string
}

export interface ClientCancel {
  type: 'cancel'
  id: string
}

export type ClientMessage = ClientHello | ClientRequest | ClientCancel

export interface ServerHello {
  type: 'hello'
  version: number
}

export interface ServerHelloError {
  type: 'hello_error'
  error: ProtocolError
}

export interface ServerResponseStart {
  type: 'response_start'
  id: string
  status: number
  headers: Record<string, string>
}

export interface ServerChunk {
  type: 'chunk'
  id: string
  /** 响应体的 base64（一块）。 */
  data: string
}

export interface ServerEnd {
  type: 'end'
  id: string
}

export interface ServerFail {
  type: 'fail'
  id: string
  error: ProtocolError
}

export type ServerMessage = ServerHello | ServerHelloError | ServerResponseStart | ServerChunk | ServerEnd | ServerFail

export type ProtocolMessage = ClientMessage | ServerMessage

/** 协议层的错（与 `FrameError` 分开：一个是「字节划不出帧」，一个是「帧里的话读不懂」）。 */
export class MessageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MessageError'
  }
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

const BASE64_结构 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

export function fromBase64(text: string): Uint8Array {
  // Node 的 Buffer.from(...,'base64') 会忽略非法字符、接受不完整输入 ⇒ 协议层必须自己严格判。
  // 结构正则拦非法字符/padding；重编码逐字比对再拦非规范长度与未清零尾位（AB== → AA==）。
  if (!BASE64_结构.test(text)) throw new MessageError(`非法 base64：结构不合法（长度须为 4 的倍数，padding 只能末尾 0–2 个）`)
  const 字节 = Buffer.from(text, 'base64')
  if (字节.toString('base64') !== text) throw new MessageError('非法 base64：不是规范编码（长度/尾位不合规）')
  return new Uint8Array(字节)
}

/** JSON 载荷。**这不是线格式**——要写进传输的字节请用 `encodeFramedMessage`。 */
export function encodeMessage(message: ProtocolMessage): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(message))
}

/**
 * **线格式**：`encodeFrame(encodeMessage(消息))`。
 *
 * 它存在的唯一理由是：这两步**分开调用会静默出错**。漏掉 `encodeFrame` 时，对端会把载荷的
 * 前 4 个字节当成长度——本片开发中真实踩过：客户端把 `{"ty` 读成 2066380921 字节，
 * 远超 16 MiB 上限，于是**握手刚开口就被判坏帧断开**，而报错信息里只有「帧长度超上限」，
 * 看不出是谁漏了哪一步。捆成一个名字，「该往传输里灌什么字节」就只剩一种写法。
 *
 * 收方向不需要对应物：`FrameDecoder.push` 负责从字节划出载荷，再交给 `decodeMessage`。
 */
export function encodeFramedMessage(message: ProtocolMessage): Uint8Array {
  return encodeFrame(encodeMessage(message))
}

const 客户端类型 = new Set(['hello', 'request', 'cancel'])
const 服务端类型 = new Set(['hello', 'hello_error', 'response_start', 'chunk', 'end', 'fail'])
const 已知类型 = new Set([...客户端类型, ...服务端类型])

function 是对象(值: unknown): 值 is Record<string, unknown> {
  return typeof 值 === 'object' && 值 !== null && !Array.isArray(值)
}

function 要字符串(对象: Record<string, unknown>, 键: string): string {
  const 值 = 对象[键]
  if (typeof 值 !== 'string' || 值 === '') throw new MessageError(`协议消息缺字段 ${键}（应为非空字符串）`)
  return 值
}

/** 允许空串的文本字段：**空载荷的 base64 就是 `''`**，不许当成缺字段。 */
function 要文本(对象: Record<string, unknown>, 键: string): string {
  const 值 = 对象[键]
  if (typeof 值 !== 'string') throw new MessageError(`协议消息缺字段 ${键}（应为字符串）`)
  return 值
}

/** body/data 必须同时是合法且规范的 base64：坏编码在 decodeMessage 入口就 fail loud。 */
function 要base64文本(对象: Record<string, unknown>, 键: string): string {
  const 值 = 要文本(对象, 键)
  fromBase64(值)
  return 值
}

function 要头表(对象: Record<string, unknown>, 键: string): Record<string, string> {
  const 值 = 对象[键]
  if (!是对象(值)) throw new MessageError(`协议消息缺字段 ${键}（应为字符串表）`)
  const 出: Record<string, string> = {}
  for (const [k, v] of Object.entries(值)) {
    if (typeof v !== 'string') throw new MessageError(`协议消息的 ${键}.${k} 不是字符串`)
    出[k] = v
  }
  return 出
}

function 要错误(对象: Record<string, unknown>): ProtocolError {
  const 值 = 对象['error']
  if (!是对象(值)) throw new MessageError('协议消息缺字段 error')
  return { code: 要字符串(值, 'code'), message: 要字符串(值, 'message') }
}

export function decodeMessage(载荷: Uint8Array): ProtocolMessage {
  let 值: unknown
  try {
    值 = JSON.parse(new TextDecoder().decode(载荷))
  } catch {
    throw new MessageError('帧载荷不是合法 JSON')
  }
  if (!是对象(值)) throw new MessageError('协议消息必须是一个 JSON 对象')
  const type = 值['type']
  if (typeof type !== 'string') throw new MessageError('协议消息缺字段 type')
  if (!已知类型.has(type)) throw new MessageError(`未知的协议消息类型：${type}`)

  switch (type) {
    case 'hello': {
      const version = 值['version']
      if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
        throw new MessageError('协议消息的 version 应为非负整数')
      }
      return { type: 'hello', version }
    }
    case 'request': {
      const 消息: ClientRequest = { type: 'request', id: 要字符串(值, 'id'), method: 要字符串(值, 'method'), path: 要字符串(值, 'path') }
      if (值['headers'] !== undefined) 消息.headers = 要头表(值, 'headers')
      if (值['body'] !== undefined) 消息.body = 要base64文本(值, 'body')
      return 消息
    }
    case 'cancel':
      return { type: 'cancel', id: 要字符串(值, 'id') }
    case 'hello_error':
      return { type: 'hello_error', error: 要错误(值) }
    case 'response_start': {
      const status = 值['status']
      if (typeof status !== 'number' || !Number.isInteger(status)) throw new MessageError('协议消息的 status 应为整数')
      return { type: 'response_start', id: 要字符串(值, 'id'), status, headers: 要头表(值, 'headers') }
    }
    case 'chunk':
      return { type: 'chunk', id: 要字符串(值, 'id'), data: 要base64文本(值, 'data') }
    case 'end':
      return { type: 'end', id: 要字符串(值, 'id') }
    case 'fail':
      return { type: 'fail', id: 要字符串(值, 'id'), error: 要错误(值) }
  }
  // 上面 `已知类型.has(type)` 已挡过；这一行只为让「穷尽」对类型检查成立。
  throw new MessageError(`未知的协议消息类型：${type}`)
}
