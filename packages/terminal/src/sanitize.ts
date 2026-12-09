/**
 * 终端输出净化器（spec/web-terminal.md）：移植 dsh `packages/terminal/terminal-bash/src/sanitize.ts`
 * 的**跨块承接**骨架，但**只摘掉渲染层不认识的**控制序列。
 *
 * **2026-09-18 起的口径（用户：「终端要这种真实的哦」）**：颜色（SGR，`ESC[…m`）与行内光标语义
 * （`\r` 回行首、`ESC[…K` 擦行）**原样留下**，交给 `terminal/ansi.ts` 逐行重放；
 * 只摘 OSC（窗口标题/超链接）、其它 CSI（光标寻址/清屏）、双字节转义族——那些在没有屏幕模型的
 * 行式渲染里没有意义。**跨块承接照旧**（半截序列横跨两个数据块，扔了半截会污染下一次输出）。
 *
 * **为什么要有这一层**（上游原话照搬）：*Full terminal emulation is deliberately deferred; ordinary
 * line output and the private prompt marker are the supported contract* —— 我们不做终端仿真
 * （没有 xterm 屏、没有光标寻址），一行一行地看输出就够；于是**进入渲染前必须先把控制序列摘掉**，
 * 否则页面里会冒出 `\x1b[38;5;42m` 这种东西。
 *
 * 另一件职责是**认自己那枚提示符标记**：受控 bash 每次打印提示符前先吐一个
 * `ESC ] 133;D; BEL`（iTerm2 的 prompt-end 标记，dsh 借它当「shell 正在等输入」的信号），
 * 净化器顺手把这个标记吃掉并报 `prompt: true`——**就绪判定靠它，不靠猜输出停没停**。
 */

/** 受控 bash 在每次提示符前吐的 OSC 标记前缀（上游同名常量）。 */
export const PROMPT_MARKER_PREFIX = '133;D;'

/**
 * **哨兵**标记前缀（上游没有这一枚，是本仓加的，理由见 session 的 send）：
 * 交互式 bash 的提示符文本和命令输出**在同一行里**（它会回显我们写进去的那一行），
 * 所以「看见提示符了」这件事没法从文本上判——上一条命令的提示符会把下一条命令提前判成就绪。
 * 于是 send 自己送一条只打印这枚标记的命令：**它跑完 = 我们的命令跑完**，不靠猜。
 * 与上游的 `133;D;` 同一个 OSC 命名空间，取同族的后继字母。
 */
export const SENTINEL_MARKER_PREFIX = '133;S;'

/** 标记之后那行**可打印**提示符（上游是 'dsh> '；我们的同理，只在它后面出现的内容算输出）。 */
export const CONTROLLED_PROMPT = 'daluo> '

/** 一块净化后的结果：可打印文本 + 里面有没有出现我们自己的提示符标记。 */
export interface SanitizedChunk {
  /** 可打印文本（转义已摘、CR 已归一）。 */
  text: string
  /** 这一块里出现了提示符标记 ⇒ shell 已回到等输入的状态。 */
  prompt: boolean
  /** 这一块里出现了**哨兵**标记（我们自己送下去那条命令吐的）⇒ 我们那条命令跑完了。 */
  sentinel?: boolean
  /** 本块出现的所有哨兵 token（同块多枚都要保留，不能只留最后一枚）。 */
  sentinelTokens?: string[]
  /** 与 `sentinelTokens` 对齐：每枚哨兵出现时，本块净化文本的长度（用于切“哨兵之后”的正文）。 */
  sentinelOffsets?: number[]
  /** 本块里**最后一个**标记之后的可打印文本（判「提示符行是空的」用）。 */
  promptTail?: string
}

/**
 * 终端文本归一：**CRLF 算换行，单独的 CR 不算**（它是行内回行首重画——进度条的命根子），去掉 BEL。
 * 上游把裸 CR 也归一成换行（它那条路是给模型读的行式契约）；我们这一层要喂给逐行重放的渲染器，
 * 所以只吃掉真换行。**两处的差别是有意的**：模型读的是「一行一行」，页面看的是「一屏」。
 */
export function normalizeTerminalText(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll('\x07', '')
}

/**
 * 流式净化器：一块一块喂（PTY 的数据块边界与转义序列边界无关），**跨块状态**都留在这里：
 * 半个转义序列、被丢弃的超长序列、尾巴上那个单独的 CR。
 *
 * 三个跨块状态（都是上游踩出来的）：
 * ① `pending` —— 本块以 `ESC` 结尾时先留着，等下一块来了再判它是 CSI 还是 OSC；
 * ② `discardMode` —— 序列超过 `maxPendingBytes` 就**丢掉整段**（不无限攒），直到看见终止字节；
 * ③ `trailingCarriageReturn` —— 块尾是裸 CR 时不立刻当换行，等下一块确认它不是 CRLF 的一半。
 */
export class TerminalSanitizer {
  private pending = ''
  private discardMode: 'osc' | 'csi' | undefined
  private discardOscEscape = false
  private trailingCarriageReturn = false
  private trackingPromptTail = false
  private readonly maxPendingBytes: number

  constructor(maxPendingBytes: number) {
    this.maxPendingBytes = maxPendingBytes
  }

  /** 吃一块 PTY 数据（已解码的字符串）。 */
  push(chunk: string): SanitizedChunk {
    this.pending += this.discardPrefix(chunk)
    let text = ''
    let prompt = false
    let sentinel = false
    const sentinelTokens: string[] = []
    const rawSentinelOffsets: number[] = []
    let includePromptTail = this.trackingPromptTail
    let promptTail = ''
    let index = 0
    const appendText = (value: string): void => {
      text += value
      if (this.trackingPromptTail) promptTail += value
    }
    while (index < this.pending.length) {
      const escape = this.pending.indexOf('\x1b', index)
      if (escape < 0) {
        appendText(this.pending.slice(index))
        index = this.pending.length
        break
      }
      appendText(this.pending.slice(index, escape))
      if (escape + 1 >= this.pending.length) {
        // 块尾一个孤零零的 ESC：留到下一块再判
        index = escape
        break
      }
      const kind = this.pending[escape + 1]
      if (kind === ']') {
        const bel = this.pending.indexOf('\x07', escape + 2)
        const stringTerminator = this.pending.indexOf('\x1b\\', escape + 2)
        let end = -1
        if (bel >= 0 && stringTerminator >= 0) end = Math.min(bel + 1, stringTerminator + 2)
        else if (bel >= 0) end = bel + 1
        else if (stringTerminator >= 0) end = stringTerminator + 2
        if (end < 0) {
          // OSC 还没结束：整段留着，等下一块
          index = escape
          break
        }
        const terminatorBytes = this.pending[end - 1] === '\x07' ? 1 : 2
        const content = this.pending.slice(escape + 2, end - terminatorBytes)
        if (content.startsWith(PROMPT_MARKER_PREFIX)) {
          prompt = true
          this.trackingPromptTail = true
          includePromptTail = true
          promptTail = ''
        } else if (content.startsWith(SENTINEL_MARKER_PREFIX)) {
          sentinel = true
          sentinelTokens.push(content.slice(SENTINEL_MARKER_PREFIX.length))
          rawSentinelOffsets.push(text.length)
        }
        index = end
        continue
      }
      if (kind === '[') {
        // CSI：参数/中间字节 0x20-0x3f，终止字节 0x40-0x7e
        let end = escape + 2
        while (end < this.pending.length) {
          const code = this.pending.charCodeAt(end)
          if (code >= 0x40 && code <= 0x7e) break
          end += 1
        }
        if (end >= this.pending.length) {
          index = escape
          break
        }
        const final = this.pending[end]!
        // **上色与擦行留下**（`m` = SGR 颜色/属性、`K` = 擦到行尾）：逐行重放要用它们
        if (final === 'm' || final === 'K') appendText(this.pending.slice(escape, end + 1))
        index = end + 1
        continue
      }
      // 双字节转义族（保存/恢复光标之类）：连 ESC 一起吃掉
      index = escape + 2
    }
    this.pending = this.pending.slice(index)
    this.enforcePendingBound()
    // **偏移必须在归一化后的坐标系里**：CRLF → LF 会让文本变短，用归一化前的长度切会丢首字符。
    const carry = this.trailingCarriageReturn
    const normalized = this.normalizeText(text)
    const sentinelOffsets = rawSentinelOffsets.map((offset) =>
      normalizeTerminalText(`${carry ? '\r' : ''}${text.slice(0, offset)}`).length,
    )
    return {
      text: normalized,
      prompt,
      ...(sentinel ? { sentinel: true } : {}),
      ...(sentinelTokens.length === 0 ? {} : { sentinelTokens, sentinelOffsets }),
      ...(includePromptTail ? { promptTail } : {}),
    }
  }

  /** PTY 退出时把尾巴上那点可打印片段冲出来（半截转义丢掉）。 */
  flush(): string {
    const text = this.pending.startsWith('\x1b') ? '' : this.pending
    this.pending = ''
    this.discardMode = undefined
    this.discardOscEscape = false
    this.trackingPromptTail = false
    const normalized = this.normalizeText(text)
    if (!this.trailingCarriageReturn) return normalized
    // 进程退出时把挂着的那个 CR 吐出来（它是行内语义，**不补换行**——补了就凭空多一行）
    this.trailingCarriageReturn = false
    return `${normalized}\r`
  }

  private normalizeText(text: string): string {
    // 块尾的 CR 仍要等下一块：它可能是 CRLF 的一半（真换行）还是单独的 CR（行内重画），
    // 只有看见下一个字符才知道——留给下一块拼起来再判。
    let complete = this.trailingCarriageReturn ? `\r${text}` : text
    this.trailingCarriageReturn = false
    if (complete.endsWith('\r')) {
      complete = complete.slice(0, -1)
      this.trailingCarriageReturn = true
    }
    return normalizeTerminalText(complete)
  }

  private enforcePendingBound(): void {
    if (Buffer.byteLength(this.pending) <= this.maxPendingBytes) return
    // 超界：记住「我在丢什么」，把已攒的清掉，之后按模式吞到终止字节为止
    this.discardMode = this.pending[1] === ']' ? 'osc' : 'csi'
    this.pending = ''
  }

  private discardPrefix(chunk: string): string {
    if (this.discardMode === undefined) return chunk
    if (this.discardMode === 'csi') {
      for (let index = 0; index < chunk.length; index += 1) {
        const code = chunk.charCodeAt(index)
        if (code >= 0x40 && code <= 0x7e) {
          this.discardMode = undefined
          return chunk.slice(index + 1)
        }
      }
      return ''
    }

    let index = 0
    if (this.discardOscEscape) {
      this.discardOscEscape = false
      if (chunk.startsWith('\\')) {
        this.discardMode = undefined
        return chunk.slice(1)
      }
    }
    while (index < chunk.length) {
      if (chunk[index] === '\x07') {
        this.discardMode = undefined
        return chunk.slice(index + 1)
      }
      if (chunk[index] === '\x1b') {
        if (chunk[index + 1] === '\\') {
          this.discardMode = undefined
          return chunk.slice(index + 2)
        }
        if (index + 1 === chunk.length) this.discardOscEscape = true
      }
      index += 1
    }
    return ''
  }
}
