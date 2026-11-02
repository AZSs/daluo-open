/**
 * 文件图标 / 页类型字形的渲染层（零 `dangerouslySetInnerHTML`）：
 * - 目录与传统类型 → 真实 React SVG 元素（`viewBox 0 0 28 28`，吃 CSS 的 `.ft-*` 色档）；
 * - 语言档 → 冻结的 `CODE_ART` 包成 data URI 的 `<img>`（CSP `img-src data:`）；
 * - 页类型字形（文件 / git / 引导）→ 与旧页 `dockKindGlyph` 同样的简单 SVG。
 */
import { Fragment, type ReactElement } from 'react'

import type { DockKind } from './types.ts'
import { codeIconDataUri, fileGlyph, fileIconKindOf, iconClassOf } from './icon-model.ts'

/** 单色文件字形（传统类型 / 语言档兜底 / 目录）。 */
function TradIcon({ kind, size = 14 }: { kind: string; size?: number }): ReactElement {
  const glyph = fileGlyph()
  if (kind === 'dir') {
    return (
      <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" focusable="false" className="ft-dir">
        <path d={glyph.folder} fill="currentColor" />
        <g color="var(--daluo-static-neutral-00)" transform={glyph.folderMarkTransform}>
          <path d={glyph.folderLine} stroke="currentColor" strokeWidth={2.38} />
        </g>
      </svg>
    )
  }
  const mark = glyph.marks[kind]
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" focusable="false" className={iconClassOf(kind)}>
      <path d={glyph.body} fill="currentColor" />
      {kind === 'other' ? (
        <path d={glyph.fold} fill="var(--daluo-static-neutral-400)" />
      ) : (
        <Fragment>
          <path d={glyph.fold} fill="var(--daluo-static-neutral-00)" fillOpacity={0.7} />
          {mark === undefined ? null : (
            <g color="var(--daluo-static-neutral-00)" transform={mark.large === true ? glyph.largeMarkTransform : glyph.markTransform}>
              {(mark.ds ?? []).map((d, index) => (
                <path
                  key={index}
                  d={d}
                  fill="currentColor"
                  fillRule={mark.rule === undefined || mark.rule === '' ? undefined : (mark.rule as 'evenodd' | 'nonzero')}
                />
              ))}
            </g>
          )}
        </Fragment>
      )}
    </svg>
  )
}

/** 一个文件 / 目录的图标（旧页 `svgIcon(name, isDir)` 的 React 等价物）。 */
export function FileIcon({ name, isDir = false }: { name: string; isDir?: boolean }): ReactElement {
  const kind = fileIconKindOf(name, isDir)
  if (kind.startsWith('code:')) {
    const uri = codeIconDataUri(kind)
    if (uri !== null) return <img width={14} height={14} alt="" aria-hidden="true" src={uri} />
    return <TradIcon kind="code" />
  }
  return <TradIcon kind={kind} />
}

/** dock 页类型的小字形（文件 = 彩色文件夹；git/diff = 分支；引导 = 罗盘）。 */
export function KindGlyph({ kind, size }: { kind: DockKind; size: number }): ReactElement {
  if (kind === 'git' || kind === 'diff') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <circle cx={4.6} cy={3.6} r={1.7} fill="none" stroke="currentColor" strokeWidth={1.3} />
        <circle cx={4.6} cy={12.4} r={1.7} fill="none" stroke="currentColor" strokeWidth={1.3} />
        <circle cx={11.4} cy={8} r={1.7} fill="none" stroke="currentColor" strokeWidth={1.3} />
        <path d="M4.6 5.3v5.4M6.3 9.6c2.6 0 3.4-1.6 3.4-1.6" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" />
      </svg>
    )
  }
  if (kind === 'guide') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <circle cx={8} cy={8} r={6} stroke="currentColor" strokeWidth={1.4} fill="none" />
        <path d="M 10.9 5.1 L 9.1 9.1 L 5.1 10.9 L 6.9 6.9 Z" fill="currentColor" />
      </svg>
    )
  }
  return <TradIcon kind="dir" size={size} />
}
