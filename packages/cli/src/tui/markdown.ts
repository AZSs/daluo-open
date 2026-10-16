/**
 * TUI markdown → ANSI 渲染（spec/tui.md 刀2）。
 * 用 marked（`Renderer<string>` 覆写）+ highlight.js（代码高亮）+ chalk（着色）。
 * 模式搬自参考 `wave-agent/packages/code`（Markdown.tsx + highlightUtils.ts）；纯函数、可测。
 *
 * **两条 import 是类型，不是运行时**（`highlight-core` / `highlight-language` 是 highlight.js 的
 * **类型替身**：官方 d.ts 里那条 `/// <reference lib="dom" />` 会把 DOM 灌进整个仓的类型程序，
 * 连累 `protocol` / `server` 的 `fetch` 报错 —— 根因见 `./highlight-core.ts` 文件头与
 * `spec/tech-stack.md`）。同时它们也给了 `check:hygiene` 一个真消费方，替身才不当孤儿模块。
 */
import type { HighlightResult } from './highlight-core.ts'
import type { LanguageFn } from './highlight-language.ts'
import { Renderer, marked, type Tokens } from 'marked'
import chalk from 'chalk'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import python from 'highlight.js/lib/languages/python'
import yaml from 'highlight.js/lib/languages/yaml'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import sql from 'highlight.js/lib/languages/sql'
import rust from 'highlight.js/lib/languages/rust'
import go from 'highlight.js/lib/languages/go'
import diff from 'highlight.js/lib/languages/diff'
import { parse, Node, HTMLElement, TextNode } from 'node-html-parser'

// 只注册常用语言（全量默认导入会拉进 ~1.5MB）。
const 语言包: Record<string, LanguageFn> = {
  javascript, typescript, bash, json, python, yaml, xml, css, sql, rust, go, diff,
}
for (const [name, lang] of Object.entries(语言包)) hljs.registerLanguage(name, lang)

/** `highlightAuto` 的候选集（不把全部注册语言都丢进去，避免错判到冷门语法）。 */
const 自动候选 = ['javascript', 'typescript', 'bash', 'json', 'python', 'yaml']

const theme: Record<string, (text: string) => string> = {
  'hljs-keyword': chalk.blue,
  'hljs-built_in': chalk.cyan,
  'hljs-type': chalk.cyan,
  'hljs-literal': chalk.magenta,
  'hljs-number': chalk.magenta,
  'hljs-operator': chalk.white,
  'hljs-punctuation': chalk.white,
  'hljs-property': chalk.yellow,
  'hljs-attr': chalk.yellow,
  'hljs-variable': chalk.white,
  'hljs-template-variable': chalk.white,
  'hljs-string': chalk.green,
  'hljs-char': chalk.green,
  'hljs-comment': chalk.gray,
  'hljs-doctag': chalk.gray,
  'hljs-function': chalk.yellow,
  'hljs-title': chalk.yellow,
  'hljs-params': chalk.white,
  'hljs-tag': chalk.blue,
  'hljs-name': chalk.blue,
  'hljs-selector-tag': chalk.blue,
  'hljs-section': chalk.blue.bold,
  'hljs-bullet': chalk.magenta,
  'hljs-emphasis': chalk.italic,
  'hljs-strong': chalk.bold,
  'hljs-addition': chalk.green,
  'hljs-deletion': chalk.red,
  'hljs-link': chalk.blue.underline,
}

function nodeToAnsi(node: Node): string {
  if (node instanceof TextNode) return node.text
  if (node instanceof HTMLElement) {
    const content = node.childNodes.map(nodeToAnsi).join('')
    for (const className of node.getAttribute('class')?.split(/\s+/) ?? []) {
      const paint = theme[className]
      if (paint) return paint(content)
    }
    return content
  }
  return ''
}

/** 高亮一段：语言已知走 `highlight`，未知走 `highlightAuto`；hljs 抛错一律降级成 `null`（调用方留原文）。 */
function 高亮(code: string, language?: string): HighlightResult | null {
  try {
    return language ? hljs.highlight(code, { language }) : hljs.highlightAuto(code, 自动候选)
  } catch {
    return null
  }
}

/** 代码高亮：语言未注册则原样返回（避免 hljs 打日志）。 */
export function highlightToAnsi(code: string, language?: string): string {
  if (!code) return ''
  if (language && !hljs.getLanguage(language)) return code
  const 结果 = 高亮(code, language)
  return 结果 ? parse(结果.value).childNodes.map(nodeToAnsi).join('') : code
}

const unescapeHtml = (html: string): string =>
  html
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")

class AnsiRenderer extends Renderer<string> {
  /**
   * 代码块画成**框**（刀18）：`┌ ts` / `│ <高亮代码>` / `└─`。
   *
   * 改掉的是「把 ``` 记号原样印出来」那种做法——markdown 的围栏是**记号不是内容**，
   * 印出来等于让读者看源码的标点（`#` 标题同理，见 `heading`）。框只画左边（竖线 + 上下角），
   * **不画右边**：右边缘要在渲染时才知道内容宽，而本模块是纯函数 + 按文本 memo 的（宽度进不了缓存键）；
   * 硬画一条固定长度的右边缘反而会在窄终端里折行。左边框已经足够把「这段是代码」圈出来。
   */
  override code({ text, lang }: Tokens.Code): string {
    const 头 = chalk.gray(lang ? `┌ ${lang}` : '┌')
    const 体 = text.split('\n').map((l) => chalk.gray('│ ') + highlightToAnsi(l, lang))
    return `\n${[头, ...体, chalk.gray('└─')].join('\n')}\n`
  }

  override blockquote({ tokens }: Tokens.Blockquote): string {
    const body = this.parser.parse(tokens).trim()
    return `\n${body.split('\n').map((l) => chalk.gray('│ ') + l).join('\n')}\n`
  }

  /** 标题：**不印 `#` 记号**（它是标记不是内容），层级用「加粗 + 下划线 / 加粗」区分。 */
  override heading({ tokens, depth }: Tokens.Heading): string {
    const text = this.parser.parseInline(tokens)
    return `\n${depth <= 2 ? chalk.cyan.bold.underline(text) : chalk.cyan.bold(text)}\n`
  }

  override hr(): string {
    return `\n${chalk.gray('─'.repeat(20))}\n`
  }

  override list(token: Tokens.List): string {
    const body = token.items
      .map((item, i) => {
        const text = this.listitem(item)
        const prefix = token.ordered ? chalk.gray(`${(token.start || 1) + i}. `) : chalk.gray('• ')
        const lines = text.split('\n')
        const first = prefix + (lines[0] ?? '')
        const rest = lines.slice(1).filter((l) => l.length > 0).map((l) => '  ' + l)
        return [first, ...rest].join('\n') + '\n'
      })
      .join('')
    return `\n${body}`
  }

  override listitem(item: Tokens.ListItem): string {
    return `${this.parser.parse(item.tokens).trim()}\n`
  }

  override checkbox({ checked }: Tokens.Checkbox): string {
    return checked ? chalk.green('[x] ') : chalk.gray('[ ] ')
  }

  override paragraph({ tokens }: Tokens.Paragraph): string {
    return `\n${this.parser.parseInline(tokens)}\n`
  }

  override table(token: Tokens.Table): string {
    // 简化：cell 间用 │ 连接，不做列宽对齐（终端宽窄不一，先保可读）。
    const row = (cells: Tokens.TableCell[]): string =>
      cells.map((c) => this.parser.parseInline(c.tokens)).join(chalk.gray(' │ '))
    const header = chalk.bold(row(token.header))
    const rows = token.rows.map(row)
    return `\n${header}\n${rows.join('\n')}\n`
  }

  override strong({ tokens }: Tokens.Strong): string {
    return chalk.bold(this.parser.parseInline(tokens))
  }

  override em({ tokens }: Tokens.Em): string {
    return chalk.italic(this.parser.parseInline(tokens))
  }

  override codespan({ text }: Tokens.Codespan): string {
    return chalk.yellow(text)
  }

  override br(): string {
    return '\n'
  }

  override del({ tokens }: Tokens.Del): string {
    return chalk.strikethrough(this.parser.parseInline(tokens))
  }

  override link({ href, tokens }: Tokens.Link): string {
    return `${chalk.blue.underline(this.parser.parseInline(tokens))} ${chalk.gray(`(${href})`)}`
  }

  override image({ href, tokens, text }: Tokens.Image): string {
    const alt = this.parser.parseInline(tokens) || text
    return chalk.gray(`![${alt}](${href})`)
  }

  override text(token: Tokens.Text | Tokens.Escape): string {
    return 'tokens' in token && token.tokens ? this.parser.parseInline(token.tokens) : unescapeHtml(token.text)
  }
}

/** markdown → ANSI 字符串（纯函数，供渲染层与单测复用）。 */
export function renderMarkdownToAnsi(content: string): string {
  return (marked.parse(content, { renderer: new AnsiRenderer(), gfm: true, breaks: true }) as string).trim()
}

/**
 * 顶层块切分（借 `dsh-TUI`「稳定前缀」）：用 `marked.lexer` 取**顶层 token**，末尾一个**内容块**视为「未稳定尾部」。
 * 切块基于 marked 的**真实块边界**（而非 `\n\n` 近似）；空行在 lexer 里是独立 `space` token，
 * 故按「内容 token 的起始偏移」切，块内含其尾随空行，保持 `blocks.join('') + tail === text`。
 * 流式时已闭合块内容固定 → 走 `renderMd` 缓存，仅尾部每帧重渲染。
 */
export function splitStableBlocks(text: string): { blocks: string[]; tail: string } {
  const contentStarts: number[] = []
  let offset = 0
  for (const t of marked.lexer(text)) {
    if (t.type !== 'space') contentStarts.push(offset)
    offset += t.raw.length
  }
  const first = contentStarts[0]
  const last = contentStarts[contentStarts.length - 1]
  if (first === undefined || last === undefined || contentStarts.length <= 1) {
    return { blocks: [], tail: text }
  }
  const blocks = contentStarts.slice(0, -1).map((s, i) => text.slice(s, contentStarts[i + 1] ?? last))
  return { blocks, tail: text.slice(last) }
}
