/**
 * `repo_graph` 工具（spec/code-graph.md）：**代码结构图**的只读查询面。
 *
 * 为什么有它（实测，spec「Problem Statement」）：站内自审两次真跑里，结构关系只能靠 `grep/sed`
 * 一条条拼——故障那次 `read_file` 158 次只涉 15 个文件（91% 重复读），修好压缩后 169 轮里大头仍是拼引用。
 * 有了它，「模块 → 导出符号 → 依赖谁」变成**查表**：引用带 `文件:行号`（闸可验），工作集不再被撑爆。
 *
 * **运行时零依赖**：索引由 `scripts/code-graph.ts`（dev 期、用根 typescript）预先产出到
 * `.daluo/index/code-graph.json`（**派生、可丢弃**，spec/derived-index.md）。本工具只读它，
 * 不做解析——所以既不需要 typescript，也不违反「事件日志是唯一真相」。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Tool } from '../tool.ts'
import { GLOB, REPO_GRAPH } from './names.ts'
import { fileHash } from '../content-hash.ts'
import {
  CURRENT_INDEX_VERSION,
  queryFlow,
  queryModule,
  queryStats,
  queryWhoImports,
  type CodeGraphIndex,
} from '../code-graph.ts'

/** 索引落点（与 scripts/code-graph.ts 的默认一致）。 */
export function codeGraphIndexPath(cwd: string): string {
  return join(cwd, '.daluo', 'index', 'code-graph.json')
}

function loadIndex(cwd: string): { index: CodeGraphIndex } | { error: string } {
  const path = codeGraphIndexPath(cwd)
  if (!existsSync(path)) {
    // **可行动的错误**（不是空结果）：告诉它怎么把索引建出来
    return { error: `代码图索引不存在（${path}）。先在仓库根运行 \`node scripts/code-graph.ts\` 生成索引；该索引是派生、可丢弃产物，不进仓库。` }
  }
  try {
    const index = JSON.parse(readFileSync(path, 'utf8')) as CodeGraphIndex
    // 读侧也校验版本：写侧 bump CURRENT_INDEX_VERSION 的防线不能被读侧架空——盘上留着
    // 旧版本索引时必须拒绝消费，而不是静默按旧语义解释（如 v1 把再导出当定义点）。
    if (index.version !== CURRENT_INDEX_VERSION) {
      return { error: `索引版本过期（盘上 v${String(index.version)} ≠ 当前 v${CURRENT_INDEX_VERSION}），重跑 \`node scripts/code-graph.ts\` 重建。` }
    }
    return { index }
  } catch (error) {
    return { error: `代码图索引损坏（${path}）：${error instanceof Error ? error.message : String(error)}——重跑 \`node scripts/code-graph.ts\` 重建。` }
  }
}

function renderStats(index: CodeGraphIndex): string {
  const s = queryStats(index)
  // 解析到仓内的边 = 全部 − 未解析。**同一个口径一处算**（`queryStats`），这里不再自己 filter 一遍——
  // 两处各算一次正是「同一事实两个家」，而且盲区（未解析）本来就没被报出来过（`G1-44`）。
  const resolved = s.edges - s.unresolved
  const pkgs = Object.entries(s.byPackage)
    .sort((a, b) => b[1] - a[1])
    .map(([p, n]) => `${p}(${n})`)
    .join('  ')
  const 盲区 =
    s.unresolved === 0
      ? ''
      : `；**未解析 ${s.unresolved} 条**（外部包或解析不到的相对路径 ⇒ 索引**盲区**：查不到不等于没有依赖）`
  return [
    `代码图：${s.files} 文件、${s.symbols} 导出符号、${s.edges} 条 import 边（解析到仓内 ${resolved}${盲区}）`,
    `按包分布：${pkgs}`,
    `索引基准：生成时间=${index.generatedAt} root=${index.root} parser=${index.parser}`,
    '（派生索引，可丢弃；重建：node scripts/code-graph.ts）',
  ].join('\n')
}

/**
 * **陈旧检测**（`G2-66`，spec/code-graph.md 演进节）：答案里点到的那几个文件，**按 hash** 与索引比对。
 *
 * 为什么按「答案里点到的文件」而不是全量：全量比对要读 + 哈希整棵仓库（本仓 300+ 文件）——为一次查询
 * 付这个代价不值；而**答案错不错，只取决于它点到的那几个文件的条目还对不对**。索引里存的就是内容
 * `hash`（增量失效的同一依据），所以这里比的是同一个口径，不是「看起来像过期」。
 *
 * 返回一句给人话的提醒（没有陈旧项就返回 undefined）。
 */
function 陈旧提醒(cwd: string, index: CodeGraphIndex, 路径s: Iterable<string>): string | undefined {
  const 已改: string[] = []
  const 已删: string[] = []
  const 比过的 = new Set<string>()
  for (const p of 路径s) {
    if (比过的.has(p)) continue
    比过的.add(p)
    const 条目 = index.files[p]
    if (条目 === undefined) continue // 不在索引里的文件（新增/未索引）另行说明，见下面那句
    const 绝对 = join(cwd, p)
    if (!existsSync(绝对)) {
      已删.push(p)
      continue
    }
    try {
      if (fileHash(readFileSync(绝对, 'utf8')) !== 条目.hash) 已改.push(p)
    } catch {
      已删.push(p)
    }
  }
  if (已改.length === 0 && 已删.length === 0) return undefined
  const 明细 = [
    ...已改.slice(0, 3).map((p) => `改过：${p}`),
    ...已删.slice(0, 3).map((p) => `已删/读不到：${p}`),
  ].join('；')
  const 还有 = 已改.length + 已删.length > 3 ? `（另有 ${已改.length + 已删.length - 3} 个）` : ''
  return (
    `⚠️ 代码图**已过期**：这条答案点到的文件里有 ${已改.length + 已删.length} 个与索引对不上（${明细}${还有}）——`
    + '先 `node scripts/code-graph.ts` 重建索引再照它动手。'
  )
}

export function createRepoGraphTool(cwd: string): Tool {
  return {
    name: REPO_GRAPH,
    readOnly: true, // 纯查询：不写文件、不改索引
    /**
     * **相对路径按会话工作目录理解**（`U-31`，跨工具契约）：索引本身是**索引根**相对
     * （`.daluo/index/code-graph.json` 所在的那个根），而 `read_file` 给的是**会话工作目录**相对。
     * 两者不同时（会话在子目录里）模型拿 `read_file` 看到的路径来查，会一律「索引里没有」。
     * 注入会话工作目录后，相对路径先按它解析成绝对，再剥索引根前缀 —— 两种来源都能对上。
     */
    cwdScoped: true,
    capability: 'code-graph', // 装配代码结构图指引（CODE_GRAPH_PROMPT，spec/code-graph.md 指引层）
    description:
      '查询**代码结构图**（派生索引）：模块导出符号（file:line）/ 依赖谁 / 谁依赖它 / 从符号追踪 import 链路。' +
      '用于结构性问题（「这模块对外是什么」「改这里会波及谁」）——比逐个读文件或 grep 拼结构省一个量级。' +
      '索引由仓库根的 `node scripts/code-graph.ts` 生成；`path` 参数**相对会话工作目录**（也接受仓库相对路径与绝对路径），输出里的 `file:line` 是**仓库相对**路径。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          enum: ['stats', 'module', 'who-imports', 'flow'],
          description:
            'stats=规模与按包分布（规划「按模块分片」用）；module=某模块的导出符号+内部依赖；' +
            'who-imports=谁直接依赖它（影响面）；flow=从某符号沿 import 边双向追踪（有界）。',
        },
        path: { type: 'string', description: '仓库相对路径（module / who-imports 用），如 packages/core/src/session/fold.ts' },
        symbol: { type: 'string', description: '导出符号名（flow 用），如 foldSession' },
        max_nodes: { type: 'number', description: 'flow 的节点上限（缺省 40，成环时靠它兜住）' },
      },
      required: ['query'],
    },
    async run(input) {
      const loaded = loadIndex(cwd)
      if ('error' in loaded) return { kind: 'error', message: loaded.error }
      const index = loaded.index
      const query = String(input.query ?? '')
      /**
       * **路径归一化**（`U-19`，2026-11-27 对抗审查）：索引里的键是仓库相对的 POSIX 路径，
       * 而模型最常写的四种形态**全都查不到**（实测 `./x`、绝对路径、尾斜杠、重复斜杠各报一句
       * 「索引里没有」）—— 于是它转而逐个读文件，结构图的价值就没了。
       * 归一化只做「去噪」不做猜测：剥 `./`、相对化绝对路径、压重复斜杠、去尾斜杠。
       */
      /**
       * **两个基准都要认，且「已经是索引键」优先**（`U-31` 第二轮对抗审查 P1-1）。
       *
       * 上一版无条件把相对路径按会话工作目录 join 再剥根 —— 于是**仓库相对**这条本来支持的形态
       * 在「会话在子目录里」时回归了（`packages/core/x.ts` 被拼成 `<会话>/packages/core/x.ts`
       * ⇒ 剥不掉前缀 ⇒ 查不到）。现在的顺序：
       * ① 去噪（`./`、反斜杠、重复斜杠、尾斜杠）；
       * ② 绝对路径 ⇒ 剥索引根；
       * ③ **已经是索引键 ⇒ 直接用**（这是「仓库相对」这条老形态）；
       * ④ 否则按注入的会话工作目录 join 一次、再剥根，**仍要能在索引里命中**才采用；
       * ⑤ 都不中 ⇒ 返回 ①的结果（让报错显示模型真写的路径，而不是拼出来的怪路径）。
       */
      const 去噪 = (s: string): string => s.trim().replaceAll('\\', '/')
        .replace(/\/{2,}/gu, '/').replace(/^\.\//u, '').replace(/\/$/u, '')
      const 剥根 = (p: string): string => {
        const 根 = cwd.replaceAll('\\', '/').replace(/\/$/u, '')
        if (p === 根) return ''
        return p.startsWith(`${根}/`) ? p.slice(根.length + 1) : p
      }
      const 归一路径 = (raw: string): string => {
        let p = 去噪(raw)
        if (p.startsWith('/')) p = 剥根(p)
        if (index.files[p] !== undefined) return p
        const 注入 = (input as { cwd?: unknown }).cwd
        if (typeof 注入 === 'string' && 注入 !== '' && 注入 !== cwd) {
          const 试 = 去噪(剥根(去噪(join(注入, p))))
          // **只在真的命中索引时才采用**：否则会让「本来就查不到」的错误路径变形成另一种怪路径
          if (index.files[试] !== undefined) return 试
        }
        return p
      }

      // 每条答案都带上「点到的那几个文件与索引对不对得上」（`G2-66`）：点到的文件少 ⇒ 成本可忽略，
      // 而模型据此能自己判断「这条答案能不能照做」（陈旧索引最坏的形态是**静默给出旧结构**）
      const 带提醒 = (本行: string, 点到: Iterable<string>): { kind: 'success'; output: string } => {
        const 提醒 = 陈旧提醒(cwd, index, 点到)
        return { kind: 'success', output: 提醒 === undefined ? 本行 : `${提醒}\n${本行}` }
      }

      if (query === 'stats') return { kind: 'success', output: renderStats(index) }

      if (query === 'module') {
        const 原 = String(input.path ?? '')
        if (原.trim() === '') return { kind: 'error', message: 'module 需要 path 参数（仓库相对路径，如 packages/core/src/session/fold.ts）' }
        const path = 归一路径(原)
        const m = queryModule(index, path)
        if (!m) {
          return {
            kind: 'error',
            message: `索引里没有 ${原}（已按 ${path} 找）。先 \`stats\` 看按包分布，或用 ${GLOB} 确认路径确实是仓库相对路径。`,
          }
        }
        const lines = [
          `模块 ${m.path}（${m.lines} 行、${m.symbols.length} 个导出符号）`,
          ...m.symbols.map((s) => `  ${s.name}\t${s.kind}\t${m.path}:${s.line}`),
          m.deps.length > 0 ? `  内部依赖（${m.deps.length}）：${m.deps.join(' ')}` : '  内部依赖：无',
          // **索引盲区也要说**（`G1-44`）：这些说明符不在上面那份 deps 里，不是「没有依赖」而是
          // 「解析不到仓内文件」（外部包 / 路径解析失败）—— 不写出来，模型会照 deps 列表下结论。
          ...(m.unresolved.length > 0
            ? [`  未解析（索引外，${m.unresolved.length}）：${m.unresolved.join(' ')}`]
            : []),
        ]
        return 带提醒(lines.join('\n'), [m.path, ...m.deps])
      }

      if (query === 'who-imports') {
        const 原 = String(input.path ?? '')
        if (原.trim() === '') return { kind: 'error', message: 'who-imports 需要 path 参数（仓库相对路径）' }
        const path = 归一路径(原)
        if (!index.files[path]) {
          return { kind: 'error', message: `索引里没有 ${原}（已按 ${path} 找）——用 ${GLOB} 确认路径确实是仓库相对路径。` }
        }
        const users = queryWhoImports(index, path)
        if (users.length === 0) {
          /**
           * **「叶节点」是索引的结论，不是磁盘的事实**（`U-23`，2026-11-27 批测抓到的 P1）。
           *
           * 现场：索引说 `src/fold.ts` 是叶节点，而磁盘上新增了 `src/new-importer.ts` 依赖它 ——
           * 查询仍回「没有仓内文件直接依赖它（叶节点）」，**没有任何过期提醒**。
           * 根因：`陈旧提醒` 只哈希**答案里点到**的文件（`:88-96`），新增的依赖方根本不在答案集里。
           * 这恰恰是那段注释声称要防的「静默给出旧结构」—— 改文件能提醒，**加文件不能**。
           *
           * 修法（保守但诚实）：不再把「叶节点」当事实断言，改成「**索引里**没有」+ 索引的生成时间，
           * 并把这条查询的盲区说清（新建的文件不在索引里 ⇒ 「没人依赖」可能是假象）。
           */
          return 带提醒(
            `${path}：**索引里**没有仓内文件直接依赖它。\n`
            + `（注意：索引生成于 ${index.generatedAt}；**之后新建的**文件不在索引里 —— `
            + '所以「没人依赖」可能是假象。要确认就重跑 `node scripts/code-graph.ts` 再查。）',
            [path],
          )
        }
        return 带提醒(
          [`直接依赖 ${path} 的仓内文件（${users.length}）：`, ...users.map((u) => `  ${u.path}\t(${u.spec})`)].join('\n'),
          [path, ...users.map((u) => u.path)],
        )
      }

      if (query === 'flow') {
        const symbol = String(input.symbol ?? '')
        if (!symbol) return { kind: 'error', message: 'flow 需要 symbol 参数（导出符号名）' }
        // **非法 max_nodes 不许静默回落**（`U-19`）：`0` / 负数原来被当成「用缺省 40」，模型不知道自己的参数没生效
        if (typeof input.max_nodes === 'number' && (!Number.isFinite(input.max_nodes) || input.max_nodes <= 0)) {
          return { kind: 'error', message: `max_nodes 必须是正整数（收到 ${String(input.max_nodes)}）；不给就用缺省 40` }
        }
        /**
         * **`max_nodes` 要有上限**（`U-26`）：原来只挡「非正整数」，传 `100000` 就真的往 10 万节点走
         * —— 一次工具调用能把上下文灌满。上限与「缺省 40」同量级放宽，超了就明说。
         */
        const MAX_NODES = 500
        if (typeof input.max_nodes === 'number' && Math.floor(input.max_nodes) > MAX_NODES) {
          return { kind: 'error', message: `max_nodes 超上限（你要 ${String(input.max_nodes)}，最多 ${String(MAX_NODES)}）—— 太大的一次图查询会把上下文灌满，请缩小或改用 who-imports` }
        }
        const maxNodes = typeof input.max_nodes === 'number' ? Math.floor(input.max_nodes) : undefined
        const { nodes, truncated } = queryFlow(index, symbol, maxNodes ? { maxNodes } : {})
        if (nodes.length === 0) return { kind: 'success', output: `未找到导出符号 ${symbol}（只索引导出符号；内部符号不在索引里）。` }
        return 带提醒(
          [
            `从 ${symbol} 出发（沿 import 边双向，深度=0 是定义处）${truncated ? `［已截断到 ${nodes.length} 节点］` : ''}：`,
            ...nodes.map((n) => `  ${'  '.repeat(Math.min(n.depth, 6))}${n.path}${n.line !== undefined ? `:${n.line}` : ''}\t${n.direction}`),
          ].join('\n'),
          nodes.map((n) => n.path),
        )
      }

      return { kind: 'error', message: `未知 query：${query}（可用：stats / module / who-imports / flow）` }
    },
  }
}
