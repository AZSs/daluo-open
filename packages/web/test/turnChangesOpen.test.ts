import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { TurnChangeTurnData } from '../src/api.ts'
import { TurnChangesCard } from '../src/components/TurnChangesCard.tsx'
import { 点文件要打开什么 } from '../src/turnChangesText.ts'

/**
 * **点改动卡里的某一行 → 右栏直接打开这个文件**（`spec/web-turn-changes.md` 决策 96）。
 *
 * 用户截图现场：一整屏 `.scratch/*.png` 的「二进制」行，全是死的——想知道改了啥只能点「查看变更」
 * 再去右栏 `变更` 页签自己找。这里钉三件事：
 * ①纯规则：路径非空就给（二进制也照给，右栏预览自己对图片/二进制各有真分支；行号恒 1，不猜）；
 * ②行是 `<button type="button">`（可点、键盘也能开），title 说得清点它做什么；
 * ③**没给通道时仍是 div**——不假装可点。
 */
const 数据 = (over: Partial<TurnChangeTurnData> = {}): TurnChangeTurnData => ({
  key: 7,
  files: [
    { path: 'src/a.ts', added: 2, removed: 1, status: 'M' },
    { path: '.scratch/shot.png', added: 0, removed: 0, status: 'A', binary: true },
  ],
  added: 2,
  removed: 1,
  denied: 0,
  undoable: false,
  ...over,
})

const 画 = (onOpen?: (path: string, line: number) => void): string =>
  renderToStaticMarkup(
    createElement(TurnChangesCard, {
      data: 数据(),
      session: 's-1.jsonl',
      ...(onOpen === undefined ? {} : { onOpenFile: onOpen }),
      onUndone: () => undefined,
    }),
  )

describe('改动卡：点一行在右栏打开（决策 96）', () => {
  it('★ 有路径就给（文本与二进制一样），行号恒 1，空路径不给', () => {
    expect(点文件要打开什么({ path: 'src/a.ts' })).toEqual({ path: 'src/a.ts', line: 1 })
    // 二进制也照给：右栏对图片走 /file/raw 真渲染，其它二进制如实说「不内嵌预览」并给真动作
    expect(点文件要打开什么({ path: '.scratch/shot.png' })).toEqual({ path: '.scratch/shot.png', line: 1 })
    expect(点文件要打开什么({ path: '' })).toBeNull()
  })

  it('★ 每一行都长成 button，title 说清点它做什么', () => {
    const html = 画(() => undefined)
    // 两个文件 → 两行可点（含那行「二进制」）
    expect(html.split('class="edit-row"').length - 1).toBe(2)
    expect(html.split('<button type="button" class="edit-row"').length - 1).toBe(2)
    expect(html).toContain('title="在右栏打开 src/a.ts"')
    expect(html).toContain('title="在右栏打开 .scratch/shot.png"')
  })

  it('★ 没给通道就不假装可点：行还是 div', () => {
    const html = 画()
    expect(html.split('class="edit-row"').length - 1).toBe(2)
    expect(html).not.toContain('<button type="button" class="edit-row"')
  })
})
