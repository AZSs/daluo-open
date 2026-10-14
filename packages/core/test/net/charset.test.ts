import { describe, expect, it } from 'vitest'

import { 解码文本, 解析字符集, 嗅探HTML字符集 } from '../../src/net/charset.ts'

/**
 * 响应文本的字符集解析与解码（`G2-05`，spec/web-fetch.md 演进节）。
 *
 * 判据钉三条口径：**只认声明**（header > meta > BOM > utf-8）、**不认识就如实说**、**不猜**。
 */

/** GBK 的「中文」= D6 D0 CE C4（写死字节，不引 iconv：判据要的就是「这些字节该怎么解」）。 */
const GBK中文 = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])

describe('解析字符集（header / meta）', () => {
  it('★ header 的 charset 优先，带引号也认；空值视为没给', () => {
    expect(解析字符集('text/html; charset=gbk', Buffer.alloc(0))).toBe('gbk')
    expect(解析字符集('text/html; charset="GB2312"', Buffer.alloc(0))).toBe('gb2312')
    expect(解析字符集("text/html; charset='Shift_JIS'", Buffer.alloc(0))).toBe('shift_jis')
    expect(解析字符集('text/html; charset=', Buffer.alloc(0))).toBeUndefined()
  })

  it('★ 没有 header 声明时嗅 HTML 的 meta（两种写法都认）；非 HTML 不嗅', () => {
    const 直接 = Buffer.from('<html><head><meta charset="gbk"></head></html>', 'latin1')
    expect(解析字符集('text/html', 直接)).toBe('gbk')
    const 等价 = Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=big5">', 'latin1')
    expect(解析字符集('text/html; ', 等价)).toBe('big5')
    // JSON 正文里碰巧出现 `<meta charset=x>` 不该改变解码口径（巧合不是声明）
    expect(解析字符集('application/json', 直接)).toBeUndefined()
    expect(嗅探HTML字符集(直接)).toBe('gbk')
  })
})

describe('解码（声明优先、BOM 更权威、不认识就说）', () => {
  it('★ 声明 gbk ⇒ 真按 gbk 解出中文（此前固定 utf8 ⇒ 乱码）', () => {
    const r = 解码文本(GBK中文, 'gbk')
    expect(r.text).toBe('中文')
    expect(r.编码).toBe('gbk')
    expect(r.如实).toBeUndefined()
  })

  it('★ 不认识的标签 ⇒ 按 utf8 解并且**如实标注**（不假装解对了）', () => {
    const r = 解码文本(Buffer.from('hello', 'utf8'), 'x-no-such-charset')
    expect(r.text).toBe('hello')
    expect(r.编码).toBe('utf-8')
    expect(r.如实).toContain('不认识')
    expect(r.如实).toContain('x-no-such-charset')
  })

  it('★ 没声明又不是合法 UTF-8 ⇒ 不猜（按 utf8 解 + 如实标注）', () => {
    const r = 解码文本(GBK中文)
    expect(r.编码).toBe('utf-8')
    expect(r.如实).toContain('没有声明 charset')
    expect(r.如实).toContain('不是合法 UTF-8')
  })

  it('没声明但是合法 UTF-8 ⇒ 安静（不乱报）；BOM 比声明更权威', () => {
    const 安静 = 解码文本(Buffer.from('中文正文', 'utf8'))
    expect(安静.text).toBe('中文正文')
    expect(安静.如实).toBeUndefined()
    const 带BOM = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x', 'utf8')])
    expect(解码文本(带BOM, 'gbk').text, 'BOM 说 utf-8，就不该按声明的 gbk 解').toBe('x')
  })
})
