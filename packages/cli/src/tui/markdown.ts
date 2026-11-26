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
import { Parser, Renderer, marked, type Token, type Tokens } from 'marked'
import chalk from 'chalk'
import { wrapAnsiToWidth } from './ansi-wrap.ts'

/**
 * **续行哨兵**（`U-02` 阶段 2，spec/tui-render-layer.md）：折出来的续行带这个不可见字符。
 *
 * 为什么需要它：`折` 之后会把整段 `join('\n')` 成一个大 ANSI 串，「这一行是折出来的」这个事实
 * 就没了 —— 复制时的软换行合并只能拿「满宽」当近似（`spec/tui.md` 记的四条代价）。
 *
 * 位置**不保证在行首**：下游会给续行再拼前缀（代码框 `│ `、引用 `│ `、`#窄渲` 的嵌套），
 * 哨兵会被挤到行中间 ⇒ 判定规则是「这一行里**出现**哨兵即续行」，剥除用删除字符而不是去掉首字符。
 */
export const 续行哨兵 = '\u0000'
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

/** 缩过的列每列至少留这么宽（再窄整列都是省略号，等于没这列）。 */
const 最窄列宽 = 3

/**
 * 把「理想列宽」（每列最长单元格的显示宽）压进 `可用` 列；压不下就返回 `undefined`（调用方退回首版整行折）。
 *
 * 用**水填法**（从最窄的列开始：装得下就按需给，装不下就按「剩余宽 ÷ 剩余列数」均分），
 * 而不是等比缩放或一刀切的平均水位：等比缩放会把本来就装得下的窄列也一起削掉；平均水位
 * （`可用 ÷ 列数`）则会把窄列省下的空间白白扔掉——实测 100 列 3 列表只用到 59/94 列
 * （`名称 24 │ 说明 31 │ 状态 4`），水填法给到 `24 │ 66 │ 4`，把空间都用在了最需要的那列上。
 *
 * 「装不下」的判据是**每列连 `最窄列宽` 都给不出**（列数多到没有可读性）——那种表缩出来也只
 * 是一列列省略号，不如保留原样的整行折。
 */
function 分列宽(理想: number[], 可用: number): number[] | undefined {
  if (理想.reduce((a, b) => a + b, 0) <= 可用) return 理想
  if (可用 < 理想.length * 最窄列宽) return undefined
  const 分 = 理想.map(() => 0)
  let 剩 = 可用
  let 待 = 理想.length
  // 升序：窄列先拿（它装得下就不该被削），省下的空间留给后面更宽的列
  for (const [w, i] of 理想.map((w, i) => [w, i] as const).sort((a, b) => a[0] - b[0])) {
    const 给 = Math.min(w, Math.floor(剩 / 待))
    分[i] = 给
    剩 -= 给
    待--
  }
  return 分
}

class AnsiRenderer extends Renderer<string> {
  /**
   * 主题（刀19）：**构造时注入**——渲染器是纯函数的一部分，主题变了就得换一个新的渲染器
   * （不给它一个可在渲染中途变的字段：那会让「同一段文本渲两次」不再逐字节可复现）。
   *
   * 显式写字段而不用「构造函数参数属性」：本仓开着 `erasableSyntaxOnly`
   * （Node 原生直跑的前提，见 `scripts/check-erasable.ts`），参数属性那种语法它不收。
   */
  readonly #主题: Theme

  /**
   * 正文可用宽（列，刀31）。**不给 = 不折**（= 刀31 之前的行为，逐字不变）。
   * 构造时定死（与 `#主题` 一样是「渲染这段文本的一份配置」）。
   */
  readonly #宽?: number

  constructor(主题: Theme, 宽?: number) {
    super()
    this.#主题 = 主题
    this.#宽 = 宽 !== undefined && 宽 > 0 ? 宽 : undefined
  }

  /** 槽 → 染色函数（本类里所有着色都经这里，故本文件不出现字面色名）。 */
  染(槽: keyof ThemeSlots): (text: string) => string {
    return 染色(this.#主题.色[槽])
  }

  /**
   * 折一行（`悬挂` 是行首那个前缀——代码框/引用的 `│ `——它**计入**可用宽）；不给宽 ⇒ 原样一行。
   *
   * **块级前缀是在折行之后拼的**，所以带前缀的块（`code` / `blockquote` / `list`）里，前缀是
   * 折行输入的**一部分**：`wrapAnsiToWidth` 会把首行开头那几列当成「调用方拼的前缀」而不在那里断
   * （见那条注释），这样「`• ` 后面一长串没空格的正文」不会把首行断成孤零零一个 `•`。
   *
   * 这里**不**给叶子层（`paragraph` 等）扣块级前缀的宽：前缀由外层拼，扣宽由外层自己做。
   *
   * **刀36 更正过一条旧结论**：这里原本写着「先折后折结果一样（幂等）」，并据此删掉过一层「临时
   * 收窄再渲染」的机制。**只有宽度不变时才幂等**——引用块是「内层按全宽折 → 外层加 `│ ` 再折」，
   * 中间插进 2 列前缀，第二遍必然把第一遍的行再断一次，折出一串残行。所以前缀那几列现在在
   * **内层渲染时**就扣掉（`#窄渲`）；这条 `折` 只剩一道兜底（内层没折动的超长 token 仍留在这里断）。
   */
  折(行: string, 悬挂 = '', 标续 = true): string[] {
    if (this.#宽 === undefined) return [行]
    const 行s = wrapAnsiToWidth(行, this.#宽, 悬挂)
    // **续行哨兵**（`U-02` 阶段 2）：折出来的续行带一个不可见标记，供复制路径做精确的软换行合并。
    // 标记会随下游的前缀（`│ ` / `  ` / 嵌套引用）被挤到**行中间**，所以下游判定是「行内出现即续行」。
    return 标续 ? 行s.map((l, i) => (i === 0 ? l : 续行哨兵 + l)) : 行s
  }

  /**
   * 代码块画成**框**：`┌ ts ──┐` / `│ <高亮代码> │` / `└──────┘`。
   *
   * 改掉的是「把 ``` 记号原样印出来」那种做法——markdown 的围栏是**记号不是内容**，
   * 印出来等于让读者看源码的标点（`#` 标题同理，见 `heading`）。
   *
   * **右边框（刀32）**：刀18 起这个框只有**左边**，注释写着「右边缘要在渲染时才知道内容宽，
   * 而本模块是纯函数 + 按文本 memo 的（宽度进不了缓存键）」——刀31 把宽度变成渲染器的已知入参、
   * 也进了 memo 键，**那个理由不再成立**（实帧里半个框读起来像引文，不像一整块代码）。
   * 现在：框宽按**本块自己最长的折后行**算（不拉满终端——那样短代码块会拖一条长尾巴），
   * 上下边补 `─` 到同一个宽度、每行右侧补空格，右边缘落在同一列。
   *
   * **不给宽 ⇒ 老外观**（只有左边框、不折）：右边缘的宽度要按「可用宽」裁，而可用宽只有终端那一侧
   * 知道；纯函数调用方（单测、无终端上下文的渲染）保持刀31 之前的输出逐字不变。
   *
   * **长代码行按宽折、续行补 `│ `**（刀31）：之前交给 ink 折，实帧里续行掉到版心左沿、
   * 框破了个口；现在折在渲染器里，每行都自带边框（`悬挂` 就是那一列）。
   */
  override code({ text, lang }: Tokens.Code): string {
    const 框 = this.染('次要')
    const 左 = 框('│ ')
    const 源码 = text.split('\n').map((l) => 左 + highlightToAnsi(l, lang, this.#主题))
    // 不给宽（单测 / 无终端上下文的渲染）：刀31 之前的外观——只有左边框、不折
    if (this.#宽 === undefined) return `\n${[框(lang ? `┌ ${lang}` : '┌'), ...源码, 框('└─')].join('\n')}\n`
    // 折行得给右边框留 2 列：`│ ` 与 ` │` 各 2 列 ⇒ 正文的可用宽是 `宽 - 4`
    const 折过 = 源码.flatMap((l) => (this.#宽! - 2 <= 0 ? [l] : wrapAnsiToWidth(l, this.#宽! - 2, 左)))
    /** 内容带宽度（从 `│ ` 起、到右框前）：按本块**最长的**折后行算，且不超过 `宽 - 2`。 */
    const 最长 = Math.max(0, ...折过.map((l) => displayWidth(l)))
    const 内宽 = Math.max(2, Math.min(this.#宽 - 2, 最长))
    const 头前 = lang ? `┌ ${lang} ` : '┌'
    const 头 = 框(头前) + 框('─'.repeat(Math.max(0, 内宽 + 1 - displayWidth(头前)))) + 框('┐')
    const 行们 = 折过.map((l) => l + ' '.repeat(Math.max(0, 内宽 - displayWidth(l))) + 框(' │'))
    return `\n${[头, ...行们, 框(`└${'─'.repeat(内宽)}┘`)].join('\n')}\n`
  }

  /**
   * 按**扣掉块级前缀之后的宽**渲一段块级 token（刀36）——`│ ` 给引用、`• ` / `10. ` 给列表。
   *
   * 为什么要另起一个渲染器：`#宽` 是构造时定死的（一份渲染配置）。原来引用块是「内层按**全宽**
   * 折一遍 → 外层加 `│ ` 再折一遍」，内层折出来的行已经吃满全宽，加上 2 列前缀就超了 ⇒ 外层只能
   * 把每行**再断一次**，于是引文折成一串残行（12 列下实测 `│ 话，` / `│ 不` / `│ 会撞脸吧。`）。
   * 条目的原注释写着「折行是按 X 列切，先折后折结果一样（幂等）」——**只有宽度不变时才幂等**，
   * 中间插进 2 列前缀就不成立了。
   *
   * 不给宽 ⇒ 子渲染器也是不折（逐字照旧，纯函数调用方不受影响）。
   */
  #窄渲(tokens: Token[], 前缀: string): string {
    const 内宽 = this.#宽 === undefined ? undefined : this.#宽 - displayWidth(前缀)
    return new Parser({ renderer: new AnsiRenderer(this.#主题, 内宽) }).parse(tokens)
  }

  override blockquote({ tokens }: Tokens.Blockquote): string {
    const 框 = this.染('次要')
    const 边框 = 框('│ ')
    // 引文**先按扣掉边框的宽**渲出来，再逐行补边框（刀36，见 `#窄渲`）
    const body = this.#窄渲(tokens, '│ ').trim()
    // 空行只留 `│`（块与块之间的空行，别在行尾多一个看不见的空格）
    return `\n${body.split('\n').flatMap((l) => this.折(l === '' ? 框('│') : 边框 + l, 边框)).join('\n')}\n`
  }

  /**
   * 标题：**不印 `#` 记号**（它是标记不是内容），层级用**三种外观**区分（刀37）：
   * `#` = 强调色 + 粗体 + 下划线（最重）、`##` = 强调色 + 粗体、`###` 及更深 = 次要色 + 粗体。
   *
   * 原来 `#` 与 `##` 都是「粗体 + 下划线」——实帧里两级标题长得一模一样，扫读时看不出层级
   * （一份两级的回答，两级标题视觉同权，等于没有层级）。
   */
  override heading({ tokens, depth }: Tokens.Heading): string {
    const text = this.parser.parseInline(tokens)
    const 行 = depth === 1
      ? this.染('强调')(chalk.bold.underline(text))
      : depth === 2
        ? this.染('强调')(chalk.bold(text))
        : this.染('次要')(chalk.bold(text))
    return `\n${this.折(行).join('\n')}\n`
  }

  /**
   * 分隔线：**按可用宽画满**（刀37）。原来固定 20 个 `─`——76 列的版心里短得像打错了一个字，
   * 而且与「按内容宽算」的表格分隔线、代码框成了三种口径。不知道宽（纯函数调用方）⇒ 维持 20。
   */
  override hr(): string {
    const 长 = this.#宽 === undefined ? 20 : Math.max(3, this.#宽)
    return `\n${this.折(this.染('次要')('─'.repeat(长))).join('\n')}\n`
  }

  /**
   * 列表：`• ` / `1. ` 起头，item 内部的多行（嵌套列表、多段）缩进到正文列——**用前缀的显示宽**
   * （`10. ` 是 4 列不是 2 列）而不是写死的两个空格（刀31）。
   *
   * 折行落在这里（**拼上前缀之后**）：可用宽由这次折行自己扣掉前缀那几列（`悬挂` = 同宽的空格缩进），
   * 而前缀里的那个空格不算断点（`wrapAnsiToWidth` 里专门跳过了首行前缀那几列）。
   * 为什么非折不可：**tight list 的 item 走的是 `text` token 而不是 `paragraph`**（`text` 是行内上下文，
   * 到不了 `paragraph` 那道折行）——80 列实帧里一个 120 列的长列表项就是从这儿漏出去的。
   */
  override list(token: Tokens.List): string {
    const 记号 = this.染('次要')
    const body = token.items
      .map((item, i) => {
        // 任务项自己的记号由 `checkbox` 画（`[x] ` 占 4 列），列表不再加 `• `——实帧里
        // `• [x] 已完成` 是两个记号叠在一起，像笔误（刀37）
        const 是任务 = item.task === true
        const 前缀文 = 是任务 ? '' : token.ordered ? `${(token.start || 1) + i}. ` : '• '
        const 前缀宽 = 是任务 ? 4 : displayWidth(前缀文)
        const prefix = 记号(前缀文)
        const 缩 = ' '.repeat(前缀宽)
        // item 正文按**扣掉前缀**的宽渲（刀36）：loose list 的 item 是 `paragraph`，先按全宽折一遍
        // 再加前缀折第二遍，同样会折出残行。tight list 的 item 是 `text`（不折），这条对它无影响。
        const lines = `${this.#窄渲(item.tokens, ' '.repeat(前缀宽)).trim()}\n`.split('\n')
        const 成行 = lines.flatMap((l, k) => {
          if (l === '') return k === 0 ? [''] : []
          return this.折((k === 0 ? prefix : 缩) + l, 缩)
        })
        return 成行.join('\n') + '\n'
      })
      .join('')
    return `\n${body}`
  }

  override checkbox({ checked }: Tokens.Checkbox): string {
    return checked ? this.染('工具成功')('[x] ') : this.染('次要')('[ ] ')
  }

  override paragraph({ tokens }: Tokens.Paragraph): string {
    // 折行就落在这里（段落是版式的最内层）：`breaks: true` 会让单换行变成 `<br>` ⇒ **按行折**。
    // 刀88：上一版只写了注释没写这一句——`br()` 返回 `\n`，而 `折` 只折**一行**；把含 `\n` 的整段
    // 交给它，换行既不被认成行界、又原样留在参与宽度计算的那串字符里 ⇒ 折点错位。
    // 实帧（100 列，模型输出几乎每段都带软换行）：二行只有 30 列就断了，白扔六十多列；
    // 窄一点还会多折出一个只有 `\n` 的空行。所以先按 `\n` 拆开、各折各的。
    return `\n${this.parser.parseInline(tokens).split('\n').flatMap((l) => this.折(l)).join('\n')}\n`
  }

  /**
   * 表格：列宽装得下就按**理想宽**排（每列最长单元格的显示宽），装不下则**按列折行**（刀33）。
   *
   * 对齐是**块内**的事（只看这张表自己的各行，与终端多宽无关），宽度记账走 `displayWidth`
   * （CJK 两列、ANSI 不着色不算宽）⇒ 带中文/行内代码的表格也齐（刀23）。
   *
   * 首版在超宽时把整行交给 `折`——真帧里列对齐**全散**：`│ 状态` 被单独折到下一行，
   * 行与行之间错位（80 列 3 列表格实测）。表格是「一行一条、靠列对齐扫读」的东西，
   * 列一散就不成表了。所以：**先按可用宽给每列分宽，再在单元格内折**——行的结构（每行都是
   * 完整的 `a │ b │ c`）永远保住。这与刀29 的「列表裁」同族（都对一行一行的东西），
   * 但**不裁**：单元格里的路径/说明裁掉就没了，折行只是把这一行变高。
   */
  override table(token: Tokens.Table): string {
    const 线 = this.染('次要')
    const 全部 = [token.header, ...token.rows].map((r) => r.map((c) => this.parser.parseInline(c.tokens)))
    const 理想 = token.header.map((_, i) => Math.max(0, ...全部.map((r) => displayWidth(r[i] ?? ''))))
    /** 无宽可依（单测 / 无终端上下文的渲染）⇒ 理想宽（逐字照旧）；有宽但缩不动 ⇒ `undefined`（退回首版整行折）。 */
    const 分 = this.#宽 === undefined ? 理想 : 分列宽(理想, this.#宽 - 3 * (理想.length - 1))
    /**
     * 按列补齐（刀34）：`null`/`left` 补右、`right` 补左、`center` 两边分（左少右多，多出来的那格留给右边）。
     *
     * **末列不补**（行尾空格看不见却要多字节），除非它声明了 `right`/`center`——不补的话「靠右」
     * 就永远看不出来（表格没有右边框，右边界跟着最长的那行跑）。
     */
    const 补 = (文: string, i: number, 宽: number[], 末: boolean): string => {
      const 对 = token.align[i]
      if (末 && 对 !== 'right' && 对 !== 'center') return 文
      const 空 = Math.max(0, (宽[i] ?? 0) - displayWidth(文))
      if (对 === 'right') return ' '.repeat(空) + 文
      if (对 === 'center') return ' '.repeat(Math.floor(空 / 2)) + 文 + ' '.repeat(空 - Math.floor(空 / 2))
      return 文 + ' '.repeat(空)
    }
    /** 表头下的分隔线（刀34）：`┼` 正对每根 `│` 所在的列 ⇒ 多行表格一眼能看出表头到哪儿结束。 */
    const 分隔 = (宽: number[]): string => 宽.map((w) => '─'.repeat(Math.max(1, w))).join(线('─┼─'))
    const 排 = (cells: string[], 宽: number[]): string =>
      cells.map((c, i) => 补(c, i, 宽, i === cells.length - 1)).join(线(' │ '))
    if (分 === undefined) {
      const 行 = [chalk.bold(排(全部[0] ?? [], 理想)), 分隔(理想), ...全部.slice(1).map((r) => 排(r, 理想))]
      // **表格兜底折行也不标续**（第一轮审查 P1-2）：这条分支只在不给宽/列宽算不出时走到，
      // 但一旦标了续，复制时会把 `│` 与 `|` 拼进句子（AC-8）
      return `\n${行.flatMap((l) => this.折(l, '', false)).join('\n')}\n`
    }
    // 单元格超过自己那列宽 ⇒ 按列宽折（复用刀31 的 ANSI-aware 折行：单元格里带高亮/粗体也不劈开）
    const 画 = (cells: string[], 粗: boolean): string[] => {
      const 折过 = cells.map((c, i) => (displayWidth(c) <= (分[i] ?? 0) ? [c] : wrapAnsiToWidth(c, 分[i] ?? 0)))
      const 高 = Math.max(1, ...折过.map((l) => l.length))
      const 出: string[] = []
      for (let k = 0; k < 高; k++) {
        const 段们 = 折过.map((l, i) => 补(l[k] ?? '', i, 分, i === 折过.length - 1))
        // 末列这行没有内容 ⇒ 连它前面那条分隔符一起省掉（否则行尾悬空一根 `│`，像被截断的表格）
        const 有效 = (折过[折过.length - 1] ?? [])[k] === undefined || (折过[折过.length - 1] ?? [])[k] === ''
          ? 段们.slice(0, -1)
          : 段们
        const 段 = 有效.join(线(' │ '))
        出.push(粗 ? chalk.bold(段) : 段)
      }
      return 出
    }
    const 行 = [画(全部[0] ?? [], true), [分隔(分)], ...全部.slice(1).map((r) => 画(r, false))]
    return `\n${行.flat().flatMap((l) => this.折(l, '', false)).join('\n')}\n`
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

  /**
   * 链接：`文本 (地址)`。**文本本身就是这个地址时只印一次**（刀38）——autolink（`<https://…>`）
   * 与「`[url](url)`」「`[src/x.ts](src/x.ts)`」这两种写法在模型输出里都很常见，实帧里同一串
   * URL 印两遍，第二遍还常把段落挤出一行孤零零的 `(https://…)`。
   *
   * 地址**不裁不省**：终端里链接不可点，唯一的用处是复制，掐掉尾巴等于把可复制的东西弄坏
   * （超长地址靠折行硬断，断点无损）。
   */
  override link({ href, tokens }: Tokens.Link): string {
    const 文本 = this.parser.parseInline(tokens)
    const 画 = this.染('链接')(chalk.underline(文本))
    if (文本 === href || 文本 === unescapeHtml(href)) return 画
    return `${画} ${this.染('次要')(`(${href})`)}`
  }

  /**
   * 图片：终端里显示不了图，但**也不该把 `![alt](url)` 这串记号原样印出来**（刀38）——
   * `#`、``` ``` ``、`|` 的记号都不印，图片不该例外。画成 `[图] alt (地址)`：说清「这里是一张图」
   * 和它的地址，比一串没人读的方括号诚实。
   */
  override image({ href, tokens, text }: Tokens.Image): string {
    const alt = this.parser.parseInline(tokens) || text
    const 次要 = this.染('次要')
    return `${次要('[图]')}${alt ? ` ${alt}` : ''} ${次要(`(${href})`)}`
  }

  override text(token: Tokens.Text | Tokens.Escape): string {
    return 'tokens' in token && token.tokens ? this.parser.parseInline(token.tokens) : unescapeHtml(token.text)
  }
}

/**
 * markdown → ANSI 字符串（纯函数，供渲染层与单测复用）。
 * `主题` 缺省 = 深色（= 刀19 之前的外观）；`宽` 缺省 = **不折**（= 刀31 之前的行为，逐字不变）。
 */
export function renderMarkdownToAnsi(content: string, 主题: Theme = DARK, 宽?: number): string {
  return renderMarkdownToAnsiWithWrap(content, 主题, 宽).ansi
}

/**
 * markdown → ANSI **并给折行位图**（`U-02` 阶段 2）。
 *
 * 哨兵只活在这个函数的内部：进去前由 `折` 打上，出来前**剥掉**——所以
 * `renderMarkdownToAnsi` 的产物（以及屏上的每一个字）里**不含哨兵**（AC-7）。
 * `折了[i] === true` ⇒ 第 i+1 行是第 i 行折出来的（空行/末尾恒 false）。
 */
export function renderMarkdownToAnsiWithWrap(
  content: string,
  主题: Theme = DARK,
  宽?: number,
): { ansi: string; 折了: boolean[] } {
  const 原 = (marked.parse(content, { renderer: new AnsiRenderer(主题, 宽), gfm: true, breaks: true }) as string).trim()
  const 行s = 原.split('\n')
  const 是续 = 行s.map((l) => l.includes(续行哨兵))
  const ansi = 行s.map((l) => (l.split(续行哨兵).join(''))).join('\n')
  const 折了 = ansi.split('\n').map((l, i) => l !== '' && 是续[i + 1] === true)
  return { ansi, 折了 }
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
