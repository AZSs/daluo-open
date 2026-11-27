/**
 * 旁路记录的失败语义（`spec/side-channel-fail-safe.md`，`G3-32` / `G8-24`）。
 *
 * 本仓的写盘分两种：**真相**（事件日志 / 配置真源）写失败必须 fail loud —— 写不进去就不能
 * 假装成事；**旁路**（修复账本 / 工具结果溢出产物）写失败只该**降级 + 出声** —— 一份旁路
 * 材料不该把整次会话续跑打崩（上游原话：「**旁路日志不能反过来害主流程**」）。
 *
 * 此前两种语义在仓里**各写各的**：`recordRepair` 在非 `ENOENT` 时直接抛（真会打崩
 * `EventLog.restore`），`tool-result-budget` 的两处落盘失败**静默**退内联（兜底对了、但使用者
 * 永远不知道有内容被换成有界省略）。本文件是它们的唯一收口：一道 seam（`safeSideChannel`）
 * + 一张写盘调用点分类表（`WRITE_SITES`）+ 一个双向穷尽守卫（`test/session/storage/side-channel.test.ts`）。
 *
 * ⚠️ 表里有一处的**文件名恰好等于工具名**（`names.ts` 是工具名的唯一来源，`tool-names` 结构门
 * 不许硬编码字面量）⇒ 该条 `file` 由常量拼出，别改回字面量。
 */

export type WarnSink = (message: string) => void

/** 旁路降级的 warn 前缀（唯一；判据按它认出声）。 */
export const SIDE_CHANNEL_WARN_MARK = '[side-channel]'

/** 旁路降级的**唯一** warn 出口：`[side-channel] <what> 失败已降级：<原因>`。
 *
 * `warn` 是**参数**（缺省 `console.warn`）、不是模块级可变量 —— 沿用 `skill/registry.ts:34` 的先例，
 * 因此**不进** `G3-36`（进程内状态）的注册表射程。 */
export function sideChannelWarn(what: string, error: unknown, warn: WarnSink = console.warn): void {
  warn(`${SIDE_CHANNEL_WARN_MARK} ${what} 失败已降级：${error instanceof Error ? error.message : String(error)}`)
}

/**
 * 跑一个旁路副作用：失败 ⇒ **降级 + 出声**，**绝不抛**。
 *
 * 返回 `true` = 副作用真做成了；`false` = 已降级（调用方据此走兜底路径，如退内联省略）。
 * **真相写不许经这里** —— 那会把「写不进去」洗成静默成功（由注册表守卫的反向判据钉住）。
 */
export async function safeSideChannel(
  what: string,
  fn: () => Promise<unknown>,
  warn: WarnSink = console.warn,
): Promise<boolean> {
  try {
    await fn()
    return true
  } catch (error) {
    sideChannelWarn(what, error, warn)
    return false
  }
}

/** 写盘调用点的失败语义分类。 */
export type WriteRole = 'truth' | 'side-channel' | 'tool-artifact' | 'user-file'

export interface WriteSite {
  /** 相对仓根的路径。 */
  readonly file: string
  readonly role: WriteRole
  /** 该文件里被检测器数到的写盘调用点数。 */
  readonly sites: number
  /** 为什么是这一类（≥12 字）。 */
  readonly why: string
}

/**
 * 写盘调用点注册表（**唯一声明处**）。口径 = 检测器实测（见守卫测试）：扫第一方包 `src` 下全部 `.ts`，
 * 去注释后数落盘调用的**文件**与**调用点数**，与这张表**两向相等**。
 *
 * 新增一个写盘点 ⇒ 守卫会红，逼你当场把「这处失败该怎样」表态：
 * `side-channel` 类的文件**必须**经 seam（源码里出现 `safeSideChannel(`），其余三类**不许**经 seam。
 */
export const WRITE_SITES: readonly WriteSite[] = [
  {
    file: 'packages/core/src/session/storage/jsonl.ts',
    role: 'side-channel',
    sites: 2,
    why: '这两处都在 `recordRepair` 里，写的是修复账本 `<file>.repairs` —— 本仓原话「旁路元数据，不是会话真相」；丢了顶多少一条备注，绝不该打崩 `EventLog.restore`。',
  },
  {
    file: 'packages/core/src/agent/tool-result-budget.ts',
    role: 'side-channel',
    sites: 2,
    why: '工具结果的溢出产物是**可丢弃派生缓存**（`spec/result-budget.md` 的豁免声明，不进 fold / 不进 snapshot）；写失败只该退内联省略 + 出声，不该打崩 dispatch。',
  },
  {
    file: 'packages/core/src/session/gc.ts',
    role: 'side-channel',
    sites: 1,
    why: '`daluo gc` 的**节流书签**（`.daluo/gc-state.json`，`spec/session-gc.md`）：它只记「上次清扫是什么时候」，写不进去顶多下次早跑一遍 —— 丢了不损失任何真相，故走 `safeSideChannel` 降级 + 出声。',
  },
  {
    file: 'packages/core/src/session/compress.ts',
    role: 'truth',
    sites: 2,
    why: '归档日志的压缩/解压出口（`G3-42`，`spec/session-compression.md`）：它写出的是**会话真相的另一种编码**（`.jsonl.zstd` ↔ `.jsonl`），不是旁路 —— 所以**不许**经 `safeSideChannel` 静默降级（写不进就是失败，原件保持不动）。',
  },
  {
    file: 'packages/core/src/session/storage/atomic-file.ts',
    role: 'truth',
    sites: 1,
    why: '原子替换（先写临时件再 rename）是**真相与配置真源**的公共入口：失败必须 fail loud（静默保存失败比崩更糟），不许被旁路 seam 吞。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    role: 'tool-artifact',
    sites: 1,
    why: '写的是沙箱自身的 profile 内部件（seatbelt 的一次性配置），既不是用户文件也不是会话真相；失败由该工具的 dispatch 结果表达。',
  },
  {
    file: 'packages/memory/src/memory.ts',
    role: 'truth',
    sites: 1,
    why: '这一处写的是**跨进程写入锁**的持有者标记（`<memory.jsonl>.lock` 里的一行 pid，评审 P1「跨进程并发没有文件锁」）。它虽然不是记忆真相，但**失败语义属于 truth 那一类**：锁文件写不进 / 抢不到 ⇒ 这次写入必须 fail loud（`MemoryLog` 直接抛错），绝不能静默降级成「不带锁地写」——那正是要防的 seq 撞号。故**不许**经 `safeSideChannel`（它会把失败洗成静默成功）。',
  },
  // 写三个工具（write_file / edit / multiedit）本身**不再直接落盘**（`G2-38/39`）：写盘收口到
  // `tools/atomic-write.ts` 一处（同目录 tmp + rename + 失败清 tmp），所以这张表里它们不再各占一行 ——
  // 注册表的口径是「检测器实测的写盘点」，不是「谁语义上在写文件」。
  {
    file: 'packages/core/src/workspace/snapshot.ts',
    role: 'side-channel',
    sites: 1,
    why: '写的是**影子仓库自己的** `info/exclude`（一行 `.daluo/`，防止快照把影子目录收进去）。它只是让快照更干净的性能/自保优化，不是任何真相；写不进去顶多让 `.daluo` 落进快照（或依赖用户 .gitignore），快照本身照常工作 —— 故失败只吞掉、不让打点失败。',
  },
  {
    file: 'packages/cli/src/acp.ts',
    role: 'user-file',
    sites: 1,
    why: 'ACP 图片 prompt 块解码后落盘到 `.daluo/tool-results/user-images/`（与 web 上传同一路径纪律）：写失败必须回 JSON-RPC 错误，不许静默丢掉客户端给的一张图。',
  },
  {
    file: 'packages/terminal/src/rc.ts',
    role: 'user-file',
    sites: 1,
    why: '写终端会话的 shell rc（用户可见的配置件）：失败该由终端会话如实报错，它不是可丢弃的旁路缓存。',
  },
  {
    file: 'packages/server/src/input-routes.ts',
    role: 'user-file',
    sites: 1,
    why: '上传接口（`POST /upload`）把用户上传的字节**原样落盘**到工作区：失败必须回 HTTP 错误，不许静默吞掉一次上传。**为什么落在这个文件名下**：输入面六条路由从 `server.ts` 拆到本模块（源码预算），写盘点跟着文件走——拆文件不等于拆掉登记。',
  },
  // eval harness（2026-11-05 起在 scripts/eval/）曾在此注册：它搬出第一方包 src 后，
  // 与其它仓级脚本同分类，不入本表（扫描面 = 第一方包，spec/side-channel-fail-safe.md）。
  {
    file: 'packages/core/src/agent/tools/atomic-write.ts',
    role: 'user-file',
    sites: 2,
    why: '用户文件的**原子写**（`G2-38`，spec/file-write.md）：写到同目录 tmp、再 `rename` 覆盖。'
      + '两处调用：默认走 `writeFile`；`DALUO_FSYNC` 打开时走「`open` → `fh.writeFile` → `fsync` → 关」'
      + '（`U-31`：`fsync` **必须在 `rename` 之前**——先 rename 再 fsync 不保证目录项落盘）。'
      + '写 tmp 失败**本身就是失败**（原文件未动、tmp 已清），绝不降级成「静默成功」——降级在这里等于骗调用方说文件写好了。',
  },
  {
    file: 'packages/core/src/agent/orphan-reaper.ts',
    role: 'side-channel',
    sites: 1,
    why: '孤儿账本 `<cwd>/.daluo/processes.jsonl`（`G2-47`，spec/orphan-reaper.md）：本文件里只剩**追加一笔**一处直接写（清账自 `U-31` 起改走 `原子写文件` —— 真正的写点在那里，本表按「检测器实测的本文件调用点」计数，登记成 2 会与实测对不上）。它是**旁路备忘**（「我们起过什么」），缺了只是下次启动收不到、**不会杀错** —— 所以走 `safeSideChannel`：写不进去出声降级，绝不打断起任务/收尸。',
  },
  {
    file: 'packages/cli/src/tui/external-editor.ts',
    role: 'tool-artifact',
    sites: 1,
    why: '`Ctrl+G` 外部编辑器的**一次性草稿件**（tmpdir 下的 `daluo-draft-xxxxxx/draft.md`，spec/tui.md 刀22）：既不是会话真相、也不是用户的持久文件（跑完即清）。写不进去的后果由**结局**表达 —— 归 `failed` 并由回执如实说出「外部编辑器没跑成」，所以**不许**经旁路 seam：经了就把「写不进」洗成静默成功，用户以为草稿交出去了、其实没有。',
  },
  {
    file: 'packages/cli/src/tui/paste-image.ts',
    role: 'tool-artifact',
    sites: 1,
    why: '粘贴图片的**落盘件**（`.daluo/tool-results/user-images/`，spec/tui.md 刀72）：与 MCP/截图那批 artifact 同族——它不是会话真相（事件里只记路径），也不是用户自己命名的文件。写不进去必须 fail loud 并由回执说出「没加成」，**不许**经旁路 seam：经了就成了「以为发了张图、其实盘上没有」，而请求侧读到空文件只会退回纯文本，用户永远不知道图没发出去。',
  },
  {
    file: 'packages/cli/src/tui/tui.ts',
    role: 'user-file',
    sites: 1,
    why: '`/lessons` 采纳一条教训写回工作区规范（`spec/tui.md` 刀77：临时件 + `rename` 写 `CLAUDE.md`/`AGENTS.md` 的生成块）：那是**用户的规范文件**，而且每轮整份注入模型视野 —— 写不进去必须 fail loud 并由回执说出「原样没动」，**不许**经旁路 seam：经了就把「没写成」洗成静默成功，而人以为那条纪律已经进了规范（下次会话仍不会照它做）。同一文件里 `existsSync` 等只读调用不计入本表口径。',
  },
  {
    file: 'packages/cli/src/tui/export.ts',
    role: 'user-file',
    sites: 1,
    why: '`/export` 转写出的 Markdown（用户给的路径或 `.daluo/exports/`，spec/tui.md 刀26）：它是**给用户带走的文件**，写不进去必须 fail loud —— 由回执把原因说出来（已存在也不覆盖），**不许**经旁路 seam：经了就把「写不进 / 已存在」洗成静默成功，用户以为导出成功了、其实盘上什么都没有。',
  },
]
