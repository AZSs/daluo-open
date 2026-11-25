/**
 * **嵌套项目规范的懒注入**（`M-02`，对齐 CC 的 `nested_memory` / wave 的 `nestedMemory.ts`）。
 *
 * 缺口：`project-docs.ts` 只在**会话建立时**读仓根那几份，于是 monorepo 里 `packages/x/AGENTS.md`
 * 的约定**永远进不了上下文**——模型按根规范改子包，就违反了子包的规矩，而且没人会发现。
 *
 * **本仓的落法：不新增任何状态，纯从 fold 态推导**（这是与上游最大的差异，也是能整块去重的原因）：
 * 候选目录 = 本会话里**成功读过**的那些文件所在的目录（`log.state.toolCalls` 里就有 `input.path` 与结果），
 * 沿祖先链上溯到仓根（**不含仓根**——根规范已经常驻）。这个推导的产物**只取决于会话历史 + 磁盘现状**，
 * 所以：① 不引入进程内注册表（不经 `IN_PROCESS_STATE`、不跨会话串味）；
 * ② 块文本稳定 ⇒ 走既有的 `shouldInjectContext` **块快照**去重：块文本不变时不再追加；
 *    **但目录集增长时新块不是旧块的前缀** ⇒ 会整块重发一次（如实记，别读成「同一条只发一次」）；
 * ③ 历史压缩掉旧调用后，那些目录自然不再注入（**已经读过的内容仍在消息里**，不会凭空消失）。
 *
 * 三条纪律（与 CC 一致）：**只读触发**（`write_file`/`edit` 不算「读过这块」）、
 * **由远到近**（越深越具体，排在后面）、**同目录 `AGENTS.md` 优先于 `CLAUDE.md`**。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

import { MAX_CONTEXT_BLOCK_CHARS, type ContextPart } from './context-block.ts'
import { READ_FILE } from './tools/names.ts'

/**
 * 单份嵌套规范**读盘**的上限（与根规范同口径：按份限，不按累计）。
 * 注意它**不是**最终进模型的量——`buildContextBlock` 对每个 context 块另有 4000 字符上限
 * （`MAX_CONTEXT_BLOCK_CHARS`），所以渲染阶段还要在 **4000** 里按份分配（见 `renderNestedDocsBlock`）。
 * 第一版把「4 份 × 40000」当成承诺，实际到模型的只有前 3900 字左右——那等于声明了一个不存在的预算。
 */
export const MAX_NESTED_DOC_CHARS = 40_000
/** 一次注入最多几份（再多的目录规范一次性倒进来只会挤掉真正在做的事）。 */
export const MAX_NESTED_DOCS_PER_TURN = 4
/** 回看多少次工具调用（长会话里 `toolCalls` 会累积；只看最近这些，够覆盖「刚读过那块」）。 */
export const NESTED_DOC_CALL_WINDOW = 50

/** 同目录的候选文件名，**先后即优先级**（`AGENTS.md` 是跨工具事实标准，`CLAUDE.md` 是另一家的）。 */
const 候选名 = ['AGENTS.md', 'CLAUDE.md'] as const

/** 注入侧看到的调用形状（`log.state.toolCalls` 的子集；结构即契约，多给字段不影响）。 */
export interface NestedDocCall {
  toolName: string
  input: unknown
  output?: unknown
}

export interface NestedDoc {
  /** 绝对路径（正斜杠，与其它工具回显一致）。 */
  path: string
  content: string
  chars: number
  truncated: boolean
}

/** 读盘的口（注入测试用）。 */
export type NestedReader = (path: string) => string | null

const 默认读: NestedReader = (p) => {
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null
  } catch {
    return null // 读不了当没有：一份子目录规范读不了不该让整个请求失败
  }
}

/** 工具结果是否**成功**（失败/被拒不算「读过这块」）。 */
function 成功(output: unknown): boolean {
  if (output === undefined) return false
  if (typeof output === 'object' && output !== null && 'error' in output) return false
  return true
}

/**
 * 从调用历史推导「该注入哪些子目录规范」。纯函数（读盘经 `read` 注入），返回**由远到近**去重后的清单
 * 与**被上限砍掉的那些**（后者由渲染层点名——静默丢会让模型以为那个子树没规矩）。
 *
 * 为什么 `read_file` 是唯一触发器：它是「我读过这个文件」的确定信号，且 input 里就有绝对路径。
 * `grep`/`glob` 的入参是范围而不是「读过某文件」，拿它们的目录当触发器会把整棵树都当「读过」。
 */
export function nestedDocsFor(input: {
  cwd: string
  calls: readonly NestedDocCall[]
  read?: NestedReader
  maxDocs?: number
  /**
   * **本会话是否切过工作目录**（`workingDirectorySeq !== undefined`；**不是**比较当前值）。
   *
   * 为什么不能用「当前值是否等于根」判：`working_directory reset` 会把当前值写回根，
   * 于是「在子目录里用相对路径读过文件、之后 reset」这段历史会被误判成「没切过」⇒ 按根重解析 ⇒
   * 注入**错的子树**的规范（2026-11-26 第三轮独立审查指出）。只要**切过一次**，相对路径就一律跳过——
   * 宁可少注入，绝不注入错的。
   */
  切过目录?: boolean
}): { docs: NestedDoc[]; 超上限未放下: NestedDoc[] } {
  const read = input.read ?? 默认读
  const maxDocs = input.maxDocs ?? MAX_NESTED_DOCS_PER_TURN
  const 根 = resolve(input.cwd)
  const 切过目录 = input.切过目录 === true
  /** 目录 → 深度（用于「由远到近」排序；同深度按路径字典序，保证块文本稳定）。 */
  const 目录s = new Map<string, number>()
  for (const call of input.calls.slice(-NESTED_DOC_CALL_WINDOW)) {
    if (call.toolName !== READ_FILE || !成功(call.output)) continue
    const p = (call.input as { path?: unknown } | null)?.path
    if (typeof p !== 'string' || p.trim() === '') continue
    // 相对路径：只有「没切过目录」时才敢按根解析；切过就跳过（见 `工作目录` 的注释——宁可少注入）
    if (!isAbsolute(p) && 切过目录) continue
    const 绝对 = isAbsolute(p) ? resolve(p) : resolve(根, p)
    let 目录 = dirname(绝对)
    /**
     * 沿祖先链上溯到仓根，**不含仓根**（根规范已常驻）。
     * **仓外由这条判断一并挡掉**（`/etc/...` 不以 `<根>/` 开头 ⇒ 一次都不进循环）——
     所以不再另写一条 `relative().startsWith('..')`：两道都能挡同一件事时只留一道，
     * 否则判据无法分辨是哪一道在起作用（变异验证会双双"绿"）。
     */
    // 只判「在仓根之下」：仓根本身（`/repo`）不以 `/repo/` 开头 ⇒ 天然被排除，不需再加 `!== 根`
    while (目录.startsWith(根 + sep)) {
      if (!目录s.has(目录)) 目录s.set(目录, 目录.split(sep).length)
      目录 = dirname(目录)
    }
  }
  const 排序后 = [...目录s.entries()].sort((a, b) => (a[1] - b[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const docs: NestedDoc[] = []
  const 没放下: NestedDoc[] = []
  let 用掉目录 = 0
  for (const [目录] of 排序后) {
    // **按目录计上限**（一个目录里的 AGENTS.md + CLAUDE.md 算同一处规范）：
    // 按「文档份数」计时，两个目录就可能用满 4 格，第三个目录的规范会**无声消失**
    //（2026-11-25 第二轮独立审查指出：这正是本模块要避免的「让模型以为子树没规矩」）。
    const 超上限 = 用掉目录 >= maxDocs
    let 本目录有 = false
    for (const 名 of 候选名) {
      const path = join(目录, 名)
      const raw = read(path)
      if (raw === null || raw.trim() === '') continue
      本目录有 = true
      const truncated = raw.length > MAX_NESTED_DOC_CHARS
      const doc: NestedDoc = {
        path: path.replaceAll('\\', '/'),
        content: truncated ? raw.slice(0, MAX_NESTED_DOC_CHARS) : raw,
        chars: raw.length,
        truncated,
      }
      if (超上限) 没放下.push(doc)
      else docs.push(doc)
    }
    if (本目录有 && !超上限) 用掉目录 += 1
  }
  return { docs, 超上限未放下: 没放下 }
}


/**
 * 渲染成本轮的 context 块正文。**空 ⇒ undefined**（没读到子目录就一个字都不加，零回归）。
 *
 * **预算按 `MAX_CONTEXT_BLOCK_CHARS`（4000）分**，因为整块还要塞进 `buildContextBlock` 的每块上限：
 * 按份均分（保底 600 字），放不下的份**如实说「还有哪几份没放下 + 用 read_file 读它们」**——
 * 静默丢份会让模型以为「这个子树没有规矩」。超长单份同样如实标「已截断」并给原文大小。
 */
export function renderNestedDocsBlock(结果: { docs: readonly NestedDoc[]; 超上限未放下?: readonly NestedDoc[] }): string | undefined {
  const docs = 结果.docs
  const 超上限 = 结果.超上限未放下 ?? []
  if (docs.length === 0 && 超上限.length === 0) return undefined
  const 头 = [
    '子目录规范（**你刚读过的那些目录自带**）：',
    '下面这些规范文件在你**已经进入的子树**里。它们**优先于**仓库根的通用约定；',
    '越靠后的越具体（由远到近），冲突以后者为准（同目录里 `CLAUDE.md` 在后）。',
    '',
  ].join('\n')
  // 头占掉一部分，其余按份均分；保底 600 字，免得份多了每份只剩一行
  const 可用 = Math.max(600, MAX_CONTEXT_BLOCK_CHARS - 头.length - 200)
  const 每份 = Math.max(600, Math.floor(可用 / docs.length))
  const 块s: string[] = []
  // 两类「没放下」合并点名：① 超每轮上限被拦下、② 块预算塞不下（对模型是同一后果：这份规矩没给它）
  const 没放下: NestedDoc[] = [...超上限]
  let 已用 = 头.length
  for (const d of docs) {
    const 正文 = d.content.slice(0, 每份)
    const 尾 = d.truncated || 正文.length < d.content.length
      ? `（**已截断**：原文 ${d.chars} 字符，这里只给了前 ${正文.length} 字符——需要剩下的用 ${READ_FILE} 直接读）`
      : `（${d.chars} 字符）`
    const 块 = `### ${d.path} ${尾}\n\n${正文}`
    if (已用 + 块.length > MAX_CONTEXT_BLOCK_CHARS) {
      没放下.push(d)
      continue
    }
    已用 += 块.length
    块s.push(块)
  }
  const 提示 = 没放下.length === 0
    ? []
    : ['', `**还有 ${没放下.length} 份没放下**（这一轮的上下文块放不下了）：`,
        ...没放下.map((d) => `- ${d.path}（${d.chars} 字符，用 ${READ_FILE} 直接读）`)]
  return [头, ...块s, ...提示].filter((x) => x !== '').join('\n')
}

/** 一步到位：调用历史 → context part（没有就返回空数组，调用方不用判空）。 */
export function nestedDocParts(input: {
  cwd: string
  calls: readonly NestedDocCall[]
  read?: NestedReader
  maxDocs?: number
  /** 透传「本会话切过工作目录」——不声明它就等于把这条安全接线藏进调用方，判据无法从生产函数验证。 */
  切过目录?: boolean
}): ContextPart[] {
  const text = renderNestedDocsBlock(nestedDocsFor(input))
  return text === undefined ? [] : [{ kind: 'nested-docs', text }]
}
