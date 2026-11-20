/**
 * 最小 STOMP 1.2 编解码（移植自 `dsh-popo-channel@0.1.20` 的 `lib/stomp.js`，MIT；见包 README）。
 *
 * 帧文本形态：`COMMAND\nk:v\nk:v\n\nBODY\0`。
 * 心跳：POPO 用 `SEND\ndestination:/heart-beat\n\n\0`，同时另一端也接受单个换行（本包两种都发）。
 *
 * 为什么自己写而不是引 STOMP 库：插件包零依赖（`scripts/check-module-hygiene.ts` 的 P1），
 * 而这里只需要 CONNECT/SUBSCRIBE/SEND/DISCONNECT 四种帧 + 增量切帧；引库是几十倍的面积。
 */

/** 一帧（解析后的形状）。 */
export interface StompFrame {
  command: string
  headers: Record<string, string>
  body: string
}

/** 组装一帧（header 值为 undefined/null 的直接不写）。 */
export function buildFrame(
  command: string,
  headers: Record<string, string | number | undefined | null> = {},
  body = '',
): string {
  const head = Object.entries(headers)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([name, value]) => `${name}:${String(value)}`)
    .join('\n')
  return `${command}\n${head}\n\n${body}\0`
}

export function connectFrame(heartbeatMs = 10_000): string {
  return buildFrame('CONNECT', {
    'accept-version': '1.0,1.1,1.2',
    host: 'mercury',
    'heart-beat': `${heartbeatMs},${heartbeatMs}`,
  })
}

export function subscribeFrame(input: { id: string; destination: string; ack?: string }): string {
  return buildFrame('SUBSCRIBE', { id: input.id, destination: input.destination, ack: input.ack ?? 'auto' })
}

export function heartbeatFrame(): string {
  return buildFrame('SEND', { destination: '/heart-beat' })
}

export function disconnectFrame(): string {
  return buildFrame('DISCONNECT')
}

/** 解析一帧（不含前后的空行）。 */
function parseOne(raw: string): StompFrame | undefined {
  const text = raw.replace(/^\n+/, '')
  if (text === '') return undefined
  const splitAt = text.indexOf('\n\n')
  const headBlock = splitAt < 0 ? text : text.slice(0, splitAt)
  const body = splitAt < 0 ? '' : text.slice(splitAt + 2)
  const lines = headBlock.split('\n')
  const command = (lines.shift() ?? '').trim()
  if (command === '') return undefined
  const headers: Record<string, string> = {}
  for (const line of lines) {
    if (line === '') continue
    const colon = line.indexOf(':')
    if (colon < 0) continue
    headers[line.slice(0, colon)] = line.slice(colon + 1)
  }
  return { command, headers, body }
}

/**
 * 增量解析器：WS 分片不保证按帧边界到达，先攒再切；半帧留在 buffer 里等下一次 push。
 * 防御：对方一直不发 `\0` 时不让 buffer 无限膨胀（4MB 上限，超了丢弃——连接会因心跳/重连自愈）。
 */
export class StompParser {
  private buffer = ''

  push(chunk: string): StompFrame[] {
    this.buffer += chunk
    const frames: StompFrame[] = []
    for (;;) {
      const end = this.buffer.indexOf('\0')
      if (end < 0) break
      const raw = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 1)
      const frame = parseOne(raw)
      if (frame !== undefined) frames.push(frame)
    }
    if (this.buffer.length > 4 * 1024 * 1024) this.buffer = ''
    return frames
  }
}
