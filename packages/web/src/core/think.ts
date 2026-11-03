// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `think-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 推理文本 → 折叠态那一行摘要：**空白归一 + 取尾部**（dsh 的 '.summary[data-follow-end]' 同义——
 * 想看到的是"最后想到哪"，不是开头）。超长从**前面**截，保留末尾。
 *
 * **起点对齐到词边界**（2026-09-19 用户实测：那行读起来像坏字）：按字符数硬切会切在词中间——
 * 英文里 here. 被切成 ere.，于是「省略了开头」的信号被读成「这段文字坏了」。往前最多回退 16 字
 * 找最近的空白，切在它**之后**（= 词首）。中文没有空格 ⇒ 退到上限就照旧按字硬切，
 * 那本来就是中文的正常形态，不是残缺。
 * （这段注释在 UI_JS 模板字面量里：**别写反引号**，会把模板提前闭合——仓里栽过多次，闸是 check:templates）
 */
export function shortTail(text, max) {
  var limit = typeof max === 'number' ? max : 60
  var one = String(text || '').replace(/\s+/g, ' ').trim()
  if (one.length <= limit) return one
  var cut = one.length - limit
  var start = cut
  for (var i = 1; i <= 16 && cut - i > 0; i++) {
    if (/\s/.test(one.charAt(cut - i))) { start = cut - i + 1; break }
  }
  return '…' + one.slice(start)
}

/**
 * 思考行收起态摘要的**第一行**（dsh `ReasoningRow` 的 `firstLine`，逐字移植）：
 * 非流式时摘要就取文本第一行，不再做「尾部截断」。
 */
export function summaryFirstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

/**
 * 流式时摘要取**最近完成段落**的第一行（dsh `latestCompletedParagraphFirstLine`，逐字移植）：
 * 正在写的那一行不进摘要，避免那一行跟着字抖。
 */
export function summaryCompletedLine(text: string): string {
  let summary = ''
  let paragraphStart = 0
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g
  while (true) {
    const nextParagraph = separator.exec(text)
    const paragraphEnd = nextParagraph === null ? text.length : nextParagraph.index + nextParagraph[0].indexOf('\n')
    const newline = text.indexOf('\n', paragraphStart)
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = text.slice(paragraphStart, newline).trim()
      if (candidate !== '') summary = candidate
    }
    if (nextParagraph === null) return summary
    paragraphStart = nextParagraph.index + nextParagraph[0].length
  }
}

/** 思考行收起态摘要：流式取最近完成行、非流式取第一行；dsh 会去掉 `**` 标记（同款）。 */
export function reasoningSummary(text: string, running: boolean): string {
  const raw = running ? summaryCompletedLine(text) : summaryFirstLine(text)
  return raw.replaceAll('**', '')
}
