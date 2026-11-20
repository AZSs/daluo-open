/**
 * POPO 事件解密（移植自 `dsh-popo-channel@0.1.20` 的 `lib/popo-crypto.js` 的解密那一半，MIT；见包 README）。
 *
 * 与官方规则一致：AES-128-CBC / PKCS5Padding，key = aesKey[0..16)、iv = aesKey[16..32)，密文 base64。
 * 只做**解密**：本包不用回调模式（webhook 应答/验签是切片 3 的事），长连接只收不下发加密负载。
 */
import { createDecipheriv } from 'node:crypto'

const ALGORITHM = 'aes-128-cbc'

/** 解密用的 aesKey：恰好 32 个字符（与「不加密可留空」的配置校验不同——空串不能解密）。 */
export function isAesKey32(aesKey: string): boolean {
  return typeof aesKey === 'string' && aesKey.length === 32
}

/** 解密 base64 密文，返回 UTF-8 明文。 */
export function decryptBase64(encryptedBase64: string, aesKey: string): string {
  if (!isAesKey32(aesKey)) {
    throw new Error(`aesKey 必须是 32 个字符（当前 ${typeof aesKey === 'string' ? aesKey.length : 0}）`)
  }
  const key = Buffer.from(aesKey.slice(0, 16), 'utf8')
  const iv = Buffer.from(aesKey.slice(16, 32), 'utf8')
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  const plain = Buffer.concat([decipher.update(Buffer.from(encryptedBase64, 'base64')), decipher.final()])
  return plain.toString('utf8')
}

/** 入站事件（长连接里 POPO 推的就是这个形状）。 */
export interface PopoEvent {
  eventType: string
  eventData: Record<string, unknown>
}

/**
 * 把 POPO 推送的 payload 变成事件对象。支持三种形态：
 * `{encrypt: '<base64>'}` / 已解密的 `{eventType, eventData}` / 直接是 base64 串或 JSON 串。
 * 认不出回 `null`（调用方记日志，不抛——一条坏消息不该拖垮连接）。
 */
export function decodeEventPayload(payload: unknown, aesKey: string): PopoEvent | null {
  if (payload === null || payload === undefined) return null
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    if (trimmed === '') return null
    if (trimmed.startsWith('{')) {
      try {
        return decodeEventPayload(JSON.parse(trimmed), aesKey)
      } catch {
        return null
      }
    }
    if (!isAesKey32(aesKey)) return null
    try {
      return decodeEventPayload(JSON.parse(decryptBase64(trimmed, aesKey)), aesKey)
    } catch {
      return null
    }
  }
  if (typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  if (typeof record.encrypt === 'string') {
    if (!isAesKey32(aesKey)) return null
    try {
      return decodeEventPayload(JSON.parse(decryptBase64(record.encrypt, aesKey)), aesKey)
    } catch {
      return null
    }
  }
  if (typeof record.eventType === 'string') {
    const eventData = typeof record.eventData === 'object' && record.eventData !== null
      ? (record.eventData as Record<string, unknown>)
      : {}
    return { eventType: record.eventType, eventData }
  }
  return null
}
