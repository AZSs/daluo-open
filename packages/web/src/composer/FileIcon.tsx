/**
 * 文件类型图标（旧 `page.js:7091-7144` 的 `svgIcon`）：`@` 引用候选行左侧那枚 14px 图标。
 *
 * artwork 是 `core/icons.ts` 里**静态冻结**的表（生成器机械提取，判据钉键数），
 * 所以用 `dangerouslySetInnerHTML` 喂静态 SVG 字符串是安全的边界——事件正文/工具输出**不走这条路**
 * （那些一律 React 元素 + 文本节点，旧页同一道渲染纪律）。
 * 实例 id 占位符按**图标类型**替换：同一类型的图标内容相同，重复 id 解析到同一份渐变，视觉等价。
 */
import type { ReactNode } from 'react'

import { classifyIcon } from '../core/classify.ts'
import { CODE_ART, GLYPH } from '../core/icons.ts'

const ART: Record<string, string | undefined> = CODE_ART as unknown as Record<string, string | undefined>

interface GlyphMark {
  large?: boolean
  rule?: string
  ds: string[]
}

interface GlyphTable {
  body: string
  fold: string
  folder: string
  folderLine: string
  folderMarkTransform: string
  markTransform: string
  largeMarkTransform: string
  marks: Record<string, GlyphMark | undefined>
}

const G = GLYPH as unknown as GlyphTable

/** 图标：`path` 只用于分类（旧页把整条路径喂给 classifyIcon，它自己取 basename）。 */
export function FileIcon({ path, directory = false }: { path: string; directory?: boolean }): ReactNode {
  const kind = classifyIcon(path, directory) as string
  if (kind.startsWith('code:')) {
    const type = kind.slice(5)
    const art = (ART[type] ?? '').replace(/__DSH_CODE_ICON_INSTANCE__/g, `ci-${type}`)
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 20 20"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: art }}
      />
    )
  }
  if (kind === 'dir') {
    return (
      <svg width="14" height="14" viewBox="0 0 28 28" className="ft-dir" aria-hidden="true">
        <path d={G.folder} fill="currentColor" />
        <g color="var(--daluo-static-neutral-00)" transform={G.folderMarkTransform}>
          <path d={G.folderLine} stroke="currentColor" strokeWidth="2.38" />
        </g>
      </svg>
    )
  }
  const mark = G.marks[kind]
  return (
    <svg width="14" height="14" viewBox="0 0 28 28" className={`ft-${kind}`} aria-hidden="true">
      <path d={G.body} fill="currentColor" />
      <path
        d={G.fold}
        fill={kind === 'other' ? 'var(--daluo-static-neutral-400)' : 'var(--daluo-static-neutral-00)'}
        fillOpacity={kind === 'other' ? undefined : 0.7}
      />
      {mark === undefined ? null : (
        <g
          color="var(--daluo-static-neutral-00)"
          transform={mark.large === true ? G.largeMarkTransform : G.markTransform}
        >
          {mark.ds.map((d, index) => (
            <path key={index} d={d} fill="currentColor" fillRule={mark.rule === 'evenodd' ? 'evenodd' : undefined} />
          ))}
        </g>
      )}
    </svg>
  )
}
