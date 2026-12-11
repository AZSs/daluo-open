import { describe, expect, it } from 'vitest'

import { clone } from '../src/index.ts'

/** `clone()` 的二进制视图语义（GitHub #113）：保留构造器/偏移/长度，指向独立 backing buffer。 */
describe('cosmokit clone：TypedArray / DataView', () => {
  it('★ Uint8Array 子视图：构造器 / byteOffset / length / 独立性都保留', () => {
    const 原缓冲 = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]).buffer
    const 原 = new Uint8Array(原缓冲, 2, 3)
    const 副 = clone(原)
    expect(副).toBeInstanceOf(Uint8Array)
    expect(副.byteOffset).toBe(2)
    expect(副.length).toBe(3)
    expect([...副]).toEqual([7, 6, 5])
    expect(副.buffer).not.toBe(原.buffer)
    副[0] = 99
    expect(原[0]).toBe(7)
    expect(new Uint8Array(副.buffer)[0], '克隆的是完整 backing buffer，不是只截视图').toBe(9)
  })

  it('★ Int16Array / Float64Array / Uint8ClampedArray 保留元素类型与值', () => {
    const i16 = new Int16Array([1, -2, 300, 4]).subarray(1, 3)
    const ci16 = clone(i16)
    expect(ci16).toBeInstanceOf(Int16Array)
    expect([...ci16]).toEqual([-2, 300])
    expect(ci16.byteOffset).toBe(2)
    expect(ci16.length).toBe(2)

    const f64 = new Float64Array([1.5, -2.25])
    const cf64 = clone(f64)
    expect(cf64).toBeInstanceOf(Float64Array)
    expect([...cf64]).toEqual([1.5, -2.25])
    expect(cf64.buffer).not.toBe(f64.buffer)

    const clamped = new Uint8ClampedArray([0, 128, 255])
    const cclamped = clone(clamped)
    expect(cclamped).toBeInstanceOf(Uint8ClampedArray)
    expect([...cclamped]).toEqual([0, 128, 255])
  })

  it('★ DataView：保留 byteOffset/byteLength，读写落在独立副本上', () => {
    const 原 = new DataView(new Uint8Array([0, 1, 2, 3, 4, 5]).buffer, 2, 3)
    原.setUint8(0, 42)
    const 副 = clone(原)
    expect(副).toBeInstanceOf(DataView)
    expect(副.byteOffset).toBe(2)
    expect(副.byteLength).toBe(3)
    expect(副.getUint8(0)).toBe(42)
    expect(副.buffer).not.toBe(原.buffer)
    副.setUint8(0, 7)
    expect(原.getUint8(0)).toBe(42)
  })

  it('★ Node Buffer 与 SharedArrayBuffer 视图也保留类型/偏移/独立性', () => {
    if (typeof Buffer !== 'undefined') {
      const 原 = Buffer.from([1, 2, 3, 4])
      const 副 = clone(原)
      expect(Buffer.isBuffer(副)).toBe(true)
      expect([...副]).toEqual([1, 2, 3, 4])
      expect(副.byteOffset).toBe(原.byteOffset)
      expect(副.length).toBe(原.length)
      expect(副.buffer).not.toBe(原.buffer)
      副[0] = 9
      expect(原[0]).toBe(1)
    }
    if (typeof SharedArrayBuffer !== 'undefined') {
      const sab = new SharedArrayBuffer(8)
      const 原 = new Uint8Array(sab, 2, 3)
      原.set([7, 8, 9])
      const 副 = clone(原)
      expect(副).toBeInstanceOf(Uint8Array)
      expect(副.byteOffset).toBe(2)
      expect(副.length).toBe(3)
      expect([...副]).toEqual([7, 8, 9])
      expect(副.buffer).toBeInstanceOf(SharedArrayBuffer)
      expect(副.buffer).not.toBe(原.buffer)
    }
  })

  it('★ ArrayBuffer 仍克隆为 ArrayBuffer；BigInt64Array 也保留类型', () => {
    const buf = new Uint8Array([1, 2, 3]).buffer
    const copy = clone(buf)
    expect(copy).toBeInstanceOf(ArrayBuffer)
    expect(copy).not.toBe(buf)
    expect([...new Uint8Array(copy)]).toEqual([1, 2, 3])

    const big = new BigInt64Array([1n, -2n, 3n])
    const cbig = clone(big)
    expect(cbig).toBeInstanceOf(BigInt64Array)
    expect([...cbig]).toEqual([1n, -2n, 3n])
  })
})
