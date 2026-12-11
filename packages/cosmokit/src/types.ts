// @ts-nocheck // vendor: fork 自 @deepseek-ai/cordis@4.0.2 / cosmokit，daluo 严格 tsconfig 下豁免，运行时 smoke 验证
import { isNullable } from './misc.ts'

type GlobalConstructorNames = keyof {
  [K in keyof typeof globalThis as typeof globalThis[K] extends abstract new (...args: any) => any ? K : never]: K
}

/** Create a predicate for a global constructor name. */
export function is<K extends GlobalConstructorNames>(type: K): (value: any) => value is InstanceType<typeof globalThis[K]>
/** Test whether a value matches a global constructor name. */
export function is<K extends GlobalConstructorNames>(type: K, value: any): value is InstanceType<typeof globalThis[K]>
/** Test values using `instanceof` with a `toStringTag` fallback. */
export function is<K extends GlobalConstructorNames>(type: K, value?: any): any {
  if (arguments.length === 1) return (value: any) => is(type, value)
  return type in globalThis && value instanceof (globalThis[type] as any)
    || Object.prototype.toString.call(value).slice(8, -1) === type
}

function isArrayBufferLike(value: any): value is ArrayBufferLike {
  return is('ArrayBuffer', value) || is('SharedArrayBuffer', value)
}

function isArrayBufferSource(value: any): value is BinarySource {
  return isArrayBufferLike(value) || ArrayBuffer.isView(value)
}

/** Binary source type（原 `Binary.Source`）。 */
export type BinarySource<T extends ArrayBufferLike = ArrayBufferLike> = T | ArrayBufferView<T>

/** Binary source detection and base64/hex conversion helpers. */
function binaryFromSource<T extends ArrayBufferLike>(source: BinarySource<T>): T {
  if (ArrayBuffer.isView(source)) {
    // https://stackoverflow.com/questions/8609289/convert-a-binary-nodejs-buffer-to-javascript-arraybuffer#answer-31394257
    return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as T
  } else {
    return source as T
  }
}

function binaryToBase64(source: BinarySource) {
  const src = binaryFromSource(source)
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(src).toString('base64')
  }
  let binary = ''
  const bytes = new Uint8Array(src)
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function binaryFromBase64(source: string) {
  if (typeof Buffer !== 'undefined') return binaryFromSource(Buffer.from(source, 'base64'))
  return Uint8Array.from(atob(source), c => c.charCodeAt(0))
}

function binaryToHex(source: BinarySource) {
  const src = binaryFromSource(source)
  if (typeof Buffer !== 'undefined') return Buffer.from(src).toString('hex')
  return Array.from(new Uint8Array(src), byte => byte.toString(16).padStart(2, '0')).join('')
}

function binaryFromHex(source: string) {
  if (typeof Buffer !== 'undefined') return binaryFromSource(Buffer.from(source, 'hex'))
  const hex = source.length % 2 === 0 ? source : source.slice(0, source.length - 1)
  const buffer: number[] = []
  for (let i = 0; i < hex.length; i += 2) {
    buffer.push(parseInt(`${hex[i]}${hex[i + 1]}`, 16))
  }
  return Uint8Array.from(buffer).buffer
}

/** Binary helpers（原 namespace 合并 → 对象导出，`Binary.X` 调用点不变）。 */
export const Binary = {
  is: isArrayBufferLike,
  isSource: isArrayBufferSource,
  fromSource: binaryFromSource,
  toBase64: binaryToBase64,
  fromBase64: binaryFromBase64,
  toHex: binaryToHex,
  fromHex: binaryFromHex,
}

/** Decode a base64 string into binary data. */
export const base64ToArrayBuffer = Binary.fromBase64
/** Encode binary data as base64. */
export const arrayBufferToBase64 = Binary.toBase64
/** Decode a hex string into binary data. */
export const hexToArrayBuffer = Binary.fromHex
/** Encode binary data as hex. */
export const arrayBufferToHex = Binary.toHex

/** Deep-clone common JavaScript values while preserving prototypes. */
export function clone<T>(source: T): T
/** Deep-clone common JavaScript values while preserving prototypes and cycles. */
export function clone(source: any, refs = new Map<any, any>()) {
  if (!source || typeof source !== 'object') return source
  if (is('Date', source)) return new Date(source.valueOf())
  if (is('RegExp', source)) return new RegExp(source.source, source.flags)
  if (isArrayBufferLike(source)) return source.slice(0)
  if (ArrayBuffer.isView(source)) {
    // 克隆**完整 backing buffer**，再用原构造器按原 byteOffset/length 重建视图：
    // 只 slice 视图范围会把 TypedArray/DataView 降级成 ArrayBuffer，也丢掉 byteOffset 语义。
    const buffer = source.buffer.slice(0)
    if (is('DataView', source)) return new DataView(buffer, source.byteOffset, source.byteLength)
    // Node Buffer 是 Uint8Array 子类，但构造器有弃用形式；用静态 from 保留 offset/length。
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(source)) {
      return Buffer.from(buffer as ArrayBuffer, source.byteOffset, source.length)
    }
    const Ctor = source.constructor as new (buffer: ArrayBufferLike, byteOffset?: number, length?: number) => any
    return new Ctor(buffer, source.byteOffset, source.length)
  }
  const cached = refs.get(source)
  if (cached) return cached
  if (Array.isArray(source)) {
    const result: any[] = []
    refs.set(source, result)
    source.forEach((value, index) => {
      result[index] = Reflect.apply(clone, null, [value, refs])
    })
    return result
  }
  const result = Object.create(Object.getPrototypeOf(source))
  refs.set(source, result)
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = { ...Reflect.getOwnPropertyDescriptor(source, key) }
    if ('value' in descriptor) {
      descriptor.value = Reflect.apply(clone, null, [descriptor.value, refs])
    }
    Reflect.defineProperty(result, key, descriptor)
  }
  return result
}

/** Deeply compare arrays, dates, regexps, buffers, and plain object fields. */
export function deepEqual(a: any, b: any, strict?: boolean): boolean {
  if (a === b) return true
  if (!strict && isNullable(a) && isNullable(b)) return true
  if (typeof a !== typeof b) return false
  if (typeof a !== 'object') return false
  if (!a || !b) return false

  function check<T>(test: (x: any) => x is T, then: (a: T, b: T) => boolean) {
    return test(a) ? test(b) ? then(a, b) : false : test(b) ? false : undefined
  }

  return check(Array.isArray, (a, b) => a.length === b.length && a.every((item, index) => deepEqual(item, b[index])))
    ?? check(is('Date'), (a, b) => a.valueOf() === b.valueOf())
    ?? check(is('RegExp'), (a, b) => a.source === b.source && a.flags === b.flags)
    ?? check(isArrayBufferLike, (a, b) => {
      if (a.byteLength !== b.byteLength) return false
      const viewA = new Uint8Array(a)
      const viewB = new Uint8Array(b)
      for (let i = 0; i < viewA.length; i++) {
        if (viewA[i] !== viewB[i]) return false
      }
      return true
    })
    ?? Object.keys({ ...a, ...b }).every(key => deepEqual(a[key], b[key], strict))
}
