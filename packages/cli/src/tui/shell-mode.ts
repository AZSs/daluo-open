/**
 * `!` shell 模式（spec/tui.md 刀21）：**整行走本机 shell，不进模型**。
 *
 * 本文件是这一支的**判定 + 文案 + 接线**（与 `panels.ts` 的 `panelActions` 同形：异步 IO 与消息区
 * 回执的接线集中一处、依赖注入，于是「先落哪一条、busy 收没收」在判据里可断言）；**真执行**在装配方
 * （`tui.ts`），而且**走 core 的同一条 dispatch**（`executeCall`）：用户手敲的 `!rm -rf x` 与模型自己
 * 调的 bash 该过**同一道门**（policy / 确认 / 沙箱 / 结果预算）——另开一条「用户就放行」的近路，
 * 等于在策略上挖一个恰好通着最危险那条命令的后门。
 *
 * **两条口径**：
 * ① **不落事件**：会话日志里 `tool-call` 只存在于 assistant 消息里（`session/event/schema.ts`），
 *    用户自己跑的这条**没有 assistant 发起**——替它伪造一条 assistant 消息就是伪造溯源
 *    （同 `spec/permission-provenance.md` 那条纪律）。于是这条命令**模型看不到**，回执必须**如实说**。
 * ② 屏上给的是**同一张工具卡**（`pushToolCall` / `resolveTool`）：折叠、`Ctrl+O` 展开、✓/✗ 与正文预览
 *    全部复用刀3/刀13 那一套——不发明第二种「命令结果」的画法。
 *
 * 「模型看不到」的**准确口径**（措辞按这条写）：**不进对话上下文**——这条命令不进事件日志，下一轮
 * 请求的消息里没有它。但「同一道门」意味着它会过 guardian 那道**单发**审查（与模型自己调 bash 一样，
 * 见 `guardian.ts` 的高风险工具名单）⇒ 确实会发一次 LLM 调用、命令文本也在那次请求里。那句审查
 * 看不见会话历史、也不回写任何东西，所以「模型看不到」说的是**对话**，不是「没有任何 LLM 见过它」。
 */
import { finishAssistant, pushSystem, pushToolCall, resolveTool, submitUser, type TuiModel } from './screen.ts'
import { 数据摘要 } from './tool-data.ts'

/** 前缀（与同类一致：`!` 开头即 shell；`/` 已归命令，两条互斥）。 */
export const SHELL_PREFIX = '!'

/** 这一行是不是要走 shell：`!` 开头（**只认第一个字符**——`!` 之后原样交给 shell）。 */
export function 是Shell输入(文本: string): boolean {
  return 文本.startsWith(SHELL_PREFIX)
}

/**
 * 取命令：剥掉**一个** `!` 并去掉首尾空白。剥一个而不是全部：`!!cmd` 里的第二个 `!` 是命令
 * 自己的字符（shell 的 `!` 展开），替用户决定它是什么意思就越权了。
 */
export function 取Shell命令(文本: string): string {
  return 文本.slice(SHELL_PREFIX.length).trim()
}

/** 只敲了一个 `!` 时的用法提示（**什么都不跑**：空命令交给 shell 只会再吐一次提示符）。 */
export const SHELL_USAGE = '用法：`!<命令>`（例：`!git status`）——整行走本机 shell；结果不进对话（模型看不到）、也不进会话日志'

/**
 * 跑完那条回执。**必须把「模型看不到」说出来**：这条命令在会话日志里一个字都没留下，而屏上有输出
 * ——用户很容易以为「屏上有，模型就知道」；那个误解会在下一轮回答里露出来（「它怎么不知道我刚跑了
 * 什么」），比没有这个功能更让人困惑。
 *
 * `ok=false` 时**不细分**「被拒 / 非零码 / 被杀」：三种都落在上面那张卡片的正文里（被拒带
 * `权限拒绝：` 前缀、非零码带退出码、被杀写明是谁停的），回执再复述一遍只会多一处必然漂移的副本。
 */
export function 回执文案(o: { ok: boolean; 耗时毫秒: number }): string {
  const 秒 = (o.耗时毫秒 / 1000).toFixed(1)
  const 结果 = o.ok ? `跑完了（${秒}s）` : `没跑成（${秒}s）——为什么在上面那张卡片里`
  return `本机命令${结果}。这条**不进会话日志**：模型看不到它的输出——`
    + '要让它参与，把输出贴给它（或让它自己跑一遍）。'
}

/** 接线依赖（`panels.ts` 的 `panelActions` 同形：只给「壳能做什么」，不给「壳的状态」）。 */
export interface ShellHost {
  /** 落一步屏（给壳那个 `setModel`——纯函数进、纯函数出，这一支自己不攒状态）。 */
  落: (step: (model: TuiModel) => TuiModel) => void
  /**
   * 真去跑：装配方走 core 的同一条 dispatch（策略/确认/沙箱/预算同一道门，且**不落任何事件**）。
   * `耗时毫秒` 由**装配方**量（它才知道命令什么时候起的、跑完是什么时候）——这一支不持时钟，
   * 回执判据才能拿一个固定值去断言。
   */
  跑: (
    命令: string,
    onToolCall: (e: { toolCallId: string; toolName: string; summary: string }) => void,
    onToolResult: (e: { toolCallId: string; toolName: string; ok: boolean; preview: string; data?: unknown }) => void,
  ) => Promise<{ ok: boolean; 耗时毫秒: number }>
}

/**
 * `!` 这一支的动作面。**次序是契约**：先落用户那一行（屏上留下「我要跑什么」，`busy` 随之立起来）
 * → 卡片开始 / 卡片结果（结果先于回执）→ **先收 `busy` 再落回执**——反过来的话回执会搭在
 * 「运行中」那一帧上露面，而那一刻命令早就不在跑了（屏上说的与事实不符）。
 */
export function shellActions(host: ShellHost): { 提交: (原文: string) => void } {
  return {
    提交: (原文: string): void => {
      const 命令 = 取Shell命令(原文)
      if (命令 === '') {
        host.落((m) => pushSystem(m, SHELL_USAGE))
        return
      }
      host.落((m) => submitUser(m, `${SHELL_PREFIX}${命令}`)) // 用户说了什么就留什么（前缀一并留着）
      host.跑(
        命令,
        // 同一张工具卡（刀3）：折起 / `Ctrl+O` 展开 / ✓✗ / 正文预览全复用屏那一套（刀13）
        (e) => host.落((m) => pushToolCall(m, e)),
        (e) => host.落((m) => resolveTool(m, e.toolCallId, e.ok, e.preview, 数据摘要(e.data))),
      ).then(
        (r) => {
          host.落((m) => finishAssistant(m, '')) // 收 busy（空正文 ⇒ 不落第二条条目，见 screen.ts）
          host.落((m) => pushSystem(m, 回执文案(r)))
        },
        (err: unknown) => {
          host.落((m) => finishAssistant(m, '')) // 失败也要**把输入区还回去**——卡在 busy 上比报错更难查
          host.落((m) => pushSystem(m, `本机命令起不来：${err instanceof Error ? err.message : String(err)}`))
        },
      )
    },
  }
}
