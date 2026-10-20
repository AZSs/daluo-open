/**
 * `/copy` 的**取文本**那一半（spec/tui.md 刀76）：从会话日志里选出「用户想复制的那段话」。
 *
 * 为什么不复制「屏上那一坨」：屏上条目是**为了塞进终端修剪过的影子**——工具卡折 5 行、思维链折 3 行、
 * 历史只留最近 200 条、ANSI 着色混在字符串里。复制要的是**原文**，所以取事件日志（与 `/export`
 * 同一个来源、同一条理由；见 `export.ts` 头注）。
 *
 * 四种范围（对齐 `claude code` 的 `/copy` 习惯，只做真用得上的那几个）：
 * · `/copy`        最后一条助手回复的正文（**不含**思维链与工具输出——那是过程，不是答案）
 * · `/copy <n>`    倒数第 n 条（同一条规则）
 * · `/copy code`   最后一条回复里的代码块（去掉围栏）——实测最高频的诉求就是「把那段代码给我」
 * · `/copy all`    整份 Markdown 转写（= `/export` 那份内容，只是进剪贴板不落盘）
 *
 * **对话为空/越界一律如实说**（「本会话只有 1 条助手回复」），不复制一段空文本——空文本会让
 * 剪贴板被清空，比没复制更坏（同 `clipboard.ts` 的纪律①）。
 */
import type { SessionEvent } from '@daluo/core/internal'

/** 复制范围。 */
export type 复制范围 = 'last' | 'all' | 'code'

export interface 复制请求 {
  范围: 复制范围
  /** `范围 === 'last'` 时取倒数第几条（缺省 1）。 */
  倒数?: number
}

/** 解析命令参数（纯函数，不认识就报用法——**不猜**，猜错等于复制了别的东西）。 */
export function 解析复制参数(args: string): 复制请求 | { error: string } {
  const 原 = args.trim()
  if (原 === '') return { 范围: 'last' }
  if (原 === 'code') return { 范围: 'code' }
  if (原 === 'all') return { 范围: 'all' }
  if (/^\d+$/.test(原)) {
    const n = Number(原)
    if (n >= 1) return { 范围: 'last', 倒数: n }
    return { error: '用法：/copy [<倒数第几条>|code|all]（序号从 1 起）' }
  }
  return { error: `用法：/copy [<倒数第几条>|code|all]（收到 "${原}"）` }
}

/**
 * 每条助手回复的**正文**（相邻 `text` 块合并 + 去首尾空白 + 跳过空串）。
 *
 * 为什么合并：模型的话是按 delta 逐片落的，一个 `text` 块可能只有一个字——逐块当一条回复，
 * 「最后一条」就成了最后半个字。思维链（`reasoning`）与工具调用**不算正文**：复制「模型说了什么」
 * 时把思考过程一起带走，贴到别处会像两段不同的话粘在了一起。
 */
export function 助手正文(事件: readonly SessionEvent[]): string[] {
  const 出: string[] = []
  for (const e of 事件) {
    if (e.type !== 'message/assistant') continue
    let 本条 = ''
    let 有 = false
    for (const 块 of e.content) {
      if (块.type !== 'text') continue
      本条 += 块.text
      有 = true
    }
    if (!有) continue
    const 净 = 本条.trim()
    if (净 !== '') 出.push(净)
  }
  return 出
}

/**
 * 正文里的代码块（去掉 ``` 围栏与语言标记）。
 *
 * 认围栏用的是「行首三个反引号 + 可选的 info 串」，与 markdown 渲染器同一套口径（\`\`\`ts / \`\`\` 都算）；
 * 未闭合的围栏**不算**（那是流式输出被截断的形态，给出半段代码比说「没有」更容易骗人）。
 */
export function 代码块们(markdown: string): string[] {
  const 出: string[] = []
  const re = /^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gm
  for (const m of markdown.matchAll(re)) {
    const 正文 = m[1]!.replace(/\s+$/, '')
    if (正文 !== '') 出.push(正文)
  }
  return 出
}

/** 一次复制的选择结果：`text` 是要进剪贴板的东西，`说明` 是回执里那句「复制了什么」。 */
export type 复制选中 = { ok: true; text: string; 说明: string } | { ok: false; error: string }

/**
 * 选中要复制的文本。`转写` 只在 `/copy all` 时被调用（读盘与时钟都在装配方，本函数保持纯）。
 */
export function 选复制文本(
  事件: readonly SessionEvent[],
  请求: 复制请求,
  转写: () => string,
): 复制选中 {
  if (请求.范围 === 'all') {
    const text = 转写()
    return { ok: true, text, 说明: `整份转写（${事件.length} 条事件 · ${行字(text)}）` }
  }
  const 全部 = 助手正文(事件)
  if (全部.length === 0) return { ok: false, error: '本会话里还没有助手回复可复制（先问一句）' }
  const n = 请求.倒数 ?? 1
  if (n > 全部.length) {
    return { ok: false, error: `本会话只有 ${全部.length} 条助手回复，没有倒数第 ${n} 条` }
  }
  const 正文 = 全部[全部.length - n]!
  const 位置 = n === 1 ? '最后一条回复' : `倒数第 ${n} 条回复`
  if (请求.范围 === 'last') return { ok: true, text: 正文, 说明: `${位置}的正文（${行字(正文)}）` }
  const 块 = 代码块们(正文)
  if (块.length === 0) return { ok: false, error: `${位置}里没有代码块（只有正文；要正文就用 /copy）` }
  const text = 块.join('\n\n')
  return {
    ok: true,
    text,
    说明: 块.length === 1 ? `${位置}的代码块（${行字(text)}）` : `${位置}的 ${块.length} 段代码块（按出现顺序拼接 · ${行字(text)}）`,
  }
}

/** 「N 行 · M 字」——回执里要让人一眼确认复制到的是不是他想要那段。 */
function 行字(text: string): string {
  const 行 = text.split('\n').length
  return `${行} 行 · ${[...text].length} 字`
}
