import { describe, expect, it } from 'vitest'

import { composePrompt, refLabel, splitMentions } from '../src/composerMentions.ts'

describe('refLabel', () => {
  it('目录补尾斜杠，文件原样', () => {
    expect(refLabel({ path: 'packages/web', kind: 'directory' })).toBe('packages/web/')
    expect(refLabel({ path: 'spec/web-ui.md', kind: 'file' })).toBe('spec/web-ui.md')
  })
})

describe('composePrompt', () => {
  it('只在引用、没打字：正文就是提及行', () => {
    expect(composePrompt('', [{ path: 'src/a.ts', kind: 'file' }])).toBe('@src/a.ts')
  })

  it('文字 + 引用另起一段，目录带尾斜杠', () => {
    expect(
      composePrompt('比较这两个文件', [
        { path: 'src/a.ts', kind: 'file' },
        { path: 'packages/web', kind: 'directory' },
      ]),
    ).toBe('比较这两个文件\n\n@src/a.ts @packages/web/')
  })

  it('正文里已经手打过同一条提及：不重复追加', () => {
    expect(composePrompt('看 @src/a.ts 的输入卡', [{ path: 'src/a.ts', kind: 'file' }])).toBe('看 @src/a.ts 的输入卡')
  })

  it('前缀相同的另一条不算已包含（@src/a.tsx ≠ @src/a.ts）', () => {
    expect(composePrompt('看 @src/a.tsx', [{ path: 'src/a.ts', kind: 'file' }])).toBe('看 @src/a.tsx\n\n@src/a.ts')
  })

  it('没有引用：只去掉首尾空白', () => {
    expect(composePrompt('  你好  ', [])).toBe('你好')
  })

  it('同一路径重复引用只写一次（去重交给调用方之前也算稳）', () => {
    expect(
      composePrompt('', [
        { path: 'src/a.ts', kind: 'file' },
        { path: 'src/a.ts', kind: 'file' },
      ]),
    ).toBe('@src/a.ts')
  })
})

describe('splitMentions', () => {
  it('无提及：整段普通文本', () => {
    expect(splitMentions('你好')).toEqual([{ text: '你好', mention: false }])
  })

  it('提及在中间：切成三段', () => {
    expect(splitMentions('看 @src/a.ts 的输入卡')).toEqual([
      { text: '看 ', mention: false },
      { text: '@src/a.ts', mention: true },
      { text: ' 的输入卡', mention: false },
    ])
  })

  it('目录尾斜杠随 token 一起高亮', () => {
    expect(splitMentions('@packages/web/ 下的文件')).toEqual([
      { text: '@packages/web/', mention: true },
      { text: ' 下的文件', mention: false },
    ])
  })

  it('空文本返回空数组', () => {
    expect(splitMentions('')).toEqual([])
  })
})
