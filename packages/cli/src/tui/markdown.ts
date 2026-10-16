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
import { displayWidth } from './text-width.ts'
import { DARK, 染色, type Theme, type ThemeSlots } from './theme.ts'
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

/**
 * hljs 的类名 → 染色（**按主题现算**：类名到槽的对应关系是语义，与主题无关；
 * 槽到色值那一步在 `theme.ts`——所以这里不再出现任何字面色名）。
 */
function 高亮主题(主题: Theme): Record<string, (text: string) => string> {
  const 染 = (槽: keyof ThemeSlots): ((text: string) => string) => 染色(主题.色[槽])
  return {
    'hljs-keyword': 染('语法关键字'),
    'hljs-built_in': 染('语法类型'),
    'hljs-type': 染('语法类型'),
    'hljs-literal': 染('语法字面量'),
    'hljs-number': 染('语法字面量'),
    'hljs-operator': 染('语法标点'),
    'hljs-punctuation': 染('语法标点'),
    'hljs-property': 染('语法属性'),
    'hljs-attr': 染('语法属性'),
    'hljs-variable': 染('语法标点'),
    'hljs-template-variable': 染('语法标点'),
    'hljs-string': 染('语法字符串'),
    'hljs-char': 染('语法字符串'),
    'hljs-comment': 染('次要'),
    'hljs-doctag': 染('次要'),
    'hljs-function': 染('语法属性'),
    'hljs-title': 染('语法属性'),
    'hljs-params': 染('语法标点'),
    'hljs-tag': 染('语法关键字'),
    'hljs-name': 染('语法关键字'),
    'hljs-selector-tag': 染('语法关键字'),
    'hljs-section': (t: string): string => 染('语法关键字')(chalk.bold(t)),
    'hljs-bullet': 染('语法字面量'),
    'hljs-emphasis': chalk.italic,
    'hljs-strong': chalk.bold,
    'hljs-addition': 染('语法字符串'),
    'hljs-deletion': 染('工具失败'),
    'hljs-link': (t: string): string => 染('链接')(chalk.underline(t)),
  }
}

function nodeToAnsi(node: Node, 主题色: Record<string, (text: string) => string>): string {
  if (node instanceof TextNode) return node.text
  if (node instanceof HTMLElement) {
    const content = node.childNodes.map((c) => nodeToAnsi(c, 主题色)).join('')
    for (const className of node.getAttribute('class')?.split(/\s+/) ?? []) {
      const paint = 主题色[className]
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

/** 代码高亮：语言未注册则原样返回（避免 hljs 打日志）。`主题` 决定类名染成什么色（刀19）。 */
export function highlightToAnsi(code: string, language?: string, 主题: Theme = DARK): string {
  if (!code) return ''
  if (language && !hljs.getLanguage(language)) return code
  const 结果 = 高亮(code, language)
  const 色 = 高亮主题(主题)
  return 结果 ? parse(结果.value).childNodes.map((n) => nodeToAnsi(n, 色)).join('') : code
}

const unescapeHtml = (html: string): string =>
  html
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")

class AnsiRenderer extends Renderer<string> {
  /**
   * 主题（刀19）：**构造时注入**——渲染器是纯函数的一部分，主题变了就得换一个新的渲染器
   * （不给它一个可在渲染中途变的字段：那会让「同一段文本渲两次」不再逐字节可复现）。
   *
   * 显式写字段而不用「构造函数参数属性」：本仓开着 `erasableSyntaxOnly`
   * （Node 原生直跑的前提，见 `scripts/check-erasable.ts`），参数属性那种语法它不收。
   */
  readonly #主题: Theme

  constructor(主题: Theme) {
    super()
    this.#主题 = 主题
  }

  /** 槽 → 染色函数（本类里所有着色都经这里，故本文件不出现字面色名）。 */
  染(槽: keyof ThemeSlots): (text: string) => string {
    return 染色(this.#主题.色[槽])
  }

  /**
   * 代码块画成**框**（刀18）：`┌ ts` / `│ <高亮代码>` / `└─`。
   *
   * 改掉的是「把 ``` 记号原样印出来」那种做法——markdown 的围栏是**记号不是内容**，
   * 印出来等于让读者看源码的标点（`#` 标题同理，见 `heading`）。框只画左边（竖线 + 上下角），
   * **不画右边**：右边缘要在渲染时才知道内容宽，而本模块是纯函数 + 按文本 memo 的（宽度进不了缓存键）；
   * 硬画一条固定长度的右边缘反而会在窄终端里折行。左边框已经足够把「这段是代码」圈出来。
   */
  override code({ text, lang }: Tokens.Code): string {
    const 框 = this.染('次要')
    const 头 = 框(lang ? `┌ ${lang}` : '┌')
    const 体 = text.split('\n').map((l) => 框('│ ') + highlightToAnsi(l, lang, this.#主题))
    return `\n${[头, ...体, 框('└─')].join('\n')}\n`
  }

  override blockquote({ tokens }: Tokens.Blockquote): string {
    const body = this.parser.parse(tokens).trim()
    const 框 = this.染('次要')
    return `\n${body.split('\n').map((l) => 框('│ ') + l).join('\n')}\n`
  }

  /** 标题：**不印 `#` 记号**（它是标记不是内容），层级用「加粗 + 下划线 / 加粗」区分。 */
  override heading({ tokens, depth }: Tokens.Heading): string {
    const text = this.parser.parseInline(tokens)
    const 标题 = this.染('强调')
    return `\n${depth <= 2 ? 标题(chalk.bold.underline(text)) : 标题(chalk.bold(text))}\n`
  }

  override hr(): string {
    return `\n${this.染('次要')('─'.repeat(20))}\n`
  }

  override list(token: Tokens.List): string {
    const 记号 = this.染('次要')
    const body = token.items
      .map((item, i) => {
        const text = this.listitem(item)
        const prefix = token.ordered ? 记号(`${(token.start || 1) + i}. `) : 记号('• ')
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
    return checked ? this.染('工具成功')('[x] ') : this.染('次要')('[ ] ')
  }

  override paragraph({ tokens }: Tokens.Paragraph): string {
    return `\n${this.parser.parseInline(tokens)}\n`
  }

  /**
   * 表格：cell 间用 `│` 连接，**列宽按本表各列的最大显示宽补齐**（刀23）。
   *
   * 原先这里写着「不做列宽对齐（终端宽窄不一，先保可读）」——那个理由**不成立**：对齐是**块内**的
   * 事（只看这张表自己的各行），与终端多宽无关。实帧里不对齐的样子是竖线随内容长短左右跳，
   * 一张三列表读起来像三行散句。宽度记账走 `displayWidth`（CJK 两列、ANSI 不着色不算宽），
   * 所以带中文/行内代码的表格也齐。
   */
  override table(token: Tokens.Table): string {
    const 线 = this.染('次要')
    const 全部 = [token.header, ...token.rows].map((r) => r.map((c) => this.parser.parseInline(c.tokens)))
    const 列宽 = token.header.map((_, i) => Math.max(0, ...全部.map((r) => displayWidth(r[i] ?? ''))))
    // 末列不补（补出来的只有行尾空格，看不见却要多字节）；其余列补到本列最大宽
    const 排 = (cells: string[]): string =>
      cells.map((c, i) => (i === cells.length - 1 ? c : c + ' '.repeat(Math.max(0, (列宽[i] ?? 0) - displayWidth(c)))))
        .join(线(' │ '))
    const header = chalk.bold(排(全部[0] ?? []))
    const rows = 全部.slice(1).map(排)
    return `\n${header}\n${rows.join('\n')}\n`
  }

  override strong({ tokens }: Tokens.Strong): string {
    return chalk.bold(this.parser.parseInline(tokens))
  }

  override em({ tokens }: Tokens.Em): string {
    return chalk.italic(this.parser.parseInline(tokens))
  }

  override codespan({ text }: Tokens.Codespan): string {
    return this.染('行内代码')(text)
  }

  override br(): string {
    return '\n'
  }

  override del({ tokens }: Tokens.Del): string {
    return chalk.strikethrough(this.parser.parseInline(tokens))
  }

  override link({ href, tokens }: Tokens.Link): string {
    return `${this.染('链接')(chalk.underline(this.parser.parseInline(tokens)))} ${this.染('次要')(`(${href})`)}`
  }

  override image({ href, tokens, text }: Tokens.Image): string {
    const alt = this.parser.parseInline(tokens) || text
    return this.染('次要')(`![${alt}](${href})`)
  }

  override text(token: Tokens.Text | Tokens.Escape): string {
    return 'tokens' in token && token.tokens ? this.parser.parseInline(token.tokens) : unescapeHtml(token.text)
  }
}

/** markdown → ANSI 字符串（纯函数，供渲染层与单测复用）。`主题` 缺省 = 深色（= 刀19 之前的外观）。 */
export function renderMarkdownToAnsi(content: string, 主题: Theme = DARK): string {
  return (marked.parse(content, { renderer: new AnsiRenderer(主题), gfm: true, breaks: true }) as string).trim()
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
