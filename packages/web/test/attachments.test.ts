import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  上传附件,
  可以发送,
  图片发送提示,
  图片引用,
  图片占位文本,
  是图片附件,
  有图片附件,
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

const 图片: 附件项 = {
  id: 'att-2',
  name: 'm17-vision-test.png',
  state: 'ok',
  mediaType: 'image/png',
  result: { name: 'm17-vision-test.png', path: '.daluo/uploads/m17-vision-test.png', bytes: 16_883, textLike: false },
}

describe('图片附件识别', () => {
  it('认 File.type 的 image/*（粘贴截图也带）；没有 type 才看扩展名', () => {
    expect(是图片附件(图片)).toBe(true)
    expect(是图片附件({ ...图片, mediaType: 'image/jpeg' })).toBe(true)
    expect(是图片附件({ id: 'x', name: 'a.png', state: 'ok' })).toBe(true)
    expect(是图片附件(成功)).toBe(false)
    expect(是图片附件({ id: 'y', name: 'a.bin', state: 'ok', mediaType: 'application/zip' })).toBe(false)
  })

  it('有图片附件 = 任一图片（二进制不都是图）', () => {
    expect(有图片附件([成功])).toBe(false)
    expect(有图片附件([成功, 图片])).toBe(true)
  })
})

describe('图片发送闸', () => {
  it('模型明确不支持图片且本次有图 ⇒ 提示「本模型不支持图片」', () => {
    expect(图片发送提示([图片], false)).toBe('本模型不支持图片')
  })

  it('模型支持 / 能力未知（null）⇒ 不拦', () => {
    expect(图片发送提示([图片], true)).toBeNull()
    expect(图片发送提示([图片], null)).toBeNull()
  })

  it('没有图片附件 ⇒ 不拦（支持与否无关）', () => {
    expect(图片发送提示([成功], false)).toBeNull()
    expect(图片发送提示([], false)).toBeNull()
  })
})

describe('图片随消息发送（模块 17）', () => {
  const 图片2: 附件项 = {
    id: 'att-3',
    name: 'b.jpg',
    state: 'ok',
    mediaType: 'image/jpeg',
    result: { name: 'b.jpg', path: '.daluo/uploads/b.jpg', bytes: 900, textLike: false },
  }

  it('图片引用只算已上传成功的图（按路径去重）；文本附件不算', () => {
    expect(图片引用([成功, 图片])).toEqual([{ path: 图片.result?.path }])
    expect(图片引用([成功])).toEqual([])
    expect(图片引用([{ ...图片, state: 'uploading' }])).toEqual([])
    expect(图片引用([图片, 图片2, { ...图片, id: 'att-4' }])).toEqual([
      { path: 图片.result?.path },
      { path: 图片2.result?.path },
    ])
  })

  it('★ 图片不再并回正文 @path（图随 images 走；正文里再留 @path 只会诱模型读二进制）', () => {
    expect(附件引用([成功, 图片, 图片2])).toEqual([{ path: 成功.result?.path, kind: 'file' }])
  })

  it('只发图、没打字 ⇒ 正文占位 `[图片 #N]`（`/chat` 要非空 prompt）', () => {
    expect(图片占位文本([图片])).toBe('[图片 #1]')
    expect(图片占位文本([图片, 图片2])).toBe('[图片 #1] [图片 #2]')
    expect(图片占位文本([图片, 图片])).toBe('[图片 #1]')
    expect(图片占位文本([成功])).toBe('')
    expect(图片占位文本([])).toBe('')
  })
})
