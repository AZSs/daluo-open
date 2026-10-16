/**
 * `/export`（spec/tui.md 刀26）：把**本会话**转写成一份 Markdown 落盘。
 *
 * **与 `daluo log --export` 不是一件事**（这是本刀最要紧的一条取舍）：那条路是**字节原样**的备份
 * （可重放、与 HTTP `/sessions/export` 同语义），这条路是**给人看的转写**（贴进文档、发给别人）。
 * 所以 TUI 侧**只写文件、绝不往 stdout 吐**——alternate screen 正占着屏，往 stdout 写字节会撕屏；
 * 要备份就去 CLI 那条路（回执里明写着这句话，别让用户以为这里也能当备份用）。
 *
 * **转写的来源是事件日志本身**（不是壳那份屏上条目，也不是 fold 出的「发给模型的历史」）：
 * · 壳的条目是为终端裁过的（工具卡折 5 行、思维链折 3 行、历史超 200 条截断、流式增量合并成一条）
 *   ⇒ 拿它导出，导出的是一份**为了塞进终端而修剪过的影子**；
 * · fold 出的历史被**压缩**改写过（`compaction/summary` 之后，早期对话在模型那份里只剩摘要）
 *   ⇒ 拿它导出，用户会以为「早期对话本来就这些」。
 * 导出要答的是「这场对话里到底说了什么」，所以逐事件读（只读，末行残行只报不修）。
 *
 * **两条纪律**（都在判据里钉着）：① **不覆盖**既有文件（导出是复制真相，覆盖别人的东西不可逆）；
 * ② **折叠要如实**（工具正文过长就截断并写明还剩几行——静默截断与屏上的静默截断一样坏）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { isTextPart, type SessionEvent } from '@daluo/core/internal'

/** 助手消息里的一个内容块（从事件本体取——`content` 是 `text | reasoning | tool-call` 的联合）。 */
type 助手块 = Extract<SessionEvent, { type: 'message/assistant' }>['content'][number]

/** 工具调用块。 */
type 工具调用块 = Extract<助手块, { type: 'tool-call' }>

/** 工具正文（参数 / 结果）最多写几行——超了就截断并写明还剩几行（`Ctrl+O` 在这里没有对应的东西）。 */
const 工具正文行数 = 20

/** 转写要用到的会话事实（装配方从日志的 fold 态与路径给，本模块不自己读盘）。 */
export interface 导出素材 {
  事件: readonly SessionEvent[]
  /** 会话显示名（`session/renamed` 的投影）；**空串 = 没起过名**（不编「未命名」）。 */
  标题: string
  /** 会话 id（日志里那条）。 */
  会话: string
  /** 事件日志的落点（绝对路径）。 */
  日志: string
  /** 工作目录：缺省落点与相对路径都按它解析。 */
  cwd: string
  /** 从哪份会话的哪个 seq 分出来的（`session/created.forkedFrom`；不是分叉就没有）。 */
  分叉来源?: { file: string; seq: number }
  /** 末行是物理残行（只读重放只报不修）——转写末尾要如实说一句。 */
  tornTail: boolean
}

/** 导出成功 = 文件落了盘（`lines` 是要打进消息区的回执）；失败只有一句话（原因）。 */
export type 导出结果 = { ok: true; path: string; lines: readonly string[] } | { ok: false; error: string }

/** `s-1759123456789-20261016T091233Z.md`：日志名 + 导出时刻（UTC，和会话文件名一样按时间自排序）。 */
export function 导出文件名(日志: string, now: Date): string {
  const 时刻 = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `${basename(日志).replace(/\.jsonl$/, '')}-${时刻}.md`
}

/** 有可导出的内容吗：至少要有一句对话（只有元数据事件的空会话不该落一个空壳文件）。 */
function 有对话(事件: readonly SessionEvent[]): boolean {
  return 事件.some((e) => e.type === 'message/user' || e.type === 'message/assistant')
}

/** 按行折到 `上限` 行；折了就在末尾写明还剩几行（**谁说**的出处由调用方给）。 */
function 折行(文本: string, 上限: number, 出处: string): string[] {
  const 行 = 文本.replace(/\s+$/, '').split('\n')
  if (行.length <= 上限) return 行
  return [...行.slice(0, 上限), `… 还有 ${行.length - 上限} 行（完整内容见${出处}）`]
}

/** 一段值怎么摆进围栏：字符串原样（`text`）、其余走 JSON（`json`）。 */
function 围栏(值: unknown): { lang: string; 文本: string } {
  if (typeof 值 === 'string') return { lang: 'text', 文本: 值 }
  try {
    return { lang: 'json', 文本: JSON.stringify(值, null, 2) ?? String(值) }
  } catch {
    // 循环引用之类：JSON 写不出来就原样 String（导出**不能因为一个字段坏掉就整份失败**）
    return { lang: 'text', 文本: String(值) }
  }
}

/**
 * 助手那一轮的正文块：**相邻同类合并**再输出（内容块是按 delta 逐片落的，一个 `text` 块可能只是
 * 一个字；逐片输出会印出几十个 `## 助手` 标题）。合并后按**到达顺序**摆——模型先想、再说、再调工具，
 * 那个顺序本身就是信息。
 */
function 助手段(内容: readonly 助手块[], 结果: ReadonlyMap<string, unknown>): string[] {
  type 组 = { kind: 'text'; text: string } | { kind: 'reasoning'; text: string } | { kind: 'tool-call'; 块: 工具调用块 }
  const 组们: 组[] = []
  for (const 块 of 内容) {
    const 上一组 = 组们.at(-1)
    if (块.type === 'tool-call') {
      组们.push({ kind: 'tool-call', 块 })
      continue
    }
    if (上一组 !== undefined && 上一组.kind === 块.type) 上一组.text += 块.text
    else 组们.push({ kind: 块.type, text: 块.text })
  }
  const 行: string[] = []
  for (const 组 of 组们) {
    if (组.kind === 'text') {
      const 正文 = 组.text.trim()
      if (正文 !== '') 行.push('## 助手', '', 正文, '')
    } else if (组.kind === 'reasoning') {
      const 思维链 = 组.text.trim()
      // 引用块（不是二级标题）：它**从属于**这一轮，而且不该跟正文抢读者注意力。
      // 思维链不折（它按定义是这一轮里的一段话，折了反而看不出模型想了多久）
      if (思维链 !== '') 行.push('> **思维链**（原始分片，未做整理）', ...思维链.split('\n').map((l) => `> ${l}`), '')
    } else {
      行.push(...工具段(组.块, 结果))
    }
  }
  return 行
}

/** 一次工具调用：参数 + 结果（各折到 `工具正文行数` 行）。 */
function 工具段(块: 工具调用块, 结果: ReadonlyMap<string, unknown>): string[] {
  const 行 = [`### ⚙ 工具 \`${块.toolName}\``, '']
  const 参数 = 围栏(块.input)
  行.push('参数：', '', `\`\`\`${参数.lang}`, ...折行(参数.文本, 工具正文行数, '会话日志'), '```', '')
  if (!结果.has(块.toolCallId)) {
    // 调用在、结果不在：日志被截断 / 这是分叉或回退后的前缀——如实说，不假装这次没调用过
    行.push('（这次调用在本日志里没有结果）', '')
    return 行
  }
  const 输出 = 围栏(结果.get(块.toolCallId))
  行.push('结果：', '', `\`\`\`${输出.lang}`, ...折行(输出.文本, 工具正文行数, '会话日志'), '```', '')
  return 行
}

/** 非消息的**会话级事实**要不要写进转写：写（它解释了「为什么后半段风格不一样 / 早期对话为什么不全」）。 */
function 事实行(e: SessionEvent): string | undefined {
  switch (e.type) {
    case 'session/renamed': return `改名：${e.title}`
    case 'session/model-changed': return `换模型：\`${e.model}\``
    case 'session/imported': return `从外部导入：\`${e.file}\`（${e.format} 格式，${e.entries} 条）`
    case 'compaction/summary': {
      const 来源 = {
        explicit: '调用方给的摘要', llm: 'LLM 摘要', rule: '规则摘要', 'rule-degraded': 'LLM 摘要不可用、降到规则摘要',
      }[e.summarySource ?? 'rule']
      return `压缩：模型看到的历史被压过一次（${来源}，保留最近 ${e.keepMessages} 条）——被压掉的那段在这份转写里还在，只是模型后来看不到了`
    }
    default: return undefined
  }
}

/** 转写成 Markdown 全文（纯函数：只吃事件与事实，不读盘、不读时钟）。 */
export function 转写会话(素材: 导出素材, now: Date): string {
  const { 事件 } = 素材
  const 头: string[] = [
    `# ${素材.标题 === '' ? `会话 ${素材.会话}` : 素材.标题}`,
    '',
    `- 会话：\`${素材.会话}\``,
    `- 日志：\`${素材.日志}\``,
    `- 导出时间：${now.toISOString()}（UTC）`,
    `- 事件：${事件.length} 条${素材.tornTail ? '（末行是残行，只读重放已忽略它）' : ''}`,
    ...(素材.分叉来源 === undefined ? [] : [`- 分叉来源：\`${素材.分叉来源.file}\` 的 seq ${素材.分叉来源.seq}`]),
    '',
    '> 这是从会话日志转写出来的**这场对话里真发生过的话**（不是发给模型的那份历史——那份可能被压缩过）。',
    '> 要**可重放的字节备份**请用 `daluo log <日志> --export`：本命令只写 Markdown，不负责备份。',
    '',
  ]
  // 工具结果先收成一张表（按 toolCallId）：结果事件落在调用之后，而正文要摆在调用那一格下面
  const 结果 = new Map<string, unknown>()
  const 有调用的 = new Set<string>()
  for (const e of 事件) {
    if (e.type === 'message/assistant') {
      for (const 块 of e.content) if (块.type === 'tool-call') 有调用的.add(块.toolCallId)
    } else if (e.type === 'tool/result') {
      结果.set(e.toolCallId, e.output)
    }
  }
  const 正文: string[] = []
  for (const e of 事件) {
    if (e.type === 'message/user') {
      const 文本 = e.content.replace(/\s+$/, '')
      if (文本.trim() !== '') 正文.push('## 你说', '', 文本, '')
    } else if (e.type === 'message/assistant') {
      正文.push(...助手段(e.content, 结果))
    } else if (e.type === 'tool/result' && !有调用的.has(e.toolCallId)) {
      // 调用不在本日志：**写**事件的闸会拒收新的孤儿 result（`event-log.ts` 的 fail loud），但**读**的
      // 这一头没有那道闸（更早的写者、手改过的日志都可能留下它）——那就照写、抬头说明，别静默丢掉一格
      const { lang, 文本 } = 围栏(e.output)
      正文.push('### ⚙ 工具结果（这次调用不在本日志里）', '', `\`\`\`${lang}`, ...折行(文本, 工具正文行数, '会话日志'), '```', '')
    }
  }
  const 事实 = 事件.flatMap((e) => {
    const 行 = 事实行(e)
    return 行 === undefined ? [] : [`- seq ${e.seq} · ${行}`]
  })
  return [
    ...头,
    ...正文,
    ...(事实.length === 0 ? [] : ['## 本会话里发生过的事', '', ...事实, '']),
  ].join('\n')
}

/** 落盘（`wx` = 文件已存在就失败，**绝不覆盖**）。失败带原因，不抛。 */
async function 写(路径: string, 文本: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    // 父目录自动建（缺省落点 `.daluo/exports/` 第一次导出时还不存在）
    await mkdir(dirname(路径), { recursive: true })
    await writeFile(路径, 文本, { encoding: 'utf8', flag: 'wx' })
    return { ok: true }
  } catch (error) {
    const 码 = (error as { code?: string }).code
    if (码 === 'EEXIST') return { ok: false, error: `${路径} 已经存在（导出不覆盖既有文件——换个路径：\`/export <别的路径>\`）` }
    return { ok: false, error: `${路径} 写不进去：${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * 导出这一场会话（IO 只有一个出口：这里）。`选项.路径` 省略 ⇒ 落到 `<cwd>/.daluo/exports/<日志名>-<UTC>.md`
 * ——**不往用户的仓库里扔文件**（`.daluo/` 已经是这场会话的状态目录）；给了路径就按它（相对 cwd 解析）。
 */
export async function 落导出(素材: 导出素材, 选项: { now: Date; 路径?: string }): Promise<导出结果> {
  if (!有对话(素材.事件)) {
    return { ok: false, error: '这个会话还没有可导出的内容（一句对话都没有）——先说一句，再来导出（空壳文件不算导出成功）' }
  }
  const 给的 = 选项.路径?.trim() ?? ''
  const 路径 = 给的 === ''
    ? join(素材.cwd, '.daluo', 'exports', 导出文件名(素材.日志, 选项.now))
    : (isAbsolute(给的) ? 给的 : join(素材.cwd, 给的))
  const 文本 = 转写会话(素材, 选项.now)
  const r = await 写(路径, 文本)
  if (!r.ok) return { ok: false, error: r.error }
  return {
    ok: true,
    path: 路径,
    lines: [
      `已导出本会话（${素材.事件.length} 条事件 → ${文本.split('\n').length} 行 Markdown）：${路径}`,
      '导出的是**这场对话里真发生过的话**（含工具调用与思维链）；要可重放的字节备份用 `daluo log <日志> --export`。',
    ],
  }
}
