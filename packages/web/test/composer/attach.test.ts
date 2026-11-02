/**
 * 附件（`composer/attach.ts`）判据：
 * ① 本地体检先拦空文件与超上限，超上限**指路**（大文件放进工作区再 @ 引用），不只说「失败了」；
 * ② 上传成功插的是 `formatMention` 的提及（带空格的路径加引号），前后空格规则照旧页 `insertAtCaret`；
 * ③ 非文本回执**明说模型拿不到内容**（note 由服务端带）。
 */
import { describe, expect, it } from 'vitest'

import {
  MAX_ATTACHMENT_BYTES,
  checkAttachment,
  insertUploadPath,
  uploadNote,
} from '../../src/composer/attach.ts'

describe('checkAttachment', () => {
  it('空文件跳过并说出文件名', () => {
    const check = checkAttachment({ name: 'empty.txt', size: 0 })
    expect(check.ok).toBe(false)
    expect(check).toMatchObject({ reason: 'empty' })
    expect(check.ok ? '' : check.message).toContain('empty.txt')
    expect(check.ok ? '' : check.message).toContain('空文件')
  })

  it('超上限给另一条路（直接放进工作区再 @ 引用）', () => {
    const check = checkAttachment({ name: 'big.bin', size: MAX_ATTACHMENT_BYTES + 1 })
    expect(check.ok).toBe(false)
    expect(check).toMatchObject({ reason: 'too-large' })
    const message = check.ok ? '' : check.message
    expect(message).toContain('big.bin')
    expect(message).toContain('1MB')
    expect(message).toContain('放进工作区')
    expect(message).toContain('@ 引用')
  })

  it('上限本身允许（与请求体上限同源：>/< 不是 >/=「等于」）', () => {
    expect(checkAttachment({ name: 'ok.bin', size: MAX_ATTACHMENT_BYTES })).toEqual({ ok: true })
    expect(checkAttachment({ name: 'ok.txt', size: 1 })).toEqual({ ok: true })
  })
})

describe('insertUploadPath：插到光标处并补空格', () => {
  it('行首插入：不补前导空格、结尾补一个空格', () => {
    expect(insertUploadPath('', 0, 'a.txt')).toEqual({ value: '@a.txt ', caret: 7, text: '@a.txt' })
  })

  it('前面有字：补一个分隔空格，光标落在插入文本之后', () => {
    const inserted = insertUploadPath('看下', 2, 'a.txt')
    expect(inserted?.value).toBe('看下 @a.txt ')
    expect(inserted?.caret).toBe(10)
  })

  it('前面已经是空格或换行：不再补空格', () => {
    expect(insertUploadPath('看下 ', 3, 'a.txt')?.value).toBe('看下 @a.txt ')
    expect(insertUploadPath('看下\n', 3, 'a.txt')?.value).toBe('看下\n@a.txt ')
  })

  it('光标在中间：插在光标处而不是末尾', () => {
    const inserted = insertUploadPath('前后', 1, 'a.txt')
    expect(inserted?.value).toBe('前 @a.txt 后')
  })

  it('路径带空格走引号形态（旧页裸拼 @path 的提及读不回来）', () => {
    const inserted = insertUploadPath('', 0, 'my dir/a b.txt')
    expect(inserted?.text).toBe('@"my dir/a b.txt"')
    expect(inserted?.value).toBe('@"my dir/a b.txt" ')
  })

  it('语法表示不了 ⇒ 不插（undefined）', () => {
    expect(insertUploadPath('', 0, 'bad"quote.txt')).toBeUndefined()
  })
})

describe('uploadNote：回执文案', () => {
  it('文本文件：落盘路径 + 字节数 + 已插入提及', () => {
    expect(uploadNote({ path: '.daluo/uploads/a.txt', bytes: 12, textLike: true })).toBe(
      '已落盘 .daluo/uploads/a.txt（12 字节）并插入提及',
    )
  })

  it('非文本：明说模型拿不到内容（用服务端的 note）', () => {
    const note = uploadNote({ path: '.daluo/uploads/a.png', bytes: 2048, textLike: false, note: '二进制，未内联' })
    expect(note).toContain('**非文本**')
    expect(note).toContain('二进制，未内联')
  })

  it('非文本但服务端没给 note：也不静默', () => {
    expect(uploadNote({ path: 'a.png', bytes: 1, textLike: false })).toContain('模型拿不到内容')
  })
})
