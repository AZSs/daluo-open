import { describe, expect, it } from 'vitest'

import {
  backspace, deleteForward, editorFromText, editorText, emptyEditor, insertImage, insertText, 取图片, type EditorState,
} from '../src/tui/editor.ts'

/**
 * 输入区里的图（刀72）：**原子 token + 副作用表**。
 *
 * 三条判据为什么必须有：
 * ① token 是原子的——否则退格会在 `[图片 #1 PNG]` 中间咬一口，留下 `[图片 #`，提交时展开出一堆垃圾；
 * ② 取出的是**绑定过**的图（表里没有绑定就不发——历史回填的 token 只是文本，别让模型以为看过）；
 * ③ 没有图的那句话**一个字节都不变**（这条链上别的判据全都建立在「text 就是 text」上）。
 */

const 图 = (n: number): { path: string; mediaType: string; bytes: number; width: number; height: number; 描述: string } => ({
  path: `/tmp/paste-${n}.png`,
  mediaType: 'image/png',
  bytes: 2048,
  width: 800,
  height: 600,
  描述: '800×600 PNG 2 KB',
})

describe('insertImage：token 上屏 + 绑定入表', () => {
  it('★ 插一张图 ⇒ 文本里是 `[图片 #1 800×600 PNG 2 KB]`，表里有绑定', () => {
    const { editor, token } = insertImage(emptyEditor(), 图(1))
    expect(token).toBe('[图片 #1 800×600 PNG 2 KB]')
    expect(editorText(editor)).toBe(token)
    expect(editor.images.get(token)?.path).toBe('/tmp/paste-1.png')
  })

  it('编号递增；接着打的字落在 token 之后（贴完还能写「这张图哪不对」）', () => {
    const a = insertImage(emptyEditor(), 图(1)).editor
    const b = insertImage(a, 图(2)).editor
    const c = insertText(b, '哪里不对')
    expect(editorText(b)).toContain('[图片 #2')
    expect(editorText(c)).toBe('[图片 #1 800×600 PNG 2 KB][图片 #2 800×600 PNG 2 KB]哪里不对')
  })
})

describe('取图片：只发**绑定过**的图，回填的占位符如实算遗留', () => {
  it('★ 文本里两张、表里两张 ⇒ 按出现顺序取回两张', () => {
    const e = insertImage(insertImage(emptyEditor(), 图(1)).editor, 图(2)).editor
    const r = 取图片(e)
    expect(r.附件.map((x) => x.path)).toEqual(['/tmp/paste-1.png', '/tmp/paste-2.png'])
    expect(r.遗留).toEqual([])
  })

  it('★ 没有图 ⇒ 两个数组都空（这条链上「没图」必须是最安静的那条路）', () => {
    const r = 取图片(insertText(emptyEditor(), '一句话'))
    expect(r.附件).toEqual([])
    expect(r.遗留).toEqual([])
  })

  it('★ 历史回填的 token（`editorFromText` 只还原文本）⇒ 进**遗留**，不进附件', () => {
    const 回填 = editorFromText('[图片 #1 800×600 PNG 2 KB] 这张图')
    const r = 取图片(回填 as EditorState)
    expect(r.附件, '没有绑定就不发——否则模型会以为看过一张图').toEqual([])
    expect(r.遗留).toEqual(['[图片 #1 800×600 PNG 2 KB]'])
  })

  it('手打出来的 `[图片 #9 …]` 同样算遗留', () => {
    const r = 取图片(insertText(emptyEditor(), '看 [图片 #9 手打的] 这个'))
    expect(r.遗留).toEqual(['[图片 #9 手打的]'])
  })
})

describe('原子性：退格/Delete 整块吞，不留半个 token', () => {
  it('★ 退格落在 token 末尾 ⇒ 整块删掉；再退一次是空的（不留 `[图片 #`）', () => {
    const e = insertImage(emptyEditor(), 图(1)).editor
    const 删 = backspace(e)
    expect(editorText(删)).toBe('')
    expect(取图片(删).附件).toEqual([])
  })

  it('★ Delete 落在 token 起点 ⇒ 整块删', () => {
    const { editor } = insertImage(emptyEditor(), 图(1))
    const 头 = { ...editor, col: 0 }
    expect(editorText(deleteForward(头))).toBe('')
  })

  it('token 前面有字时，退格删 token、前面的字留着', () => {
    const e = insertImage(insertText(emptyEditor(), '看：'), 图(1)).editor
    expect(editorText(backspace(e))).toBe('看：')
  })
})
