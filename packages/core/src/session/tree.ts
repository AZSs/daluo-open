/**
 * 会话树（spec: spec/session-tree.md 决策 1）——从各会话的 `forkedFrom` 出生记录
 * **派生跨会话血缘树**。**纯函数、无 IO**：枚举会话是 `listSessions` 的事，本模块只负责「怎么连成树」。
 *
 * **为什么是「跨会话」而不是 pi 的「会话内 entry 级树」**：daluo 的「分支」在 `spec/session-lifecycle.md`
 * 决策 2 就定成**文件级**（fork = 复制前缀 + 新文件 + `forkedFrom` 出生记录），不是同文件 entry 树。
 * 本模块**继承那个决定**，把**既有**的 `forkedFrom` 读成树——零契约变更（详见 spec 决策 1）。
 */

/** 一条会话的**血缘输入**：身份 + 出生记录。`SessionMeta`/`FoldedSession` 结构上满足它，不必再造一份。 */
export interface SessionLineage {
  /** 会话身份（`session/created` 投影；损坏会话可能没有）。 */
  sessionId?: string
  /** 日志文件名（basename）——树里做稳定排序键与呈现。 */
  file: string
  /** 出生记录（是 fork 才有）：源会话 id / 源文件名 / 切割点 seq。 */
  forkedFrom?: { sessionId: string; file: string; seq: number }
}

/** 树节点：等于输入的血缘信息 + 直接子节点（+ 坏日志断环标记）。 */
export interface SessionTreeNode {
  sessionId?: string
  file: string
  forkedFrom?: { sessionId: string; file: string; seq: number }
  /**
   * 该节点的父边**成环**（坏日志：手写 / 串写导致 A↔B）而被**降级为根**时标 true。
   * 只有一处会标——断环那一条边（同 `fold` 的「拒应用 + 记录」纪律：不静默、也不 throw）。
   */
  cycle?: boolean
  children: SessionTreeNode[]
}

/** 树里的排序键：按 `file`（= `s-<ts>.jsonl`，字典序≈时间序），确定性重放。 */
function byFile(a: SessionTreeNode, b: SessionTreeNode): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0
}

function toNode(lineage: SessionLineage): SessionTreeNode {
  return {
    ...(lineage.sessionId !== undefined ? { sessionId: lineage.sessionId } : {}),
    file: lineage.file,
    ...(lineage.forkedFrom !== undefined ? { forkedFrom: lineage.forkedFrom } : {}),
    children: [],
  }
}

/**
 * 派生森林（= 多个根）。规则（对齐参考 pi `session-manager.ts:1522` 的 `getTree`）：
 * - 无 `forkedFrom` ⇒ 根；
 * - `forkedFrom.sessionId` **不在输入集合里**（源被删 / 在另一个项目目录）⇒ **孤儿当根**（不静默丢）；
 * - 其余挂到该 `sessionId` 的节点下；父子边成环（含自环）⇒ **断开该边**、该节点当根并标 `cycle`。
 *
 * 每个输入**恰好出现一次**（不会丢、不会重复）——这条是判据钉着的。
 */
export function sessionTree(nodes: readonly SessionLineage[]): SessionTreeNode[] {
  const tree = nodes.map(toNode)
  // 父查找表：按 `sessionId`（身份）。重复 id 取**首个**（正常路径不该有；坏日志不因此炸）。
  const byId = new Map<string, SessionTreeNode>()
  for (const node of tree) {
    if (node.sessionId !== undefined && !byId.has(node.sessionId)) byId.set(node.sessionId, node)
  }

  const parentOf = new Map<SessionTreeNode, SessionTreeNode>()
  const roots: SessionTreeNode[] = []
  for (const node of tree) {
    const from = node.forkedFrom
    if (from === undefined) {
      roots.push(node)
      continue
    }
    const parent = byId.get(from.sessionId)
    if (parent === undefined || parent === node) {
      if (parent === node) node.cycle = true // 自环
      roots.push(node)
      continue
    }
    // 环检测：从 parent 沿**已解析的**父链上溯，若回到自己 ⇒ 这条边成环。断它，不死循环。
    const seen = new Set<SessionTreeNode>([node])
    let cursor: SessionTreeNode | undefined = parent
    let cyclic = false
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        cyclic = true
        break
      }
      seen.add(cursor)
      cursor = parentOf.get(cursor)
    }
    if (cyclic) {
      node.cycle = true
      roots.push(node)
      continue
    }
    parentOf.set(node, parent)
    parent.children.push(node)
  }

  for (const node of tree) node.children.sort(byFile)
  roots.sort(byFile)
  return roots
}

/**
 * 某会话的**直接子会话**。**从 `sessionTree` 的同一份派生里取**（不是另写一遍过滤）——
 * 否则「环 / 孤儿」两处会各漂一套。找不到该会话（或它不是会话）⇒ 空数组。
 */
export function childrenOf(nodes: readonly SessionLineage[], sessionId: string): SessionTreeNode[] {
  const stack = [...sessionTree(nodes)]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (node.sessionId === sessionId) return node.children
    stack.push(...node.children)
  }
  return []
}
