/**
 * 采纳一条教训：把它写进工作区规范文件的**生成块**（spec/tui.md 刀77，`/lessons` 的第二半）。
 *
 * 刀75 的 `/lessons` 刻意只读（挖出来只给人看）。这一刀补上落盘，但它改的是**会自动进模型视野**的
 * 文件（`cli/trust.ts` 头注就是为这件事写的）——所以三条约束是硬的：
 *
 * ① **只写标记块之间**。块外一个字节都不动（判据是逐字节：把 start…end 那段删掉，剩下的与写之前**完全相同**；
 *    唯一例外是原文末尾没有换行时补的那一个 `\n`——没有它标记就贴不到行首）。落点必须是可 diff、可回滚的：
 *    `git diff CLAUDE.md` 就是这次改动，删掉整段就是回滚。
 * ② **只收硬失败**。这一条由挖掘那侧保证（`core/src/session/lessons.ts` 只认 `tool/result.output.error`），
 *    本模块不额外判断——但它**不猜**：块坏了（有头无尾）、文件读不动、写不进去，一律如实报错并**不动文件**。
 * ③ **一条一条加**。同一条（按 `cue` 认）已经在块里就不重复写——追加只会让同一条纪律在文件里出现两次，
 *    而计数每次重新挖都会变。
 *
 * 为什么按 `cue` 认而不是按整条 bullet 认：bullet 里带「N 次 / M 会话」与证据，同一个坑今天 4 次、
 * 明天 5 次；按整条比会把它当新条目再写一遍。
 *
 * 为什么写 `CLAUDE.md` 而不是 `AGENTS.md`：daluo 的注入顺序是「用户级 → 项目 AGENTS.md → 项目
 * CLAUDE.md，冲突以后者为准」（`core/src/agent/system-prompt.ts` 的 `renderProjectDocsSection`）——
 * 要管行为就得写在最后那份；且本仓 `AGENTS.md` 整份是 codemap 的生成块（`<!-- codemap:start/end -->`），
 * 别的工具会重写它。
 */
import type { LessonCandidate } from '@daluo/core/internal'

/**
 * 块的开始标记。**括号里那句是给读文件的人看的**：这段是生成的、删掉即回滚。
 * 标记本身按字面匹配（不认模糊、不认大小写），所以改这句话等于换块标识——老块会被当成「块坏了」，
 * 这是有意的：宁可报错让人手工确认，也不猜「这大概是同一个块」。
 */
export const 块首 = '<!-- daluo:lessons:start（自动生成，整段删掉即回滚） -->'
export const 块尾 = '<!-- daluo:lessons:end -->'

/** 块里的小节标题。放在标记**之间**：整段删掉才是真的回滚干净（标题留在外面就等于留了半个块）。 */
export const 小节标题 = '## 本仓教训（从会话日志挖出来的，只收硬失败）'

/**
 * 一条 bullet 的上限（按码点算）。为什么要有：这块会被**整份**注入 system（`MAX_PROJECT_DOC_CHARS`
 * 之前就截断了，而且**静默截断是最坑的失败形态**——见 `renderProjectDocsSection` 的注释）。
 * 教训块越长，越容易把规范文件顶到截断线以外。超限就报错让人缩短，不替人截断。
 */
export const 单条上限 = 400

/** 证据怎么摆（与 `/lessons` 面板同一形状：`文件名#seq`，空格分隔）。 */
function 证据链(c: LessonCandidate): string {
  return c.evidence.map((e) => `${e.file}#${e.seq}`).join(' ')
}

/** 一条候选 → 一行 bullet（`- **cue**：lesson。…次/…会话，证据 …`）。 */
export function 教训条(c: LessonCandidate): string {
  return `- **${c.cue}**：${c.lesson}。\`/lessons\` 里 ${c.count} 次 / ${c.sessions} 会话，证据 \`.daluo/sessions/${证据链(c)}\`。`
}

/** 一段文本里某个下标所在的行号（1 起）——回执要说「第几行」，人才找得到。 */
function 行号(原文: string, 下标: number): number {
  let n = 1
  for (let i = 0; i < 下标 && i < 原文.length; i += 1) if (原文[i] === '\n') n += 1
  return n
}

export type 写入结果 =
  | {
    ok: true
    /** 写完之后**整份文件**该长什么样。`不变` 为真时与入参原文逐字节相同。 */
    content: string
    /** `新建` = 文件里还没有块；`追加` = 块里加了一条；`已在` = 这条已经写过了（没动文件）。 */
    动作: '新建' | '追加' | '已在'
    /** bullet 落点行号（`已在` 时是原来那一行的行号）——回执要用。 */
    行: number
  }
  | { ok: false; error: string }

/**
 * 把一条候选写进原文的生成块（**纯函数**：给定原文就给定结果，不碰盘）。
 *
 * 三条分支：没有块 ⇒ 在文件末尾新建（含标题）；有块 ⇒ 插在块尾标记之前；已有一条同 `cue` ⇒ 原样返回。
 * 块坏了（只有一头）⇒ 报错并**不动**——「猜个位置插进去」会把规范文件写坏，而这个文件是每次会话
 * 都要注入模型视野的。
 */
export function 写入教训(原文: string, c: LessonCandidate): 写入结果 {
  const bullet = 教训条(c)
  const 宽 = [...bullet].length
  if (宽 > 单条上限) {
    return { ok: false, error: `这条教训 ${宽} 字，超过单条上限 ${单条上限} 字——先缩短它再采纳（块会被整份注入 system，超长会顶掉别的规范）` }
  }

  const 首 = 原文.indexOf(块首)
  const 尾 = 原文.indexOf(块尾)
  if (首 !== -1 && 尾 === -1) {
    return { ok: false, error: `规范文件里的教训块坏了：有开始标记、没有结束标记（\`${块尾}\`）——先手工把那段修好，我不猜位置` }
  }
  if (首 === -1 && 尾 !== -1) {
    return { ok: false, error: `规范文件里的教训块坏了：有结束标记、没有开始标记（\`${块首}\`）——先手工把那段修好，我不猜位置` }
  }
  if (首 !== -1 && 尾 < 首) {
    return { ok: false, error: '规范文件里的教训块坏了：结束标记在开始标记之前——先手工把那段修好，我不猜位置' }
  }

  // 已在：块内按 cue 认（不按整条比——计数与证据每挖一次都可能变）
  if (首 !== -1) {
    const 块 = 原文.slice(首, 尾)
    const 前缀 = `- **${c.cue}**：`
    const 位置 = 块.indexOf(前缀)
    if (位置 !== -1) return { ok: true, content: 原文, 动作: '已在', 行: 行号(原文, 首 + 位置) }
  }

  // 新建块：挂在文件末尾。**只补一个必要的换行**（原文末尾没换行时，让 `块首` 独立成行），
  // 不额外加空行——多插一个空行，「删掉那一段就等于原文」这句话就不再字面成立（回滚会剩一行空白）。
  if (首 === -1) {
    const 头 = 原文 === '' || 原文.endsWith('\n') ? 原文 : `${原文}\n`
    const 块 = `${块首}\n${小节标题}\n\n${bullet}\n${块尾}\n`
    return { ok: true, content: `${头}${块}`, 动作: '新建', 行: 行号(`${头}${块}`, 头.length + 块.indexOf(bullet)) }
  }

  // 追加：插在块尾标记之前（它一定在行首，所以前半段以换行结尾；万一没有就补一个）
  const 前 = 原文.slice(0, 尾)
  const 前补 = 前.endsWith('\n') ? 前 : `${前}\n`
  return {
    ok: true,
    content: `${前补}${bullet}\n${原文.slice(尾)}`,
    动作: '追加',
    行: 行号(`${前补}${bullet}\n`, 前补.length),
  }
}
