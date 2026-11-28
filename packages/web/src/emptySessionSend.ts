/**
 * **从空态发第一句话**的接线（`D-27`，`U-33` P1-2 修正）。
 *
 * ## 真实现场
 *
 * 空态发一句话要先 `POST /sessions` 建会话（这样标签**立刻**出现，不必等 `/chat` 整轮跑完才拿到
 * `logFile`）。原实现把 `openSession()` 写在 `sendPrompt()` **之前**，但发送失败时只
 * `setSendError/setRetry`——标签留着、会话也留着，而**重试没有记住这个会话**：
 * 一旦走到「从空态再发一次」那条路，就会**再 `createSession()` 一次**，第一个会话成孤儿
 * （磁盘上真有一份只有 `session/created` 的文件，侧栏里留一条空记录）。
 *
 * ## 修法的取舍：**复用**而不是回滚
 *
 * 失败时不知道服务端有没有已经落掉这句 `user` 消息——**关标签/删会话会把用户打的字一起藏起来**，
 * 那比留一个空会话更糟。所以失败后**保留会话并记住它**，重试只往这个会话里发：
 * 这个模块的 `发送首句(…, 已有会话)` 一旦拿到非空 `已有会话`，**绝不**调 `createSession()`
 * （判据就钉这一条）。什么时候清掉它（用户成功发出去 / 换会话 / 点「知道了」）由接线方决定。
 */

export interface 首句依赖 {
  /** 建一个空会话（服务端 `POST /sessions`）。 */
  readonly createSession: () => Promise<{ readonly logFile: string }>
  /** 开标签（必须在**发送之前**调：用户要立刻看到它）。 */
  readonly openSession: (logFile: string, title: string) => void
  /** 真发这一轮（服务端 `POST /chat`，带 logFile）。 */
  readonly sendPrompt: (text: string, logFile: string, planMode?: boolean) => Promise<{ readonly logFile: string }>
}

export interface 首句结果 {
  readonly ok: boolean
  /**
   * 这次发送落在哪个会话。**失败时也非空**：会话不会被回滚，重试要复用它
   * （空字符串只出现在「还没走到建会话」的极端路径，正常调用不会）。
   */
  readonly 会话: string
  /** 失败的服务端原话（`ok:false` 时给出；不吞）。 */
  readonly error?: string
}

/** 标签标题：取前 24 个字符（与既有侧栏标题口径一致），空文本给占位。 */
export function 首句标签标题(文本: string): string {
  const 净 = 文本.trim()
  if (净 === '') return '新会话'
  return 净.length > 24 ? `${净.slice(0, 24)}…` : 净
}

/**
 * 发首句。
 *
 * @param 已有会话 失败后记住的那个会话（重试时传入）。**非空 ⇒ 绝不 createSession**。
 */
export async function 发送首句(
  依赖: 首句依赖,
  文本: string,
  已有会话: string | null,
  planMode?: boolean,
): Promise<首句结果> {
  let 会话 = 已有会话
  if (会话 === null) {
    会话 = (await 依赖.createSession()).logFile
    // 建会话成功**立刻**开标签（`D-27`：不能等整轮跑完才出标签）
    依赖.openSession(会话, 首句标签标题(文本))
  }
  try {
    const 结果 = await 依赖.sendPrompt(文本, 会话, planMode)
    // 服务端可能给出与本地不同的名字（理论上同名）：以响应为准再对齐一次
    if (结果.logFile !== 会话) 依赖.openSession(结果.logFile, 首句标签标题(文本))
    return { ok: true, 会话: 结果.logFile }
  } catch (error) {
    return { ok: false, 会话, error: error instanceof Error ? error.message : String(error) }
  }
}
