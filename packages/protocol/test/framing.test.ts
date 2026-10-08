import { describe, expect, it } from 'vitest'

import { DEFAULT_MAX_FRAME_LENGTH, FRAME_HEADER_LENGTH, FrameDecoder, FrameError, encodeFrame } from '../src/index.ts'

/**
 * 分帧（`spec/framed-transport.md` §1）：4 字节大端长度前缀 + 载荷。
 *
 * 这一层要保的性质只有一条：**「一段字节有多长」是显式声明的**，所以载荷里出现什么
 * 都不影响划界（对照 `packages/server/src/events.ts:9` 的老路——那里靠「单行 JSON 把换行转义掉」）。
 * ★ 标的是最关键的四条：二进制原样、跨 chunk、截断可分辨、超限在读载荷前就拒。
 */

const 拼 = (...块: Uint8Array[]): Uint8Array => {
  const 总长 = 块.reduce((n, b) => n + b.byteLength, 0)
  const out = new Uint8Array(总长)
  let 偏移 = 0
  for (const b of 块) {
    out.set(b, 偏移)
    偏移 += b.byteLength
  }
  return out
}

describe('分帧', () => {
  it('★ 帧 = 4 字节大端长度 + 载荷原样（含二进制字节）', () => {
    const 载荷 = Uint8Array.from([0, 1, 2, 253, 254, 255])
    const 帧 = encodeFrame(载荷)
    expect(FRAME_HEADER_LENGTH).toBe(4)
    expect(帧.byteLength).toBe(FRAME_HEADER_LENGTH + 载荷.byteLength)
    expect([...帧.subarray(0, 4)]).toEqual([0, 0, 0, 6]) // 大端：高位在前
    expect([...帧.subarray(4)]).toEqual([...载荷])
  })

  it('★ 长度 > 255 时仍是**大端**（第 3 字节才是低位）', () => {
    const 帧 = encodeFrame(new Uint8Array(300))
    expect([...帧.subarray(0, 4)]).toEqual([0, 0, 1, 44]) // 300 = 0x012C
    expect(DEFAULT_MAX_FRAME_LENGTH).toBe(16 * 1024 * 1024)
  })

  it('★ 一帧跨多次 push（header 自己也跨）', () => {
    const 帧 = encodeFrame(new TextEncoder().encode('跨 chunk 的载荷'))
    const 解 = new FrameDecoder()
    expect(解.push(帧.subarray(0, 2)), 'header 只到一半').toEqual([])
    expect(解.push(帧.subarray(2, 6)), 'header 齐了、载荷不足').toEqual([])
    const 出 = 解.push(帧.subarray(6))
    expect(出).toHaveLength(1)
    expect(new TextDecoder().decode(出[0]!)).toBe('跨 chunk 的载荷')
    解.end()
  })

  it('★ 一个 chunk 里多帧 ⇒ 一次全吐出来（顺序即到达顺序）', () => {
    const a = encodeFrame(new Uint8Array([1]))
    const b = encodeFrame(new Uint8Array([2, 3]))
    const 解 = new FrameDecoder()
    expect(解.push(拼(a, b)).map((f) => [...f])).toEqual([[1], [2, 3]])
    解.end()
  })

  it('★ 空载荷是**合法**帧（长度 0）——不能与「没有帧」混为一谈', () => {
    const 解 = new FrameDecoder()
    const 出 = 解.push(encodeFrame(new Uint8Array()))
    expect(出).toHaveLength(1)
    expect(出[0]!.byteLength).toBe(0)
    解.end()
  })

  it('★ 截断：`end()` 时半个帧 ⇒ FrameError；**正常结束不抛**', () => {
    const 帧 = encodeFrame(new TextEncoder().encode('abc'))
    const 好的 = new FrameDecoder()
    好的.push(帧)
    expect(() => 好的.end()).not.toThrow()

    const 半个 = new FrameDecoder()
    半个.push(帧.subarray(0, 6)) // 4 字节 header + 2 字节载荷（声明 3）
    expect(() => 半个.end()).toThrow(FrameError)
  })

  it('★ 超上限：**读到载荷之前**就拒（不等把上限读满）；失败**粘住**', () => {
    const 解 = new FrameDecoder({ maxFrameLength: 8 })
    expect(() => 解.push(new Uint8Array([0, 0, 0, 9])), '声明 9 > 上限 8').toThrow(/上限/)
    // 失败要粘住：否则「解码器坏了」会被读成「对端没发东西」
    expect(() => 解.push(new Uint8Array([0, 0, 0, 1]))).toThrow(FrameError)
    expect(() => 解.end()).toThrow(FrameError)
  })

  it('★ 帧安全：载荷里的 `\\n` 与 0x00..0xff 全部原样往返', () => {
    const 载荷 = Uint8Array.from({ length: 256 }, (_, i) => i)
    const 解 = new FrameDecoder()
    const 出 = 解.push(encodeFrame(载荷))
    expect(出).toHaveLength(1)
    expect([...出[0]!]).toEqual([...载荷])
    解.end()
  })

  it('end() 之后不再接受 push（终态是可分辨的）', () => {
    const 解 = new FrameDecoder()
    解.end()
    expect(() => 解.push(new Uint8Array([0, 0, 0, 0]))).toThrow(FrameError)
    expect(() => 解.end()).toThrow(FrameError)
  })

  it('非法配置 fail loud（负数 / 小数 / NaN / 超 uint32）；**0 合法**（只是什么都收不下）', () => {
    for (const 坏 of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32]) {
      expect(() => new FrameDecoder({ maxFrameLength: 坏 }), `maxFrameLength=${坏}`).toThrow(/maxFrameLength/)
    }
    const 零上限 = new FrameDecoder({ maxFrameLength: 0 })
    expect(() => 零上限.push(new Uint8Array([0, 0, 0, 1])), '声明 1 > 上限 0').toThrow(/上限/)
  })
})
