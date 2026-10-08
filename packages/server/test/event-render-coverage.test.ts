import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { SessionEvent } from '@daluo/core/internal'

/**
 * **事件词表 ↔ 界面渲染器的覆盖门**（用户实测缺陷驱动，2026-09-19）。
 *
 * 起因：`ui.ts` 的流渲染器末尾有 `addSeq(el('div','meta', metaOf(ev)), ev.seq)` 这条兜底，
 * 而 `metaOf` 的最后一行是 **`return ev.type`**。于是**任何新加的事件类型**只要没在渲染器里表态，
 * 就会把**原始 type 字符串**印成一行给用户看——用户实测报的正是这个：
 * 「问题在下边，思考反而在上面，**这都展示的什么东西**」，截图里是两行 `session/labels`
 * （R25 刚加的 log-only 事件）与一行 `ask/requested`（kind='question' 那档一直没人接）。
 *
 * 同一个病早在本仓发生过一次（2026-09-19 早几轮 `session/model-changed`：注释原话
 * 「本页本来就把元数据事件画成过程行，只是它原先没有标签、露出了原始 type」）——
 * 靠人记得给每个新类型补标签，就是**必然再犯**。所以这条落成闸：**每种类型都必须显式表态**，
 * 要么画（`metaOf` 给标签）、要么不画（列进忽略行）；落到兜底就是红。
 */

// 页面 JS 是**真资源文件** `ui/page.js`（2026-09-21：先从 `ui.ts` 拆出，再改成真文件）：
// 这里按**源码文本**切片断言，故读那个文件。
const UI = readFileSync(new URL('../src/ui/page.js', import.meta.url), 'utf8')

/** 去注释（注释里提到类型名不算"表态"——这正是假绿的来源）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 渲染器那一段：从 `if (ev.type === 'message/user')` 起到兜底那行为止（流渲染的 applyEvent 体）。 */
function rendererBody(): string {
  const 起 = UI.indexOf("if (ev.type === 'message/user')")
  if (起 < 0) throw new Error('找不到渲染器起点（if (ev.type === ...) 链）')
  const 止 = UI.indexOf('addSeq(el(\'div\', \'meta\', metaOf(ev)), ev.seq)', 起)
  if (止 < 0) throw new Error('找不到渲染器的兜底行')
  return stripComments(UI.slice(起, 止))
}

/** `metaOf` 的标签表（它自己的那一小段）。 */
function metaBody(): string {
  const 起 = UI.indexOf('function metaOf(ev)')
  if (起 < 0) throw new Error('找不到 metaOf')
  const 止 = UI.indexOf('\n  }', 起)
  return stripComments(UI.slice(起, 止))
}

/** 事件联合里**全部** type 字面量（从 zod schema 本身取，不从源码文本猜——单一真相）。 */
function unionTypes(): string[] {
  const 选项 = (SessionEvent as unknown as { options: { shape: { type: { value: string } } }[] }).options
  return 选项.map((o) => o.shape.type.value).sort()
}

describe('事件 → 界面覆盖（每种类型都必须表态）', () => {
  it('★ 联合里**每一种**事件类型都在渲染器里表过态（画 or 不画），没有一种靠兜底印原始 type', () => {
    const 渲染器 = rendererBody()
    const 标签 = metaBody()
    const 兜底 = `${渲染器}\n${标签}`
    const 没表态 = unionTypes().filter((t) => !兜底.includes(`'${t}'`))
    expect(
      没表态,
      `这些事件类型没在渲染器里表态 ⇒ 会落到兜底、把原始 type 印给用户看：${没表态.join(', ')}`,
    ).toEqual([])
  })

  it('★ 分支摘要的过程行**带出处**（覆盖门只查字面量；这里钉住标签真读了 abandoned 字段）', () => {
    // 反例形状：`return '分支摘要'` 能过上面那条覆盖门（字面量在），但读者看不出「哪份会话、哪一段之后」——
    // 那正是 spec/session-tree.md 决策 2 要的审计信息（被放弃路径的出处），所以单独钉一条。
    const 标签 = metaBody()
    expect(标签, 'branch-summary 在 metaOf 里表了态').toContain("ev.type === 'session/branch-summary'")
    expect(标签, '读 abandoned.sessionId（说得出是哪份源会话）').toMatch(/abandoned[^\n]*sessionId/)
    expect(标签, '读 abandoned.fromSeq（说得出是从哪一段之后）').toMatch(/fromSeq/)
  })

  it('★ 兜底的两条**故意不画**的类型在忽略行里（log-only 事件不许画行）', () => {
    const 渲染器 = rendererBody()
    // session/created 是骨架（不在 messages 里）；assistant/delta 是流式增量（落成临时气泡）；
    // session/labels 是 R25 的关联标识（fold 也 no-op —— 界面同理）
    expect(渲染器, '忽略行里含 session/created').toMatch(/ev\.type === 'session\/created'/)
    expect(渲染器, '忽略行里含 assistant/delta').toMatch(/ev\.type === 'assistant\/delta'/)
    expect(渲染器, '忽略行里含 session/labels').toMatch(/ev\.type === 'session\/labels'/)
  })

  it('★ 模型的**提问**有专门的呈现（不许落成一行原始 type）', () => {
    expect(rendererBody(), "kind='question' 有自己的分支").toMatch(/ev\.type === 'ask\/requested' && ev\.kind === 'question'/)
    expect(UI, '有 showAskQuestion').toContain('function showAskQuestion(id, question)')
    expect(UI, '答案是自由文本，走 /answer 的 answer 字段').toContain('answer: text')
    expect(UI, '空答案不许提交（按钮禁用 + 提交时第二道）').toContain("$('ask-send').disabled")
  })

  it('阳性对照：喂一个"没表态的新类型"进检测器必须命中（证明这门真的拦得住）', () => {
    const 检测 = (types: string[]): string[] => {
      const 兜底 = `${rendererBody()}\n${metaBody()}`
      return types.filter((t) => !兜底.includes(`'${t}'`))
    }
    expect(检测(['session/labels']), '真实类型：已表态 ⇒ 不报').toEqual([])
    expect(检测(['domain/record-linked']), '虚构的新类型 ⇒ 必须报').toEqual(['domain/record-linked'])
    // 阴性对照：把已表态的类型混进新类型里，只该报新的那个
    expect(检测(['message/user', 'domain/new'])).toEqual(['domain/new'])
  })
})
