import { describe, expect, it } from 'vitest'

import { createWatchClient, watchUrl, type EventSourceLike, type WatchStatus } from '../../src/watch/stream.ts'
import type { WatchObservedFrame, WatchReadyFrame } from '../../src/watch/types.ts'

/**
 * `/watch` 客户端的判据（EventSource 注入假的；真帧形状见 `frames.test.ts`，服务端真源
 * `packages/server/src/server.ts:2424-2507`）。
 *
 * 钉：① URL 与会话名编码（旧页 `page.js:2231` 逐字同款）；② `ready` 只进就绪回调、不下发到视图；
 * ③ `change`/`gap` 下发；④ 坏帧丢弃；⑤ 状态如实（connecting → open / error → closed，断线重连交给
 * 浏览器，`page.js:2243`）；⑥ close 后迟到 message 一律忽略（不许关掉后还画条）。
 */
function fakeSource(): { source: EventSourceLike; closed: () => number } {
  let closes = 0
  const source: EventSourceLike = {
    onopen: null,
    onerror: null,
    onmessage: null,
    close(): void {
      closes += 1
    },
  }
  return { source, closed: () => closes }
}

describe('watchUrl：会话名编码', () => {
  it('★ 就是 `/watch?session=<encodeURIComponent(name)>`（旧页 openWatch 同款）', () => {
    expect(watchUrl('s1')).toBe('/watch?session=s1')
    expect(watchUrl('a b&c=d')).toBe('/watch?session=a%20b%26c%3Dd')
  })
})

describe('createWatchClient：帧分发', () => {
  it('★ ready 只进 onReady；change/gap 进 onFrame；坏帧丢掉', () => {
    const opened: string[] = []
    const readyFrames: WatchReadyFrame[] = []
    const frames: WatchObservedFrame[] = []
    const { source } = fakeSource()
    const client = createWatchClient({
      session: 's1',
      openEventSource: (url) => {
        opened.push(url)
        return source
      },
      onReady: (frame) => readyFrames.push(frame),
      onFrame: (frame) => frames.push(frame),
    })
    expect(opened).toEqual(['/watch?session=s1'])

    source.onmessage?.({ data: JSON.stringify({ kind: 'ready', seq: 2, taskId: 's1', mode: '递归', dirs: 1, truncated: false, ignores: [] }) })
    source.onmessage?.({ data: JSON.stringify({ kind: 'change', event: { seq: 3, taskId: 's1', path: 'src/a.ts', kind: 'change', at: 1 } }) })
    source.onmessage?.({ data: JSON.stringify({ kind: 'gap', seq: 4 }) })
    source.onmessage?.({ data: 'not json' })
    source.onmessage?.({ data: JSON.stringify({ kind: 'mystery' }) })

    expect(readyFrames).toHaveLength(1)
    expect(readyFrames[0]?.mode).toBe('递归')
    expect(frames.map((frame) => frame.kind)).toEqual(['change', 'gap'])
    expect(frames[0]?.kind === 'change' ? frames[0].event.path : '').toBe('src/a.ts')
    expect(frames[1]?.kind === 'gap' ? frames[1].seq : -1).toBe(4)
    client.close()
  })
})

describe('createWatchClient：状态与生命周期', () => {
  it('★ connecting → open → error → closed，close 只关一次，关后迟到帧不画', () => {
    const statuses: WatchStatus[] = []
    const frames: WatchObservedFrame[] = []
    const { source, closed } = fakeSource()
    const client = createWatchClient({
      session: 's1',
      openEventSource: () => source,
      onStatus: (status) => statuses.push(status),
      onFrame: (frame) => frames.push(frame),
    })
    expect(statuses).toEqual(['connecting'])
    source.onopen?.()
    expect(statuses).toEqual(['connecting', 'open'])
    source.onerror?.()
    expect(statuses).toEqual(['connecting', 'open', 'error'])

    const late = source.onmessage
    client.close()
    expect(statuses).toEqual(['connecting', 'open', 'error', 'closed'])
    expect(closed()).toBe(1)
    late?.({ data: JSON.stringify({ kind: 'change', event: { path: 'a.ts', kind: 'change' } }) })
    expect(frames).toHaveLength(0)
    client.close()
    expect(closed()).toBe(1)
  })

  it('★ 浏览器 EventSource 自己重连（本客户端不重复开连接）：onerror 之后不会再 open 第二条', () => {
    const opened: string[] = []
    const sources = [fakeSource(), fakeSource()]
    const client = createWatchClient({
      session: 's1',
      openEventSource: (url) => {
        opened.push(url)
        return sources[opened.length - 1]!.source
      },
    })
    sources[0]!.source.onerror?.()
    expect(opened).toHaveLength(1)
    client.close()
  })
})
