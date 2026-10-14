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
import { MULTIEDIT } from '../../agent/tools/names.ts'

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
    file: 'packages/core/src/agent/tools/write-file.ts',
    role: 'user-file',
    sites: 1,
    why: '写用户要的文件的那支工具：失败必须作为工具结果如实报错，不许降级成静默成功。',
  },
  {
    file: 'packages/core/src/agent/tools/edit.ts',
    role: 'user-file',
    sites: 1,
    why: '改写用户文件的编辑工具：写失败必须如实报给模型（它据此决定重试或放弃），不许被静默吞掉。',
  },
  {
    file: `packages/core/src/agent/tools/${MULTIEDIT}.ts`,
    role: 'user-file',
    sites: 1,
    why: '批编辑工具逐个改写用户文件、已按「部分失败如实报告」设计：失败本身是结果的一部分，不能被 seam 抹平成成功。',
  },
  {
    file: 'packages/core/src/terminal/rc.ts',
    role: 'user-file',
    sites: 1,
    why: '写终端会话的 shell rc（用户可见的配置件）：失败该由终端会话如实报错，它不是可丢弃的旁路缓存。',
  },
  {
    file: 'packages/server/src/server.ts',
    role: 'user-file',
    sites: 1,
    why: '上传接口把用户上传的字节**原样落盘**到工作区：失败必须回 HTTP 错误，不许静默吞掉一次上传。',
  },
  {
    file: 'packages/core/src/eval/harness.ts',
    role: 'user-file',
    sites: 1,
    why: '评测用例的**准备步**把用例声明的文件铺进临时工作目录（`G8-16`，`spec/eval-harness.md`）：铺不进去这次评测就不成立，必须 fail loud（静默少铺一个文件会让用例在错误的前提下跑）。',
  },
]
