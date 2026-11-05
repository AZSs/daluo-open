import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  上传附件,
  可以发送,
  附件引用,
  格式化字节,
  粘贴文件名,
  type 附件项,
} from '../src/attachments.ts'

const 成功: 附件项 = {
  id: 'att-1',
  name: 'm16-notes.txt',
  state: 'ok',
  result: { name: 'm16-notes.txt', path: '.daluo/uploads/m16-notes.txt', bytes: 238, textLike: true },
}

describe('格式化字节', () => {
  it('B / KB / MB 三档，1024 进制', () => {
    expect(格式化字节(0)).toBe('0 B')
    expect(格式化字节(238)).toBe('238 B')
    expect(格式化字节(1538)).toBe('1.5 KB')
    expect(格式化字节(153_600)).toBe('150.0 KB')
    expect(格式化字节(1024 * 1024)).toBe('1.0 MB')
  })
})

describe('粘贴文件名', () => {
  it('时刻 + 序号后缀（同一时刻多张不撞名）', () => {
    const now = new Date(2026, 10, 5, 10, 36, 7)
    expect(粘贴文件名(now)).toBe('粘贴图片-103607.png')
    expect(粘贴文件名(now, 1)).toBe('粘贴图片-103607-1.png')
  })
})

describe('附件引用（发送时并回正文）', () => {
  it('只算已上传成功的；上传中 / 失败不算', () => {
    const refs = 附件引用([
      成功,
      { id: 'att-2', name: 'big.bin', state: 'uploading' },
      { id: 'att-3', name: 'empty.txt', state: 'failed', error: '空文件（0 字节）不上传' },
    ])
    expect(refs).toEqual([{ path: '.daluo/uploads/m16-notes.txt', kind: 'file' }])
  })

  it('同一路径只并一次（防正文里出现两遍）', () => {
    expect(附件引用([成功, 成功])).toHaveLength(1)
  })
})

describe('可以发送', () => {
  it('正文 / 引用 / 附件任一即可', () => {
    expect(可以发送('你好', [], [])).toBe(true)
    expect(可以发送('', [{ path: 'src/a.ts', kind: 'file' }], [])).toBe(true)
    expect(可以发送('', [], [成功])).toBe(true)
    expect(可以发送('  ', [], [])).toBe(false)
  })

  it('还有上传中 / 失败的附件 ⇒ 不发（别发半截消息）', () => {
    expect(可以发送('你好', [], [{ id: 'a', name: 'x.txt', state: 'uploading' }])).toBe(false)
    expect(可以发送('你好', [], [{ id: 'a', name: 'x.txt', state: 'failed', error: '413' }])).toBe(false)
  })
})

describe('上传附件', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('POST /upload?name=，body 是原始 File，响应字段原样交回', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response(JSON.stringify({ name: 'a b.txt', path: '.daluo/uploads/a b.txt', bytes: 3, textLike: true }), { status: 200 })
    })
    const file = new File(['abc'], 'a b.txt', { type: 'text/plain' })
    const result = await 上传附件(file)
    expect(result).toEqual({ name: 'a b.txt', path: '.daluo/uploads/a b.txt', bytes: 3, textLike: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('/upload?name=a%20b.txt')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.body).toBe(file)
  })

  it('失败把服务端 {error} 原话抛出来（413 不是「上传失败」）', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ error: '请求体超过 1048576 字节上限', code: 'payload-too-large' }), { status: 413 }),
    )
    await expect(上传附件(new File(['x'], 'big.bin'))).rejects.toThrow('请求体超过 1048576 字节上限')
  })
})
