/**
 * daluo session（spec/session-lifecycle.md 决策 3 + spec/session-tree.md）：会话生命周期的 CLI 面
 * （rename / fork / archive / unarchive / children / tree）。
 *
 * 与 `daluo workspace` 同形态：**本地状态管理，不需要 LLM 凭证**（run.ts 里放在凭据引导之前）。
 * 语义校验单一来源在 core（lifecycle.ts / tree.ts），这里是薄壳——解析参数 + 可读报错 + 稳定 exit code；
 * 寻址 = 日志文件 basename（与 `--resume` 同语义，复用 resolveResumeTarget 补前缀）。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { EventLog, LifecycleUserError, branchSummaryText, callDigestLine, childrenOf, forkSession, importExternalSession, liveWriterPid, makeNewSessionLogFile, renameSession, revertToMessage, sessionTree, setArchived, summarizeUpToSession, writerBusyMessage } from '@daluo/core/internal'
import { 压缩已归档会话, 解压会话 } from '@daluo/core/internal'
import type { SessionTreeNode } from '@daluo/core/internal'

import { parseCliArgs, resolveResumeTarget } from './args.ts'
import { sessionsDirOf, sessionIndexFileOf } from './cli-shared.ts'
import { EXIT } from './exit-codes.ts'
import { listSessions } from './ls.ts'
import type { SessionMeta } from './ls.ts'

/** 「← 源文件@切割点」后缀（呈现血缘；无出生记录则空）。 */
function originSuffix(node: SessionTreeNode): string {
  return node.forkedFrom === undefined ? '' : `  ← ${node.forkedFrom.file}@${node.forkedFrom.seq}`
}

/** 打印一棵子树（缩进 = 深度；兄弟按 core 派生的 `file` 排序，确定性）。 */
function printSubtree(node: SessionTreeNode, depth: number, isLast: boolean, out: (line: string) => void): void {
  const connector = depth === 0 ? '' : isLast ? '└─ ' : '├─ '
  out(`${'  '.repeat(depth)}${connector}${node.file}${originSuffix(node)}`)
  node.children.forEach((child, i) => printSubtree(child, depth + 1, i === node.children.length - 1, out))
}

/** 在森林里找某个 sessionId 的节点（找不到 ⇒ undefined）。 */
function findNode(nodes: readonly SessionTreeNode[], sessionId: string): SessionTreeNode | undefined {
  const stack = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (node.sessionId === sessionId) return node
    stack.push(...node.children)
  }
  return undefined
}

export function sessionUsage(): string {
  return '用法: daluo session <子命令>\n' +
    '      daluo session rename <日志文件> <名字>       改名（名字须非空）\n' +
    '      daluo session fork <日志文件> [--at <seq>] [--summarize]\n' +
    '                                   从某条消息分叉（省略 --at = fork 整个会话）\n' +
    '                                   --at 必须落在**回合边界**（工具有结果的）处，否则报错并给出最近的合法锚点\n' +
    '                                   --summarize = 把源的「被放弃路径」摘成摘要带进新会话（可放弃才会注入）\n' +
    '      daluo session archive <日志文件>             归档（缺省从 ls 隐藏；文件不动）\n' +
    '      daluo session compress <日志文件>            把**已归档**的日志压成 `.jsonl.zstd`（省盘；读侧按后缀自动解码）\n' +
    '      daluo session decompress <日志文件>          解回明文（要 --resume 续跑得先解）\n' +
    '      daluo session unarchive <日志文件>           取回归档（ls 重新可见）\n' +
    '      daluo session children <日志文件>            列直接子会话（谁从它分叉出来的）\n' +
    '      daluo session tree <日志文件>                打印以它为根的**会话树**（跨会话血缘）\n' +
    '      daluo session import <源文件> [--from claude|codex] [--into <目标会话>]\n' +
    '                                   把别家 harness 的历史导入成 daluo 会话（Claude Code 的 projects/*.jsonl\n' +
    '                                   或 Codex 的 rollout-*.jsonl）；给了 --into 且目标是导入来的 ⇒ 只补新增（resync）\n' +
    '                                   映射不了的条目**按类型计数如实报出**（导入成功 ≠ 全都在里面）\n' +
    '      daluo session summarize <日志文件> --to <seq>   摘要到此：源 [1..seq] 摘成一条摘要、之后的原文照抄，产物是新会话\n' +
    '      daluo session revert <日志文件> --to <seq>   回到第 <seq> 条消息那一刻：**文件 + 对话一起**\n' +
    '      daluo session revert <日志文件> [--to <seq>] --plan\n' +
    '                                   **只读地先看一眼**：能不能回（回合边界 / 越界 / 中间）、文件侧会走哪条路；\n' +
    '                                   不给 --to 就列全部合法锚点。不造新会话、不动文件（G3-44）\n' +
    '                                   （文件回退用影子快照；对话把前缀分叉成新会话 —— 源会话原封不动）\n' +
    '                                   回退锚点须落在回合边界（工具有结果处），否则报错并给出最近的合法锚点\n' +
    '\n寻址 = 日志文件 basename（与 --resume 同语义）\n'
}

export interface SessionCommandIO {
  out: (line: string) => void
  err: (line: string) => void
  /** 解析相对路径 / mint 新日志文件用（产品的 process.cwd()；测试注入临时目录）。 */
  cwd: string
}

/**
 * 跑一条 session 子命令。返回进程退出码（0 成功；2 用法/文件不存在/空 title/seq 越界等用户错误；1 意外失败）。
 * 产物：`out` 正常输出，`err` 错误输出。
 */
export async function runSessionCommand(argv: string[], io: SessionCommandIO): Promise<number> {
  // 参数解析走仓库统一的 parseCliArgs（spec/b1-cli.md flag 语义）：本命令的带值选项是 fork 的 --at
  const { command: sub, positional, options, flags, missingValues } = parseCliArgs(argv, { valueOptions: ['at', 'to', 'from', 'into'] })
  if (sub === undefined) {
    io.err(sessionUsage())
    return EXIT.input
  }
  try {
    switch (sub) {
      case 'rename': {
        const target = positional[0]
        const title = positional[1]
        if (target === undefined || title === undefined) {
          io.err('daluo session rename: 用法 `daluo session rename <日志文件> <名字>`')
          return EXIT.input
        }
        const file = resolveResumeTarget(target, io.cwd)
        if (!existsSync(file)) {
          io.err(`daluo session rename: 会话文件不存在：${file}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        const 写者 = liveWriterPid(file)
        if (写者 !== undefined) {
          io.err(`daluo session rename: ${writerBusyMessage(写者)}`)
          return EXIT.input
        }
        await renameSession(await EventLog.restore(file), title) // 空 title 在 core 拒（单一校验来源）
        io.out(`已改名：${target} → ${title}`)
        return 0
      }
      case 'fork': {
        const target = positional[0]
        if (target === undefined) {
          io.err('daluo session fork: 用法 `daluo session fork <日志文件> [--at <seq>]`')
          return EXIT.input
        }
        if (missingValues.has('at')) {
          // `--at` 后面没跟值：**不能**静默当布尔（fork 整个会话的语义被悄悄换掉）
          io.err('daluo session fork: `--at` 缺值（要 fork 整个会话就整个省略 --at）')
          return EXIT.input
        }
        const sourceFile = resolveResumeTarget(target, io.cwd)
        if (!existsSync(sourceFile)) {
          io.err(`daluo session fork: 会话文件不存在：${sourceFile}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        const atRaw = options.get('at')
        let atSeq: number | undefined
        if (atRaw !== undefined) {
          atSeq = Number(atRaw)
          if (!Number.isInteger(atSeq)) {
            io.err(`daluo session fork: --at 须为整数序号（收到 "${atRaw}"）`)
            return EXIT.input
          }
        }
        // 新文件 s-<ts>.jsonl（同 run/chat 约定）。**文件名即身份**（core 的 forkSession 取 basename 当
        // sessionId），故这里的「同毫秒撞名递增避让」同时保证了两件事：不覆盖既有会话、且身份不撞。
        let ts = Date.now()
        let newFile = makeNewSessionLogFile(io.cwd, ts)
        while (existsSync(newFile)) newFile = makeNewSessionLogFile(io.cwd, (ts += 1))
        // `--summarize`（spec/session-tree.md 决策 2）：「被放弃路径」= 源在切割点**之后**走的那段。
        // 文本由 core 的确定性渲染给出（不是 LLM）；可放弃时注入，否则**明说没注入**（不硬安空摘要）。
        let branchSummary: string | undefined
        if (flags.has('summarize')) {
          const src = await EventLog.restore(sourceFile)
          const events = src.snapshot()
          const cut = atSeq ?? events.at(-1)!.seq
          const text = branchSummaryText(events, cut)
          if (text === '') io.out('无被放弃路径（切割点已是源末条）——未注入摘要')
          else branchSummary = text
        }
        await forkSession({
          sourceFile,
          ...(atSeq !== undefined ? { atSeq } : {}),
          newFile,
          ...(branchSummary !== undefined ? { branchSummary } : {}),
        })
        const name = basename(newFile)
        io.out(`已分叉：${target}${atSeq !== undefined ? `（截至 seq ${atSeq}）` : '（整个会话）'} → ${name}`)
        if (branchSummary !== undefined) io.out(`已注入被放弃路径摘要（${branchSummary.length} 字符）`)
        io.out(`续跑：daluo chat --resume ${name}`)
        return 0
      }
      case 'summarize': {
        const target = positional[0]
        if (target === undefined) {
          io.err('daluo session summarize: 用法 `daluo session summarize <日志文件> --to <seq>`')
          return EXIT.input
        }
        if (missingValues.has('to')) {
          io.err('daluo session summarize: `--to` 缺值（要给一个会话序号，如 --to 12）')
          return EXIT.input
        }
        const toRaw = options.get('to')
        if (toRaw === undefined) {
          io.err('daluo session summarize: 必须给 `--to <seq>`（摘要覆盖到哪条消息为止）')
          return EXIT.input
        }
        const toSeq = Number(toRaw)
        if (!Number.isInteger(toSeq)) {
          io.err(`daluo session summarize: --to 须为整数序号（收到 "${toRaw}"）`)
          return EXIT.input
        }
        const sourceFile = resolveResumeTarget(target, io.cwd)
        if (!existsSync(sourceFile)) {
          io.err(`daluo session summarize: 会话文件不存在：${sourceFile}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        let ts = Date.now()
        let newFile = makeNewSessionLogFile(io.cwd, ts)
        while (existsSync(newFile)) newFile = makeNewSessionLogFile(io.cwd, (ts += 1))

        const r = await summarizeUpToSession({ sourceFile, upToSeq: toSeq, newFile })
        io.out(`已摘要到此：源 seq 1..${toSeq} 摘成 ${r.summaryChars} 字符；之后的原文照抄（${r.keptMessages} 条消息）`)
        const name = basename(newFile)
        io.out(`新会话：${name}`)
        io.out(`续跑：daluo chat --resume ${name}`)
        io.out(`源会话未动（想接着原来的路走：daluo chat --resume ${target}）`)
        return 0
      }
      case 'import': {
        const 源 = positional[0]
        if (源 === undefined) {
          io.err('daluo session import: 用法 `daluo session import <源文件> [--from claude|codex] [--into <目标会话>]`')
          return EXIT.input
        }
        for (const opt of ['from', 'into'] as const) {
          if (missingValues.has(opt)) {
            // 缺值不许静默退化成「没给」——那会把「显式说了源格式」悄悄换成「自动识别」
            io.err(`daluo session import: \`--${opt}\` 缺值`)
            return EXIT.input
          }
        }
        const fromRaw = options.get('from')
        if (fromRaw !== undefined && fromRaw !== 'claude' && fromRaw !== 'codex') {
          io.err(`daluo session import: --from 只认 claude|codex（收到 "${fromRaw}"）`)
          return EXIT.input
        }
        const sourceFile = resolveResumeTarget(源, io.cwd)
        if (!existsSync(sourceFile)) {
          io.err(`daluo session import: 源文件不存在：${sourceFile}`)
          return EXIT.input
        }
        // 目标：给了 --into 就 resync 到它（必须是导入来的，core 会校验）；没给 ⇒ 新造 s-<ts>.jsonl
        let targetFile: string | undefined
        const intoRaw = options.get('into')
        if (intoRaw !== undefined) {
          targetFile = resolveResumeTarget(intoRaw, io.cwd)
          if (!existsSync(targetFile)) {
            io.err(`daluo session import: --into 的目标不存在：${targetFile}（要新建就整个省略 --into）`)
            return EXIT.input
          }
        } else {
          let ts = Date.now()
          targetFile = makeNewSessionLogFile(io.cwd, ts)
          while (existsSync(targetFile)) targetFile = makeNewSessionLogFile(io.cwd, (ts += 1))
        }
        const r = await importExternalSession({
          sourceFile, targetFile,
          ...(fromRaw !== undefined ? { format: fromRaw as 'claude' | 'codex' } : {}),
        })
        io.out(`已导入（${r.format}${r.sourceSessionId !== undefined ? `，源会话 ${r.sourceSessionId}` : ''}）：` +
          `${r.created ? '新会话' : 'resync'}，映射 ${r.total} 条，本次${r.created ? '写入' : '新增'} ${r.imported} 条`)
        if (r.skipped.length > 0) {
          // 如实记账：不列出来就等于让人以为「全都在里面了」
          io.out(`跳过 ${r.skipped.reduce((n, s) => n + s.count, 0)} 条（外部格式里本仓不映射的东西）：` +
            r.skipped.map((s) => `${s.kind}×${s.count}`).join('、'))
        }
        const name = basename(targetFile)
        io.out(`目标会话：${name}`)
        io.out(`续跑：daluo chat --resume ${name}`)
        return 0
      }
      case 'compress':
      case 'decompress': {
        const target = positional[0]
        if (target === undefined) {
          io.err(`daluo session ${sub}: 用法 \`daluo session ${sub} <日志文件>\``)
          return EXIT.input
        }
        const sourceFile = resolveResumeTarget(target, io.cwd)
        if (!existsSync(sourceFile)) {
          io.err(`daluo session ${sub}: 会话文件不存在：${sourceFile}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        if (sub === 'decompress') {
          const r = await 解压会话(sourceFile)
          if (!r.ok) {
            io.err(`daluo session decompress: ${r.reason}`)
            return EXIT.input
          }
          io.out(`已解压：${basename(r.out)}（${r.bytesBefore} → ${r.bytesAfter} 字节；现在可以 --resume 续跑）`)
          return 0
        }
        // 压缩**只作用于已归档**（不再 append）的日志（`G3-42` 的边界）：活动日志保持明文，否则
        // 「真相可 append / 可 grep」就没了。未归档 ⇒ 拒，并给出下一步。
        const log = await EventLog.restore(sourceFile)
        if (log.state.archived !== true) {
          io.err(`daluo session compress: 这条会话还没归档（压缩只作用于**不再追加**的日志）——先 \`daluo session archive ${target}\``)
          return EXIT.input
        }
        const r = await 压缩已归档会话(sourceFile)
        if (!r.ok) {
          io.err(`daluo session compress: ${r.reason}`)
          return EXIT.input
        }
        const 省 = r.bytesBefore === 0 ? 0 : Math.round((1 - r.bytesAfter / r.bytesBefore) * 100)
        io.out(`已压缩：${basename(r.out)}（${r.bytesBefore} → ${r.bytesAfter} 字节，省 ${省}%）`)
        io.out(`读侧按后缀自动解码（\`daluo log\` / \`ls\` / \`usage\` 照旧）；要续跑先 \`daluo session decompress ${basename(r.out)}\``)
        return 0
      }
      case 'revert': {
        const target = positional[0]
        if (target === undefined) {
          io.err('daluo session revert: 用法 `daluo session revert <日志文件> --to <seq> [--plan]`')
          return EXIT.input
        }
        if (missingValues.has('to')) {
          // `--to` 后面没跟值：**不能**静默当布尔（那会把「回到某条消息」悄悄换成别的东西）
          io.err('daluo session revert: `--to` 缺值（要给一个会话序号，如 --to 12）')
          return EXIT.input
        }
        const toRaw = options.get('to')
        const 只看 = flags.has('plan') // `G3-44`：**事先可查**（只读；不造新会话、不动文件）
        if (toRaw === undefined && !只看) {
          io.err('daluo session revert: 必须给 `--to <seq>`（要回退到哪条消息）——序号可在 `daluo log` 里看')
          return EXIT.input
        }
        if (toRaw !== undefined && !/^\d+$/.test(toRaw)) {
          io.err(`daluo session revert: --to 须为整数序号（收到 "${toRaw}"）`)
          return EXIT.input
        }
        const toSeq = Number(toRaw)
        const sourceFile = resolveResumeTarget(target, io.cwd)
        if (!existsSync(sourceFile)) {
          io.err(`daluo session revert: 会话文件不存在：${sourceFile}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        // **只读的计划**（`G3-44`）：能不能回、文件侧会怎样 —— 先看清，再决定按不按下去。
        if (只看) {
          const { planRevert, planRevertAnchors } = await import('@daluo/core/internal')
          if (toRaw !== undefined) {
            const p = await planRevert({ sourceFile, toSeq, cwd: io.cwd })
            io.out(`seq ${p.toSeq}：${p.status} / ${p.strategy}`)
            io.out(`  ${p.detail}`)
            if (p.nearestAnchor !== undefined) {
              io.out(`  最近合法锚点：${p.nearestAnchor.before ?? '前方无'} / ${p.nearestAnchor.after ?? '后方无'}`)
            }
            if (p.checkpoint !== undefined) io.out(`  会用快照 ${p.checkpoint.hash.slice(0, 8)}（记的位置 seq ${p.checkpoint.seq}）`)
            return 0
          }
          const plans = await planRevertAnchors({ sourceFile, cwd: io.cwd })
          const 可回 = plans.filter((p) => p.status === 'boundary')
          io.out(`回退锚点：${可回.length} 个（本会话共 ${plans.length} 条消息）`)
          for (const p of 可回) {
            const 快照 = p.checkpoint === undefined ? '' : `  快照 ${p.checkpoint.hash.slice(0, 8)}`
            io.out(`  seq ${p.toSeq}  ${p.strategy}${快照}`)
          }
          const 中段 = plans.filter((p) => p.status === 'mid-turn').length
          if (中段 > 0) io.out(`（另有 ${中段} 条落在回合中间，不能当锚点——它们有工具调用还没拿到结果）`)
          io.out('（只读计划：没有造新会话、没有动文件。真回退：去掉 --plan）')
          return 0
        }
        // 新文件 s-<ts>.jsonl（同 run/chat/fork 约定）；同毫秒撞名递增避让 ⇒ 不覆盖既有会话、身份也不撞
        let ts = Date.now()
        let newFile = makeNewSessionLogFile(io.cwd, ts)
        while (existsSync(newFile)) newFile = makeNewSessionLogFile(io.cwd, (ts += 1))

        const r = await revertToMessage({ sourceFile, toSeq, newFile, cwd: io.cwd })
        if (r.fileRestore !== undefined) {
          const 短 = r.fileRestore.checkpoint.slice(0, 8)
          io.out(`文件已回到 seq ${toSeq} 那一刻的状态（快照 ${短}，它记的位置是 seq ${r.fileRestore.checkpointSeq}）`)
        } else {
          io.out(`文件未动：${r.fileRestoreSkipped ?? '没有可用的快照'}`)
        }
        const name = basename(newFile)
        io.out(`对话已回到 seq ${toSeq}：${target} → ${name}`)
        io.out(`续跑：daluo chat --resume ${name}`)
        // 被撤销的那一步**原本要跑什么**（`G3-16` 的「重新提议」）：摆出来，重跑/改参数/忽略才可选
        if (r.reproposed.length > 0) {
          io.out('被撤销的那一步原本要跑（参数取自会话日志）：')
          for (const c of r.reproposed) io.out(`  ${callDigestLine(c)}`)
          io.out('（重跑 = 在续跑的会话里说一声；改参数 = 给出新参数；忽略 = 什么都不做）')
        }
        io.out(`源会话未动（想接着原来的路走：daluo chat --resume ${target}）`) // 这就是「不需要 unrevert」的原因
        return 0
      }
      case 'archive':
      case 'unarchive': {
        const target = positional[0]
        if (target === undefined) {
          io.err(`daluo session ${sub}: 用法 \`daluo session ${sub} <日志文件>\``)
          return EXIT.input
        }
        const file = resolveResumeTarget(target, io.cwd)
        if (!existsSync(file)) {
          io.err(`daluo session ${sub}: 会话文件不存在：${file}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        const 写者2 = liveWriterPid(file)
        if (写者2 !== undefined) {
          io.err(`daluo session ${sub}: ${writerBusyMessage(写者2)}`)
          return EXIT.input
        }
        await setArchived(await EventLog.restore(file), sub === 'archive')
        if (sub === 'archive') {
          io.out(`已归档：${target}（缺省从 daluo ls 隐藏；文件未动，取回用 \`daluo session unarchive ${target}\`）`)
        } else {
          io.out(`已取回归档：${target}（daluo ls 重新可见）`)
        }
        return 0
      }
      case 'children':
      case 'tree': {
        const target = positional[0]
        if (target === undefined) {
          io.err(`daluo session ${sub}: 用法 \`daluo session ${sub} <日志文件>\``)
          return EXIT.input
        }
        const file = resolveResumeTarget(target, io.cwd)
        if (!existsSync(file)) {
          io.err(`daluo session ${sub}: 会话文件不存在：${file}（先 \`daluo ls\` 看文件名）`)
          return EXIT.input
        }
        // **含归档**：树要看全血缘——被归档的 fork 仍是一条边（否则树会凭空断一层）。
        const metas = await listSessions(sessionsDirOf(io.cwd), { includeArchived: true, indexFile: sessionIndexFileOf(io.cwd) })
        const self: SessionMeta | undefined = metas.find((m) => m.file === basename(file))
        const forest = sessionTree(metas)
        const node = self?.sessionId !== undefined ? findNode(forest, self.sessionId) : undefined
        if (node === undefined) {
          // 会话在盘上但不在集合里（损坏 / 被排除）——如实说，不假装有一棵树
          io.out(`${basename(file)}（未能在会话集合里定位，无法给出血缘）`)
          return 0
        }
        if (sub === 'children') {
          if (node.children.length === 0) {
            io.out('（无子会话）')
            return 0
          }
          for (const child of node.children) io.out(`${child.file}${originSuffix(child)}`)
          return 0
        }
        printSubtree(node, 0, true, io.out)
        return 0
      }
      default: {
        io.err(`daluo session: 未知子命令 ${sub}\n${sessionUsage()}`)
        return EXIT.input
      }
    }
  } catch (error) {
    // core 拒的用户级错误（空 title / --at 越界 / 源是空会话 / 目标已存在…）→ 可读一行 + exit 42
    if (error instanceof LifecycleUserError) {
      io.err(`daluo session: ${error.message}`)
      return EXIT.input
    }
    io.err(`daluo session: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

/** 产品入口：接 process 的流与真实 cwd。 */
export async function sessionMain(argv: string[]): Promise<void> {
  const code = await runSessionCommand(argv, {
    out: (line) => process.stdout.write(line + '\n'),
    err: (line) => process.stderr.write(line + '\n'),
    cwd: process.cwd(),
  })
  if (code !== 0) process.exit(code)
}
