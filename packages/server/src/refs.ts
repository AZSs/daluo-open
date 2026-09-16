/**
 * `@` 引用的候选发现（spec/file-reference.md，M2-2）。
 *
 * 上游证据：dsh 的 `packages/context/file-reference`（grammar/types/service）+
 * `packages/context/file-reference-local/src/search.ts`。**逐字实读过再改写**，借来四件：
 * ① 排除目录表（连「为什么 `lib` 特意**不**排除」这条判断一起借，见下）；
 * ② 隐藏规则：点开头的路径只在 query 自己也以 `.` 开头时给出（`visibleForGlobalQuery`）；
 * ③ 打分档位与平局规则（名字精确 / 前缀 / 包含 / 路径包含 / 子序列 + 目录奖励）；
 * ④ 候选是**只带路径的字符串**（*path-only candidates*）——不提内容、不提绝对路径。
 *
 * **形态先说清**（这一条决定了本片不动事件契约）：`@path` 是**留在提示词文本里的提及**，
 * 不是「把文件内容附进消息」。上游同款——候选只做补全，模型自己去 read。
 * 所以这里没有新的 `SessionEvent` 成员，真相仍然只是那条 `message/user`。
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { resolveWorkspacePath } from './files.ts'

/** 一次查询最多回的候选数（上游同款 20）。 */
export const MAX_RESULTS = 20

/** 一次遍历最多进多少条目（超了停走并如实报 truncated）。 */
export const MAX_ENTRIES = 50_000

/**
 * 永不遍历、也不给出的目录名。上游的判断一起借（原文）：版本控制与依赖仓，外加
 * 「没有任何生态拿它当源码」的构建产物名——生成物与它的来源同名，不过滤等于把预算花两遍、
 * 且每次查询都把 `dist/x.js` 排在 `src/x.ts` 旁边。
 *
 * **`lib` 特意不在表里**：Ruby gem 与大量 npm 包把源码放在 `lib`，排除它会让 `@` **静默地**
 * 完全找不到那些源码。真把构建产物输出到 `lib` 的工作区，由调用方自己往表里加。
 */
export const EXCLUDED_DIRECTORIES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.gradle',
] as const

/** 一个候选：**裸路径**（目录不带尾斜杠）+ 类型。尾斜杠是「呈现与插入」的事，归 UI
 *（上游同款分工：`formatFileMention` 才补斜杠、才决定要不要引号）。 */
export interface Candidate {
  path: string
  kind: 'file' | 'directory'
}

export interface CandidateList {
  candidates: Candidate[]
  /** 遍历撞上 `MAX_ENTRIES` ⇒ true（结果是**一部分**，要如实说）。 */
  truncated: boolean
}

/** 点开头的路径要不要给出：query 自己以 `.` 开头（或含 `/.`）时才给（上游 `visibleForGlobalQuery`）。 */
function visibleForGlobalQuery(path: string, query: string): boolean {
  if (query.startsWith('.') || query.includes('/.')) return true
  return !path.split('/').some((segment) => segment.startsWith('.'))
}

/** 子序列打分：按 query 的每个字符在路径里的推进距离罚分（挨得越近越高，最低 0）。 */
function subsequenceScore(target: string, query: string): number | undefined {
  let index = 0
  let gap = 0
  for (const character of query) {
    const found = target.indexOf(character, index)
    if (found < 0) return undefined
    gap += found - index
    index = found + 1
  }
  return Math.max(0, 100 - gap)
}

/** 打分：名字精确 > 名字前缀 > 名字包含 > 路径包含 > 子序列；目录一律 +25（上游档位原样）。 */
function scoreCandidate(candidate: Candidate, query: string): number | undefined {
  if (query === '') return 0
  const path = candidate.path.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const needle = query.toLowerCase()
  const directoryBonus = candidate.kind === 'directory' ? 25 : 0
  if (name === needle) return 1000 + directoryBonus
  if (name.startsWith(needle)) return 900 + directoryBonus
  if (name.includes(needle)) return 700 + directoryBonus
  if (path.includes(needle)) return 500 + directoryBonus
  const subsequence = subsequenceScore(path, needle)
  return subsequence === undefined ? undefined : 300 + subsequence + directoryBonus
}

/** 平局规则：分数 → 目录优先 → query 非空时短路径优先 → 名字序（确定性，不看目录枚举顺序）。 */
function rankCandidates(candidates: Candidate[], query: string): Candidate[] {
  const ranked: { candidate: Candidate; score: number }[] = []
  for (const candidate of candidates) {
    const score = scoreCandidate(candidate, query)
    if (score !== undefined) ranked.push({ candidate, score })
  }
  ranked.sort(
    (left, right) =>
      right.score - left.score ||
      (left.candidate.kind === right.candidate.kind ? 0 : left.candidate.kind === 'directory' ? -1 : 1) ||
      (query === '' ? 0 : left.candidate.path.length - right.candidate.path.length) ||
      (left.candidate.path < right.candidate.path ? -1 : left.candidate.path > right.candidate.path ? 1 : 0),
  )
  return ranked.map((entry) => entry.candidate)
}

/**
 * 查候选。`query` 是 `@` 之后用户已经打出的那段文本（可含 `/`，表示进了子目录）。
 *
 * 三条与本仓既有纪律一致的做法：
 * - **遍历不跟随软链**（比上游更严的一处）：自引用软链会成环、让一次补全把磁盘走穿；
 *   而跟随出去给出的候选，`/file` 那道路径门**读不到**——给一个点不开的候选就是误导。
 * - **query 里有 `..` 直接回空**（上游 `fromRoot` 也拒 `..`；这里连 `a/../b` 这种也不猜）。
 * - **响应里没有绝对路径**：候选一律相对工作区根（与 `/files` 同一条纪律）。
 */
export async function listCandidates(root: string, query: string): Promise<CandidateList> {
  const normalized = query.replace(/\\/gu, '/')
  // query 的目录部分用来收窄遍历起点（打 `packages/ser` 就不必从根走全树）
  const slash = normalized.lastIndexOf('/')
  const dirPart = slash < 0 ? '' : normalized.slice(0, slash)
  const fragment = slash < 0 ? normalized : normalized.slice(slash + 1)
  let startDir = root
  if (dirPart !== '') {
    // **复用 M2-3 那道路径门**（这正是「@ 引用与文件读面共用路径门」该有的样子）：
    // 少了它，`@链接名/` 这种 query 会让 readdir 跟着软链走出工作区——遍历起点是自己解析出来的路径，
    // 与子项不同（子项有 `isSymbolicLink()` 兜着，起点没有）。越界/含 `..` 一律回空。
    // 显式打出来的目录前缀**照走**（用户点名了）：排除表管的是**自动发现**，不是用户指定的起点。
    if (dirPart.split('/').some((segment) => !visibleForGlobalQuery(segment, query))) {
      return { candidates: [], truncated: false }
    }
    try {
      startDir = await resolveWorkspacePath(root, dirPart)
    } catch {
      return { candidates: [], truncated: false }
    }
  }

  const found: Candidate[] = []
  const queue: { dir: string; rel: string }[] = [{ dir: startDir, rel: dirPart.replace(/\/+$/u, '') }]
  let visited = 0
  let truncated = false
  while (queue.length > 0) {
    const { dir, rel } = queue.shift()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue // 读不到的分支跳过：补全是辅助能力，别为一个不可读目录整条失败（上游同款）
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const path = rel === '' ? entry.name : rel + '/' + entry.name
      if (!visibleForGlobalQuery(path, query)) continue
      if (entry.isSymbolicLink()) continue // 不跟随（见函数注释：成环 + 给出读不到的候选）
      if (entry.isDirectory()) {
        if ((EXCLUDED_DIRECTORIES as readonly string[]).includes(entry.name)) continue
        found.push({ path, kind: 'directory' })
      } else if (entry.isFile()) {
        found.push({ path, kind: 'file' })
      } else {
        continue // socket/fifo 之类：不是「路径引用」的合理目标
      }
      visited += 1
      if (visited >= MAX_ENTRIES) {
        truncated = true
        break
      }
    }
    if (truncated) break
    // 广度优先入队（保持目录内名字序，便于同一层的结果稳定）
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if ((EXCLUDED_DIRECTORIES as readonly string[]).includes(entry.name)) continue
      const path = rel === '' ? entry.name : rel + '/' + entry.name
      if (!visibleForGlobalQuery(path, query)) continue
      queue.push({ dir: join(dir, entry.name), rel: path })
    }
  }
  return { candidates: rankCandidates(found, fragment).slice(0, MAX_RESULTS), truncated }
}

/**
 * 给模型的指引（上游 `FILE_REFERENCE_PROMPT` 的机制一起借，措辞按本仓习惯改写）。
 * **最后一句是重点**：提及只是「用户说要看这个」，不代表已经读过——不许没读就声称读过。
 */
export const REFERENCE_PROMPT =
  '用户消息里以 @ 开头的词是**工作区路径**（相对工作区根），表示用户明确指了这个东西。' +
  '结尾带斜杠的是目录：需要它的内容时用列目录的工具。不带斜杠的是文件：需要内容时用读文件的工具，' +
  '**并且不要在读过之前声称已经看过**。路径里有空格时写成 @"..." 的形式。'
