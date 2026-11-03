/**
 * Markdown 子集渲染（`spec/web-ui.md` 决策 5）：分词/分块全部走 `core/md.ts` 与 `core/hl.ts`
 * （**与旧页面同一份纯函数**，判据直接对着它们跑），这里只负责把块树变成 React 元素。
 *
 * 三条纪律（与旧 `mdRender` 一致，只是换渲染层）：
 * ①**零 innerHTML**——一切都走 React 文本节点（内容里有工具输出与文件正文）；
 * ②认不出的语言**按纯文本画**，不假装会高亮；
 * ③链接只认 http/https（`safeHref` 已经在 mdInline 的分词结果里做了过滤，这里不重新解释）。
 */
import { Fragment, createElement, type ReactNode } from 'react'

import { highlight } from '../core/hl.ts'
import { mdInline, mdParse } from '../core/md.ts'
// dsh 的 markdown 排印表（逐字搬运，见 dsh-ui/README 与 vendor-css.mjs）：根类沿用 `.md`。
import '../dsh-ui/styles/markdown.css'

interface Seg {
  t: string
  v: string
  href?: string
}

interface Block {
  kind: string
  level?: number
  lang?: string
  text?: string
  inline?: Seg[]
  items?: Seg[][]
  head?: Seg[][]
  align?: (string | null)[]
  rows?: Seg[][][]
}

interface Token {
  t: string
  v: string
}

function cellAlign(align: string | null | undefined): { textAlign: 'left' | 'center' | 'right' } | undefined {
  return align === 'center' || align === 'right' || align === 'left' ? { textAlign: align } : undefined
}

function inlineNodes(segs: readonly Seg[] | undefined): ReactNode[] {
  if (segs === undefined) return []
  return segs.map((seg, index) => {
    switch (seg.t) {
      case 'code':
        return <code key={index}>{seg.v}</code>
      case 'b':
        return <strong key={index}>{seg.v}</strong>
      case 'i':
        return <em key={index}>{seg.v}</em>
      case 'a':
        return seg.href === undefined ? (
          <span key={index}>{seg.v}</span>
        ) : (
          <a key={index} href={seg.href} target="_blank" rel="noreferrer noopener">
            {seg.v}
          </a>
        )
      default:
        return <Fragment key={index}>{seg.v}</Fragment>
    }
  })
}


function CodeBlock({ text, lang }: { text: string; lang?: string }): ReactNode {
  const lines = highlight(text, lang ?? '') as Token[][] | null
  return (
    <div className="codeblock">
      {lang !== undefined && lang !== '' ? <div className="code-lang">{lang}</div> : null}
      <pre className="code">
        <code>
          {lines === null
            ? text
            : lines.map((tokens, lineIndex) => (
                <Fragment key={lineIndex}>
                  {lineIndex > 0 ? '\n' : null}
                  {tokens.map((token, tokenIndex) =>
                    token.t === 'plain' ? (
                      <Fragment key={tokenIndex}>{token.v}</Fragment>
                    ) : (
                      <span key={tokenIndex} className={`hl-${token.t}`}>
                        {token.v}
                      </span>
                    ),
                  )}
                </Fragment>
              ))}
        </code>
      </pre>
    </div>
  )
}

function blockNode(block: Block, index: number): ReactNode {
  switch (block.kind) {
    case 'code':
      return <CodeBlock key={index} text={block.text ?? ''} lang={block.lang} />
    case 'hr':
      return <hr key={index} />
    case 'table': {
      // dsh render.tsx `renderTable`：wrapper 决定「填满列 vs 保持原宽」；≥4 列算对比矩阵，
      // 保持自然宽 + `md-table-wide` hook（悬停才出横向滚动条），否则填满列宽换行。
      const align = block.align ?? []
      const columns = block.head?.length ?? 0
      const wide = columns >= 4
      return (
        <div
          key={index}
          className={wide ? 'dsh-md-tableScroll md-table-wide' : 'dsh-md-tableScroll dsh-md-tableFill'}
          tabIndex={wide ? 0 : undefined}
        >
          <table className="mtable">
            <thead>
              <tr>
                {(block.head ?? []).map((cell, cellIndex) => (
                  <th key={cellIndex} style={cellAlign(align[cellIndex])}>
                    {inlineNodes(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(block.rows ?? []).map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} style={cellAlign(align[cellIndex])}>
                      {inlineNodes(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    case 'h': {
      // 动态标签名：`<tag>` 不会被识别成元素，必须走 createElement
      const tag = `h${Math.min(6, Math.max(1, block.level ?? 1))}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return createElement(tag, { key: index }, inlineNodes(block.inline))
    }
    case 'quote':
      return <blockquote key={index}>{inlineNodes(block.inline)}</blockquote>
    case 'ul':
    case 'ol': {
      const List = block.kind === 'ul' ? 'ul' : 'ol'
      return (
        <List key={index}>
          {(block.items ?? []).map((item, itemIndex) => (
            <li key={itemIndex}>{inlineNodes(item)}</li>
          ))}
        </List>
      )
    }
    default:
      return <p key={index}>{inlineNodes(block.inline)}</p>
  }
}

/** 一段 Markdown 文本 → 元素片段。 */
export function Markdown({ text }: { text: string }): ReactNode {
  const blocks = mdParse(text) as Block[]
  return <div className="md">{blocks.map(blockNode)}</div>
}

/** 行内片段（工具卡标题、一行摘要等只要行内语法时用）。 */
export function Inline({ segs }: { segs: readonly Seg[] | undefined }): ReactNode {
  return <>{inlineNodes(segs)}</>
}

/** 纯文本 → 行内语法（等价旧 `mdInline` 的调用点）。 */
export function InlineText({ text }: { text: string }): ReactNode {
  return <>{inlineNodes(mdInline(text) as Seg[])}</>
}
