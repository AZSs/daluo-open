/**
 * **CC 形状的命令 markdown**（`spec/mods.md` AC-35）：`commands/<name>.md`。
 *
 * 格式（只认最小子集，不做完整 YAML）：
 * ```
 * ---
 * description: 一句话说明
 * argument-hint: <路径> [--flag]
 * ---
 * 正文就是提示词模板；`$ARGUMENTS` 展开成整段参数，`$1..$9` 展开成第 n 个词。
 * ```
 *
 * 为什么正文是**模板**而不是源码：CC 的插件命令本来就只是「把一段提示词塞给模型」；
 * 因此加载后不需要 `run` handler，执行面直接走 `$.prompt.fill+submit`（AC-33）——
 * 与 CC 一致：命令就是「展开后直接提交的一段提示词」，不是让用户先审阅的草稿。
 */
import { basename } from 'node:path'

export interface 命令md {
  /** 命令名（文件名去掉 `.md`；1..64、不能含空白）。 */
  readonly name: string
  readonly description: string
  /** 用法占位（`argument-hint`）；只用于命令面展示。 */
  readonly argumentHint?: string
  /** 命名参数（frontmatter `arguments: system size`）；正文用 `$system` 引用。 */
  readonly arguments?: readonly string[]
  /** 正文模板（未展开）。 */
  readonly prompt: string
}

/** 命令名与 mod 命令同一套边界：1..64、不能含空白（命令面按空白切 token）。 */
export function 合法命令名(name: string): boolean {
  return name !== '' && name.length <= 64 && !/\s/.test(name)
}

/** 去 BOM；只处理 `description` / `argument-hint` 两个键（其余键忽略但保留正文）。 */
export function 解析命令md(源码: string, name: string): 命令md | undefined {
  if (!合法命令名(name)) return undefined
  // CRLF 归一化：正文内部的 `\r` 也必须去掉，否则会原样送进模型
  const 文本 = 源码.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const 行s = 文本.split('\n')
  let 正文起 = 0
  let description = ''
  let argumentHint: string | undefined
  let 参数名s: string[] = []
  if (行s[0]?.trim() === '---') {
    const 结束 = 行s.findIndex((行, i) => i > 0 && 行.trim() === '---')
    if (结束 < 0) return undefined // 未闭合的 frontmatter：当作坏命令，不猜
    for (const 行 of 行s.slice(1, 结束)) {
      const m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(行.trim())
      if (m === null) continue
      const 键 = m[1]!.toLowerCase()
      const 值 = m[2]!.trim().replace(/^["']|["']$/g, '')
      if (键 === 'description') description = 值.slice(0, 200)
      else if (键 === 'argument-hint') argumentHint = 值.slice(0, 200)
      else if (键 === 'arguments') 参数名s = 值.split(/[,\s]+/u).filter((x) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x)).slice(0, 9)
    }
    正文起 = 结束 + 1
  }
  const 正文 = 行s.slice(正文起).join('\n').trim()
  if (正文 === '') return undefined
  return { name, description, ...(argumentHint === undefined || argumentHint === '' ? {} : { argumentHint }), ...(参数名s.length === 0 ? {} : { arguments: 参数名s }), prompt: 正文 }
}

/** 从路径读一个命令（文件名即命令名）。 */
export function 读命令md(文件: string, 源码: string): 命令md | undefined {
  return 解析命令md(源码, basename(文件).replace(/\.md$/i, ''))
}

/**
 * 展开模板：`$ARGUMENTS` = 整段参数，`$1..$9` = 按空白切开的第 n 个词。
 * 模板里没有任何占位符而用户给了参数时**追加**在末尾（CC 的行为：参数总是送达）。
 * 替换用函数形式，避免参数里的 `$&` / `$'` 被当成替换语法。
 */
export function 展开命令模板(模板: string, args: string, 参数名s: readonly string[] = []): string {
  const 词s = args.trim() === '' ? [] : args.trim().split(/\s+/)
  let 用了占位 = false
  /**
   * **单趟替换**：绝不能先插 `$ARGUMENTS` 再对结果扫 `$1..$9`——那样参数原文里的
   * `$1`/`$2` 会被二次替换（静默改写用户输入），甚至被吞成空串（对抗验收 P1-1）。
   */
  const 出 = 模板.replace(/\$ARGUMENTS|\$([1-9])(?!\d)|\$([A-Za-z_][A-Za-z0-9_]*)/g, (整段: string, 序号?: string, 名?: string) => {
    用了占位 = true
    if (整段 === '$ARGUMENTS') return args
    if (序号 !== undefined) return 词s[Number(序号) - 1] ?? ''
    const i = 参数名s.indexOf(名 ?? '')
    return i === -1 ? 整段 : (词s[i] ?? '')
  })
  if (!用了占位 && args.trim() !== '') return `${出.trimEnd()}\n\n${args.trim()}`
  return 出
}
